import { get, run, getSettings } from '../db.js';
import {
  verifyPassword, createSession, destroySession, publicUser, hasPerm,
  checkLoginThrottle, registerLoginFailure, clearLoginFailures, listRoles
} from '../auth.js';
import { HttpError, nowLocal } from '../util.js';
import { audit } from '../db.js';

export default function register(r) {
  r.post('/api/auth/login', null, (ctx) => {
    const username = String(ctx.body?.username || '').trim();
    const password = String(ctx.body?.password || '');
    if (!username || !password) throw new HttpError(400, 'أدخلي اسم المستخدم وكلمة المرور');
    const locked = checkLoginThrottle(username.toLowerCase());
    if (locked) throw new HttpError(429, `تم إيقاف المحاولات مؤقتًا — حاولي مرة أخرى بعد ${locked} دقيقة`);
    const user = get('SELECT * FROM users WHERE username = ? COLLATE NOCASE', username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      registerLoginFailure(username.toLowerCase());
      throw new HttpError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة', 'bad_credentials');
    }
    if (!user.is_active) throw new HttpError(403, 'هذا الحساب موقوف — تواصلي مع مسؤول النظام');
    clearLoginFailures(username.toLowerCase());
    const token = createSession(user.id);
    audit(user.id, 'auth.login', 'user', user.id, '');
    return { token, user: publicUser(user) };
  });

  r.post('/api/auth/logout', '*', (ctx) => {
    destroySession(ctx.token);
    return { ok: true };
  });

  r.get('/api/auth/me', '*', (ctx) => ({ user: publicUser(ctx.user), can: Object.fromEntries([
    'dashboard.view', 'appointments.view', 'appointments.manage', 'appointments.override',
    'customers.view', 'customers.manage', 'customers.finance', 'customers.medical',
    'pos.use', 'pos.discount', 'pos.discount.approve', 'pos.refund', 'pos.credit', 'pos.reprint',
    'services.view', 'services.manage', 'employees.view', 'employees.manage',
    'inventory.view', 'inventory.manage', 'finance.view', 'finance.profit', 'finance.manage', 'finance.register',
    'packages.view', 'packages.manage', 'loyalty.adjust', 'reports.view', 'reports.export', 'marketing.view',
    'settings.view', 'settings.manage', 'users.manage', 'audit.view'
  ].map((p) => [p, hasPerm(ctx.user, p)])) }));

  r.get('/api/public/info', null, () => {
    const s = getSettings();
    return {
      center_name: s.center_name, center_name_ar: s.center_name_ar, center_phone: s.center_phone,
      center_address: s.center_address, roles: listRoles(),
      open_time: s.open_time, close_time: s.close_time, working_days: s.working_days, slot_step: s.slot_step,
      deposit_percent: s.deposit_percent, tax_rate: s.tax_rate, currency: s.currency,
      discount_threshold_percent: s.discount_threshold_percent, discount_threshold_amount: s.discount_threshold_amount,
      loyalty_divisor: s.loyalty_divisor
    };
  });
}
