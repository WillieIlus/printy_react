#!/usr/bin/env node
/**
 * Consistent SQLite snapshot plus the private media directory.
 *
 * Uses VACUUM INTO so no sqlite3 CLI is required and the snapshot is safe while the API is
 * running. Refuses to overwrite an existing backup directory.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dataDir = process.env.PRINTY_DATA_DIR ?? path.join(process.cwd(), '.data');
const dbPath = process.env.PRINTY_DB_PATH ?? path.join(dataDir, 'printy.db');
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, 'Z');
const target = process.argv[2] ?? path.join(dataDir, 'backups', stamp);

if (!existsSync(dbPath)) {
  console.error(`No database at ${dbPath}`);
  process.exit(1);
}
if (existsSync(target)) {
  console.error(`Refusing to overwrite ${target}`);
  process.exit(1);
}
mkdirSync(target, { recursive: true });

const destination = path.join(target, 'printy.db');
const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
db.close();

const mediaDir = path.join(dataDir, 'media');
const mediaFiles = existsSync(mediaDir) ? readdirSync(mediaDir) : [];
if (mediaFiles.length > 0) cpSync(mediaDir, path.join(target, 'media'), { recursive: true });

const hash = createHash('sha256').update(readFileSync(destination)).digest('hex');
writeFileSync(path.join(target, 'SHA256SUMS'), `${hash}  printy.db\n`);
console.log(`Backup written to ${target} (${mediaFiles.length} media file(s), sha256 ${hash.slice(0, 12)}…)`);
