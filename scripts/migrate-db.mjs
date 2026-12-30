import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

process.umask(0o077);

const { CONFIG } = await import('../server/config.js');
if (!CONFIG.production) throw new Error('Set NODE_ENV=production before running production database migrations.');
if (!fs.existsSync(path.join(CONFIG.dataDir, 'royal-beauty.db'))) {
  throw new Error('Production database file not found. Run scripts/bootstrap-admin.mjs on a fresh database first.');
}

const { all, db, runMigrations } = await import('../server/db.js');

function tableNames() {
  return new Set(all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name));
}

const tables = tableNames();
if (!tables.has('users')) {
  throw new Error('Production database schema is missing. Run scripts/bootstrap-admin.mjs on a fresh database first.');
}

const before = new Set(tables.has('schema_migrations') ? all('SELECT id FROM schema_migrations').map((row) => row.id) : []);
try {
  // Applies only pending migrations, each inside its own transaction; existing data is preserved.
  runMigrations();
  const applied = all('SELECT id FROM schema_migrations ORDER BY id').map((row) => row.id).filter((id) => !before.has(id));
  if (applied.length) console.log(`Applied ${applied.length} migration(s): ${applied.join(', ')}`);
  else console.log('No pending migrations.');
} finally {
  db.close();
}
