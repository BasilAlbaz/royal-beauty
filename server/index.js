// ROYAL BEAUTY — Beauty Center Management System · API & static server (zero dependencies)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSchema } from './db.js';
import { ensureSeeded } from './seed.js';
import { createRouter } from './router.js';
import { getUserByToken, hasPerm } from './auth.js';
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
import registerAdmin from './routes/admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PORT = Number(process.env.PORT || 4000);

initSchema();
const seededNow = ensureSeeded();

const router = createRouter();
[
  registerAuth, registerDashboard, registerAppointments, registerCustomers, registerServicesEmployees,
  registerInventory, registerPos, registerFinance, registerPackages, registerMarketing, registerAdmin
].forEach((fn) => fn(router));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf'
};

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
    token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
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
  let filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end('Forbidden'); return; }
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
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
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

server.listen(PORT, () => {
  console.log('');
  console.log('  ✦ ROYAL BEAUTY — Beauty Center Management System');
  console.log('  ─────────────────────────────────────────────────');
  console.log(`  ➜  http://localhost:${PORT}`);
  console.log(`  ➜  Database: ${seededNow ? 'new demo data seeded' : 'existing data loaded'}`);
  console.log('  ➜  Demo accounts (password: royal123): owner · manager · reception · accountant · inventory · mona · nour · salma · yasmin · rana · dina');
  console.log('');
});
