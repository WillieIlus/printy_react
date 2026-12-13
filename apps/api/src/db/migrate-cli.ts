import { openDb } from './index.js';
import { loadConfig } from '../env.js';

const config = loadConfig();
const db = openDb({ dbPath: config.dbPath });
const rows = db.prepare('SELECT name, applied_at FROM schema_migrations ORDER BY name').all();
console.log(`Database ready at ${config.dbPath} (${rows.length} migration(s) applied)`);
for (const row of rows) console.log(`  ${String((row as { name: string }).name)}`);
db.close();
