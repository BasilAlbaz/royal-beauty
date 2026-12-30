// ROYAL BEAUTY — Cloudflare Worker + SQLite Durable Object entrypoint
import { DurableObject } from 'cloudflare:workers';
import { setDbDriver, get, run, initSchema } from '../server/db-core.js';
import { createRouter } from '../server/router.js';
import { getUserByToken, hasPerm, hashPassword } from '../server/auth.js';
import { HttpError, nowLocal, setCenterTimeZone } from '../server/util.js';
import { resolveRequestOrigin } from '../server/request-meta.js';
import { expireOnlineHolds } from '../server/logic/online-booking.js';

import registerAuth from '../server/routes/auth.js';
import registerDashboard from '../server/routes/dashboard.js';
import registerAppointments from '../server/routes/appointments.js';
import registerCustomers from '../server/routes/customers.js';
import registerServicesEmployees from '../server/routes/services-employees.js';
import registerInventory from '../server/routes/inventory.js';
import registerPos from '../server/routes/pos.js';
import registerFinance from '../server/routes/finance.js';
import registerPackages from '../server/routes/packages.js';
import registerMarketing from '../server/routes/marketing.js';
import registerHr from '../server/routes/hr.js';
import registerProcurement from '../server/routes/procurement.js';
import registerResources from '../server/routes/resources.js';
import registerOnline from '../server/routes/online.js';
import registerAdmin from '../server/routes/admin.js';

const MAX_BODY_BYTES = 1_500_000;

// Baseline security headers applied to every API response. Static assets get the same headers
// from the /_headers file in the assets directory (Workers Assets).
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000'
};

// Clean production initialization: schema only, never demo data. The first owner is created once
// from the RB_OWNER_* bindings (RB_OWNER_PASSWORD is a Worker secret).
function ensureInitialOwner(env) {
  const count = Number(get('SELECT COUNT(*) AS c FROM users')?.c || 0);
  if (count > 0) return;
  const password = String(env?.RB_OWNER_PASSWORD || '');
  if (!password) {
    console.log('[royal-beauty] No users found and RB_OWNER_PASSWORD is not set; skipping owner bootstrap.');
    return;
  }
  const username = String(env.RB_OWNER_USERNAME || 'owner').trim().toLowerCase();
  const fullName = String(env.RB_OWNER_NAME || 'مالكة المركز').trim();
  if (!/^[a-z0-9._]{3,30}$/.test(username)) throw new Error('Invalid RB_OWNER_USERNAME.');
  if (fullName.length < 2) throw new Error('Invalid RB_OWNER_NAME.');
  const classes = [/[a-z]/.test(password), /[A-Z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)].filter(Boolean).length;
  if (password.length < 12 || classes < 3 || password === 'royal123' || password.toLowerCase().includes(username)) {
    throw new Error('RB_OWNER_PASSWORD must be 12+ characters with at least three character types and must not contain the username or the demo password.');
  }
  run(
    'INSERT INTO users(username, full_name, role, password_hash, employee_id, is_active, created_at) VALUES(?,?,?, ?, NULL, 1, ?)',
    username, fullName, 'owner', hashPassword(password), nowLocal()
  );
  console.log(`[royal-beauty] Initial owner account created: ${username}`);
}

function jsonResponse(status, payload, extraHeaders = null) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  if (extraHeaders) {
    for (const [k, v] of extraHeaders) {
      headers.append(k, v);
    }
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function buildReqShim(request, url) {
  const headers = {};
  for (const [k, v] of request.headers.entries()) {
    headers[k.toLowerCase()] = v;
  }
  if (!headers.host) headers.host = url.host;
  return {
    method: request.method,
    url: url.pathname + url.search,
    headers,
    socket: {
      remoteAddress: headers['cf-connecting-ip'] || '',
      encrypted: url.protocol === 'https:'
    }
  };
}

function buildResShim() {
  const headerEntries = [];
  let statusCode = 200;
  let ended = false;
  let body = null;
  return {
    get writableEnded() { return ended; },
    setHeader(name, value) {
      if (Array.isArray(value)) {
        for (const item of value) headerEntries.push([name, String(item)]);
      } else {
        headerEntries.push([name, String(value)]);
      }
    },
    writeHead(status, hdrs = {}) {
      statusCode = status;
      for (const [k, v] of Object.entries(hdrs)) {
        this.setHeader(k, v);
      }
    },
    end(chunk = null) {
      ended = true;
      body = chunk;
    },
    toResponse() {
      const headers = new Headers();
      for (const [k, v] of headerEntries) headers.append(k, v);
      return new Response(body, { status: statusCode, headers });
    },
    getHeaderEntries() {
      return headerEntries;
    }
  };
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    throw new HttpError(413, 'حجم الطلب كبير جدًا');
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > MAX_BODY_BYTES) {
    throw new HttpError(413, 'حجم الطلب كبير جدًا');
  }
  const raw = new TextDecoder().decode(buf);
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'صيغة البيانات المرسلة غير صحيحة');
  }
}

// V2 class + migration tag v2 give production a fresh SQLite namespace: the v1 namespace holds the
// old demo database and is never served by this binding.
export class RoyalBeautyDBV2 extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.lastSweepAt = 0;
    setCenterTimeZone(env?.RB_TIME_ZONE || 'Africa/Cairo');

    const sqlStorage = ctx.storage.sql;
    let txDepth = 0;

    this.driver = {
      all: (sql, ...params) => sqlStorage.exec(sql, ...params).toArray(),
      get: (sql, ...params) => sqlStorage.exec(sql, ...params).toArray()[0],
      run: (sql, ...params) => {
        const cur = sqlStorage.exec(sql, ...params);
        const changes = Number(cur.rowsWritten || 0);
        let id = 0;
        if (/^\s*INSERT\b/i.test(sql)) {
          const row = sqlStorage.exec('SELECT last_insert_rowid() AS id').toArray()[0];
          id = Number(row?.id || 0);
        }
        return { changes, id };
      },
      exec: (sql) => sqlStorage.exec(sql),
      tx: (fn) => {
        if (txDepth > 0) {
          txDepth++;
          try { return fn(); } finally { txDepth--; }
        }
        txDepth = 1;
        try {
          return ctx.storage.transactionSync(fn);
        } finally {
          txDepth = 0;
        }
      }
    };

    setDbDriver(this.driver);

    this.router = createRouter();
    [
      registerAuth, registerDashboard, registerAppointments, registerCustomers, registerServicesEmployees,
      registerInventory, registerPos, registerFinance, registerPackages, registerMarketing,
      registerHr, registerProcurement, registerResources, registerOnline, registerAdmin
    ].forEach((fn) => fn(this.router));

    this.initError = null;
    ctx.blockConcurrencyWhile(async () => {
      try {
        setDbDriver(this.driver);
        sqlStorage.exec('PRAGMA foreign_keys = ON;');
        initSchema();
        ensureInitialOwner(env);
      } catch (e) {
        this.initError = e;
        console.error(JSON.stringify({ level: 'error', msg: 'do_init_failed', error: String(e?.message || e) }));
      }
    });
  }

  async alarm() {
    setDbDriver(this.driver);
    try {
      expireOnlineHolds();
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'online_hold_sweep_failed', error: String(e?.message || e) }));
    }
  }

  async fetch(request) {
    setDbDriver(this.driver);
    if (this.initError) {
      return jsonResponse(500, { ok: false, error: String(this.initError?.message || this.initError) });
    }
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);

    if (request.method === 'GET' && pathname === '/healthz') {
      try {
        if (get('SELECT 1 AS ok')?.ok !== 1) throw new Error('Database health check failed.');
        return jsonResponse(200, { ok: true, runtime: 'cloudflare-workers-do-sqlite' });
      } catch (e) {
        return jsonResponse(503, { ok: false, error: String(e?.message || e) });
      }
    }

    const nowMs = Date.now();
    if (nowMs - this.lastSweepAt > 60_000) {
      this.lastSweepAt = nowMs;
      try { expireOnlineHolds(); } catch { /* best-effort sweep */ }
    }

    try {
      const matched = this.router.match(request.method, pathname);
      if (!matched) {
        return jsonResponse(404, { error: 'المسار المطلوب غير موجود', code: 'not_found' });
      }
      const { route, params } = matched;

      let body = {};
      if (['POST', 'PATCH', 'PUT'].includes(request.method)) {
        body = await readJsonBody(request);
      }

      const reqShim = buildReqShim(request, url);
      const resShim = buildResShim();

      let user = null;
      let token = null;
      if (route.perms !== null) {
        const authHeader = String(request.headers.get('authorization') || '');
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
        let cookieToken = null;
        const cookieHeader = String(request.headers.get('cookie') || '');
        const cookieMatch = cookieHeader.split(';').map((v) => v.trim()).find((v) => v.startsWith('rb_session='));
        if (cookieMatch) {
          try { cookieToken = decodeURIComponent(cookieMatch.slice('rb_session='.length)); } catch { cookieToken = null; }
        }
        token = bearer || cookieToken;

        if (!bearer && cookieToken && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
          const origin = String(request.headers.get('origin') || '').trim();
          if (origin) {
            const expectedOrigin = resolveRequestOrigin(reqShim);
            if (expectedOrigin && origin !== expectedOrigin) {
              throw new HttpError(403, 'طلب غير موثوق من Origin خارجي', 'csrf_origin');
            }
          }
        }

        user = getUserByToken(token);
        if (!user) throw new HttpError(401, 'انتهت الجلسة — سجّلي الدخول من جديد', 'unauthorized');
        if (route.perms !== '*') {
          const needed = Array.isArray(route.perms) ? route.perms : [route.perms];
          if (!needed.some((p) => hasPerm(user, p))) {
            throw new HttpError(403, 'ليس لديك صلاحية لتنفيذ هذا الإجراء', 'forbidden');
          }
        }
      }

      const query = Object.fromEntries(url.searchParams);
      const ctx = { req: reqShim, res: resShim, params, query, body, user, token };
      const result = await route.handler(ctx);

      if (resShim.writableEnded) {
        return resShim.toResponse();
      }
      if (result === undefined) {
        return new Response(null, { status: 204, headers: resShim.getHeaderEntries() });
      }
      return jsonResponse(200, result, resShim.getHeaderEntries());
    } catch (e) {
      if (e instanceof HttpError) {
        return jsonResponse(e.status, { error: e.message, code: e.code, details: e.details || undefined });
      }
      const msg = String(e?.message || e);
      if (msg.includes('UNIQUE constraint failed')) {
        return jsonResponse(409, { error: 'توجد بيانات مكررة تمنع تنفيذ العملية', code: 'unique_violation' });
      }
      console.error(JSON.stringify({ level: 'error', msg: 'worker_request_error', path: pathname, error: msg }));
      return jsonResponse(500, { error: 'حدث خطأ غير متوقع في الخادم', code: 'server_error' });
    }
  }
}

// Retained only so the v1 migration class (the old demo namespace) remains a valid export.
export class RoyalBeautyDB extends RoyalBeautyDBV2 {}

// V3 is the pristine production namespace after final hardening (the V2 namespace only ever
// held deployment-verification data). The active ROYAL_BEAUTY_DB binding points here.
export class RoyalBeautyDBV3 extends RoyalBeautyDBV2 {}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/healthz' || pathname.startsWith('/api/')) {
      try {
        const id = env.ROYAL_BEAUTY_DB.idFromName('main');
        const stub = env.ROYAL_BEAUTY_DB.get(id);
        return await stub.fetch(request);
      } catch (e) {
        return jsonResponse(500, { ok: false, error: String(e?.message || e), stack: String(e?.stack || '') });
      }
    }

    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    return new Response(assetResponse.body, {
      status: assetResponse.status,
      statusText: assetResponse.statusText,
      headers
    });
  }
};
