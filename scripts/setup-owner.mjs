// ROYAL BEAUTY — create the first owner account in a clean local database.
// Usage (PowerShell):
//   $env:RB_ADMIN_USERNAME='owner'; $env:RB_ADMIN_NAME='مالكة المركز'; $env:RB_ADMIN_PASSWORD='<strong password>'; npm run setup
// or pipe the password through standard input instead of RB_ADMIN_PASSWORD.
import process from 'node:process';

process.umask(0o077);

const { CONFIG } = await import('../server/config.js');
if (CONFIG.production) {
  console.error('NODE_ENV=production is set. Use scripts/bootstrap-admin.mjs for production (see docs/deployment).');
  process.exit(1);
}

const username = String(process.env.RB_ADMIN_USERNAME || '').trim().toLowerCase();
const fullName = String(process.env.RB_ADMIN_NAME || '').trim();
if (!/^[a-z0-9._]{3,30}$/.test(username)) {
  throw new Error('RB_ADMIN_USERNAME must be 3–30 lowercase letters, digits, dots, or underscores.');
}
if (fullName.length < 2) throw new Error('RB_ADMIN_NAME must contain at least two characters.');

let password = String(process.env.RB_ADMIN_PASSWORD || '');
if (!password) {
  if (process.stdin.isTTY) throw new Error('Set RB_ADMIN_PASSWORD or pipe the password through standard input.');
  for await (const chunk of process.stdin) {
    password += chunk;
    if (password.length > 4096) throw new Error('Password input is too large.');
  }
}
password = password.replace(/[\r\n]+$/, '');

const characterClasses = [
  /[a-z]/.test(password),
  /[A-Z]/.test(password),
  /\d/.test(password),
  /[^A-Za-z0-9]/.test(password)
].filter(Boolean).length;
if (password.length < 16 || characterClasses < 3 || password === 'royal123' || password.toLowerCase().includes(username)) {
  throw new Error('Owner password must be 16+ characters, use at least three character types, and not contain the username or the demo password.');
}

const { all, db, initSchema, run, tx, TABLES } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
const { nowLocal } = await import('../server/util.js');

// Migration ledger rows are schema metadata, not business data: a freshly migrated empty database has them.
const SCHEMA_METADATA_TABLES = new Set(['schema_migrations']);

initSchema();
tx(() => {
  for (const table of all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")) {
    if (SCHEMA_METADATA_TABLES.has(table.name) || !TABLES.includes(table.name)) continue;
    const quoted = `"${table.name.replaceAll('"', '""')}"`;
    const count = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${quoted}`).get().count);
    if (count !== 0) throw new Error('Refusing to create the owner in a non-empty database. This command is for a clean database only.');
  }
  run(
    'INSERT INTO users(username, full_name, role, password_hash, employee_id, is_active, created_at) VALUES(?,?,?, ?,NULL,1,?)',
    username, fullName, 'owner', hashPassword(password), nowLocal()
  );
});
db.close();
console.log(`Owner account created: ${username}. Data directory: ${CONFIG.dataDir}`);
console.log('Remove RB_ADMIN_PASSWORD from the environment now, and change the password from Settings → users after first login.');
