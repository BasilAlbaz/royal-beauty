// Run only through the disposable isolated test harness.
const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite uses seeded test data.');
let token = '';
let lastLoginToken = '';
let failures = 0;

function tokenFromResponse(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) { const m = /(?:^|,\s*)rb_session=([^;]+)/.exec(c || ''); if (m && m[1]) return decodeURIComponent(m[1]); }
  return '';
}

async function call(method, path, body, expect = 200) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (path === '/api/auth/login' && res.ok) lastLoginToken = tokenFromResponse(res);
  let data = null;
  const txt = await res.text();
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  const ok = res.status === expect;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} → ${res.status}${ok ? '' : ` (expected ${expect}) ${txt.slice(0, 220)}`}`);
  return data;
}

const today = new Date();
const pad = (n) => String(n).padStart(2, '0');
const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;

const login = await call('POST', '/api/auth/login', { username: 'owner', password: 'royal123' });
token = lastLoginToken;
console.log('Logged in as', login.user?.full_name, '| perms:', login.user?.permissions?.length);

await call('GET', '/api/auth/me');
const dash = await call('GET', '/api/dashboard?range=7d');
console.log('  dashboard:', JSON.stringify({ kpis: dash.kpis && { net_sales: dash.kpis.net_sales, collected: dash.kpis.collected, bookings: dash.kpis.bookings }, series: dash.series?.length, today: dash.today_appointments?.length, team: dash.team?.length, low: dash.low_stock?.length, latest: dash.latest_invoices?.length, finance: dash.finance }));
await call('GET', '/api/dashboard?range=today');
await call('GET', `/api/appointments?from=${todayStr}&to=${todayStr}`);
await call('GET', '/api/appointments/pending-count');
const slots = await call('GET', `/api/appointments/slots?date=${todayStr}&items=1:0,4:0`);
console.log('  slots today:', slots?.slots?.length, 'closed:', slots?.closed);
await call('GET', '/api/customers');
await call('GET', '/api/customers/1');
await call('GET', '/api/customers/1/appointments');
await call('GET', '/api/customers/1/invoices');
await call('GET', '/api/customers/1/packages');
await call('GET', '/api/services');
await call('GET', '/api/employees?with_stats=1');
await call('GET', '/api/inventory/products');
await call('GET', '/api/inventory/movements');
const reg = await call('GET', '/api/finance/register/current');
console.log('  register:', JSON.stringify(reg.summary && { open: !!reg.session, expected: reg.summary.expected_cash, cashIn: reg.summary.cash_in, cashOut: reg.summary.cash_out }));
const fin = await call('GET', '/api/finance/overview');
console.log('  finance totals:', JSON.stringify(fin.totals));
await call('GET', '/api/finance/expenses');
await call('GET', '/api/finance/transactions');
await call('GET', '/api/finance/register/history');
await call('GET', '/api/pos/catalog');
await call('GET', '/api/pos/context?customer_id=1');
const rpt = await call('GET', '/api/reports');
console.log('  report summary:', JSON.stringify(rpt.summary));
await call('GET', '/api/packages');
await call('GET', '/api/packages/sold');
const mkt = await call('GET', '/api/marketing');
console.log('  marketing totals:', JSON.stringify(mkt.totals));
await call('GET', '/api/settings');
await call('GET', '/api/users');
await call('GET', '/api/audit');

// Auth/permission sanity
token = '';
await call('GET', '/api/dashboard?range=7d', undefined, 401);
await call('POST', '/api/auth/login', { username: 'reception', password: 'royal123' });
token = lastLoginToken;
await call('GET', '/api/dashboard?range=7d');
await call('GET', '/api/finance/overview', undefined, 403);
await call('GET', '/api/users', undefined, 403);
await call('POST', '/api/auth/login', { username: 'mona', password: 'royal123' });
token = lastLoginToken;
await call('GET', '/api/appointments?from=' + todayStr + '&to=' + todayStr);
await call('GET', '/api/pos/catalog', undefined, 403);

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL SMOKE TESTS PASSED');
process.exit(failures ? 1 : 0);
