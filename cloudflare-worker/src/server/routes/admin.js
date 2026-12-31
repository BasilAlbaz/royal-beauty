import { all, get, run, tx, audit, getSettings, writeSetting, DEFAULT_SETTINGS } from '../db-core.js';
import { ROLE_LABELS, hashPassword, publicUser, hasPerm, destroyUserSessions, listUserSessions, destroyUserSession } from '../auth.js';
import { HttpError, nowLocal, todayLocal, minutesOf, endMinutes } from '../util.js';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// The hosted Worker is the production edition: strong passwords are always enforced
// (the Workers bundler folds process.env.NODE_ENV to a non-production value).
const MIN_PASSWORD_LENGTH = 16;

function strongProductionPassword(password, username) {
  if (password.length < MIN_PASSWORD_LENGTH || password.toLowerCase().includes(username.toLowerCase())) return false;
  const categories = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ].filter(Boolean).length;
  return categories >= 3;
}

function validateUserBody(body, existing = null) {
  const b = body || {};
  const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
  const full_name = String(val('full_name', '')).trim();
  if (full_name.length < 2) throw new HttpError(400, 'اكتبي الاسم بالكامل');
  const role = String(val('role', 'receptionist'));
  if (!ROLE_LABELS[role]) throw new HttpError(400, 'الدور الوظيفي غير صحيح');
  const is_active = val('is_active', true) ? 1 : 0;
  let employee_id = val('employee_id', null);
  employee_id = employee_id ? Number(employee_id) : null;
  if (role === 'specialist') {
    if (!employee_id) throw new HttpError(400, 'حساب الأخصائية لازم يرتبط بملف موظفة');
  }
  if (employee_id) {
    if (!get('SELECT id FROM employees WHERE id = ?', employee_id)) throw new HttpError(400, 'ملف الموظفة غير موجود');
    const taken = get('SELECT id, username FROM users WHERE employee_id = ? AND id != ?', employee_id, existing ? existing.id : 0);
    if (taken) throw new HttpError(409, `ملف الموظفة مرتبط بحساب «${taken.username}» بالفعل`);
  } else if (role !== 'specialist') employee_id = null;
  let username = String(val('username', '')).trim().toLowerCase();
  if (!existing) {
    if (!/^[a-z0-9._]{3,30}$/.test(username)) throw new HttpError(400, 'اسم المستخدم لازم يكون 3–30 حرف إنجليزي/أرقام بدون مسافات');
    if (get('SELECT id FROM users WHERE username = ? COLLATE NOCASE', username)) throw new HttpError(409, 'اسم المستخدم مستخدم بالفعل');
  }
  const password = b.password !== undefined ? String(b.password) : null;
  if (!existing && (!password || password.length < MIN_PASSWORD_LENGTH)) throw new HttpError(400, `كلمة المرور لازم تكون ${MIN_PASSWORD_LENGTH} أحرف على الأقل`);
  if (password && !strongProductionPassword(password, username)) {
    throw new HttpError(400, 'كلمة المرور يجب أن تكون 16 حرفًا على الأقل، وتضم ثلاثة أنواع من الأحرف (كبيرة وصغيرة ورقم ورمز)، وألا تحتوي اسم المستخدم.');
  }
  if (existing && password !== null && password !== '' && password.length < MIN_PASSWORD_LENGTH) throw new HttpError(400, `كلمة المرور لازم تكون ${MIN_PASSWORD_LENGTH} أحرف على الأقل`);
  return { username, full_name, role, is_active, employee_id, password };
}

export default function register(r) {
  // ---------------- Business settings ----------------
  r.get('/api/settings', ['settings.view', 'finance.view'], () => getSettings());

  r.patch('/api/settings', 'settings.manage', (ctx) => {
    const b = ctx.body || {};
    const cur = getSettings();
    const next = { ...cur };
    const strKeys = ['center_name', 'center_name_ar', 'center_phone', 'center_address', 'currency'];
    for (const k of strKeys) if (b[k] !== undefined) next[k] = String(b[k]).trim();
    if (next.center_name.length < 2) throw new HttpError(400, 'اسم السنتر غير صحيح');
    for (const k of ['open_time', 'close_time']) if (b[k] !== undefined) {
      if (!TIME_RE.test(String(b[k]))) throw new HttpError(400, 'توقيت العمل غير صحيح');
      next[k] = String(b[k]);
    }
    if (minutesOf(next.open_time) >= endMinutes(next.close_time)) throw new HttpError(400, 'توقيت الفتح لازم يكون قبل الإغلاق (ولو الإغلاق الساعة 12 منتصف الليل تُختار 00:00)');
    if (b.working_days !== undefined) {
      if (!Array.isArray(b.working_days)) throw new HttpError(400, 'أيام العمل غير صحيحة');
      const days = [...new Set(b.working_days.map(Number))].filter((d) => d >= 0 && d <= 6);
      if (!days.length) throw new HttpError(400, 'اختاري يوم عمل واحد على الأقل');
      next.working_days = days.sort((a, c) => a - c);
    }
    const numRules = {
      slot_step: [5, 60], discount_threshold_percent: [0, 100], discount_threshold_amount: [0, 100000], expense_approval_threshold: [0, 1000000],
      deposit_percent: [0, 100], loyalty_divisor: [1, 10000], tax_rate: [0, 100],
      late_grace_minutes: [0, 120], payroll_work_days: [20, 31]
    };
    for (const [k, [min, max]] of Object.entries(numRules)) {
      if (b[k] === undefined) continue;
      const v = Number(b[k]);
      if (!Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `القيمة المدخلة لـ «${k}» غير صحيحة`);
      next[k] = v;
    }
    return tx(() => {
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (JSON.stringify(cur[k]) !== JSON.stringify(next[k])) {
          writeSetting(k, next[k]);
          audit(ctx.user.id, 'settings.updated', 'settings', null, { key: k, from: cur[k], to: next[k] });
        }
      }
      return getSettings();
    });
  });

  // ---------------- Users ----------------
  r.get('/api/users', 'users.manage', () => {
    return all(
      `SELECT u.id, u.username, u.full_name, u.role, u.employee_id, u.is_active, u.created_at, e.full_name AS employee_name
       FROM users u LEFT JOIN employees e ON e.id = u.employee_id ORDER BY u.is_active DESC, u.id`).map((u) => ({ ...u, is_active: !!u.is_active }));
  });

  r.post('/api/users', 'users.manage', (ctx) => {
    const data = validateUserBody(ctx.body || {});
    return tx(() => {
      const res = run('INSERT INTO users(username, full_name, role, password_hash, employee_id, is_active, created_at) VALUES(?,?,?,?,?,?,?)',
        data.username, data.full_name, data.role, hashPassword(data.password), data.employee_id, data.is_active, nowLocal());
      audit(ctx.user.id, 'user.created', 'user', res.id, { username: data.username, role: data.role, employee_id: data.employee_id });
      return { id: res.id };
    });
  });

  r.patch('/api/users/:id', 'users.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = get('SELECT * FROM users WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'المستخدم غير موجود');
    const data = validateUserBody(ctx.body || {}, existing);
    if (existing.role === 'owner' && (data.role !== 'owner' || !data.is_active)) {
      const otherOwners = get("SELECT COUNT(*) AS c FROM users WHERE role = 'owner' AND is_active = 1 AND id != ?", id).c;
      if (Number(otherOwners) === 0) throw new HttpError(400, 'لا يمكن إيقاف أو تغيير دور آخر حساب مالكة نشط', 'last_owner');
    }
    return tx(() => {
      const pw = data.password ? hashPassword(data.password) : existing.password_hash;
      run('UPDATE users SET full_name=?, role=?, is_active=?, employee_id=?, password_hash=? WHERE id=?',
        data.full_name, data.role, data.is_active, data.employee_id, pw, id);
      if (data.password || !data.is_active) {
        destroyUserSessions(id);
        audit(ctx.user.id, data.password ? 'user.password_changed' : 'user.deactivated', 'user', id, {
          revoked_sessions: true, role: data.role, is_active: data.is_active
        });
      }
      audit(ctx.user.id, data.password ? 'user.updated_password' : 'user.updated', 'user', id, { role: data.role, is_active: data.is_active, employee_id: data.employee_id });
      const row = get('SELECT * FROM users WHERE id = ?', id);
      return publicUser(row);
    });
  });

  // ---------------- Sessions ----------------
  r.get('/api/users/:id/sessions', 'users.manage', (ctx) => {
    const currentPrefix = ctx.token ? String(ctx.token).slice(0, 12) : '';
    return {
      user_id: Number(ctx.params.id),
      sessions: listUserSessions(Number(ctx.params.id)).map((s) => ({ ...s, current: !!currentPrefix && s.id === currentPrefix }))
    };
  });

  r.delete('/api/users/:id/sessions/:sessionId', 'users.manage', (ctx) => {
    const userId = Number(ctx.params.id), sessionId = String(ctx.params.sessionId || '').trim();
    const removed = destroyUserSession(userId, sessionId);
    audit(ctx.user.id, 'user.session_terminated', 'user', userId, { session_id: sessionId, removed });
    return { removed: !!removed };
  });

  r.post('/api/users/:id/sessions/revoke-all', 'users.manage', (ctx) => {
    const userId = Number(ctx.params.id);
    const existing = get('SELECT id FROM users WHERE id = ?', userId);
    if (!existing) throw new HttpError(404, 'المستخدم غير موجود');
    destroyUserSessions(userId);
    audit(ctx.user.id, 'user.sessions_revoked', 'user', userId, { revoked_all: true });
    return { revoked: true };
  });

  // ---------------- Audit log ----------------
  r.get('/api/audit', 'audit.view', (ctx) => {
    const limit = Math.min(Number(ctx.query.limit) || 150, 500);
    return all(
      `SELECT a.*, u.full_name AS user_name, u.role AS user_role FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.id DESC LIMIT ${limit}`);
  });
}
