import { rmSync } from 'node:fs';
import { loadConfig } from '../env.js';
import { migrate, openDb } from './index.js';

/** Drops the local database and rebuilds the schema. Refuses to run in production. */
const config = loadConfig();
if (config.isProduction) {
  // eslint-disable-next-line no-console
  console.error('Refusing to reset a production database');
  process.exit(1);
}
const force = process.argv.includes('--yes');
if (!force) {
  // eslint-disable-next-line no-console
  console.error(`This deletes ${config.dbPath}. Re-run with --yes to confirm.`);
  process.exit(1);
}
for (const suffix of ['', '-wal', '-shm']) {
  rmSync(`${config.dbPath}${suffix}`, { force: true });
}
const db = openDb({ dbPath: config.dbPath, migrate: false });
migrate(db);
db.close();
// eslint-disable-next-line no-console
console.log(`Reset ${config.dbPath} and applied migrations.`);
