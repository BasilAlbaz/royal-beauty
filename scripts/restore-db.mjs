import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';

process.umask(0o077);

const { assertPrivateDirectory, CONFIG } = await import('../server/config.js');
const { DatabaseSync } = await import('node:sqlite');

const DB_FILE = path.join(CONFIG.dataDir, 'royal-beauty.db');
const sourcePath = process.argv[2] ? path.resolve(process.argv[2]) : '';
if (!sourcePath) throw new Error('Usage: node scripts/restore-db.mjs <verified-backup.db>');
if (CONFIG.production && !process.env.RB_DATA_DIR) throw new Error('RB_DATA_DIR is required for production restores.');
assertPrivateDirectory(CONFIG.dataDir, 'RB_DATA_DIR');

const sourceStats = fs.lstatSync(sourcePath);
if (!sourceStats.isFile() || sourceStats.isSymbolicLink()) throw new Error('Backup path must be a regular, non-symlink file.');
if (path.resolve(sourcePath) === path.resolve(DB_FILE)) throw new Error('Backup source and database target must be different files.');

function verifyDatabase(filePath) {
  const backup = new DatabaseSync(filePath, { readOnly: true });
  try {
    const integrity = backup.prepare('PRAGMA integrity_check').get();
    const integrityResult = integrity?.integrity_check ?? Object.values(integrity || {})[0];
    if (integrityResult !== 'ok') throw new Error('SQLite integrity check failed.');
    if (backup.prepare('PRAGMA foreign_key_check').all().length) throw new Error('SQLite foreign-key check failed.');
    if (!backup.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get()) {
      throw new Error('Backup does not contain the application schema.');
    }
    if (!Number(backup.prepare('SELECT COUNT(*) AS count FROM users').get().count)) {
      throw new Error('Backup contains no administrator account.');
    }
    if (backup.prepare("SELECT id FROM audit_logs WHERE action='system.seeded' LIMIT 1").get()) {
      throw new Error('Refusing to restore a demo-seeded database into production.');
    }
  } finally {
    backup.close();
  }
}

for (const target of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`]) {
  if (fs.existsSync(target)) throw new Error(`Restore target already exists: ${target}. Preserve it elsewhere before restoring.`);
}

verifyDatabase(sourcePath);
const stagePath = path.join(CONFIG.dataDir, `.royal-beauty-restore-${randomUUID()}.tmp`);
try {
  fs.copyFileSync(sourcePath, stagePath, fs.constants.COPYFILE_EXCL);
  if (process.platform !== 'win32') fs.chmodSync(stagePath, 0o600);
  verifyDatabase(stagePath);
  fs.renameSync(stagePath, DB_FILE);
  console.log('Verified backup restored. Start the service and verify /healthz and administrator login.');
} finally {
  if (fs.existsSync(stagePath)) fs.unlinkSync(stagePath);
}
