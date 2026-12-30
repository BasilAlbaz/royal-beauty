// Run only through the disposable isolated test harness.
const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');
let token = '';
const tokens = {};
let failures = 0;
let checks = 0;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDaysStr = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const close2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const sumBy = (arr, fn) => close2(arr.reduce((s, x) => s + Number(fn(x) || 0), 0));

function tokenFromResponse(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) { const m = /(?:^|,\s*)rb_session=([^;]+)/.exec(c || ''); if (m && m[1]) return decodeURIComponent(m[1]); }
  return '';
}

async function raw(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  return { status: res.status, data, cookieToken: tokenFromResponse(res) };
}
async function call(method, path, body, expect = 200) {
  const { status, data } = await raw(method, path, body);
  const ok = Array.isArray(expect) ? expect.includes(status) : status === expect;
  checks++;
  if (!ok) failures++;
  const detail = ok ? '' : ` (expected ${expect}) ${JSON.stringify(data).slice(0, 300)}`;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} -> ${status}${detail}`);
  return data;
}
function check(cond, label, extra = '') {
  checks++;
  if (!cond) { failures++; console.log(`FAIL [assert] ${label} ${extra}`); }
  else console.log(`PASS [assert] ${label}`);
}
async function as(username) {
  if (!tokens[username]) {
    const r = await raw('POST', '/api/auth/login', { username, password: 'royal123' });
    if (!r.cookieToken) throw new Error(`login failed for ${username}: ${JSON.stringify(r.data)}`);
    tokens[username] = r.cookieToken;
  }
  token = tokens[username];
}
const productById = async (id) => (await call('GET', '/api/inventory/products')).find((p) => p.id === id);
const supplierDetail = (id) => call('GET', `/api/suppliers/${id}`);

const today = ymd(new Date());
const suffix = String(Date.now()).slice(-6);

// ---------- 0. Setup ----------
await as('owner');
let reg = await call('GET', '/api/finance/register/current');
if (!reg?.session) reg = await call('POST', '/api/finance/register/open', { opening_balance: 500 });
const openSessionId = reg.session.id;
const expectedCashBefore = reg.summary.expected_cash;

const px = await call('POST', '/api/inventory/products', {
  name: `صنف اختبار المشتريات أ ${suffix}`, sku: `TPA-${suffix}`, kind: 'retail', unit: 'قطعة',
  cost_price: 10, sale_price: 60, reorder_level: 5, opening_qty: 0
});
const py = await call('POST', '/api/inventory/products', {
  name: `صنع اختبار المشتريات ب ${suffix}`, sku: `TPB-${suffix}`, kind: 'consumable', unit: 'عبوة',
  cost_price: 12, sale_price: 0, reorder_level: 4, opening_qty: 0
});
const pz = await call('POST', '/api/inventory/products', {
  name: `صنف اختبار المشتريات ج ${suffix}`, sku: `TPC-${suffix}`, kind: 'consumable', unit: 'عبوة', cost_price: 5, sale_price: 0, reorder_level: 2, opening_qty: 0
});
const pidX = px.id, pidY = py.id, pidZ = pz.id;
const expX = addDaysStr(today, 200), expY = addDaysStr(today, 150);

// ---------- 1. Permissions ----------
for (const user of ['reception', 'mona']) {
  await as(user);
  for (const path of ['/api/procurement/overview', '/api/suppliers', '/api/procurement/orders', '/api/procurement/invoices', '/api/procurement/payments', '/api/procurement/report']) {
    const r = await raw('GET', path);
    check(r.status === 403, `${user} denied GET ${path}`, `status=${r.status}`);
  }
  check((await raw('POST', '/api/suppliers', { name: 'مورد ممنوع' })).status === 403, `${user} cannot create suppliers`);
  check((await raw('POST', '/api/procurement/payments', { supplier_id: 1, amount: 10, method: 'cash' })).status === 403, `${user} cannot record supplier payments`);
  check((await raw('POST', '/api/procurement/orders', { supplier_id: 1, items: [] })).status === 403, `${user} cannot create purchase orders`);
}

await as('inventory');
check((await raw('GET', '/api/procurement/overview')).status === 200, 'inventory manager can open procurement overview');
check((await raw('GET', '/api/procurement/orders')).status === 200, 'inventory manager can list purchase orders');
check((await raw('GET', '/api/procurement/invoices')).status === 200, 'inventory manager can list purchase invoices');
check((await raw('POST', '/api/suppliers', { name: `مورد صلاحيات ${suffix}` })).status === 200, 'inventory manager can create a supplier');
const invPayBlocked = await raw('POST', '/api/procurement/payments', { supplier_id: 1, amount: 10, method: 'cash' });
check(invPayBlocked.status === 403, 'inventory manager cannot record supplier payments', `status=${invPayBlocked.status}`);

await as('accountant');
check((await raw('GET', '/api/suppliers')).status === 200, 'accountant can list suppliers');
const accSup = await raw('POST', '/api/suppliers', { name: `مورد محاسب ${suffix}` });
check(accSup.status === 403, 'accountant cannot create suppliers (view + pay only)', `status=${accSup.status}`);
check((await raw('GET', '/api/procurement/report')).status === 200, 'accountant can read procurement report');

await as('owner');
const seededOverview = await call('GET', '/api/procurement/overview');
check(seededOverview.suppliers_count >= 4 && seededOverview.overdue_count === 2 && seededOverview.open_orders_count === 2, 'seeded overview summary is coherent', JSON.stringify({ s: seededOverview.suppliers_count, o: seededOverview.overdue_count, po: seededOverview.open_orders_count }));

// ---------- 2. Suppliers CRUD ----------
const supA = await call('POST', '/api/suppliers', {
  name: `مورد اختبار ألف ${suffix}`, contact_name: 'أ. اختبار', phone: '01000000001', email: 'alpha@test.com',
  category: 'اختبار', payment_terms: 15, tax_number: 'TAX-1', address: 'القاهرة', opening_balance: 500, notes: 'مورد اختبار'
});
check(/^SUP-\d{3,}$/.test(supA.code) && supA.id > 0, 'supplier created with SUP code', supA.code);
const supB = await call('POST', '/api/suppliers', { name: `مورد اختبار باء ${suffix}`, payment_terms: 0, opening_balance: 0 });
const supIdA = supA.id, supIdB = supB.id;

const dupSup = await raw('POST', '/api/suppliers', { name: `مورد اختبار ألف ${suffix}` });
check(dupSup.status === 409 && dupSup.data.code === 'duplicate_supplier', 'duplicate supplier name blocked (409)');
check((await raw('POST', '/api/suppliers', { name: ' ' })).status === 400, 'supplier name required');
check((await raw('POST', '/api/suppliers', { name: `مورد بريد ${suffix}`, email: 'not-an-email' })).status === 400, 'invalid email rejected');
check((await raw('POST', '/api/suppliers', { name: `مورد مهلة ${suffix}`, payment_terms: 200 })).status === 400, 'payment terms out of range rejected');
check((await raw('POST', '/api/suppliers', { name: `مورد رصيد ${suffix}`, opening_balance: -5 })).status === 400, 'negative opening balance rejected');

let supList = await call('GET', `/api/suppliers?search=${encodeURIComponent(suffix)}`);
check(supList.length >= 2 && supList.some((s) => s.id === supIdA) && supList.some((s) => s.id === supIdB) && supList.every((s) => s.is_active), 'search returns the new suppliers');
const onlyA = await call('GET', `/api/suppliers?search=${encodeURIComponent('اختبار ألف ' + suffix)}`);
check(onlyA.length === 1 && onlyA[0].balance === 500, 'new supplier balance equals opening balance');
const dueList = await call('GET', '/api/suppliers?status=due');
check(dueList.some((s) => s.id === supIdA) && !dueList.some((s) => s.id === supIdB), 'due filter includes supplier with opening balance only');
const catList = await call('GET', `/api/suppliers?category=${encodeURIComponent('اختبار')}`);
check(catList.some((s) => s.id === supIdA), 'category filter works');

const updA = await call('PATCH', `/api/suppliers/${supIdA}`, { contact_name: 'أ. اختبار محدث', payment_terms: 30 });
const detA0 = await supplierDetail(supIdA);
check(detA0.supplier.contact_name === 'أ. اختبار محدث' && detA0.supplier.payment_terms === 30 && detA0.supplier.name.includes(suffix), 'supplier update saves changed fields without clobbering the rest');
check(detA0.statement.length === 1 && detA0.statement[0].type === 'opening' && detA0.statement[0].balance === 500, 'opening balance appears as first statement line');

// deactivate / reactivate
await call('PATCH', `/api/suppliers/${supIdB}`, { is_active: false });
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdB, items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'inactive supplier cannot receive new purchase orders');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdB, items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'inactive supplier cannot receive new direct invoices');
await call('PATCH', `/api/suppliers/${supIdB}`, { is_active: true });

// ---------- 3. Purchase orders lifecycle ----------
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, items: [] })).status === 400, 'order without items rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, items: [{ product_id: pidX, qty: 0, unit_cost: 10 }] })).status === 400, 'zero quantity rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, items: [{ product_id: pidX, qty: 2, unit_cost: 0 }] })).status === 400, 'zero cost rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, items: [{ product_id: pidX, qty: 2, unit_cost: 10 }, { product_id: pidX, qty: 3, unit_cost: 10 }] })).status === 400, 'duplicate product lines rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, items: [{ product_id: pidX, qty: 2, unit_cost: 10, expiry_date: '2020-01-01' }] })).status === 400, 'expired expiry date rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, order_date: addDaysStr(today, 2), items: [{ product_id: pidX, qty: 2, unit_cost: 10 }] })).status === 400, 'future order date rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: supIdA, order_date: today, expected_date: addDaysStr(today, -1), items: [{ product_id: pidX, qty: 2, unit_cost: 10 }] })).status === 400, 'expected date before order date rejected');
check((await raw('POST', '/api/procurement/orders', { supplier_id: 999999, items: [{ product_id: pidX, qty: 2, unit_cost: 10 }] })).status === 400, 'unknown supplier rejected');

const po1 = await call('POST', '/api/procurement/orders', {
  supplier_id: supIdA, order_date: today, expected_date: addDaysStr(today, 7), notes: 'طلب اختبار',
  items: [{ product_id: pidX, qty: 10, unit_cost: 20, expiry_date: expX }, { product_id: pidY, qty: 5, unit_cost: 30, expiry_date: expY }]
});
check(/^PO-\d{4}-\d{4}$/.test(po1.number) && po1.subtotal === 350, 'PO number format and subtotal', `${po1.number} / ${po1.subtotal}`);
let poD = await call('GET', `/api/procurement/orders/${po1.id}`);
check(poD.order.status === 'draft' && poD.items.length === 2 && poD.items[0].product_name.includes('أ'), 'draft order detail includes items and product names');

const po1u = await call('PATCH', `/api/procurement/orders/${po1.id}`, {
  items: [{ product_id: pidX, qty: 10, unit_cost: 20, expiry_date: expX }, { product_id: pidY, qty: 5, unit_cost: 32, expiry_date: expY }], notes: 'تعديل الطلب'
});
check(po1u.subtotal === 360, 'editing a draft order recomputes subtotal', String(po1u.subtotal));

await call('POST', `/api/procurement/orders/${po1.id}/send`);
poD = await call('GET', `/api/procurement/orders/${po1.id}`);
check(poD.order.status === 'ordered' && !!poD.order.ordered_at && poD.order.notes === 'تعديل الطلب', 'order sent → ordered with timestamp');
const resend = await raw('POST', `/api/procurement/orders/${po1.id}/send`);
check(resend.status === 409 && resend.data.code === 'po_state', 'cannot send an order twice');
const patchLocked = await raw('PATCH', `/api/procurement/orders/${po1.id}`, { notes: 'بعد الإرسال' });
check(patchLocked.status === 409 && patchLocked.data.code === 'po_locked', 'ordered PO cannot be edited');
const [oiX, oiY] = poD.items.map((i) => i.id);

// partial receipt
check((await raw('POST', `/api/procurement/orders/${po1.id}/receive`, { items: [{ order_item_id: oiX, qty: 0 }, { order_item_id: oiY, qty: 0 }] })).status === 400, 'receipt with all zero quantities rejected');
check((await raw('POST', `/api/procurement/orders/${po1.id}/receive`, { items: [{ order_item_id: oiX, qty: 11 }] })).status === 409, 'receiving more than ordered is blocked (409)');
check((await raw('POST', `/api/procurement/orders/${po1.id}/receive`, { items: [{ order_item_id: oiX, qty: 4, expiry_date: '2020-02-02' }] })).status === 400, 'receipt with expired expiry date rejected');

const r1 = await call('POST', `/api/procurement/orders/${po1.id}/receive`, {
  supplier_invoice_no: `INV-PO-${suffix}`, discount: 0, tax: 0, notes: 'استلام أول',
  items: [{ order_item_id: oiX, qty: 4, expiry_date: expX }, { order_item_id: oiY, qty: 0 }]
});
check(r1.total === 80 && r1.order_status === 'partially_received', 'partial receipt creates an 80 EGP invoice and keeps PO partially_received', JSON.stringify(r1));
poD = await call('GET', `/api/procurement/orders/${po1.id}`);
check(poD.items[0].received_qty === 4 && poD.items[0].remaining === 6 && poD.items[1].received_qty === 0, 'received quantity tracked per order line');
let pX = await productById(pidX), pY = await productById(pidY);
check(pX.stock_qty === 4 && pX.cost_price === 20 && pX.expiry_date === expX, 'receipt adds stock, updates cost and expiry of X', JSON.stringify({ q: pX.stock_qty, c: pX.cost_price, e: pX.expiry_date }));
check(pY.stock_qty === 0, 'zero-received line did not change Y stock');
let inv1 = await call('GET', `/api/procurement/invoices/${r1.invoice_id}`);
check(inv1.invoice.status === 'unpaid' && inv1.invoice.balance === 80 && inv1.invoice.order_id === po1.id && inv1.items.length === 1, 'partial receipt invoice detail is unpaid with balance 80');
let movX = await call('GET', `/api/inventory/movements?product_id=${pidX}&limit=5`);
check(movX[0].type === 'purchase' && movX[0].qty === 4 && movX[0].reference === r1.number && movX[0].unit_cost === 20, 'stock movement purchase recorded with invoice reference');

const dupInvNo = await raw('POST', `/api/procurement/invoices`, { supplier_id: supIdA, supplier_invoice_no: `INV-PO-${suffix}`, items: [{ product_id: pidX, qty: 1, unit_cost: 20 }] });
check(dupInvNo.status === 409 && dupInvNo.data.code === 'duplicate_supplier_invoice', 'duplicate supplier invoice number for the same supplier blocked');

const r2 = await call('POST', `/api/procurement/orders/${po1.id}/receive`, {
  supplier_invoice_no: `INV-PO2-${suffix}`, discount: 10, tax: 7,
  items: [{ order_item_id: oiX, qty: 6 }, { order_item_id: oiY, qty: 5, unit_cost: 32 }]
});
check(r2.total === 277 && r2.order_status === 'received', 'final receipt applies discount/tax (277) and marks PO received', JSON.stringify(r2));
poD = await call('GET', `/api/procurement/orders/${po1.id}`);
check(poD.order.status === 'received' && poD.order.received_pct === 100 && poD.invoices.length === 2, 'received PO shows 100% and links both invoices');
pX = await productById(pidX); pY = await productById(pidY);
check(pX.stock_qty === 10, 'X stock equals total received (10)');
check(pY.stock_qty === 5 && pY.cost_price === 32 && pY.expiry_date === expY, 'Y received with overridden unit cost 32 and order expiry');
check((await raw('POST', `/api/procurement/orders/${po1.id}/receive`, { items: [{ order_item_id: oiX, qty: 1 }] })).status === 409, 'cannot receive a fully received PO');
check((await raw('POST', `/api/procurement/orders/${po1.id}/cancel`, { reason: 'سبب' })).status === 409, 'fully received PO cannot be cancelled');

// cancel flows
const poCancel = await call('POST', '/api/procurement/orders', { supplier_id: supIdB, items: [{ product_id: pidZ, qty: 3, unit_cost: 9 }] });
check((await raw('POST', `/api/procurement/orders/${poCancel.id}/cancel`, { reason: '' })).status === 400, 'cancel requires a reason');
await call('POST', `/api/procurement/orders/${poCancel.id}/cancel`, { reason: 'تغيير المورد' });
const poC = await call('GET', `/api/procurement/orders/${poCancel.id}`);
check(poC.order.status === 'cancelled' && poC.order.cancel_reason === 'تغيير المورد' && !!poC.order.cancelled_at, 'draft PO cancelled with reason');
check((await raw('POST', `/api/procurement/orders/${poCancel.id}/cancel`, { reason: 'مرة أخرى' })).status === 409, 'cancelled PO cannot be cancelled again');
check((await raw('POST', `/api/procurement/orders/${poCancel.id}/send`)).status === 409, 'cancelled PO cannot be sent');
check((await raw('POST', `/api/procurement/orders/${poCancel.id}/receive`, { items: [{ order_item_id: 1, qty: 1 }] })).status === 409, 'cancelled PO cannot be received');
const poListOpen = await call('GET', '/api/procurement/orders?status=open');
check(!poListOpen.some((o) => o.id === poCancel.id) && poListOpen.some((o) => o.id === po1.id || o.status === 'draft'), 'open orders filter keeps only draft/ordered/partial');
const poListCancelled = await call('GET', '/api/procurement/orders?status=cancelled');
check(poListCancelled.some((o) => o.id === poCancel.id), 'cancelled filter works');

// ---------- 4. Direct purchase invoices ----------
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, items: [] })).status === 400, 'direct invoice without items rejected');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, invoice_date: addDaysStr(today, 1), items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'future invoice date rejected');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, invoice_date: today, due_date: addDaysStr(today, -1), items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'due date before invoice date rejected');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, discount: 600, items: [{ product_id: pidX, qty: 10, unit_cost: 15 }, { product_id: pidY, qty: 10, unit_cost: 25 }] })).status === 400, 'discount larger than subtotal rejected');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, tax: -5, items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'negative tax rejected');
check((await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, discount: 10, items: [{ product_id: pidX, qty: 1, unit_cost: 10 }] })).status === 400, 'zero total invoice rejected');

const dInv = await call('POST', '/api/procurement/invoices', {
  supplier_id: supIdA, supplier_invoice_no: `DIR-${suffix}`, invoice_date: today, discount: 20, tax: 13, notes: 'فاتورة مباشرة',
  items: [{ product_id: pidX, qty: 20, unit_cost: 15, expiry_date: addDaysStr(today, 90) }, { product_id: pidY, qty: 10, unit_cost: 25 }]
});
check(dInv.total === 543 && /^PUR-\d{4}-\d{4}$/.test(dInv.number), 'direct invoice total: 550 − 20 + 13 = 543', JSON.stringify(dInv));
let invD = await call('GET', `/api/procurement/invoices/${dInv.id}`);
check(invD.invoice.subtotal === 550 && invD.invoice.discount === 20 && invD.invoice.tax === 13 && invD.invoice.due_date === addDaysStr(today, 30), 'invoice amounts and due date follow supplier terms', JSON.stringify(invD.invoice));
check(invD.items.length === 2 && invD.items[0].returnable === 20 && invD.invoice.status === 'unpaid', 'invoice items list with returnable quantities');
pX = await productById(pidX); pY = await productById(pidY);
check(pX.stock_qty === 30 && pX.cost_price === 15 && pY.stock_qty === 15 && pY.cost_price === 25, 'direct invoice updates stock and cost', JSON.stringify({ x: [pX.stock_qty, pX.cost_price], y: [pY.stock_qty, pY.cost_price] }));
let supAd = await supplierDetail(supIdA);
check(supAd.balance === 1400 && supAd.totals.opening_balance === 500 && supAd.totals.invoiced === 900 && supAd.totals.paid === 0, 'supplier A balance = 500 opening + 80 + 277 + 543 = 1400', JSON.stringify({ b: supAd.balance, inv: supAd.totals.invoiced }));
const invCountA = supAd.invoices.filter((i) => i.status !== 'voided').length;
check(invCountA === 3 && supAd.totals.invoiced === 900, 'supplier A has three open-cycle invoices totalling 900 (80 + 277 + 543)', JSON.stringify(supAd.totals));

// same supplier invoice number on another supplier is allowed
const dInvB = await call('POST', '/api/procurement/invoices', {
  supplier_id: supIdB, supplier_invoice_no: `DIR-${suffix}`, items: [{ product_id: pidY, qty: 10, unit_cost: 20 }]
});
check(dInvB.total === 200, 'same supplier invoice number is allowed for a different supplier');
const dupDir = await raw('POST', '/api/procurement/invoices', { supplier_id: supIdA, supplier_invoice_no: `dir-${suffix}`, items: [{ product_id: pidX, qty: 1, unit_cost: 15 }] });
check(dupDir.status === 409 && dupDir.data.code === 'duplicate_supplier_invoice', 'duplicate check is case-insensitive for supplier invoice numbers');

// invoice list filters
const invAll = await call('GET', `/api/procurement/invoices?supplier_id=${supIdA}`);
check(invAll.length === 3 && invAll.every((i) => i.supplier_id === supIdA) && invAll.some((i) => i.number === dInv.number), 'invoice list supplier filter');
const invOverdueSeed = await call('GET', '/api/procurement/invoices?status=overdue');
check(invOverdueSeed.length >= 2 && invOverdueSeed.every((i) => i.overdue && i.balance > 0), 'overdue filter returns overdue open invoices');
const invSearch = await call('GET', `/api/procurement/invoices?search=${encodeURIComponent(`DIR-${suffix}`)}`);
check(invSearch.length === 2, 'invoice search matches supplier invoice number across suppliers');

// ---------- 5. Supplier payments ----------
await as('accountant');
const curReg = await call('GET', '/api/finance/register/current');
check(curReg.session?.id === openSessionId, 'register is open before cash payment tests');
check((await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 0, method: 'cash' })).status === 400, 'zero payment rejected');
check((await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 10, method: 'crypto' })).status === 400, 'invalid payment method rejected');
check((await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 10, method: 'cash', payment_date: addDaysStr(today, 1) })).status === 400, 'future payment date rejected');
check((await raw('POST', '/api/procurement/payments', { supplier_id: supIdB, invoice_id: dInv.id, amount: 10, method: 'cash' })).status === 400, 'invoice must belong to the selected supplier');
const overPay = await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 543.5, method: 'cash' });
check(overPay.status === 400, 'overpayment on an invoice rejected', JSON.stringify(overPay.data));

const pay1 = await call('POST', '/api/procurement/payments', {
  supplier_id: supIdA, invoice_id: dInv.id, amount: 200, method: 'cash', reference: 'CASH-1', notes: 'دفعة نقدية'
});
check(/^SP-\d{4}-\d{4}$/.test(pay1.number) && pay1.invoice.status === 'partially_paid' && pay1.invoice.paid_total === 200 && pay1.supplier_balance === 1200, 'cash partial payment 200 → partially_paid, supplier balance 1200', JSON.stringify({ i: pay1.invoice.status, p: pay1.invoice.paid_total, b: pay1.supplier_balance }));
check(pay1.expense_id == null, 'cash supplier settlement does not create an operating expense', JSON.stringify(pay1));
const exp1 = await call('GET', `/api/finance/expenses?from=${today}&to=${today}`);
check(!exp1.some((e) => e.description && e.description.includes(pay1.number)), 'cash supplier settlement is excluded from operating expenses', JSON.stringify(exp1));
const regAfter = await call('GET', '/api/finance/register/current');
check(regAfter.summary.expected_cash === close2(expectedCashBefore - 200), 'register expected cash decreased by the supplier payment', `${expectedCashBefore} -> ${regAfter.summary.expected_cash}`);
const movements = await call('GET', `/api/procurement/payments?supplier_id=${supIdA}&method=cash&from=${today}&to=${today}`);
check(movements.length === 1 && movements[0].id === pay1.id && movements[0].invoice_number === dInv.number, 'payment list filters by supplier/method/date and shows invoice number');

// Close the register: cash payments must be blocked, transfers still allowed.
const closed = await call('POST', '/api/finance/register/close', { counted_cash: regAfter.summary.expected_cash, notes: 'إقفال اختبار' });
check(closed.session?.status === 'closed' && closed.session?.difference === 0, 'register closed for the cash test', JSON.stringify(closed).slice(0, 160));
const cashClosed = await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 50, method: 'cash' });
check(cashClosed.status === 400 && cashClosed.data.code === 'register_closed', 'cash payment blocked while register is closed', `status=${cashClosed.status}`);
const pay2 = await call('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 343, method: 'transfer', reference: 'TRF-TEST-2' });
check(pay2.invoice.status === 'paid' && pay2.invoice.paid_total === 543 && pay2.supplier_balance === 857, 'transfer payment settles the rest of the invoice → paid (supplier balance 857)', JSON.stringify({ st: pay2.invoice.status, paid: pay2.invoice.paid_total, bal: pay2.supplier_balance }));
check(pay2.expense_id == null, 'bank transfer supplier settlement does not create an operating expense', JSON.stringify(pay2));
const exp2 = await call('GET', `/api/finance/expenses?from=${today}&to=${today}`);
check(!exp2.some((e) => e.description && e.description.includes(pay2.number)), 'bank transfer supplier settlement is excluded from operating expenses', JSON.stringify(exp2));
await as('owner');
reg = await call('POST', '/api/finance/register/open', { opening_balance: 500 });
check(reg.session?.status === 'open', 'register reopened for remaining tests');

await as('accountant');
const paidAgain = await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, invoice_id: dInv.id, amount: 1, method: 'transfer' });
check(paidAgain.status === 409 && paidAgain.data.code === 'invoice_settled', 'paid invoice rejects further payments');
const onAccOver = await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, amount: 999999, method: 'transfer' });
check(onAccOver.status === 400, 'on-account payment cannot exceed supplier balance');
const supC = (await (async () => { await as('owner'); const s = await call('POST', '/api/suppliers', { name: `مورد اختبار جيم ${suffix}` }); await as('accountant'); return s; })());
const noBal = await raw('POST', '/api/procurement/payments', { supplier_id: supC.id, amount: 10, method: 'transfer' });
check(noBal.status === 409 && noBal.data.code === 'no_balance_due', 'on-account payment rejected when supplier has nothing due', `status=${noBal.status} ${JSON.stringify(noBal.data)}`);

// settle supplier A's remaining balance (the three PO/direct invoices still open: 80 + 277 + opening 500)
let aNow = await supplierDetail(supIdA);
const remainingA = aNow.balance;
const onAcc = await call('POST', '/api/procurement/payments', { supplier_id: supIdA, amount: remainingA, method: 'cash', payment_date: today, reference: 'SETTLE-A' });
check(onAcc.invoice === null && onAcc.supplier_balance === 0, 'on-account cash payment settles the whole supplier balance', JSON.stringify({ paid: remainingA, after: onAcc.supplier_balance }));
aNow = await supplierDetail(supIdA);
check(aNow.balance === 0 && aNow.totals.paid === 543 + remainingA && aNow.totals.paid === 1400, 'statement paid total includes invoice and on-account payments (1400)', JSON.stringify(aNow.totals));
const settledOnAcc = await raw('POST', '/api/procurement/payments', { supplier_id: supIdA, amount: 1, method: 'cash' });
check(settledOnAcc.status === 409 && settledOnAcc.data.code === 'no_balance_due', 'settled supplier rejects further on-account payments');

// ---------- 6. Purchase returns ----------
await as('owner');
const invDDetail = await call('GET', `/api/procurement/invoices/${dInv.id}`);
const lineX = invDDetail.items.find((i) => i.product_id === pidX);
const lineY = invDDetail.items.find((i) => i.product_id === pidY);
const retUrl = `/api/procurement/invoices/${dInv.id}/returns`;
check((await raw('POST', retUrl, { items: [] })).status === 400, 'return without lines rejected');
check((await raw('POST', retUrl, { reason: '', items: [{ invoice_item_id: lineX.id, qty: 1 }] })).status === 400, 'return without reason rejected');
check((await raw('POST', retUrl, { reason: 'سبب', return_date: addDaysStr(today, 1), items: [{ invoice_item_id: lineX.id, qty: 1 }] })).status === 400, 'future return date rejected');
check((await raw('POST', retUrl, { reason: 'سبب', items: [{ invoice_item_id: lineX.id, qty: 1 }, { invoice_item_id: lineX.id, qty: 1 }] })).status === 400, 'duplicate return line rejected');
check((await raw('POST', retUrl, { reason: 'سبب', items: [{ invoice_item_id: lineX.id, qty: 21 }] })).status === 409, 'returning more than purchased is blocked');

// force insufficient stock for X: stock is 30, returnable is 20, drop stock to 15
await call('POST', '/api/inventory/movements', { product_id: pidX, type: 'adjustment', qty: -15, notes: 'اختبار نقص المخزون' });
const lowStockRet = await raw('POST', retUrl, { reason: 'تالف', items: [{ invoice_item_id: lineX.id, qty: 20 }] });
check(lowStockRet.status === 409 && lowStockRet.data.code === 'insufficient_stock', 'return blocked when current stock is not enough', `status=${lowStockRet.status}`);
await call('POST', '/api/inventory/movements', { product_id: pidX, type: 'adjustment', qty: 15, notes: 'إعادة الاختبار' });

const ret1 = await call('POST', retUrl, { reason: 'تلف في العبوات', items: [{ invoice_item_id: lineX.id, qty: 10 }] });
check(/^SR-\d{4}-\d{4}$/.test(ret1.number) && ret1.total === 150 && ret1.invoice.returned_total === 150, 'partial return 10 × 15 = 150 recorded', JSON.stringify({ n: ret1.number, t: ret1.total, r: ret1.invoice.returned_total }));
pX = await productById(pidX);
check(pX.stock_qty === 20, 'return decreased X stock from 30 to 20', String(pX.stock_qty));
movX = await call('GET', `/api/inventory/movements?product_id=${pidX}&limit=3`);
check(movX[0].type === 'purchase_return' && movX[0].qty === -10 && movX[0].reference === ret1.number, 'return writes a negative purchase_return stock movement');
let invDAfter = await call('GET', `/api/procurement/invoices/${dInv.id}`);
check(invDAfter.invoice.status === 'paid' && invDAfter.invoice.balance === -150 && invDAfter.returns.length === 1 && invDAfter.items.find((i) => i.id === lineX.id).returned_qty === 10, 'paid invoice keeps paid status after return; balance −150 = supplier credit', JSON.stringify({ st: invDAfter.invoice.status, b: invDAfter.invoice.balance }));
let aAfterRet = await supplierDetail(supIdA);
check(aAfterRet.balance === -150, 'supplier A balance turns negative (credit) after return', String(aAfterRet.balance));
const ov = await call('GET', '/api/procurement/overview');
check(ov.credit_total >= 150 && ov.payable_total === close2(ov.suppliers.reduce((s, x) => s + (x.balance > 0.005 ? x.balance : 0), 0)), 'overview credit total reflects supplier credit; payable matches positive balances', JSON.stringify({ credit: ov.credit_total, payable: ov.payable_total }));

// full return on a clean invoice (supplier B, 10 × 20 = 200)
const invBDetail = await call('GET', `/api/procurement/invoices/${dInvB.id}`);
const lineBY = invBDetail.items[0];
const retB = await call('POST', `/api/procurement/invoices/${dInvB.id}/returns`, { reason: 'إرجاع كامل', items: [{ invoice_item_id: lineBY.id, qty: 10 }] });
check(retB.total === 200 && retB.invoice.status === 'returned' && retB.invoice.returned_total === 200, 'full return marks invoice returned', JSON.stringify({ st: retB.invoice.status, r: retB.invoice.returned_total }));
check((await productById(pidY)).stock_qty === 15, 'Y stock drops from 25 to 15 after full return of the 10 bought');
check((await raw('POST', `/api/procurement/invoices/${dInvB.id}/returns`, { reason: 'مزيد', items: [{ invoice_item_id: lineBY.id, qty: 1 }] })).status === 409, 'returning again after full return is blocked');
const supBd = await supplierDetail(supIdB);
check(supBd.balance === 0 && supBd.invoices.find((i) => i.id === dInvB.id).status === 'returned', 'supplier B balance back to zero after full return');
// invoice with a returned item cannot be voided
const voidReturned = await raw('POST', `/api/procurement/invoices/${dInv.id}/void`, { reason: 'محاولة إلغاء' });
check(voidReturned.status === 409 && voidReturned.data.code === 'invoice_has_payments', 'paid invoice cannot be voided');

// ---------- 7. Invoice void ----------
// PO-linked invoice: create a received PO for Z, then void its invoice and confirm PO state + stock roll back.
const poV = await call('POST', '/api/procurement/orders', { supplier_id: supIdB, items: [{ product_id: pidZ, qty: 6, unit_cost: 7 }] });
await call('POST', `/api/procurement/orders/${poV.id}/send`);
const poVDet = await call('GET', `/api/procurement/orders/${poV.id}`);
const rV = await call('POST', `/api/procurement/orders/${poV.id}/receive`, { items: [{ order_item_id: poVDet.items[0].id, qty: 6 }] });
check(rV.total === 42, 'PO for Z fully received (42)');
let pZ = await productById(pidZ);
check(pZ.stock_qty === 6 && pZ.cost_price === 7, 'Z stock 6 after receipt');
check((await raw('POST', `/api/procurement/invoices/${rV.invoice_id}/void`, { reason: '' })).status === 400, 'void requires a reason');
const voided = await call('POST', `/api/procurement/invoices/${rV.invoice_id}/void`, { reason: 'فاتورة خاطئة' });
check(voided.invoice.status === 'voided' && voided.invoice.void_reason === 'فاتورة خاطئة' && !!voided.invoice.voided_at, 'unpaid invoice with no returns is voided');
pZ = await productById(pidZ);
check(pZ.stock_qty === 0, 'void reversed Z stock back to 0', String(pZ.stock_qty));
const movZ = await call('GET', `/api/inventory/movements?product_id=${pidZ}&limit=4`);
check(movZ[0].type === 'purchase_return' && movZ[0].qty === -6 && movZ[0].reference === `VOID-${voided.invoice.number}`, 'void writes a reversed stock movement referenced VOID-…', JSON.stringify(movZ[0]));
const poVAfter = await call('GET', `/api/procurement/orders/${poV.id}`);
check(poVAfter.order.status === 'ordered' && poVAfter.items[0].received_qty === 0 && poVAfter.order.received_value === 0, 'void rolls the PO back to ordered with zero received qty', JSON.stringify({ st: poVAfter.order.status, r: poVAfter.items[0].received_qty }));
check((await raw('POST', `/api/procurement/invoices/${rV.invoice_id}/void`, { reason: 'مرة ثانية' })).status === 409, 'voiding twice is blocked');
check((await raw('POST', '/api/procurement/payments', { supplier_id: supIdB, invoice_id: rV.invoice_id, amount: 5, method: 'transfer' })).status === 409, 'voided invoice rejects payments');
check((await raw('POST', `/api/procurement/invoices/${rV.invoice_id}/returns`, { reason: 'مرتجع', items: [{ invoice_item_id: 1, qty: 1 }] })).status === 409, 'voided invoice rejects returns');
const supBAfterVoid = await supplierDetail(supIdB);
check(supBAfterVoid.balance === 0 && !supBAfterVoid.invoices.some((i) => i.id === rV.invoice_id && i.status !== 'voided'), 'voided invoice excluded from supplier balance and open invoices');

// void blocked when stock was consumed
const dInvZ = await call('POST', '/api/procurement/invoices', { supplier_id: supIdB, items: [{ product_id: pidZ, qty: 8, unit_cost: 9 }] });
await call('POST', '/api/inventory/movements', { product_id: pidZ, type: 'adjustment', qty: -3, notes: 'استهلاك اختبار' });
const voidLow = await raw('POST', `/api/procurement/invoices/${dInvZ.id}/void`, { reason: 'إلغاء' });
check(voidLow.status === 409 && voidLow.data.code === 'insufficient_stock', 'void blocked when current stock is less than purchased quantity', `status=${voidLow.status}`);

// returned (unpaid) invoice cannot be voided either
await as('owner');
const dInvZ2 = await call('POST', '/api/procurement/invoices', { supplier_id: supC.id, items: [{ product_id: pidY, qty: 4, unit_cost: 18 }] });
const z2Detail = await call('GET', `/api/procurement/invoices/${dInvZ2.id}`);
await call('POST', `/api/procurement/invoices/${dInvZ2.id}/returns`, { reason: 'مرتجع جزئي', items: [{ invoice_item_id: z2Detail.items[0].id, qty: 1 }] });
const voidHasRet = await raw('POST', `/api/procurement/invoices/${dInvZ2.id}/void`, { reason: 'إلغاء' });
check(voidHasRet.status === 409 && voidHasRet.data.code === 'invoice_has_returns', 'invoice with returns cannot be voided (409 invoice_has_returns)', JSON.stringify(voidHasRet.data));
const payRet = await call('POST', '/api/procurement/payments', { supplier_id: supC.id, invoice_id: dInvZ2.id, amount: 54, method: 'transfer' });
check(payRet.invoice.status === 'paid' && payRet.invoice.total === 72 && payRet.invoice.returned_total === 18 && payRet.invoice.paid_total === 54, 'payment respects returned_total (72 − 18 = 54)', JSON.stringify({ st: payRet.invoice.status, paid: payRet.invoice.paid_total }));

// ---------- 8. Statement, overview & report consistency ----------
await as('owner');
const stA = await supplierDetail(supIdA);
const lastLine = stA.statement[stA.statement.length - 1];
check(close2(stA.totals.opening_balance + stA.totals.invoiced - stA.totals.returned - stA.totals.paid) === stA.balance && lastLine.balance === stA.balance, 'statement running balance ends at supplier balance', JSON.stringify({ calc: close2(stA.totals.opening_balance + stA.totals.invoiced - stA.totals.returned - stA.totals.paid), bal: stA.balance, last: lastLine.balance }));
check(stA.statement.every((e, i, arr) => i === 0 || arr[i - 1].date <= e.date), 'statement lines are sorted chronologically');
check(stA.statement.some((e) => e.type === 'opening') && stA.statement.some((e) => e.type === 'return') && stA.statement.some((e) => e.type === 'payment'), 'statement includes opening, return and payment lines');
const payRetLine = stA.statement.find((e) => e.type === 'payment' && e.ref === pay2.number);
check(!!payRetLine && payRetLine.desc.includes(dInv.number), 'statement payment line references the settled invoice');

const ov2 = await call('GET', '/api/procurement/overview');
const allSup = await call('GET', '/api/suppliers');
check(ov2.payable_total === close2(allSup.reduce((s, x) => s + (x.balance > 0.005 ? x.balance : 0), 0)), 'overview payable_total equals sum of positive supplier balances');
check(ov2.credit_total === close2(allSup.reduce((s, x) => s + (x.balance < -0.005 ? -x.balance : 0), 0)), 'overview credit_total equals sum of supplier credits');
check(ov2.overdue_total === close2(allSup.reduce((s, x) => s + x.overdue_amount, 0)), 'overview overdue_total equals supplier overdue amounts');
check(ov2.payable_total > 0 && ov2.overdue_count >= 2 && Array.isArray(ov2.low_stock) && ov2.low_stock.length > 0 && Array.isArray(ov2.open_orders), 'overview returns payables, overdue count, low stock and open orders');

const repAll = await call('GET', `/api/procurement/report?from=2020-01-01&to=${today}`);
const invsAll = await call('GET', '/api/procurement/invoices?from=2020-01-01&to=' + today);
// list is limited to 300 and includes all statuses; report excludes voided invoices
const nonVoid = invsAll.filter((i) => i.status !== 'voided');
check(repAll.totals.purchases === sumBy(nonVoid, (i) => i.total) && repAll.totals.invoices_count === nonVoid.length, 'report purchases equal non-voided invoices in range', JSON.stringify({ rep: repAll.totals.purchases, list: sumBy(nonVoid, (i) => i.total), rc: repAll.totals.invoices_count, lc: nonVoid.length }));
check(repAll.totals.subtotal === sumBy(nonVoid, (i) => i.subtotal) && repAll.totals.discounts === sumBy(nonVoid, (i) => i.discount) && repAll.totals.tax === sumBy(nonVoid, (i) => i.tax), 'report subtotal/discount/tax reconcile with invoices');
const allPays = await call('GET', '/api/procurement/payments');
check(repAll.totals.payments_total === sumBy(allPays, (p) => p.amount) && repAll.totals.payments_count === allPays.length, 'report payments equal all recorded payments', JSON.stringify({ r: repAll.totals.payments_total, l: sumBy(allPays, (p) => p.amount) }));
const monthRep = await call('GET', `/api/procurement/report?from=${today.slice(0, 7)}-01&to=${today}`);
check(repAll.trend.length === 6 && repAll.trend[5].month === today.slice(0, 7) && repAll.trend[5].purchases === monthRep.totals.purchases && sumBy(repAll.trend, (t) => t.purchases) === repAll.totals.purchases, 'report trend ends with the current month and reconciles with totals', JSON.stringify({ trend: sumBy(repAll.trend, (t) => t.purchases), total: repAll.totals.purchases, month: monthRep.totals.purchases }));
check(Array.isArray(repAll.by_supplier) && repAll.by_supplier.some((s) => s.id === supIdA) && Array.isArray(repAll.top_products) && repAll.top_products.length > 0, 'report breaks down by supplier and top products');
const agingSum = close2(Object.values(repAll.aging).reduce((s, b) => s + b.amount, 0));
const openInvAll = (await call('GET', '/api/procurement/invoices?status=open')).filter((i) => i.balance > 0.005);
check(agingSum === sumBy(openInvAll, (i) => i.balance), 'aging buckets sum equals open invoice balances', JSON.stringify({ agingSum, open: sumBy(openInvAll, (i) => i.balance) }));
check(repAll.totals.payables_total === ov2.payable_total, 'report payables_total matches overview payable_total');
check((await raw('GET', '/api/procurement/report?from=2026-12-31&to=2026-01-01')).status === 400, 'reversed report range rejected');

// supplier with activity cannot change opening balance
const openEdit = await raw('PATCH', `/api/suppliers/${supIdA}`, { opening_balance: 999 });
check(openEdit.status === 409 && openEdit.data.code === 'supplier_has_activity', 'opening balance locked once supplier has activity');

// ---------- 9. Audit trail ----------
const auditLog = await call('GET', '/api/audit?limit=200');
const actions = new Set((auditLog.logs || auditLog.rows || auditLog).map?.((l) => l.action) || []);
for (const a of ['supplier.created', 'supplier.updated', 'po.created', 'po.ordered', 'po.received', 'po.cancelled', 'purchase_invoice.created', 'purchase_invoice.voided', 'supplier_payment.created', 'purchase_return.created']) {
  check(actions.has(a), `audit log contains ${a}`);
}

console.log(`\n${checks - failures}/${checks} checks passed${failures ? ` — ${failures} FAILED` : ''}`);
process.exit(failures ? 1 : 0);
