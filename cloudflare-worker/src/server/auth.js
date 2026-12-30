import crypto from 'node:crypto';
import { all, get, run, tx } from './db-core.js';
import { nowLocal, fmtDT } from './util.js';

export const SESSION_TTL_HOURS = 12;
export const MAX_SESSIONS_PER_USER = 5;
const SESSION_TOUCH_MS = 60 * 1000;

function describeUserAgent(userAgentRaw) {
  const ua = String(userAgentRaw || '');
  if (!ua) return 'جهاز غير معروف';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari' : '';
  const os = /Android/.test(ua) ? 'Android'
    : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
    : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X/.test(ua) ? 'macOS'
    : /Linux/.test(ua) ? 'Linux' : '';
  const parts = [browser, os].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return ua.length > 48 ? `${ua.slice(0, 48)}…` : ua;
}

export const ROLE_LABELS = {
  owner: 'المالكة',
  manager: 'المديرة العامة',
  receptionist: 'الاستقبال',
  accountant: 'المحاسبة',
  specialist: 'أخصائية',
  inventory: 'أمينة المخزن'
};

export const ALL_PERMISSIONS = [
  'dashboard.view',
  'appointments.view', 'appointments.manage', 'appointments.override',
  'online.view', 'online.manage', 'online.settings',
  'customers.view', 'customers.manage', 'customers.finance', 'customers.medical',
  'pos.use', 'pos.discount', 'pos.discount.approve', 'pos.refund', 'pos.refund.approve', 'pos.credit', 'pos.reprint',
  'services.view', 'services.manage',
  'employees.view', 'employees.manage',
  'hr.view', 'hr.manage', 'hr.self',
  'payroll.view', 'payroll.manage', 'payroll.approve',
  'inventory.view', 'inventory.manage', 'resources.view', 'resources.manage',
  'suppliers.view', 'suppliers.manage', 'procurement.view', 'procurement.manage', 'procurement.pay',
  'finance.view', 'finance.profit', 'finance.manage', 'finance.register', 'finance.expense.approve', 'finance.period.manage',
  'packages.view', 'packages.manage',
  'loyalty.adjust',
  'reports.view', 'reports.export',
  'marketing.view',
  'settings.view', 'settings.manage', 'users.manage', 'audit.view'
];

export const ROLE_PERMISSIONS = {
  owner: ALL_PERMISSIONS,
  manager: [
    'dashboard.view', 'appointments.view', 'appointments.manage', 'appointments.override',
    'online.view', 'online.manage', 'online.settings',
    'customers.view', 'customers.manage', 'customers.finance', 'customers.medical',
    'pos.use', 'pos.discount', 'pos.discount.approve', 'pos.refund', 'pos.refund.approve', 'pos.credit', 'pos.reprint',
    'services.view', 'services.manage', 'employees.view', 'employees.manage',
    'hr.view', 'hr.manage', 'payroll.view', 'payroll.manage', 'payroll.approve',
    'inventory.view', 'inventory.manage', 'resources.view', 'resources.manage',
    'suppliers.view', 'suppliers.manage', 'procurement.view', 'procurement.manage', 'procurement.pay',
    'finance.view', 'finance.profit', 'finance.manage', 'finance.register', 'finance.expense.approve',
    'packages.view', 'packages.manage', 'loyalty.adjust', 'reports.view', 'reports.export', 'marketing.view',
    'settings.view', 'settings.manage', 'audit.view'
  ],
  receptionist: [
    'dashboard.view', 'appointments.view', 'appointments.manage',
    'online.view', 'online.manage',
    'customers.view', 'customers.manage', 'customers.finance', 'customers.medical',
    'pos.use', 'pos.discount', 'pos.reprint', 'finance.register',
    'services.view', 'employees.view', 'inventory.view', 'packages.view', 'resources.view'
  ],
  accountant: [
    'dashboard.view', 'customers.view', 'customers.finance',
    'pos.use', 'pos.refund', 'pos.refund.approve', 'pos.reprint', 'pos.credit',
    'services.view', 'employees.view', 'inventory.view', 'packages.view',
    'suppliers.view', 'procurement.view', 'procurement.manage', 'procurement.pay',
    'hr.view', 'payroll.view', 'payroll.manage',
    'finance.view', 'finance.profit', 'finance.manage', 'finance.register',
    'reports.view', 'reports.export', 'marketing.view', 'audit.view'
  ],
  specialist: ['dashboard.view', 'appointments.view', 'customers.view', 'customers.medical', 'services.view', 'hr.self', 'resources.view'],
  inventory: ['dashboard.view', 'inventory.view', 'inventory.manage', 'suppliers.view', 'suppliers.manage', 'procurement.view', 'procurement.manage', 'services.view']
};

export function permsFor(role) { return ROLE_PERMISSIONS[role] || []; }
export function hasPerm(user, perm) {
  if (!user) return false;
  return permsFor(user.role).includes(perm);
}

const IS_WORKERS = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  if (IS_WORKERS) {
    const hash = crypto.pbkdf2Sync(String(password), salt, 10_000, 32, 'sha256').toString('hex');
    return `pbkdf2:10000:${salt}:${hash}`;
  }
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
export function verifyPassword(password, stored) {
  try {
    const parts = String(stored).split(':');
    if (parts[0] === 'scrypt') {
      const [, salt, hash] = parts;
      const calc = crypto.scryptSync(String(password), salt, 64);
      const expected = Buffer.from(hash, 'hex');
      return expected.length === calc.length && crypto.timingSafeEqual(expected, calc);
    }
    if (parts[0] === 'pbkdf2') {
      const [, iterStr, salt, hash] = parts;
      const iters = Math.min(100_000, Math.max(1000, Number(iterStr) || 10_000));
      const calc = crypto.pbkdf2Sync(String(password), salt, iters, 32, 'sha256');
      const expected = Buffer.from(hash, 'hex');
      return expected.length === calc.length && crypto.timingSafeEqual(expected, calc);
    }
    return false;
  } catch { return false; }
}

export function createSession(userId, ttlHours = SESSION_TTL_HOURS, meta = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const created = new Date();
  const expires = new Date(created.getTime() + ttlHours * 3600 * 1000);
  const createdStr = fmtDT(created);
  const expiresStr = fmtDT(expires);
  const ip = String(meta.ip || '').slice(0, 64);
  const userAgent = String(meta.userAgent || '').slice(0, 300);
  tx(() => {
    // Purge expired sessions and enforce the per-user concurrent session cap (oldest evicted first).
    run('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?', userId, createdStr);
    const existing = all('SELECT token FROM sessions WHERE user_id = ? ORDER BY created_at DESC, rowid DESC', userId);
    for (const row of existing.slice(MAX_SESSIONS_PER_USER - 1)) run('DELETE FROM sessions WHERE token = ?', row.token);
    run('INSERT INTO sessions(token, user_id, created_at, expires_at, ip, user_agent, last_seen_at) VALUES(?,?,?,?,?,?,?)',
      token, userId, createdStr, expiresStr, ip, userAgent, createdStr);
  });
  return token;
}

export function destroySession(token) {
  if (token) run('DELETE FROM sessions WHERE token = ?', token);
}

export function destroyUserSessions(userId) {
  if (Number.isInteger(userId)) run('DELETE FROM sessions WHERE user_id = ?', userId);
}

export function listUserSessions(userId) {
  if (!Number.isInteger(userId)) return [];
  const now = nowLocal();
  return all(
    "SELECT token, created_at, expires_at, ip, user_agent, last_seen_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, rowid DESC",
    userId, now
  ).map((s) => ({
    id: s.token.slice(0, 12),
    created_at: s.created_at,
    expires_at: s.expires_at,
    last_seen_at: s.last_seen_at || s.created_at,
    ip: s.ip || '',
    user_agent: s.user_agent || '',
    device: describeUserAgent(s.user_agent)
  }));
}

export function destroyUserSession(userId, sessionPrefix) {
  if (!Number.isInteger(userId) || !sessionPrefix) return 0;
  const row = get('SELECT token FROM sessions WHERE user_id = ? AND substr(token,1,12) = ? LIMIT 1', userId, sessionPrefix);
  if (!row) return 0;
  run('DELETE FROM sessions WHERE token = ?', row.token);
  return 1;
}

export function getUserByToken(token) {
  if (!token) return null;
  const row = get('SELECT u.*, s.expires_at, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?', token);
  if (!row) return null;
  const now = nowLocal();
  if (row.expires_at < now) {
    run('DELETE FROM sessions WHERE token = ?', token);
    return null;
  }
  if (!row.is_active) return null;
  // Track activity at most once per minute to avoid a write on every authenticated request.
  const touchBefore = fmtDT(new Date(Date.now() - SESSION_TOUCH_MS));
  if (!row.last_seen_at || String(row.last_seen_at) <= touchBefore) {
    run('UPDATE sessions SET last_seen_at = ? WHERE token = ?', now, token);
  }
  return row;
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id, username: row.username, full_name: row.full_name, role: row.role,
    role_label: ROLE_LABELS[row.role] || row.role,
    employee_id: row.employee_id || null, is_active: !!row.is_active,
    permissions: permsFor(row.role)
  };
}

export function listRoles() {
  return Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label, permissions: permsFor(value) }));
}

// Persistent login throttle: survives process restarts and is shared across workers.
// 8 failed attempts within 10 minutes locks the username for 10 minutes.
export function checkLoginThrottle(username) {
  const key = `user:${String(username).toLowerCase()}`;
  const rec = get('SELECT failed_count, locked_until FROM login_attempts WHERE key=?', key);
  if (!rec || !rec.locked_until) return null;
  const lockedAt = Date.parse(String(rec.locked_until).replace(' ', 'T'));
  const left = lockedAt - Date.now();
  if (left <= 0) {
    run('DELETE FROM login_attempts WHERE key=?', key);
    return null;
  }
  return Math.max(1, Math.ceil(left / 60000));
}
export function registerLoginFailure(username) {
  const key = `user:${String(username).toLowerCase()}`;
  const now = Date.now();
  const rec = get('SELECT failed_count, locked_until FROM login_attempts WHERE key=?', key);
  let count = rec ? Number(rec.failed_count || 0) : 0;
  let lockedUntil = rec?.locked_until ? Date.parse(String(rec.locked_until).replace(' ', 'T')) : 0;
  if (lockedUntil && lockedUntil <= now) { count = 0; lockedUntil = 0; }
  count += 1;
  if (count >= 8) {
    lockedUntil = now + 10 * 60000;
    count = 0;
  }
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  run(`INSERT INTO login_attempts(key, failed_count, locked_until, updated_at) VALUES(?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET failed_count=excluded.failed_count, locked_until=excluded.locked_until, updated_at=excluded.updated_at`,
    key, count, lockedUntil ? fmt(new Date(lockedUntil)) : '', fmt(new Date(now)));
}
export function clearLoginFailures(username) {
  run('DELETE FROM login_attempts WHERE key=?', `user:${String(username).toLowerCase()}`);
}

export function activeEmployees() { return all('SELECT * FROM employees WHERE is_active = 1 ORDER BY id'); }
