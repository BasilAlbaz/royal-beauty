// ROYAL BEAUTY — Beauty Center Management System · API & static server (zero dependencies)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './config.js';
import { all, db, get, initSchema } from './db.js';
import { ensureSeeded } from './seed.js';
import { createRouter } from './router.js';
import { getUserByToken, hasPerm, verifyPassword } from './auth.js';
import { HttpError } from './util.js';
import registerAuth from './routes/auth.js';
import registerDashboard from './routes/dashboard.js';
import registerAppointments from './routes/appointments.js';
import registerCustomers from './routes/customers.js';
import registerServicesEmployees from './routes/services-employees.js';
import registerInventory from './routes/inventory.js';
import registerPos from './routes/pos.js';
import registerFinance from './routes/finance.js';
import registerPackages from './routes/packages.js';
import registerMarketing from './routes/marketing.js';
import registerHr from './routes/hr.js';
import registerProcurement from './routes/procurement.js';
import registerResources from './routes/resources.js';
import registerOnline from './routes/online.js';
import registerAdmin from './routes/admin.js';
import { expireOnlineHolds } from './logic/online-booking.js';
import { resolveRequestOrigin } from './request-meta.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function assertProductionDatabase() {
  const tables = new Set(all("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name));
  const missing = ['users', 'audit_logs', 'sessions'].filter((name) => !tables.has(name));
  if (missing.length) {
    throw new Error(`Production database schema is missing (${missing.join(', ')}). Run scripts/bootstrap-admin.mjs first.`);
  }
  const users = all('SELECT password_hash FROM users');
  if (!users.length) throw new Error('Production database has no administrator. Run scripts/bootstrap-admin.mjs first.');
  if (get("SELECT id FROM audit_logs WHERE action = 'system.seeded' LIMIT 1")) {
    throw new Error('Refusing to start with a demo-seeded database in production.');
  }
  if (users.some((user) => verifyPassword('royal123', user.password_hash))) {
    throw new Error('Refusing to start with the demo password in production; use a fresh production database.');
  }
}

let seededNow = false;
let hasAccounts = false;
if (CONFIG.production) {
  assertProductionDatabase();
  hasAccounts = true;
} else {
  initSchema();
  seededNow = ensureSeeded();
  hasAccounts = !!get('SELECT id FROM users LIMIT 1');
}

const router = createRouter();
[
  registerAuth, registerDashboard, registerAppointments, registerCustomers, registerServicesEmployees,
  registerInventory, registerPos, registerFinance, registerPackages, registerMarketing, registerHr, registerProcurement, registerResources, registerOnline, registerAdmin
].forEach((fn) => fn(router));

// Release expired online-booking holds even when nobody is browsing the public page.
const holdSweeper = setInterval(() => {
  try { expireOnlineHolds(); } catch (e) { console.error('[ROYAL BEAUTY] online hold sweep failed:', e?.message || e); }
}, 60_000);
holdSweeper.unref();

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

// Applied by the app itself so security headers do not depend on a reverse proxy (Nginx or Cloudflare Tunnel).
function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  if (CONFIG.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_500_000) { reject(new HttpError(413, 'حجم الطلب كبير جدًا')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleApi(req, res, url, pathname) {
  const matched = router.match(req.method, pathname);
  if (!matched) return sendJson(res, 404, { error: 'المسار المطلوب غير موجود', code: 'not_found' });
  const { route, params } = matched;

  let body = {};
  if (['POST', 'PATCH', 'PUT'].includes(req.method)) {
    const raw = await readBody(req);
    if (raw && raw.trim()) {
      try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'صيغة البيانات المرسلة غير صحيحة'); }
    }
  }

  let user = null, token = null;
  if (route.perms !== null) {
    const header = String(req.headers.authorization || '');
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
    let cookieToken = null;
    const cookieHeader = String(req.headers.cookie || '');
    const cookieMatch = cookieHeader.split(';').map((v) => v.trim()).find((v) => v.startsWith('rb_session='));
    if (cookieMatch) {
      try { cookieToken = decodeURIComponent(cookieMatch.slice('rb_session='.length)); } catch { cookieToken = null; }
    }
    token = bearer || cookieToken;

    if (!bearer && cookieToken && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
      const origin = String(req.headers.origin || '').trim();
      if (origin) {
        const expectedOrigin = resolveRequestOrigin(req);
        if (expectedOrigin && origin !== expectedOrigin) throw new HttpError(403, 'طلب غير موثوق من Origin خارجي', 'csrf_origin');
      }
    }
    user = getUserByToken(token);
    if (!user) throw new HttpError(401, 'انتهت الجلسة — سجّلي الدخول من جديد', 'unauthorized');
    if (route.perms !== '*') {
      const needed = Array.isArray(route.perms) ? route.perms : [route.perms];
      if (!needed.some((p) => hasPerm(user, p))) throw new HttpError(403, 'ليس لديك صلاحية لتنفيذ هذا الإجراء', 'forbidden');
    }
  }

  const ctx = { req, res, params, query: Object.fromEntries(url.searchParams), body, user, token };
  const result = await route.handler(ctx);
  if (res.writableEnded) return;
  if (result === undefined) { res.writeHead(204); res.end(); return; }
  return sendJson(res, 200, result);
}

function serveStatic(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405); res.end(); return; }
  let rel = pathname === '/' ? '/index.html' : pathname;
  if (rel === '/book' || rel === '/book/') rel = '/book.html';
  let filePath = path.resolve(PUBLIC_DIR, `.${rel}`);
  const relativePath = path.relative(PUBLIC_DIR, filePath);
  if (relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const ext = path.extname(rel);
    if (ext && ext !== '.html') { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  if (!fs.existsSync(filePath)) {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<html lang="ar" dir="rtl"><body style="font-family:sans-serif;padding:40px"><h1>ROYAL BEAUTY</h1><p>واجهة التطبيق لم تُبنَ بعد.</p></body></html>');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
    'Content-Length': data.length
  });
  if (req.method === 'HEAD') res.end(); else res.end(data);
}

const server = http.createServer(async (req, res) => {
  applySecurityHeaders(res);
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (req.method === 'GET' && pathname === '/healthz') {
      try {
        if (get('SELECT 1 AS ok')?.ok !== 1) throw new Error('Database health check failed.');
        return sendJson(res, 200, { ok: true });
      } catch {
        return sendJson(res, 503, { ok: false });
      }
    }
    if (pathname.startsWith('/api/')) return await handleApi(req, res, url, pathname);
    return serveStatic(req, res, pathname);
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
    if (e instanceof HttpError) {
      return sendJson(res, e.status, { error: e.message, code: e.code, details: e.details || undefined });
    }
    const msg = String(e?.message || e);
    if (msg.includes('UNIQUE constraint failed')) {
      return sendJson(res, 409, { error: 'توجد بيانات مكررة تمنع تنفيذ العملية', code: 'unique_violation' });
    }
    console.error('[ROYAL BEAUTY] server error:', e);
    return sendJson(res, 500, { error: 'حدث خطأ غير متوقع في الخادم', code: 'server_error' });
  }
});

server.listen(CONFIG.port, CONFIG.host, () => {
  console.log('');
  console.log('  ✦ ROYAL BEAUTY — Beauty Center Management System');
  console.log('  ─────────────────────────────────────────────────');
  console.log(`  ➜  http://${CONFIG.host}:${CONFIG.port}`);
  console.log(`  ➜  Database: ${seededNow ? 'new demo data seeded (test database)' : 'existing data loaded'}`);
  if (seededNow) console.log('  ➜  Demo accounts (password: royal123): owner · manager · reception · accountant · inventory · mona · nour · salma · yasmin · rana · dina');
  if (!CONFIG.production && !hasAccounts) console.log('  ➜  No accounts yet. Create the owner account with: npm run setup');
  console.log('');
});

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[ROYAL BEAUTY] graceful shutdown (${signal})`);
    server.close((error) => {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* SQLite closes safely after the last connection. */ }
      try { db.close(); } catch (closeError) { console.error('[ROYAL BEAUTY] database close failed:', closeError.message); }
      if (error) {
        console.error('[ROYAL BEAUTY] server shutdown failed:', error.message);
        process.exitCode = 1;
      }
    });
  });
}
