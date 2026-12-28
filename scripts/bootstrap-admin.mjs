import process from 'node:process';

process.umask(0o077);

const { CONFIG } = await import('../server/config.js');
if (!CONFIG.production) throw new Error('Set NODE_ENV=production before bootstrapping the initial administrator.');

const username = String(process.env.RB_BOOTSTRAP_ADMIN_USERNAME || '').trim().toLowerCase();
const fullName = String(process.env.RB_BOOTSTRAP_ADMIN_NAME || '').trim();
if (process.stdin.isTTY) throw new Error('Pipe the bootstrap password from a no-echo prompt; do not type it into a normal echoed terminal input.');
let password = '';
for await (const chunk of process.stdin) {
  password += chunk;
  if (password.length > 4096) throw new Error('Bootstrap password input is too large.');
}
password = password.replace(/[\r\n]+$/, '');

if (!/^[a-z0-9._]{3,30}$/.test(username)) throw new Error('RB_BOOTSTRAP_ADMIN_USERNAME must be 3–30 lowercase letters, digits, dots, or underscores.');
if (fullName.length < 2) throw new Error('RB_BOOTSTRAP_ADMIN_NAME must contain at least two characters.');
const characterClasses = [
  /[a-z]/.test(password),
  /[A-Z]/.test(password),
  /\d/.test(password),
  /[^A-Za-z0-9]/.test(password)
].filter(Boolean).length;
if (password.length < 16 || characterClasses < 3 || password === 'royal123' || password.toLowerCase().includes(username)) {
  throw new Error('Bootstrap password must be 16+ characters, use at least three character types, and not contain the username or demo password.');
}

const { all, db, initSchema, run, tx, TABLES } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
const { nowLocal } = await import('../server/util.js');

// Migration ledger rows are schema metadata, not business data: a freshly migrated empty database has them.
const SCHEMA_METADATA_TABLES = new Set(['schema_migrations']);

function assertNoExistingData() {
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  for (const { name } of tables) {
    if (SCHEMA_METADATA_TABLES.has(name)) continue;
    const quotedName = `"${name.replaceAll('"', '""')}"`;
    const count = db.prepare(`SELECT COUNT(*) AS count FROM ${quotedName}`).get().count;
    if (Number(count) > 0) throw new Error('Refusing to bootstrap an administrator into a non-empty database.');
  }
}

initSchema();
tx(() => {
  assertNoExistingData();
  for (const table of TABLES) {
    if (SCHEMA_METADATA_TABLES.has(table)) continue;
    if (Number(db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count) !== 0) {
      throw new Error('Refusing to bootstrap an administrator into a non-empty database.');
    }
  }
  run(
    'INSERT INTO users(username, full_name, role, password_hash, employee_id, is_active, created_at) VALUES(?,?,?, ?,NULL,1,?)',
    username, fullName, 'owner', hashPassword(password), nowLocal()
  );
});
db.close();
console.log(`Initial administrator created: ${username}. Remove the bootstrap environment values now.`);
