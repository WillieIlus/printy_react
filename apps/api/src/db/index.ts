import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export type Db = DatabaseSync;

export interface OpenOptions {
  readonly dbPath: string;
  readonly migrate?: boolean;
}

/**
 * node:sqlite is synchronous, which is exactly what a transaction boundary wants: a
 * `BEGIN IMMEDIATE` block cannot accidentally await another request's write in the middle.
 * The driver is wrapped here so it can be swapped for PostgreSQL without touching the
 * services (see docs/06 §9).
 */
export function openDb(options: OpenOptions): Db {
  const db = new DatabaseSync(options.dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA synchronous = NORMAL');
  if (options.migrate !== false) migrate(db);
  return db;
}

export function migrate(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  )`);
  const dir = path.join(here, 'migrations');
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const applied = new Set(
    db.prepare('SELECT name FROM schema_migrations').all().map((row) => String((row as { name: string }).name)),
  );
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(path.join(dir, file), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)').run(file, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${(error as Error).message}`);
    }
  }
}

/** Run `fn` inside an immediate transaction. Nested calls join the outer transaction. */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the transaction was already rolled back by SQLite */
    }
    throw error;
  }
}

/** Counts SQL statements executed, for the benchmark harness. */
export function instrument(db: Db): { count: () => number; reset: () => void } {
  let statements = 0;
  const original = db.prepare.bind(db);
  const patchable = db as unknown as { prepare: (sql: string) => ReturnType<Db['prepare']> };
  patchable.prepare = (sql: string) => {
    statements += 1;
    return original(sql);
  };
  return {
    count: () => statements,
    reset: () => {
      statements = 0;
    },
  };
}

export function all<T = Record<string, unknown>>(db: Db, sql: string, params: unknown[] = []): T[] {
  return db.prepare(sql).all(...(params as never[])) as unknown as T[];
}

export function get<T = Record<string, unknown>>(db: Db, sql: string, params: unknown[] = []): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as unknown as T | undefined;
}

export function run(db: Db, sql: string, params: unknown[] = []): void {
  db.prepare(sql).run(...(params as never[]));
}

export function insert(db: Db, table: string, row: Record<string, unknown>): void {
  const keys = Object.keys(row);
  const placeholders = keys.map(() => '?').join(', ');
  const values = keys.map((key) => {
    const value = row[key];
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value as never;
  });
  run(db, `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders})`, values);
}

export function update(db: Db, table: string, idColumn: string, id: string, patch: Record<string, unknown>): void {
  const keys = Object.keys(patch).filter((key) => patch[key] !== undefined);
  if (keys.length === 0) return;
  const assignments = keys.map((key) => `${key} = ?`).join(', ');
  const values = keys.map((key) => {
    const value = patch[key];
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value as never;
  });
  run(db, `UPDATE ${table} SET ${assignments} WHERE ${idColumn} = ?`, [...values, id]);
}
