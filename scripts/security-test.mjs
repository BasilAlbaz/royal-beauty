// Cookie session, CSRF origin, session metadata/cap and proxy-origin invariants.
// Run only via the disposable isolated harness (sets RB_TRUST_PROXY_HOPS=1 for this suite).
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { resolveRequestOrigin, resolveClientIp } from '../server/request-meta.js';

const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');
const DB_FILE = path.join(process.env.RB_DATA_DIR, 'royal-beauty.db');

let checks = 0, failures = 0;
function check(ok, label, detail = '') {
  checks++; if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [assert] ${label}${ok ? '' : ` ${detail}`}`);
}
function dbRun(sql, ...params) {
  const d = new DatabaseSync(DB_FILE);
  try { d.exec('PRAGMA busy_timeout = 3000'); d.prepare(sql).run(...params); } finally { d.close(); }
}
function dbGet(sql, ...params) {
  const d = new DatabaseSync(DB_FILE);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).get(...params); } finally { d.close(); }
}
function parseSessionCookie(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const raw of cookies) {
    const m = /^rb_session=([^;]*)/.exec(raw || '');
    if (m) return { token: decodeURIComponent(m[1]), raw };
  }
  return { token: '', raw: '' };
}
async function request(method, p, { token = '', cookie = '', headers = {}, body } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h.Authorization = `Bearer ${token}`;
  if (cookie) h.Cookie = cookie;
  const res = await fetch(BASE + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { res, status: res.status, data, text };
}
async function login(username, headers = {}) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ username, password: 'royal123' })
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { res, status: res.status, data, text, cookie: parseSessionCookie(res) };
}

/* ---------- 1. Unit: forwarded protocol is only honored for trusted proxy hops ---------- */
const oldHops = process.env.RB_TRUST_PROXY_HOPS;
delete process.env.RB_TRUST_PROXY_HOPS;
check(resolveRequestOrigin({ socket: {}, headers: { host: 'example.com', 'x-forwarded-proto': 'https' } }) === 'http://example.com',
  'forwarded proto is ignored when no proxy hops are trusted');
process.env.RB_TRUST_PROXY_HOPS = '1';
check(resolveRequestOrigin({ socket: {}, headers: { host: 'example.com', 'x-forwarded-proto': 'https' } }) === 'https://example.com',
  'trusted proxy resolves the public HTTPS origin');
check(resolveRequestOrigin({ socket: {}, headers: { host: 'example.com', 'x-forwarded-proto': 'javascript' } }) === 'http://example.com',
  'invalid forwarded proto falls back to the socket protocol');
check(resolveRequestOrigin({ socket: {}, headers: { 'x-forwarded-proto': 'https' } }) === null, 'missing Host yields no expected origin');
delete process.env.RB_TRUST_PROXY_HOPS;
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': 'not-an-ip' } }) === '10.0.0.5',
  'malformed forwarded address falls back to the socket address');
process.env.RB_TRUST_PROXY_HOPS = '1';
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '198.51.100.7, 203.0.113.9' } }) === '203.0.113.9',
  'client-supplied X-Forwarded-For entries left of the trusted hop are ignored');
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'cf-connecting-ip': '203.0.113.10', 'x-forwarded-for': '198.51.100.7' } }) === '203.0.113.10',
  'Cloudflare edge client IP header is honored behind a trusted proxy');
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-real-ip': '203.0.113.11', 'cf-connecting-ip': '198.51.100.7' } }) === '203.0.113.11',
  'X-Real-IP set by the bundled Nginx proxy takes precedence');
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'cf-connecting-ip': 'not-an-ip', 'x-forwarded-for': '203.0.113.12' } }) === '203.0.113.12',
  'malformed edge client IP header falls back to X-Forwarded-For');
process.env.RB_TRUST_PROXY_HOPS = '2';
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '198.51.100.7, 203.0.113.9, 10.0.0.2' } }) === '203.0.113.9',
  'two trusted hops resolve the client address from the right of X-Forwarded-For');
if (oldHops === undefined) delete process.env.RB_TRUST_PROXY_HOPS; else process.env.RB_TRUST_PROXY_HOPS = oldHops;

/* ---------- 1b. Baseline security headers are sent by the app itself (not only by Nginx) ---------- */
const headerProbe = await fetch(BASE + '/healthz');
check(headerProbe.headers.get('x-content-type-options') === 'nosniff' && headerProbe.headers.get('x-frame-options') === 'DENY'
  && headerProbe.headers.get('referrer-policy') === 'strict-origin-when-cross-origin' && /camera=\(\)/.test(headerProbe.headers.get('permissions-policy') || ''),
  'app responses carry baseline security headers without a reverse proxy');

/* ---------- 2. Login JSON carries no token; cookie session restores after refresh ---------- */
const first = await login('owner', { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0', 'X-Real-IP': '203.0.113.50' });
check(first.status === 200, 'owner login succeeds');
check(first.data?.user?.username === 'owner' && first.data?.token === undefined, 'login JSON contains the user but no session token', JSON.stringify(first.data).slice(0, 160));
check(!!first.cookie.token && !first.text.includes(first.cookie.token), 'session token is only delivered in the Set-Cookie header');
check(/HttpOnly/i.test(first.cookie.raw) && /SameSite=Strict/i.test(first.cookie.raw) && /Path=\//.test(first.cookie.raw) && /Max-Age=43200/.test(first.cookie.raw),
  'session cookie is HttpOnly, SameSite=Strict, Path=/ with 12h max-age', first.cookie.raw);
const ownerCookie = first.cookie.token;
let r = await request('GET', '/api/auth/me', { cookie: `rb_session=${ownerCookie}` });
check(r.status === 200 && r.data?.user?.username === 'owner', 'cookie session restores the user from /api/auth/me (page refresh path)');
const ownerId = r.data.user.id;
r = await request('GET', '/api/dashboard?range=today', { cookie: `rb_session=${ownerCookie}` });
check(r.status === 200, 'authenticated API request succeeds with the cookie only');

/* ---------- 3. CSRF Origin checks behind an HTTPS reverse proxy ---------- */
const customerBody = (suffix) => ({ full_name: `عميلة اختبار أمان ${suffix}`, phone: '010' + String(Math.floor(10000000 + Math.random() * 89999999)), source: 'walk_in' });
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: 'https://evil.example' }, body: customerBody('x1') });
check(r.status === 403 && r.data?.code === 'csrf_origin', 'cross-origin cookie mutation is rejected with csrf_origin');
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: 'https://evil.example', 'X-Forwarded-Proto': 'https' }, body: customerBody('x2') });
check(r.status === 403, 'spoofed Origin with forwarded proto is still rejected');
const httpsOrigin = BASE.replace(/^http:/, 'https:');
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: httpsOrigin, 'X-Forwarded-Proto': 'https' }, body: customerBody('https-ok') });
check(r.status === 200, 'same-origin HTTPS request accepted behind a trusted HTTPS proxy (X-Forwarded-Proto: https)', JSON.stringify(r.data).slice(0, 160));
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: httpsOrigin }, body: customerBody('https-no-proto') });
check(r.status === 403 && r.data?.code === 'csrf_origin', 'HTTPS Origin is rejected when the proxy protocol header is missing');
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: BASE, 'X-Forwarded-Proto': 'https' }, body: customerBody('http-mismatch') });
check(r.status === 403 && r.data?.code === 'csrf_origin', 'HTTP Origin is rejected when the trusted proxy reports HTTPS');
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, headers: { Origin: BASE }, body: customerBody('plain-ok') });
check(r.status === 200, 'same-origin HTTP request without proxy header is accepted');
r = await request('POST', '/api/customers', { cookie: `rb_session=${ownerCookie}`, body: customerBody('no-origin') });
check(r.status === 200, 'missing Origin header from a non-browser cookie client is accepted');

/* ---------- 4. Session metadata, cap, last-seen and admin session termination ---------- */
const sessions = [first];
for (let i = 0; i < 5; i++) {
  const s = await login('owner', {
    'User-Agent': `Mozilla/5.0 (Windows NT 10.0) Chrome/12${i}.0`,
    'X-Real-IP': `203.0.113.6${i}`
  });
  check(s.status === 200 && !!s.cookie.token, `session cap test login ${i + 1} succeeds`);
  sessions.push(s);
}
r = await request('GET', '/api/auth/me', { cookie: `rb_session=${sessions[0].cookie.token}` });
check(r.status === 401, 'oldest session is evicted once the per-user session cap (5) is exceeded');
let currentToken = '';
for (const s of sessions.slice(-5)) {
  const me = await request('GET', '/api/auth/me', { cookie: `rb_session=${s.cookie.token}` });
  if (me.status === 200) currentToken = s.cookie.token;
}
check(!!currentToken, 'at least one of the newest five sessions is still valid');

const authHeaders = { cookie: `rb_session=${currentToken}` };
r = await request('GET', `/api/users/${ownerId}/sessions`, authHeaders);
check(r.status === 200 && r.data.sessions.length === 5, 'admin session list returns the capped active sessions', JSON.stringify(r.data).slice(0, 220));
const listed = r.data.sessions || [];
check(listed.every((s) => s.id && s.created_at && s.expires_at && s.last_seen_at && 'ip' in s && 'device' in s && 'user_agent' in s),
  'session list includes device, IP and last-seen metadata');
check(listed.some((s) => s.ip === '203.0.113.64' && /Chrome/.test(s.device) && /Windows/.test(s.device)),
  'login stores trusted client IP and user-agent device label', JSON.stringify(listed[0]));
check(listed.filter((s) => s.current).length === 1 && listed.find((s) => s.current)?.id === currentToken.slice(0, 12),
  'exactly the requesting session is flagged as current');

dbRun('UPDATE sessions SET last_seen_at = ? WHERE user_id = ?', '2000-01-01T00:00:00', ownerId);
await request('GET', '/api/auth/me', authHeaders);
const touched = dbGet('SELECT last_seen_at FROM sessions WHERE user_id = ? AND substr(token,1,12) = ?', ownerId, currentToken.slice(0, 12));
check(touched?.last_seen_at && touched.last_seen_at > '2000-01-01T00:00:00', 'authenticated activity updates last_seen_at', JSON.stringify(touched));

const other = sessions.slice(-5).find((s) => s.cookie.token !== currentToken);
const otherId = other.cookie.token.slice(0, 12);
r = await request('DELETE', `/api/users/${ownerId}/sessions/${otherId}`, authHeaders);
check(r.status === 200 && r.data?.removed === true, 'admin can terminate a single session');
r = await request('GET', '/api/auth/me', { cookie: `rb_session=${other.cookie.token}` });
check(r.status === 401, 'terminated session cookie is immediately rejected');
r = await request('GET', '/api/auth/me', authHeaders);
check(r.status === 200, 'current session survives terminating another session');

const accountant = await login('accountant', { 'X-Real-IP': '203.0.113.90' });
r = await request('GET', `/api/users/${ownerId}/sessions`, { cookie: `rb_session=${accountant.cookie.token}` });
check(r.status === 403, 'non-admin cannot list another user sessions');

r = await request('POST', `/api/users/${ownerId}/sessions/revoke-all`, { cookie: `rb_session=${currentToken}`, body: {} });
check(r.status === 200 && r.data?.revoked === true, 'owner can revoke all sessions of a user');
r = await request('GET', '/api/auth/me', { cookie: `rb_session=${currentToken}` });
check(r.status === 401, 'revoke-all invalidates every session of that user');
r = await request('GET', '/api/auth/me', { cookie: `rb_session=${accountant.cookie.token}` });
check(r.status === 200, 'other users sessions are unaffected by revoke-all');

/* ---------- 5. Logout clears the session cookie and revokes the server session ---------- */
r = await request('POST', '/api/auth/logout', { cookie: `rb_session=${accountant.cookie.token}`, body: {} });
check(r.status === 200 && r.data?.ok === true, 'logout succeeds with cookie auth');
const cleared = typeof r.res.headers.getSetCookie === 'function' ? r.res.headers.getSetCookie().join('\n') : (r.res.headers.get('set-cookie') || '');
check(/rb_session=;/.test(cleared) && /Max-Age=0/.test(cleared), 'logout clears the session cookie', cleared);
r = await request('GET', '/api/auth/me', { cookie: `rb_session=${accountant.cookie.token}` });
check(r.status === 401, 'logged-out session token is rejected');

console.log(`\n${failures ? `${failures} FAILURE(S)` : 'ALL SECURITY TESTS PASSED'} (${checks} checks)`);
process.exit(failures ? 1 : 0);
