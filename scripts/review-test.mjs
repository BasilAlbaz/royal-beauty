// Run only through the disposable isolated test harness.
const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');
let token = '';
let failures = 0;
let checks = 0;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDaysStr = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
const weekdayIdx = (s) => (new Date(s + 'T12:00:00').getDay() + 1) % 7;
const hm = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
const close2 = (n) => Math.round(Number(n) * 100) / 100;
const round2 = close2;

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
async function login(username) {
  token = '';
  const r = await raw('POST', '/api/auth/login', { username, password: 'royal123' });
  token = r.cookieToken;
  if (!token) throw new Error(`login ${username} did not set a session cookie`);
}
async function approveRefund(id) {
  await login('accountant');
  const result = await call('POST', `/api/finance/refunds/${id}/approve`, {});
  await login('owner');
  return result;
}

// ---------- 0. Setup ----------
await login('owner');
const reg = await call('GET', '/api/finance/register/current');
if (!reg?.session) await call('POST', '/api/finance/register/open', { opening_balance: 500 });
const settings = await call('GET', '/api/settings');
const workingDays = Array.isArray(settings.working_days) ? settings.working_days : [0, 1, 2, 3, 4];
const closeMin = hm(settings.close_time || '22:00');
const openMin = hm(settings.open_time || '10:00');
const { services } = await call('GET', '/api/services');
const employees = await call('GET', '/api/employees');
const activeEmp = Object.fromEntries(employees.filter((e) => e.is_active).map((e) => [e.id, e]));
const today = ymd(new Date());
const suffix = String(Date.now()).slice(-6);

const cust = await call('POST', '/api/customers', {
  full_name: `عميلة اختبار المراجعة ${suffix}`,
  phone: '012' + String(Math.floor(10000000 + Math.random() * 89999999)),
  source: 'walk_in'
});
const custId = cust.id;

function openDates(count = 21) {
  const out = [];
  for (let i = 0; i < 40 && out.length < count; i++) {
    const d = addDaysStr(today, i);
    if (workingDays.includes(weekdayIdx(d))) out.push(d);
  }
  return out;
}

// ---------- 1. Client dues after a full refund must be zero (not phantom debt) ----------
const svcA = services.find((s) => s.is_active && s.price >= 100 && s.employee_ids.some((id) => activeEmp[id]));
const empA = svcA.employee_ids.find((id) => activeEmp[id]);
const invA = await call('POST', '/api/invoices', {
  customer_id: custId,
  items: [{ item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }],
  payments: [{ method: 'cash', amount: svcA.price }]
});
check(invA.status === 'paid' && Math.abs(invA.paid_total - svcA.price) < 0.01, 'setup invoice fully paid');
let cView = await call('GET', `/api/customers/${custId}`);
check(Math.abs(cView.customer.dues) < 0.01, 'dues are zero right after full payment', `dues=${cView.customer.dues}`);

const refundA = await call('POST', `/api/invoices/${invA.id}/refunds`, {
  reason: 'اختبار استرداد كامل', method: 'cash', items: [{ item_id: invA.items[0].id, qty: 1 }]
});
check(refundA.refund.status === 'pending' && refundA.invoice.status === 'paid', 'refund is pending and has no financial effect before approval');
const refundAApproved = await approveRefund(refundA.refund.id);
check(refundAApproved.invoice.status === 'refunded', 'invoice status refunded after separate approval', refundAApproved.invoice.status);
check(Math.abs(refundAApproved.invoice.paid_total) < 0.01 && Math.abs(refundAApproved.invoice.refunded_total - invA.total) < 0.01,
  'paid_total zeroed and refunded_total recorded after approval', `paid=${refundAApproved.invoice.paid_total} refunded=${refundAApproved.invoice.refunded_total}`);
cView = await call('GET', `/api/customers/${custId}`);
check(Math.abs(cView.customer.dues) < 0.01, 'dues stay zero after full refund (no phantom debt)', `dues=${cView.customer.dues}`);
check(Math.abs(cView.customer.total_spent) < 0.01, 'total_spent is net of refunds', `total_spent=${cView.customer.total_spent}`);

// ---------- 1b. Partial and full refunds preserve tax and close revenue/dues ----------
const originalTaxRate = settings.tax_rate;
await call('PATCH', '/api/settings', { tax_rate: 10 });
const taxInvoice = await call('POST', '/api/invoices', {
  customer_id: custId,
  items: [
    { item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 },
    { item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }
  ],
  payments: [{ method: 'cash', amount: close2(svcA.price * 2 * 1.1) }]
});
check(Math.abs(taxInvoice.items.reduce((sum, item) => sum + Number(item.tax_snapshot), 0) - taxInvoice.tax_total) < 0.01,
  'line tax snapshots sum exactly to invoice tax', `lines=${taxInvoice.items.map((item) => item.tax_snapshot)} total=${taxInvoice.tax_total}`);
const reportBeforeTaxRefund = await call('GET', `/api/reports?from=${today}&to=${today}`);
const duplicateLineRefund = await call('POST', `/api/invoices/${taxInvoice.id}/refunds`, {
  reason: 'اختبار تكرار بند', method: 'cash',
  items: [{ item_id: taxInvoice.items[0].id, qty: 1 }, { item_id: taxInvoice.items[0].id, qty: 1 }]
}, 400);
check(!!duplicateLineRefund?.error, 'duplicate refund line quantity is rejected before changing balances');
const afterDuplicateRefund = await call('GET', `/api/invoices/${taxInvoice.id}`);
check(afterDuplicateRefund.refunded_total === 0 && afterDuplicateRefund.items[0].refunded_qty === 0, 'rejected duplicate refund leaves invoice and stock effects unchanged');

const partialTaxRefund = await call('POST', `/api/invoices/${taxInvoice.id}/refunds`, {
  reason: 'اختبار استرداد جزئي شامل الضريبة', method: 'cash',
  items: [{ item_id: taxInvoice.items[0].id, qty: 1 }]
});
const firstTaxLine = taxInvoice.items[0];
const firstExpectedRefund = close2(firstTaxLine.net_total + firstTaxLine.tax_snapshot);
check(Math.abs(partialTaxRefund.refund.amount - firstExpectedRefund) < 0.01
  && Math.abs(partialTaxRefund.refund.items[0].tax_amount - firstTaxLine.tax_snapshot) < 0.01,
  'partial refund includes its allocated tax share', `refund=${partialTaxRefund.refund.amount} expected=${firstExpectedRefund}`);
const partialTaxApproved = await approveRefund(partialTaxRefund.refund.id);
check(Math.abs(partialTaxApproved.invoice.paid_total - (taxInvoice.total - firstExpectedRefund)) < 0.01
  && Math.abs(partialTaxApproved.invoice.refunded_total - firstExpectedRefund) < 0.01,
  'approved partial tax refund preserves the remaining settled balance', `paid=${partialTaxApproved.invoice.paid_total} refunded=${partialTaxApproved.invoice.refunded_total}`);
cView = await call('GET', `/api/customers/${custId}`);
check(Math.abs(cView.customer.dues) < 0.01, 'partial refund on a fully paid invoice does not create phantom dues');
const reportAfterPartialTaxRefund = await call('GET', `/api/reports?from=${today}&to=${today}`);
check(Math.abs(reportBeforeTaxRefund.summary.tax_collected - reportAfterPartialTaxRefund.summary.tax_collected - firstTaxLine.tax_snapshot) < 0.01,
  'tax collected report decreases by the refunded tax portion');

const fullTaxRefund = await call('POST', `/api/invoices/${taxInvoice.id}/refunds`, {
  reason: 'استكمال اختبار الاسترداد الكامل', method: 'cash',
  items: [{ item_id: taxInvoice.items[1].id, qty: 1 }]
});
const fullTaxApproved = await approveRefund(fullTaxRefund.refund.id);
check(fullTaxApproved.invoice.status === 'refunded'
  && Math.abs(fullTaxApproved.invoice.paid_total) < 0.01
  && Math.abs(fullTaxApproved.invoice.refunded_total - taxInvoice.total) < 0.01,
  'approved full tax-inclusive refund closes paid/refunded totals exactly', `paid=${fullTaxApproved.invoice.paid_total} refunded=${fullTaxApproved.invoice.refunded_total} total=${taxInvoice.total}`);
const reportAfterFullTaxRefund = await call('GET', `/api/reports?from=${today}&to=${today}`);
const fullRefundTaxDelta = close2(reportAfterFullTaxRefund.summary.tax_collected
  - (reportBeforeTaxRefund.summary.tax_collected - taxInvoice.tax_total));
const fullRefundRevenueDelta = close2(reportAfterFullTaxRefund.summary.revenue_ex_tax
  - (reportBeforeTaxRefund.summary.revenue_ex_tax - taxInvoice.total + taxInvoice.tax_total));
check(Math.abs(fullRefundTaxDelta) <= 0.01 && Math.abs(fullRefundRevenueDelta) <= 0.01,
  'full refund reverses both tax and the invoice pre-tax revenue',
  `tax delta=${fullRefundTaxDelta} revenue delta=${fullRefundRevenueDelta}`);
await call('PATCH', '/api/settings', { tax_rate: originalTaxRate });

// ---------- 2. Invoice linked to an appointment must match booked services & specialists ----------
const dates = openDates();
let chainChoice = null;
for (const d of dates.filter((date) => date > today)) {
  const r = await raw('GET', `/api/appointments/slots?date=${d}&items=${svcA.id}:${empA},${svcA.id}:${empA}`);
  if (r.status === 200 && r.data.slots && r.data.slots.length) { chainChoice = { date: d, slot: r.data.slots[0] }; break; }
}
check(!!chainChoice, 'found a free two-session chain for the appointment-invoice test');
const booking = await call('POST', '/api/appointments', {
  customer_id: custId,
  start_at: chainChoice.slot.start_at,
  items: [{ service_id: svcA.id, employee_id: empA }, { service_id: svcA.id, employee_id: empA }]
});
check(booking.items.length === 2, 'booking has two appointment items', `items=${booking.items.length}`);
await call('POST', `/api/appointments/${booking.id}/status`, { status: 'arrived' });

// 2a. Wrong service line for the linked booking must be rejected
const svcB = services.find((s) => s.id !== svcA.id && s.is_active && s.employee_ids.some((id) => activeEmp[id]) && s.id !== svcA.id);
const empB = svcB.employee_ids.find((id) => activeEmp[id]);
const badSvc = await call('POST', '/api/invoices', {
  customer_id: custId, appointment_id: booking.id,
  items: [{ item_type: 'service', ref_id: svcB.id, employee_id: empB, qty: 1 }],
  payments: []
}, 400);
check(badSvc?.code === 'appointment_item_mismatch', 'wrong service line rejected with appointment_item_mismatch', `code=${badSvc?.code}`);

// 2b. Wrong specialist for a booked service must be rejected
const altEmp = svcA.employee_ids.find((id) => activeEmp[id] && id !== empA);
if (altEmp) {
  const badEmp = await call('POST', '/api/invoices', {
    customer_id: custId, appointment_id: booking.id,
    items: [{ item_type: 'service', ref_id: svcA.id, employee_id: altEmp, qty: 1 },
            { item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }],
    payments: []
  }, 400);
  check(badEmp?.code === 'appointment_item_mismatch', 'wrong specialist for booked service rejected', `code=${badEmp?.code}`);
}

// 2c. Missing a booked service must be rejected
const missing = await call('POST', '/api/invoices', {
  customer_id: custId, appointment_id: booking.id,
  items: [{ item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }],
  payments: []
}, 400);
check(missing?.code === 'appointment_items_missing', 'missing booked service rejected with appointment_items_missing', `code=${missing?.code}`);

// 2d. A non-integer quantity on a booked service must be rejected
const decQty = await call('POST', '/api/invoices', {
  customer_id: custId, appointment_id: booking.id,
  items: [{ item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1.5 },
          { item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }],
  payments: []
}, 400);
check(decQty?.code === 'invalid_quantity', 'decimal service quantity rejected', `code=${decQty?.code}`);

// ---------- 3. Reports: arrived / started / completed must be separate counts ----------
const dayAppts = await call('GET', `/api/appointments?from=${chainChoice.date}&to=${chainChoice.date}`);
const actualArrived = dayAppts.filter((a) => ['arrived', 'in_progress', 'completed'].includes(a.status)).length;
const actualCompleted = dayAppts.filter((a) => a.status === 'completed').length;
const dRep = await call('GET', `/api/reports?from=${chainChoice.date}&to=${chainChoice.date}`);
check(dRep.summary.arrived === actualArrived, 'report arrived count equals real showed-up appointments', `report=${dRep.summary.arrived} actual=${actualArrived}`);
check(dRep.summary.completed === actualCompleted && dRep.summary.completed_appointments === actualCompleted,
  'report completed count equals only truly completed appointments', `report=${dRep.summary.completed}/${dRep.summary.completed_appointments} actual=${actualCompleted}`);
check(dRep.summary.arrived >= 1 && dRep.summary.completed < dRep.summary.arrived,
  'waiting (arrived, not completed) appointment is not counted as completed', `arrived=${dRep.summary.arrived} completed=${dRep.summary.completed}`);

// 4. Correct invoice for the booking succeeds and completes the appointment
const bookedUnitPrice = Number(booking.items[0].price);
await call('PATCH', `/api/services/${svcA.id}`, { ...svcA, price: close2(svcA.price * 1.2) });
const paid2 = close2(bookedUnitPrice * 2);
const goodInv = await call('POST', '/api/invoices', {
  customer_id: custId, appointment_id: booking.id,
  items: [{ item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 },
          { item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 1 }],
  payments: [{ method: 'cash', amount: paid2 }]
});
check(goodInv.status === 'paid' && goodInv.items.length === 2, 'matching invoice for the booking is created and paid', `status=${goodInv.status}`);
check(goodInv.items.every((item) => Number(item.unit_price) === bookedUnitPrice),
  'invoice preserves each service price quoted when the appointment was booked',
  `invoice=${goodInv.items.map((item) => item.unit_price)} booking=${bookedUnitPrice}`);
await call('PATCH', `/api/services/${svcA.id}`, { ...svcA, price: svcA.price });
const bookingAfter = await call('GET', `/api/appointments/${booking.id}`);
check(bookingAfter.status === 'completed', 'appointment completed after invoicing', `status=${bookingAfter.status}`);

// ---------- 5. Package & service quantities must be integers ----------
const pkgs = await call('GET', '/api/packages');
const pkg = pkgs.find((p) => p.is_active);
const badPkg = await call('POST', '/api/invoices', {
  customer_id: custId, items: [{ item_type: 'package', ref_id: pkg.id, qty: 1.5 }], payments: []
}, 400);
check(badPkg?.code === 'invalid_quantity', 'decimal package quantity rejected', `code=${badPkg?.code}`);
const fractionalPackageSessions = await call('POST', '/api/packages', {
  name: `باقة جلسات عشرية ${suffix}`, price: 1000, validity_days: 90,
  items: [{ service_id: svcA.id, sessions: 1.5 }]
}, 400);
check(!!fractionalPackageSessions?.error, 'fractional package session count is rejected rather than rounded');
await call('POST', '/api/packages', {
  name: `باقة صلاحية عشرية ${suffix}`, price: 1000, validity_days: 90.5,
  items: [{ service_id: svcA.id, sessions: 1 }]
}, 400);
const zeroServiceQty = await call('POST', '/api/invoices', {
  customer_id: custId, items: [{ item_type: 'service', ref_id: svcA.id, employee_id: empA, qty: 0 }], payments: []
}, 400);
check(!!zeroServiceQty?.error, 'explicit zero service quantity is rejected instead of defaulting to one');

// ---------- 6. COGS uses cost snapshots (product sale + service consumables) ----------
const products = await call('GET', '/api/inventory/products');
const prod = products.find((p) => p.is_active && p.kind === 'retail' && p.stock_qty > 5 && p.cost_price > 0 && p.sale_price > 0);
const repBefore = await call('GET', `/api/reports?from=${today}&to=${today}`);
const productInvoice = await call('POST', '/api/invoices', {
  customer_id: custId, items: [{ item_type: 'product', ref_id: prod.id, qty: 2 }],
  payments: [{ method: 'cash', amount: prod.sale_price * 2 }]
});
const repAfterSale = await call('GET', `/api/reports?from=${today}&to=${today}`);
check(Math.abs((repAfterSale.summary.cogs - repBefore.summary.cogs) - prod.cost_price * 2) < 0.02,
  'product sale adds exactly the two-unit cost snapshot to COGS', `delta=${round2(repAfterSale.summary.cogs - repBefore.summary.cogs)} expected=${prod.cost_price * 2}`);
await call('PATCH', `/api/inventory/products/${prod.id}`, { cost_price: close2(prod.cost_price * 3) });
const repAfterCost = await call('GET', `/api/reports?from=${today}&to=${today}`);
check(Math.abs(repAfterCost.summary.cogs - repAfterSale.summary.cogs) < 0.02,
  'historic product COGS unchanged after product cost changes', `before=${repAfterSale.summary.cogs} after=${repAfterCost.summary.cogs}`);
const partialProductRefund = await call('POST', `/api/invoices/${productInvoice.id}/refunds`, {
  reason: 'اختبار مرتجع جزئي', method: 'cash', items: [{ item_id: productInvoice.items[0].id, qty: 1 }]
});
check(Math.abs(partialProductRefund.refund.items[0].restock_qty - 1) < 0.01 && partialProductRefund.refund.status === 'pending', 'partial product refund request stores only the selected unit until approved');
await approveRefund(partialProductRefund.refund.id);
const repAfterPartialProductRefund = await call('GET', `/api/reports?from=${today}&to=${today}`);
check(Math.abs((repAfterPartialProductRefund.summary.cogs - repAfterCost.summary.cogs) + prod.cost_price) < 0.02,
  'partial product refund reverses the original unit cost snapshot, not current cost');
const fullProductRefund = await call('POST', `/api/invoices/${productInvoice.id}/refunds`, {
  reason: 'اختبار المرتجع الكامل', method: 'cash', items: [{ item_id: productInvoice.items[0].id, qty: 1 }]
});
const fullProductRefundApproved = await approveRefund(fullProductRefund.refund.id);
const repAfterFullProductRefund = await call('GET', `/api/reports?from=${today}&to=${today}`);
check(Math.abs((repAfterFullProductRefund.summary.cogs - repAfterPartialProductRefund.summary.cogs) + prod.cost_price) < 0.02
  && fullProductRefundApproved.invoice.status === 'refunded',
'full product refund reverses remaining original COGS and closes invoice');
await call('PATCH', `/api/inventory/products/${prod.id}`, { cost_price: prod.cost_price });

const svcCons = services.find((s) => s.is_active && s.consumables?.length && s.consumables.every((c) => {
  const p = products.find((x) => x.id === c.product_id); return p && p.cost_price > 0;
}) && s.employee_ids.some((id) => activeEmp[id]));
if (svcCons) {
  const consEmp = svcCons.employee_ids.find((id) => activeEmp[id]);
  const expectedConsCost = close2(svcCons.consumables.reduce((sum, c) => sum + c.qty * products.find((x) => x.id === c.product_id).cost_price, 0));
  const beforeCons = await raw('GET', `/api/reports?from=${today}&to=${today}`);
  await call('POST', '/api/invoices', {
    customer_id: custId, items: [{ item_type: 'service', ref_id: svcCons.id, employee_id: consEmp, qty: 1 }],
    payments: [{ method: 'cash', amount: svcCons.price }]
  });
  const afterCons = await raw('GET', `/api/reports?from=${today}&to=${today}`);
  check(Math.abs((afterCons.data.summary.cogs - beforeCons.data.summary.cogs) - expectedConsCost) < 0.02,
    'service consumption adds exactly the consumables cost snapshot to COGS', `delta=${round2(afterCons.data.summary.cogs - beforeCons.data.summary.cogs)} expected=${expectedConsCost}`);
  const firstCons = svcCons.consumables[0];
  const consProd = products.find((x) => x.id === firstCons.product_id);
  await call('PATCH', `/api/inventory/products/${consProd.id}`, { cost_price: close2(consProd.cost_price * 4) });
  const afterConsCost = await raw('GET', `/api/reports?from=${today}&to=${today}`);
  check(Math.abs(afterConsCost.data.summary.cogs - afterCons.data.summary.cogs) < 0.02,
    'historic consumption COGS unchanged after consumable cost changes', `before=${afterCons.data.summary.cogs} after=${afterConsCost.data.summary.cogs}`);
  await call('PATCH', `/api/inventory/products/${consProd.id}`, { cost_price: consProd.cost_price });
}

// ---------- 7. block_end (duration + buffer) must respect closing time & shift ----------
// Find the active specialist whose shift ends latest, and a qualified service with a buffer that ends exactly at closing time.
let lateEmp = null, lateEnd = -1;
for (const e of Object.values(activeEmp)) {
  for (const sh of e.shifts) {
    const end = hm(sh.end_time);
    if (end > lateEnd) { lateEnd = end; lateEmp = { emp: e, end, start: hm(sh.start_time) }; }
  }
}
const lateSvc = services.find((s) => s.is_active && s.buffer_min > 0 && s.employee_ids.includes(lateEmp.emp.id)
  && closeMin - s.duration_min >= lateEmp.start && closeMin - s.duration_min >= openMin);
check(!!lateSvc, 'found a service with buffer ending exactly at closing time for the late-booking test');
if (lateSvc) {
  const startMin = closeMin - lateSvc.duration_min;
  const startHM = `${pad(Math.floor(startMin / 60))}:${pad(startMin % 60)}`;
  let lateResult = null;
  for (const d of dates.filter((date) => date > today)) {
    const r = await raw('POST', '/api/appointments', {
      customer_id: custId,
      start_at: `${d}T${startHM}:00`,
      items: [{ service_id: lateSvc.id, employee_id: lateEmp.emp.id }]
    });
    if (r.status === 409 && r.data?.code === 'override_reason_required') { lateResult = { d, ok: true }; break; }
    if (r.status === 409 && r.data?.code === 'slot_conflict') continue; // specialist already busy that evening; try another day
    lateResult = { d, ok: false, status: r.status, code: r.data?.code, id: r.data?.id };
    break;
  }
  check(lateResult?.ok === true, 'booking whose buffer passes closing time requires an override reason', JSON.stringify(lateResult));
  if (lateResult?.ok) {
    const withReason = await raw('POST', '/api/appointments', {
      customer_id: custId,
      start_at: `${lateResult.d}T${startHM}:00`,
      items: [{ service_id: lateSvc.id, employee_id: lateEmp.emp.id }],
      override_reason: 'اختبار استثناء ساعات العمل'
    });
    checks++;
    const item = withReason.data?.items?.[0];
    const okOverride = withReason.status === 200 && item && item.block_end > `${lateResult.d}T${pad(Math.floor(closeMin / 60))}:${pad(closeMin % 60)}:00`;
    if (!okOverride) { failures++; console.log('FAIL [assert] override booking allowed with reason and records block_end past closing', JSON.stringify(withReason.data).slice(0, 250)); }
    else console.log('PASS [assert] override booking allowed with explicit reason and records block_end past closing');
  }

  // Extend only the disposable test employee's shifts so the reschedule reaches
  // the center-hours guard rather than failing first on specialist availability.
  const rescheduleEmp = await call('POST', '/api/employees', {
    full_name: `اختبار إعادة الجدولة ${suffix}`, title: 'اختبار',
    commission_type: 'none', commission_value: 0, base_salary: 0, is_active: true,
    shifts: workingDays.map((weekday) => ({ weekday, start_time: '08:00', end_time: '23:59' })),
    service_ids: [lateSvc.id]
  });
  let rescheduleCase = null;
  for (const d of dates) {
    const slotsForReschedule = await raw('GET', `/api/appointments/slots?date=${d}&items=${lateSvc.id}:${rescheduleEmp.id}`);
    if (slotsForReschedule.status !== 200 || !slotsForReschedule.data.slots?.length) continue;
    const created = await raw('POST', '/api/appointments', {
      customer_id: custId, start_at: slotsForReschedule.data.slots[0].start_at,
      items: [{ service_id: lateSvc.id, employee_id: rescheduleEmp.id }]
    });
    if (created.status !== 200) continue;
    const rescheduled = await raw('POST', `/api/appointments/${created.data.id}/reschedule`, {
      start_at: `${d}T${startHM}:00`
    });
    const unchanged = await raw('GET', `/api/appointments/${created.data.id}`);
    rescheduleCase = {
      rejectedOutsideHours: rescheduled.status === 409 && rescheduled.data?.code === 'outside_hours',
      startUnchanged: unchanged.data?.start_at === created.data.start_at,
      status: rescheduled.status,
      code: rescheduled.data?.code
    };
    break;
  }
  check(rescheduleCase?.rejectedOutsideHours && rescheduleCase?.startUnchanged,
    'reschedule whose service block_end crosses center closing is rejected without changing the original booking',
    JSON.stringify(rescheduleCase));
}

console.log(`\n${failures ? `${failures} FAILURE(S)` : 'ALL REVIEW REGRESSION TESTS PASSED'} (${checks} checks)`);
process.exit(failures ? 1 : 0);
