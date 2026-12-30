import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'royal-beauty-production-test-'));
const dataDir = path.join(scratch, 'data');
const backupDir = path.join(scratch, 'backups');
const restoredDir = path.join(scratch, 'restored');
const demoDir = path.join(scratch, 'demo');
for (const directory of [dataDir, backupDir, restoredDir, demoDir]) {
  fs.mkdirSync(directory, { mode: 0o700 });
}

const testPassword = 'Test-Only-Strong-Initial-2026!';
const createdChildren = new Set();

function productionEnv(directory, port = 4000) {
  return {
    ...process.env,
    NODE_ENV: 'production',
    RB_DATA_DIR: directory,
    RB_BACKUP_DIR: backupDir,
    RB_TIME_ZONE: 'Etc/UTC',
    RB_HOST: '127.0.0.1',
    PORT: String(port),
    RB_BOOTSTRAP_ADMIN_USERNAME: 'owner',
    RB_BOOTSTRAP_ADMIN_NAME: 'Production Test Owner'
  };
}

function runNode(args, env, options = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: root, env, encoding: 'utf8', timeout: 60000, ...options
  });
  if (result.error) throw result.error;
  return result;
}

function nextPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function startServer(directory, port) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: productionEnv(directory, port),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { child.output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { child.output += chunk; });
  createdChildren.add(child);
  return child;
}

async function waitForHealth(child, port) {
  const url = `http://127.0.0.1:${port}/healthz`;
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw new Error(`Production server exited early: ${child.output}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (response.ok) return response;
    } catch { /* Retry until the server is ready or the bounded wait expires. */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Production server failed to become healthy: ${child.output}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Production server did not shut down gracefully.')), 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

function countUsers(directory) {
  const db = new DatabaseSync(path.join(directory, 'royal-beauty.db'), { readOnly: true });
  try {
    return Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count);
  } finally {
    db.close();
  }
}

let app;
let restoredApp;
try {
  const missingPath = runNode(['--input-type=module', '-e', "import('./server/config.js')"], {
    ...process.env, NODE_ENV: 'production', RB_DATA_DIR: '', RB_BACKUP_DIR: backupDir, RB_TIME_ZONE: 'Etc/UTC'
  });
  assert.notEqual(missingPath.status, 0);
  assert.match(missingPath.stderr, /RB_DATA_DIR is required/);

  const publicBind = runNode(['--input-type=module', '-e', "import('./server/config.js')"], {
    ...productionEnv(dataDir), RB_HOST: '0.0.0.0'
  });
  assert.notEqual(publicBind.status, 0);
  assert.match(publicBind.stderr, /RB_HOST must be loopback/);

  const missingTimeZone = runNode(['--input-type=module', '-e', "import('./server/config.js')"], {
    ...productionEnv(dataDir), RB_TIME_ZONE: ''
  });
  assert.notEqual(missingTimeZone.status, 0);
  assert.match(missingTimeZone.stderr, /RB_TIME_ZONE is required in production/);
  const invalidTimeZone = runNode(['--input-type=module', '-e', "import('./server/config.js')"], {
    ...productionEnv(dataDir), RB_TIME_ZONE: 'Not/A_Real_Zone'
  });
  assert.notEqual(invalidTimeZone.status, 0);
  assert.match(invalidTimeZone.stderr, /valid IANA time zone/);
  const zonedClock = runNode(['--input-type=module', '-e',
    "import('./server/config.js').then(() => import('./server/util.js')).then(({fmtDT}) => console.log(fmtDT(new Date('2026-01-01T12:00:00Z'))))"],
  { ...productionEnv(dataDir), RB_TIME_ZONE: 'Etc/GMT+5' });
  assert.equal(zonedClock.status, 0, zonedClock.stderr);
  assert.match(zonedClock.stdout, /2026-01-01T07:00:00/);

  const emptyStart = runNode(['server/index.js'], productionEnv(dataDir));
  assert.notEqual(emptyStart.status, 0);
  assert.match(emptyStart.stderr, /Production database schema is missing/);
  const emptyDb = new DatabaseSync(path.join(dataDir, 'royal-beauty.db'), { readOnly: true });
  assert.equal(emptyDb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get(), undefined);
  emptyDb.close();
  console.log('PASS production config fails closed; empty production database is never seeded.');

  const weakBoot = runNode(['scripts/bootstrap-admin.mjs'], productionEnv(dataDir), { input: 'aaaaaaaaaaaaaaaa\n' });
  assert.notEqual(weakBoot.status, 0);
  assert.match(weakBoot.stderr, /three character types/);
  const boot = runNode(['scripts/bootstrap-admin.mjs'], productionEnv(dataDir), { input: `${testPassword}\n` });
  assert.equal(boot.status, 0, boot.stderr);
  assert.doesNotMatch(boot.stdout + boot.stderr, new RegExp(testPassword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(countUsers(dataDir), 1);

  const repeatBoot = runNode(['scripts/bootstrap-admin.mjs'], productionEnv(dataDir), { input: `${testPassword}\n` });
  assert.notEqual(repeatBoot.status, 0);
  assert.match(repeatBoot.stderr, /non-empty database/);
  assert.equal(countUsers(dataDir), 1);

  const forceSeed = runNode(['server/seed.js', '--force'], productionEnv(dataDir));
  assert.notEqual(forceSeed.status, 0);
  assert.match(forceSeed.stderr, /Refusing to run demo seeding in production/);
  assert.equal(countUsers(dataDir), 1);
  console.log('PASS one-time bootstrap creates one owner; repeat and production force-seed are refused.');

  const port = await nextPort();
  app = startServer(dataDir, port);
  const health = await waitForHealth(app, port);
  const healthBody = await health.json();
  assert.deepEqual(healthBody, { ok: true });
  let response = await fetch(`http://127.0.0.1:${port}/%2e%2e%2fserver/index.js`);
  assert.equal(response.status, 403);
  response = await fetch(`http://127.0.0.1:${port}/api/users`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://untrusted.example', 'Access-Control-Request-Method': 'GET' }
  });
  assert.equal(response.headers.get('access-control-allow-origin'), null);

  response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'royal123' })
  });
  assert.equal(response.status, 401);

  response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: testPassword })
  });
  assert.equal(response.status, 200);
  const login = await response.json();
  assert.equal(login.user.role, 'owner');
  assert.equal(login.token, undefined, 'login response must not expose the session token in JSON');
  const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [response.headers.get('set-cookie') || ''];
  const sessionCookieHeader = setCookies.find((c) => c.startsWith('rb_session=')) || '';
  assert.match(sessionCookieHeader, /HttpOnly/i);
  assert.match(sessionCookieHeader, /SameSite=Strict/i);
  assert.match(sessionCookieHeader, /Secure/i, 'production session cookie must be Secure');
  const sessionCookie = sessionCookieHeader.split(';')[0];

  response = await fetch(`http://127.0.0.1:${port}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
    body: JSON.stringify({ username: 'weakstaff', full_name: 'Weak Password Test', role: 'receptionist', password: 'weakpass', is_active: true })
  });
  assert.equal(response.status, 400);
  response = await fetch(`http://127.0.0.1:${port}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
    body: JSON.stringify({ username: 'weakstaff', full_name: 'Weak Password Test', role: 'receptionist', password: 'aaaaaaaaaaaaaaaa', is_active: true })
  });
  assert.equal(response.status, 400);
  response = await fetch(`http://127.0.0.1:${port}/api/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
    body: JSON.stringify({ username: 'strongstaff', full_name: 'Strong Password Test', role: 'receptionist', password: 'Test-Only-Strong-Staff-2026!', is_active: true })
  });
  assert.equal(response.status, 200);
  console.log('PASS loopback production service exposes data-free health and enforces strong account passwords.');

  const backup = runNode(['scripts/backup-db.mjs'], productionEnv(dataDir));
  assert.equal(backup.status, 0, backup.stderr);
  const backupFile = fs.readdirSync(backupDir).find((name) => /^royal-beauty-.*\.db$/.test(name));
  assert.ok(backupFile, 'verified backup file was not created');
  const backupPath = path.join(backupDir, backupFile);
  const restore = runNode(['scripts/restore-db.mjs', backupPath], productionEnv(restoredDir));
  assert.equal(restore.status, 0, restore.stderr);
  assert.equal(countUsers(restoredDir), 2);
  const beforeSecondRestore = fs.readFileSync(path.join(restoredDir, 'royal-beauty.db'));
  const secondRestore = runNode(['scripts/restore-db.mjs', backupPath], productionEnv(restoredDir));
  assert.notEqual(secondRestore.status, 0);
  assert.match(secondRestore.stderr, /Restore target already exists/);
  assert.deepEqual(fs.readFileSync(path.join(restoredDir, 'royal-beauty.db')), beforeSecondRestore);
  console.log('PASS online SQLite backup verifies; restore is verified and never overwrites an existing target.');

  // Simulate a production database created by the previous release (before migration 009):
  // the explicit production migration script must apply pending migrations without touching data.
  const legacyDb = new DatabaseSync(path.join(restoredDir, 'royal-beauty.db'));
  legacyDb.exec('ALTER TABLE sessions DROP COLUMN ip');
  legacyDb.exec('ALTER TABLE sessions DROP COLUMN user_agent');
  legacyDb.exec('ALTER TABLE sessions DROP COLUMN last_seen_at');
  legacyDb.exec("DELETE FROM schema_migrations WHERE id = '009_session_metadata'");
  legacyDb.close();
  const migrate = runNode(['scripts/migrate-db.mjs'], productionEnv(restoredDir));
  assert.equal(migrate.status, 0, migrate.stderr);
  assert.match(migrate.stdout, /Applied 1 migration\(s\): 009_session_metadata/);
  const migratedDb = new DatabaseSync(path.join(restoredDir, 'royal-beauty.db'), { readOnly: true });
  const sessionColumns = new Set(migratedDb.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name));
  const migratedUsers = Number(migratedDb.prepare('SELECT COUNT(*) AS count FROM users').get().count);
  migratedDb.close();
  assert.ok(['ip', 'user_agent', 'last_seen_at'].every((name) => sessionColumns.has(name)), 'migration 009 must add session metadata columns');
  assert.equal(migratedUsers, 2, 'migration must preserve existing rows');
  const migrateAgain = runNode(['scripts/migrate-db.mjs'], productionEnv(restoredDir));
  assert.equal(migrateAgain.status, 0, migrateAgain.stderr);
  assert.match(migrateAgain.stdout, /No pending migrations/);
  console.log('PASS production migrate script applies pending migrations once and preserves data.');

  const restoredPort = await nextPort();
  restoredApp = startServer(restoredDir, restoredPort);
  await waitForHealth(restoredApp, restoredPort);
  response = await fetch(`http://127.0.0.1:${restoredPort}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: testPassword })
  });
  assert.equal(response.status, 200);
  console.log('PASS restored production database starts and authenticates.');

  const devSeed = runNode(['server/seed.js'], {
    ...process.env, NODE_ENV: 'development', RB_DATA_DIR: demoDir
  });
  assert.equal(devSeed.status, 0, devSeed.stderr);
  const demoPort = await nextPort();
  const demoStart = runNode(['server/index.js'], productionEnv(demoDir, demoPort));
  assert.notEqual(demoStart.status, 0);
  assert.match(demoStart.stderr, /demo-seeded database/);
  console.log('PASS production startup refuses a demo-seeded database.');
} finally {
  await stopServer(restoredApp);
  await stopServer(app);
  for (const child of createdChildren) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  fs.rmSync(scratch, { recursive: true, force: true });
}
