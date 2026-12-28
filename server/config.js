import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeEnv = process.env.NODE_ENV || 'development';
if (!['development', 'test', 'production'].includes(nodeEnv)) {
  throw new Error('NODE_ENV must be development, test, or production.');
}
export const IS_PRODUCTION = nodeEnv === 'production';

function configuredDirectory(name, fallback, required = false) {
  const value = process.env[name];
  if (!value) {
    if (required) throw new Error(`${name} is required in production.`);
    return path.resolve(fallback);
  }
  if (IS_PRODUCTION && !path.isAbsolute(value)) {
    throw new Error(`${name} must be an absolute path in production.`);
  }
  return path.resolve(value);
}

export function assertPrivateDirectory(directory, name) {
  let stats;
  try {
    stats = fs.lstatSync(directory);
  } catch {
    throw new Error(`${name} does not exist: ${directory}`);
  }
  if (stats.isSymbolicLink()) throw new Error(`${name} must not be a symbolic link: ${directory}`);
  if (!stats.isDirectory()) throw new Error(`${name} is not a directory: ${directory}`);
  if (process.platform !== 'win32' && (stats.mode & 0o077) !== 0) {
    throw new Error(`${name} must have owner-only permissions (0700): ${directory}`);
  }
}

const rawPort = Number(process.env.PORT || 4000);
if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

const timeZone = process.env.RB_TIME_ZONE || (IS_PRODUCTION ? '' : process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone);
if (IS_PRODUCTION && !timeZone) {
  throw new Error('RB_TIME_ZONE is required in production; set the center IANA time zone explicitly.');
}
if (timeZone) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format();
  } catch {
    throw new Error('RB_TIME_ZONE must be a valid IANA time zone.');
  }
}
if (IS_PRODUCTION) process.env.TZ = timeZone;

export const CONFIG = Object.freeze({
  production: IS_PRODUCTION,
  host: process.env.RB_HOST || '127.0.0.1',
  port: rawPort,
  timeZone: timeZone || null,
  dataDir: configuredDirectory('RB_DATA_DIR', path.join(projectRoot, 'data'), IS_PRODUCTION),
  backupDir: configuredDirectory('RB_BACKUP_DIR', path.join(projectRoot, 'backups')),
});

if (IS_PRODUCTION) {
  if (!['127.0.0.1', '::1'].includes(CONFIG.host)) {
    throw new Error('Production RB_HOST must be loopback; expose the service through the reverse proxy.');
  }
  assertPrivateDirectory(CONFIG.dataDir, 'RB_DATA_DIR');
}
