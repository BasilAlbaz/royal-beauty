import { get, run, getSettings } from '../db-core.js';
import {
  verifyPassword, createSession, destroySession, publicUser, hasPerm, ALL_PERMISSIONS,
  checkLoginThrottle, registerLoginFailure, clearLoginFailures, listRoles, SESSION_TTL_HOURS
} from '../auth.js';
import { HttpError, nowLocal } from '../util.js';
import { audit } from '../db-core.js';
import { resolveClientIp, resolveRequestProtocol } from '../request-meta.js';

function sessionCookie(token, maxAgeSeconds, isHttps = false) {
  const isProd = typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
  const secure = (isProd || isHttps) ? '; Secure' : '';
  return `rb_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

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
    const token = createSession(user.id, SESSION_TTL_HOURS, {
      ip: resolveClientIp(ctx.req),
      userAgent: String(ctx.req?.headers?.['user-agent'] || '')
    });
    audit(user.id, 'auth.login', 'user', user.id, '');
    if (ctx.res?.setHeader) {
      const isHttps = resolveRequestProtocol(ctx.req) === 'https';
      ctx.res.setHeader('Set-Cookie', sessionCookie(token, SESSION_TTL_HOURS * 60 * 60, isHttps));
    }
    // The session token lives only in the HttpOnly cookie; never expose it in the JSON body.
    return { user: publicUser(user) };
  });

  r.post('/api/auth/logout', '*', (ctx) => {
    destroySession(ctx.token);
    if (ctx.res?.setHeader) {
      const isHttps = resolveRequestProtocol(ctx.req) === 'https';
      ctx.res.setHeader('Set-Cookie', sessionCookie('', 0, isHttps));
    }
    return { ok: true };
  });

  // The client-side `can` map is derived from the single source of truth (ALL_PERMISSIONS)
  // so newly added permission groups (HR, payroll, …) never silently disappear from the UI.
  r.get('/api/auth/me', '*', (ctx) => ({
    user: publicUser(ctx.user),
    can: Object.fromEntries(ALL_PERMISSIONS.map((p) => [p, hasPerm(ctx.user, p)]))
  }));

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
