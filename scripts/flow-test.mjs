// Run only through the disposable isolated test harness.
const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');
let token = '';
let lastLoginToken = '';
let failures = 0;
let checks = 0;

function tokenFromResponse(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) { const m = /(?:^|,\s*)rb_session=([^;]+)/.exec(c || ''); if (m && m[1]) return decodeURIComponent(m[1]); }
  return '';
}

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDaysStr = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };

async function call(method, path, body, expect = 200) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (path === '/api/auth/login' && res.ok) lastLoginToken = tokenFromResponse(res);
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
  const ok = Array.isArray(expect) ? expect.includes(res.status) : res.status === expect;
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} → ${res.status}${ok ? '' : ` (expected ${expect}) ${txt.slice(0, 300)}`}`);
  return data;
}
function check(cond, label, extra = '') {
  checks++;
  if (!cond) { failures++; console.log(`FAIL [assert] ${label} ${extra}`); } else console.log(`PASS [assert] ${label}`);
}
async function login(username) {
  token = '';
  const r = await call('POST', '/api/auth/login', { username, password: 'royal123' });
  token = lastLoginToken;
  if (!token) throw new Error(`login ${username} did not set a session cookie`);
  return r;
}

// ---------- 1. owner login & setup ----------
await login('owner');
const servicesRes = await call('GET', '/api/services');
const svc = servicesRes.services.find((s) => s.is_active && s.employee_ids.length > 0 && !s.name.includes('باقة'));
const empId = svc.employee_ids[0];
console.log('Using service:', svc.id, svc.name, '| emp:', empId, '| price:', svc.price, '| dur:', svc.duration_min);
const suffix = String(Date.now()).slice(-6);
const newCust = await call('POST', '/api/customers', { full_name: 'عميلة اختبار تدفق', phone: '012' + String(Math.floor(10000000 + Math.random() * 89999999)), source: 'walk_in' });
const custId = newCust.id;
check(!!custId, 'customer created id=' + custId);

// ---------- 2. slots & appointment ----------
let date = addDaysStr(ymd(new Date()), 2);
let slots = await call('GET', `/api/appointments/slots?date=${date}&items=${svc.id}:${empId}`);
while (slots.closed || !slots.slots.length) { date = addDaysStr(date, 1); slots = await call('GET', `/api/appointments/slots?date=${date}&items=${svc.id}:${empId}`); }
const slot = slots.slots[Math.min(2, slots.slots.length - 1)];
console.log('Picked slot:', slot.start_at, '→', slot.end_at);
const apptBody = { customer_id: custId, start_at: slot.start_at, items: [{ service_id: svc.id, employee_id: empId }], source: 'phone', deposit: { amount: 100, method: 'cash' } };
const appt = await call('POST', '/api/appointments', apptBody);
check(appt.id && appt.status === 'confirmed', 'appointment created ' + appt.code + ' status=' + appt.status);
check(appt.deposit_total === 100, 'deposit recorded 100', 'got ' + appt.deposit_total);

// conflict check BR-01
const conflict = await call('POST', '/api/appointments', apptBody, 409);
check(conflict.code === 'slot_conflict' || /متاح/.test(conflict.error || ''), 'overlap blocked (409)', JSON.stringify(conflict).slice(0, 160));

// ---------- 3. status flow ----------
await call('POST', `/api/appointments/${appt.id}/status`, { status: 'arrived' });
await call('POST', `/api/appointments/${appt.id}/status`, { status: 'in_progress' });
const badStatus = await call('POST', `/api/appointments/${appt.id}/status`, { status: 'completed' }, 400);
check(!!badStatus.error, 'cannot mark completed directly');

// ---------- 4. POS context + issue invoice with deposit applied + cash remainder ----------
const posCtx = await call('GET', `/api/pos/context?appointment_id=${appt.id}`);
check(posCtx.register.open === true, 'register open');
const ai = appt.items[0];
const price = Number(ai.price);
const pay = Math.max(0, Math.round((price - 100) * 100) / 100);
const invBody = {
  customer_id: custId, appointment_id: appt.id, request_id: 'flow-' + suffix,
  items: [{ item_type: 'service', ref_id: svc.id, employee_id: empId, qty: 1, appointment_item_id: ai.id }],
  payments: pay > 0 ? [{ method: 'cash', amount: pay }] : []
};
const inv = await call('POST', '/api/invoices', invBody);
check(inv.number && inv.status === 'paid', 'invoice issued ' + inv.number + ' status=' + inv.status, `total=${inv.total} paid=${inv.paid_total}`);
check(Number(inv.paid_total) === price, 'paid total equals price (deposit applied)', `${inv.paid_total} vs ${price}`);
const types = inv.payments.map((p) => p.type).sort().join(',');
check(types.includes('deposit_applied'), 'deposit_applied payment exists: ' + types);
// idempotency
const invAgain = await call('POST', '/api/invoices', invBody);
check(invAgain.id === inv.id, 'request_id idempotency returns same invoice');
const apptAfter = await call('GET', `/api/appointments/${appt.id}`);
check(apptAfter.status === 'completed', 'appointment completed after invoice');
const dupInv = await call('POST', '/api/invoices', { ...invBody, request_id: 'dup-' + suffix }, 409);
check(dupInv.code === 'already_invoiced', 'duplicate invoice for same appointment blocked');

// ---------- 5. refund ----------
await call('POST', '/api/auth/login', { username: 'accountant', password: 'royal123' });
token = lastLoginToken;
if (!token) throw new Error('login accountant did not set a session cookie');
const ref = await call('POST', `/api/invoices/${inv.id}/refunds`, { reason: 'اختبار استرداد', method: 'cash', items: [{ item_id: inv.items[0].id, qty: 1 }] });
check(ref.refund?.id && ref.refund.status === 'pending' && Number(ref.refund.amount) > 0, 'refund request created and held for approval ' + ref.refund?.number);
const selfApprove = await call('POST', `/api/finance/refunds/${ref.refund.id}/approve`, {}, 403);
check(selfApprove.code === 'self_approval_forbidden', 'refund requester cannot approve her own request');
await login('owner');
await call('POST', `/api/finance/refunds/${ref.refund.id}/approve`, {});
const invAfterRef = await call('GET', `/api/invoices/${inv.id}`);
check(invAfterRef.refunded_total > 0 && invAfterRef.status === 'refunded', 'invoice fully refunded', `refunded=${invAfterRef.refunded_total} status=${invAfterRef.status}`);
const collectRefunded = await call('POST', `/api/invoices/${inv.id}/payments`, { amount: 1, method: 'cash' }, 400);
check(collectRefunded.code === 'invoice_refunded', 'fully refunded invoice cannot be charged again');
const invAfterRejectedCollect = await call('GET', `/api/invoices/${inv.id}`);
check(invAfterRejectedCollect.status === 'refunded' && Number(invAfterRejectedCollect.paid_total) === 0, 'rejected collection preserves refunded invoice');
await login('owner');
const collectible = await call('POST', '/api/invoices', {
  customer_id: custId,
  allow_credit: true,
  items: [{ item_type: 'service', ref_id: svc.id, employee_id: empId, qty: 1 }]
});
check(collectible.id && collectible.status === 'unpaid', 'unpaid invoice remains eligible for later collection');
const partialCollection = await call('POST', `/api/invoices/${collectible.id}/payments`, { amount: 1, method: 'cash' });
check(partialCollection.status === 'partially_paid' && Number(partialCollection.paid_total) === 1, 'normal partial invoice collection remains available');

// ---------- 6. discount approval ----------
await login('owner');
const disc30 = { customer_id: custId, items: [{ item_type: 'service', ref_id: svc.id, employee_id: empId, qty: 1 }], invoice_discount: { type: 'percent', value: 30, reason: 'اختبار خصم' } };
const needApproval = await call('POST', '/api/invoices', disc30, 403);
check(needApproval.code === 'approval_required', 'discount over threshold requires approval', JSON.stringify(needApproval).slice(0, 140));
const discOk = await call('POST', '/api/invoices', { ...disc30, payments: [{ method: 'cash', amount: Math.round(Number(svc.price) * 0.7 * 100) / 100 }], approval: { username: 'owner', password: 'royal123' } });
check(discOk.id && discOk.approved_by, 'invoice with approved discount issued', `total=${discOk.total}`);
// receptionist cannot approve
await login('reception');
const badApprove = await call('POST', '/api/invoices', { ...disc30, payments: [{ method: 'cash', amount: Math.round(Number(svc.price) * 0.7 * 100) / 100 }], approval: { username: 'reception', password: 'royal123' } }, 403);
check(badApprove.code === 'discount_forbidden' || badApprove.code === 'invalid_approval' || !!badApprove.error, 'reception cannot self-approve discount: ' + badApprove.code);

// ---------- 7. package redemption ----------
await login('owner');
let redCtx = null, redCustId = null;
for (let id = 1; id <= 14; id++) {
  const c = await call('GET', `/api/pos/context?customer_id=${id}`);
  if (c.package_items && c.package_items.length) { redCtx = c; redCustId = id; break; }
}
check(!!redCtx, 'found customer with active package: ' + redCustId);
if (redCtx) {
  const pItem = redCtx.package_items[0];
  const svcForPkg = servicesRes.services.find((s) => s.id === pItem.service_id);
  const pEmp = svcForPkg.employee_ids[0];
  const before = pItem.used_sessions;
  const redInv = await call('POST', '/api/invoices', {
    customer_id: redCustId,
    items: [{ item_type: 'service', ref_id: pItem.service_id, employee_id: pEmp, qty: 1, redemption_item_id: pItem.id }]
  });
  check(Number(redInv.total) === 0 && redInv.status === 'paid', 'package redemption invoice zero-total paid', `total=${redInv.total} status=${redInv.status}`);
  const cAfter = await call('GET', `/api/pos/context?customer_id=${redCustId}`);
  const after = cAfter.package_items.find((x) => x.id === pItem.id);
  check(!after || after.used_sessions === before + 1, 'package session consumed', `before=${before} after=${after?.used_sessions}`);
  // reverse the redemption (credit note with zero cash) → session restored
  const redRef = await call('POST', `/api/invoices/${redInv.id}/refunds`, { reason: 'عكس استبدال جلسة', method: 'cash', items: [{ item_id: redInv.items[0].id, qty: 1 }] });
  check(!!redRef.refund?.id && redRef.refund.status === 'pending', 'redemption refund request created for approval ' + redRef.refund?.number);
  await login('accountant'); await call('POST', `/api/finance/refunds/${redRef.refund.id}/approve`, {}); await login('owner');
  const cAfter2 = await call('GET', `/api/pos/context?customer_id=${redCustId}`);
  const after2 = cAfter2.package_items.find((x) => x.id === pItem.id);
  check(!!after2 && after2.used_sessions === before, 'package session restored after reversal', `before=${before} now=${after2?.used_sessions}`);
}

// ---------- 8. retail stock block & product sale ----------
const catalog = await call('GET', '/api/pos/catalog');
const product = catalog.products.find((p) => p.stock_qty > 2);
const stockBefore = product.stock_qty;
const prodSale = await call('POST', '/api/invoices', { customer_id: custId, items: [{ item_type: 'product', ref_id: product.id, qty: 1 }], payments: [{ method: 'card', amount: product.sale_price }] });
check(prodSale.id && prodSale.status === 'paid', 'product sale ' + product.name);
const overStock = await call('POST', '/api/invoices', { customer_id: custId, items: [{ item_type: 'product', ref_id: product.id, qty: 999 }], payments: [{ method: 'card', amount: product.sale_price * 999 }] }, 409);
check(overStock.code === 'insufficient_product_stock', 'insufficient stock blocked');
const prodRef = await call('POST', `/api/invoices/${prodSale.id}/refunds`, { reason: 'اختبار إرجاع منتج', method: 'cash', items: [{ item_id: prodSale.items[0].id, qty: 1 }] });
check(!!prodRef.refund?.id && prodRef.refund.status === 'pending', 'product refund request created for approval');
await login('accountant'); await call('POST', `/api/finance/refunds/${prodRef.refund.id}/approve`, {}); await login('owner');
const catalogAfter = await call('GET', '/api/pos/catalog');
const productAfter = catalogAfter.products.find((p) => p.id === product.id);
check(productAfter.stock_qty === stockBefore, 'product refund restocked', `before=${stockBefore} after=${productAfter.stock_qty}`);

// ---------- 9. sell a package ----------
const pkg = (await call('GET', '/api/packages')).find((p) => p.is_active);
const salePkg = await call('POST', '/api/invoices', { customer_id: custId, items: [{ item_type: 'package', ref_id: pkg.id, qty: 1 }], payments: [{ method: 'cash', amount: pkg.price }] });
check(salePkg.id && salePkg.status === 'paid', 'package sold: ' + pkg.name);
const cpList = await call('GET', `/api/customers/${custId}/packages`);
check(cpList.packages.length >= 1 && cpList.packages[0].items.length >= 1, 'customer package created with items');

// ---------- 10. cancel appointment with deposit refund ----------
const date3 = date;
const slots2 = await call('GET', `/api/appointments/slots?date=${date3}&items=${svc.id}:${empId}`);
if (slots2.slots.length) {
  const slot2 = slots2.slots[slots2.slots.length - 1];
  const appt2 = await call('POST', '/api/appointments', { customer_id: custId, start_at: slot2.start_at, items: [{ service_id: svc.id, employee_id: empId }], deposit: { amount: 50, method: 'cash' } });
  check(appt2.id && appt2.deposit_total === 50, 'second appointment with deposit 50');
  const cancNoAction = await call('POST', `/api/appointments/${appt2.id}/cancel`, { final_status: 'cancelled', reason: 'اختبار' }, 400);
  check(!!cancNoAction.error, 'cancel with deposit requires deposit_action');
  const canc = await call('POST', `/api/appointments/${appt2.id}/cancel`, { final_status: 'cancelled', reason: 'اختبار', deposit_action: 'refund' });
  check(canc.status === 'cancelled', 'appointment cancelled with deposit refund', 'status=' + canc.status);
  const appt2Detail = await call('GET', `/api/appointments/${appt2.id}`);
  const refundPay = appt2Detail.payments.find((p) => p.type === 'deposit_refund');
  check(!!refundPay && Number(refundPay.amount) === -50, 'deposit refund payment -50 recorded');
}

// ---------- 11. register close & reopen ----------
const cur = await call('GET', '/api/finance/register/current');
if (cur.session) {
  const counted = cur.summary.expected_cash;
  const closed = await call('POST', '/api/finance/register/close', { counted_cash: counted, notes: 'إقفال اختبار' });
  check(closed.session.status === 'closed' && Number(closed.session.difference) === 0, 'register closed with zero variance');
  const reopened = await call('POST', '/api/finance/register/open', { opening_balance: 500 });
  check(reopened.session && reopened.session.status === 'open', 'register reopened with 500');
  const dupOpen = await call('POST', '/api/finance/register/open', { opening_balance: 100 }, 409);
  check(dupOpen.code === 'register_already_open', 'double open blocked');
}

// ---------- 12. reports reflect data ----------
const rep = await call('GET', '/api/reports');
check(rep.summary.refunds > 0, 'reports include refunds: ' + rep.summary.refunds);
const audit = await call('GET', '/api/audit?limit=5');
check(audit.length > 0, 'audit log populated');

console.log(`\n${failures ? `${failures} FAILURE(S)` : 'ALL FLOW TESTS PASSED'} (${checks} checks)`);
process.exit(failures ? 1 : 0);
