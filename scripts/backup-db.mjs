import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { randomUUID } from 'node:crypto';

process.umask(0o077);

const { assertPrivateDirectory, CONFIG } = await import('../server/config.js');
const { DB_FILE, db } = await import('../server/db.js');
const { DatabaseSync } = await import('node:sqlite');

const backupDir = CONFIG.backupDir;
if (CONFIG.production) {
  if (!process.env.RB_BACKUP_DIR) throw new Error('RB_BACKUP_DIR is required for production backups.');
  assertPrivateDirectory(backupDir, 'RB_BACKUP_DIR');
} else {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
}

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const outputPath = path.join(backupDir, `royal-beauty-${timestamp}.db`);
if (fs.existsSync(outputPath)) throw new Error('Backup output already exists; refusing to overwrite it.');

const stageDir = fs.mkdtempSync(path.join(backupDir, '.royal-beauty-backup-'));
const stagePath = path.join(stageDir, `${randomUUID()}.db`);

function verifyBackup(filePath) {
  const backup = new DatabaseSync(filePath, { readOnly: true });
  try {
    const integrity = backup.prepare('PRAGMA integrity_check').get();
    const integrityResult = integrity?.integrity_check ?? Object.values(integrity || {})[0];
    if (integrityResult !== 'ok') throw new Error('SQLite integrity check failed for the backup.');
    if (backup.prepare('PRAGMA foreign_key_check').all().length) {
      throw new Error('SQLite foreign-key check failed for the backup.');
    }
    if (!backup.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get()) {
      throw new Error('Backup does not contain the application schema.');
    }
  } finally {
    backup.close();
  }
}

try {
  const escapedPath = stagePath.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${escapedPath}'`);
  verifyBackup(stagePath);
  fs.renameSync(stagePath, outputPath);
  if (process.platform !== 'win32') fs.chmodSync(outputPath, 0o600);
  console.log(`Verified SQLite backup created: ${path.basename(outputPath)}`);
} finally {
  db.close();
  fs.rmSync(stageDir, { recursive: true, force: true });
}
