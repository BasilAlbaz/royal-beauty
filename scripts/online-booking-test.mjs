// Online booking (public page + reception inbox) invariants. Run only via the disposable isolated harness.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { resolveClientIp } from '../server/logic/online-booking.js';

const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');
const DB_FILE = path.join(process.env.RB_DATA_DIR, 'royal-beauty.db');

let token = '', checks = 0, failures = 0;
function tokenFromResponse(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) { const m = /(?:^|,\s*)rb_session=([^;]+)/.exec(c || ''); if (m && m[1]) return decodeURIComponent(m[1]); }
  return '';
}
async function raw(method, p, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data, cookieToken: tokenFromResponse(r) };
}
async function call(method, p, body, expected = 200) {
  const r = await raw(method, p, body);
  const ok = Array.isArray(expected) ? expected.includes(r.status) : r.status === expected;
  checks++; if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${p} -> ${r.status}${ok ? '' : ` expected ${expected} ${JSON.stringify(r.data).slice(0, 260)}`}`);
  return r.data;
}
function check(ok, label, detail = '') {
  checks++; if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [assert] ${label}${ok ? '' : ` ${detail}`}`);
}
const oldTrust = process.env.RB_TRUST_PROXY_HOPS;
delete process.env.RB_TRUST_PROXY_HOPS;
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '203.0.113.10' } }) === '10.0.0.5', 'proxy forwarding is ignored by default');
process.env.RB_TRUST_PROXY_HOPS = '1';
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '203.0.113.10' } }) === '203.0.113.10', 'trusted proxy resolves the real client IP');
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '198.51.100.99, 203.0.113.10' } }) === '203.0.113.10', 'spoofed leftmost X-Forwarded-For entry is not trusted');
check(resolveClientIp({ socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-real-ip': '203.0.113.11' } }) === '203.0.113.11', 'trusted proxy accepts x-real-ip');
if (oldTrust === undefined) delete process.env.RB_TRUST_PROXY_HOPS; else process.env.RB_TRUST_PROXY_HOPS = oldTrust;

async function login(username) {
  token = '';
  const r = await raw('POST', '/api/auth/login', { username, password: 'royal123' });
  if (r.status !== 200 || !r.cookieToken) throw Error(`login ${username}: ${JSON.stringify(r.data)}`);
  token = r.cookieToken;
}
function dbRun(sql, ...params) {
  const d = new DatabaseSync(DB_FILE);
  try { d.exec('PRAGMA busy_timeout = 3000'); d.prepare(sql).run(...params); } finally { d.close(); }
}
function dbGet(sql, ...params) {
  const d = new DatabaseSync(DB_FILE);
  try { d.exec('PRAGMA busy_timeout = 3000'); return d.prepare(sql).get(...params); } finally { d.close(); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtLocal = (d) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
function futureWorkingDate(minCalendarDays = 10) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  for (let i = minCalendarDays; i < 60; i++) {
    const c = new Date(d); c.setDate(d.getDate() + i);
    if ([0, 1, 2, 3, 4].includes((c.getDay() + 1) % 7)) return ymd(c);
  }
  throw new Error('no working day found');
}
function futureDayOfWeek(targetWd) {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  for (let i = 1; i < 20; i++) {
    const c = new Date(d); c.setDate(d.getDate() + i);
    if ((c.getDay() + 1) % 7 === targetWd) return ymd(c);
  }
  throw new Error('no day found');
}

let formToken = '';
async function refreshToken(waitMs = 2700) {
  const r = await raw('GET', '/api/public/booking/token');
  if (r.status !== 200 || !r.data?.token) throw Error('token fetch failed');
  formToken = r.data.token;
  if (waitMs) await sleep(waitMs);
  return formToken;
}

/* ---------- Setup: controlled service needing a single-resource group ---------- */
await login('owner');
const svcRes = await call('GET', '/api/services');
const categoryId = svcRes.categories[0].id;
const emps = await call('GET', '/api/employees');
const activeEmps = emps.filter((e) => e.is_active && (e.code === 'EMP-001' || e.code === 'EMP-002')).sort((a, b) => a.id - b.id);
check(activeEmps.length === 2, 'two seeded specialists available for online booking tests');
const [e1, e2] = activeEmps;

const grp = await call('POST', '/api/resources/groups', { name: 'مجموعة اختبار الحجز أونلاين', kind: 'room' });
await call('POST', '/api/resources', { group_id: grp.id, name: 'غرفة اختبار أونلاين', code: 'ONL-R1' });
const svcA = await call('POST', '/api/services', { name: 'خدمة اختبار أونلاين أ', category_id: categoryId, duration_min: 30, buffer_min: 5, price: 200, employee_ids: [e1.id, e2.id], consumables: [] });
const svcB = await call('POST', '/api/services', { name: 'خدمة اختبار أونلاين ب', category_id: categoryId, duration_min: 30, buffer_min: 5, price: 150, employee_ids: [e1.id, e2.id], consumables: [] });
await call('PUT', `/api/services/${svcA.id}/resources`, { requirements: [{ group_id: grp.id, quantity: 1 }] });
await call('PUT', `/api/services/${svcB.id}/resources`, { requirements: [{ group_id: grp.id, quantity: 1 }] });

/* ---------- Public info & catalogue ---------- */
token = '';
const info = await call('GET', '/api/public/booking/info');
check(info.enabled === true && info.max_services === 3 && info.hold_minutes === 60, 'public info exposes online booking policy defaults');
check(Array.isArray(info.working_days) && info.working_days.length === 5, 'public info exposes working days');
const pub = await call('GET', '/api/public/booking/services');
const pubServiceCount = pub.categories.reduce((a, c) => a + c.services.length, 0);
check(pub.categories.length >= 6 && pubServiceCount >= 28, 'public catalogue lists active services grouped by category');
const pubA = pub.categories.flatMap((c) => c.services).find((s) => s.id === svcA.id);
check(!!pubA && pubA.specialists.length === 2 && !('is_active' in pubA), 'public service entry lists qualified specialists only');

/* ---------- Slots: real resource-aware availability ---------- */
const date = futureWorkingDate(12);
const slotsRes = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(slotsRes.closed === false && slotsRes.slots.length > 0, 'public slots are returned for a future working day', JSON.stringify(slotsRes).slice(0, 200));
const firstSlot = slotsRes.slots[0];
check(firstSlot.items.length === 1 && firstSlot.items[0].employee_name && firstSlot.items[0].service_name && !('resource_ids' in firstSlot.items[0]), 'public slot hides internal resource ids and shows assigned specialist');
check(firstSlot.total_price === 200 && slotsRes.total_duration === 35, 'public slot exposes price and full duration including buffer');

const friday = futureDayOfWeek(6);
const closedSlots = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${friday}`);
check(closedSlots.closed === true && closedSlots.slots.length === 0, 'closed day (Friday) returns closed with no slots');
await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=2020-01-01`, undefined, 400);
const past = new Date(); past.setDate(past.getDate() - 1);
await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${ymd(past)}`, undefined, 400);
const far = new Date(); far.setDate(far.getDate() + 45);
// svcB not yet deactivated; far date may be a non-working day: force a working day beyond max advance.
let farWork = new Date(far); while (![0, 1, 2, 3, 4].includes((farWork.getDay() + 1) % 7)) farWork.setDate(farWork.getDate() + 1);
await call('GET', `/api/public/booking/slots?items=${svcB.id}&date=${ymd(farWork)}`, undefined, 400);
await call('GET', `/api/public/booking/slots?items=&date=${date}`, undefined, 400);

// Multi-service chain uses the single resource twice sequentially.
const chainSlots = await call('GET', `/api/public/booking/slots?items=${svcA.id},${svcB.id}&date=${date}`);
check(chainSlots.total_duration === 70 && chainSlots.slots.length > 0 && chainSlots.slots[0].items.length === 2, 'multi-service chain reserves the resource sequentially');
check(chainSlots.slots[0].total_price === 350, 'multi-service chain total price is the sum of services');
const chainEmpConsistent = chainSlots.slots.every((sl) => sl.items.length === 2 && sl.items[1].start_at >= sl.items[0].end_at);
check(chainEmpConsistent, 'chain items are sequential without overlap');

// Preferred specialist filter.
const prefRes = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}&employee_id=${e2.id}`);
check(prefRes.slots.length > 0 && prefRes.slots.every((sl) => sl.items[0].employee_id === e2.id), 'preferred specialist narrows public slots to that specialist');
await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}&employee_id=99999`, undefined, 400);
await call('GET', `/api/public/booking/slots?items=${svcA.id},${svcB.id}&date=${date}`, undefined, 200);
await call('GET', `/api/public/booking/slots?items=${svcA.id},${svcA.id}&date=${date}`, undefined, 400);

// Inactive service is not offered.
await login('owner');
const svcBBody = { name: 'خدمة اختبار أونلاين ب', category_id: categoryId, duration_min: 30, buffer_min: 5, price: 150, employee_ids: [e1.id, e2.id], consumables: [] };
await call('PATCH', `/api/services/${svcB.id}`, { ...svcBBody, is_active: false });
await call('GET', `/api/public/booking/slots?items=${svcB.id}&date=${date}`, undefined, 400);
await call('PATCH', `/api/services/${svcB.id}`, { ...svcBBody, is_active: true });
token = '';
const serviceNow = await raw('GET', '/api/public/booking/slots?items=' + svcB.id + '&date=' + date);
check(serviceNow.status === 200, 'reactivated service slots return again');

/* ---------- Create validation & anti-abuse ---------- */
const phone1 = '01012345671', phone2 = '01012345672', phone3 = '01012345673', phone4 = '01012345674', phone5 = '01012345675', phone6 = '01012345676';
const start1 = firstSlot.start_at;
function body(over = {}) {
  return {
    items: [svcA.id], start_at: start1, full_name: 'عميلة اختبار أونلاين', phone: phone1,
    email: 'online-test@example.com', notes: '', consent: true, website: '', form_token: formToken, ...over
  };
}
const rTok = await raw('GET', '/api/public/booking/token');
formToken = rTok.data.token;
await call('POST', '/api/public/booking', body({ form_token: '' }), 400);
await call('POST', '/api/public/booking', body({ form_token: formToken + 'x' }), 400);
const tooFast = await raw('POST', '/api/public/booking', body());
check(tooFast.status === 400 && tooFast.data.code === 'form_too_fast', 'immediate submission is rejected as too fast', JSON.stringify(tooFast.data));
await call('POST', '/api/public/booking', body({ website: 'http://spam.example' }), 400);
await sleep(2700);

let r = await raw('POST', '/api/public/booking', body({ phone: '12345' }));
check(r.status === 400 && r.data.code === 'invalid_phone', 'invalid phone is rejected', JSON.stringify(r.data));
r = await raw('POST', '/api/public/booking', body({ full_name: 'ا' }));
check(r.status === 400 && r.data.code === 'invalid_name', 'too-short name is rejected');
r = await raw('POST', '/api/public/booking', body({ consent: false }));
check(r.status === 400 && r.data.code === 'consent_required', 'missing consent is rejected');
const seededIds = svcRes.services.filter((s) => s.is_active && ![svcA.id, svcB.id].includes(s.id)).slice(0, 4).map((s) => s.id);
r = await raw('POST', '/api/public/booking', body({ items: seededIds }));
check(r.status === 400 && r.data.code === 'too_many_services', 'more than max services is rejected');
r = await raw('POST', '/api/public/booking', body({ items: [svcA.id, svcA.id] }));
check(r.status === 400 && r.data.code === 'duplicate_service', 'duplicate service in same request is rejected');
r = await raw('POST', '/api/public/booking', body({ items: [] }));
check(r.status === 400 && r.data.code === 'items_required', 'empty service list is rejected');
const notQualified = emps.find((e) => e.is_active && ![e1.id, e2.id].includes(e.id));
r = await raw('POST', '/api/public/booking', body({ preferred_employee_id: notQualified.id }));
check(r.status === 400 && r.data.code === 'not_qualified', 'unqualified preferred specialist is rejected');
r = await raw('POST', '/api/public/booking', body({ start_at: date + 'T03:00:00' }));
check(r.status === 409 && r.data.code === 'slot_conflict', 'outside-hours start is rejected as slot conflict', JSON.stringify(r.data));

/* ---------- Create booking #1 ---------- */
let res = await call('POST', '/api/public/booking', body());
let b1 = res.booking;
check(/^BK-\d{6}-[A-Z0-9]{4,8}$/.test(b1.code), 'booking code has the BK format', b1.code);
check(b1.status === 'pending' && b1.status_label === 'بانتظار التأكيد', 'online booking starts as pending');
check(b1.hold_expires_at && b1.hold_expires_at > info.now, 'pending online booking has a hold expiry');
check(b1.total_price === 200 && b1.items.length === 1 && b1.items[0].employee_name, 'public confirmation includes service, specialist and total');
check(b1.can_cancel === true && b1.can_reschedule === true && !('customer_phone' in b1), 'public confirmation exposes policy flags without leaking phone');
check(b1.code && /^BK-/.test(b1.code) && b1.items[0].price === 200, 'public confirmation item price is correct');
const dbAppt1 = dbGet('SELECT * FROM appointments WHERE code = ?', b1.code);
check(dbAppt1 && dbAppt1.source === 'online' && dbAppt1.status === 'pending' && dbAppt1.created_by === null, 'online appointment stored with source=online and no staff user');
const dbCust1 = dbGet('SELECT * FROM customers WHERE id = ?', dbAppt1.customer_id);
check(dbCust1 && dbCust1.phone === phone1 && dbCust1.source === 'online', 'customer is created automatically from the public booking');
const dbRes1 = dbGet('SELECT * FROM appointment_resources WHERE appointment_id = ?', dbAppt1.id);
check(!!dbRes1, 'concrete resource is allocated to the online booking');
const dbItem1 = dbGet('SELECT * FROM appointment_items WHERE appointment_id = ?', dbAppt1.id);
check(dbItem1 && dbItem1.block_end > dbItem1.end_at, 'online booking item keeps buffer in block_end');
check(dbGet("SELECT COUNT(*) AS c FROM appointment_history WHERE appointment_id = ? AND action = 'created'", dbAppt1.id).c === 1, 'creation history is recorded for online booking');

// Slot is no longer offered because the only resource in the group is now busy, even though the second specialist is free.
const afterSlots = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(!afterSlots.slots.some((sl) => sl.start_at === start1), 'booked slot disappears from public slots (resource capacity enforced)');
const otherEmpSlots = afterSlots.slots.filter((sl) => sl.start_at === start1);
check(otherEmpSlots.length === 0, 'second free specialist cannot bypass resource capacity');

// Direct attempt at the same slot fails with slot_conflict.
r = await raw('POST', '/api/public/booking', body({ phone: '01099999999' }));
check(r.status === 409 && r.data.code === 'slot_conflict', 'second request for the same held slot is rejected', JSON.stringify(r.data));

// Duplicate protection: same phone with another service that does not need the busy test resource, overlapping time.
let dupSvc = null;
for (const s of svcRes.services.filter((s) => s.is_active && ![svcA.id, svcB.id].includes(s.id))) {
  const sr = await raw('GET', `/api/public/booking/slots?items=${s.id}&date=${date}`);
  if (sr.status === 200 && sr.data.slots.some((sl) => sl.start_at === start1)) { dupSvc = s; break; }
}
check(!!dupSvc, 'found a seeded service offered at the same time for duplicate test');
if (dupSvc) {
  r = await raw('POST', '/api/public/booking', body({ items: [dupSvc.id] }));
  check(r.status === 409 && r.data.code === 'duplicate_booking', 'same customer cannot hold overlapping active booking', JSON.stringify(r.data));
}
// A different phone can book another service at the same time (duplicate protection is per customer).
if (dupSvc) {
  const other = await raw('POST', '/api/public/booking', body({ items: [dupSvc.id], phone: '01012345001', full_name: 'عميلة أخرى بالتوازي' }));
  check(other.status === 200, 'a different customer can book another service at the same time', JSON.stringify(other.data).slice(0, 200));
}

/* ---------- Manage: lookup, cancel, slot release ---------- */
token = '';
await call('POST', '/api/public/booking/lookup', { code: b1.code, phone: phone2 }, 404);
await call('POST', '/api/public/booking/lookup', { code: 'BAD', phone: phone1 }, 400);
let lk = await call('POST', '/api/public/booking/lookup', { code: b1.code, phone: '+20 101 234 5671' });
check(lk.booking.code === b1.code && lk.booking.status === 'pending', 'lookup accepts +20 phone format and returns booking');
await call('POST', '/api/public/booking/cancel', { code: b1.code, phone: phone2, reason: 'محاولة' }, 404);
let cx = await call('POST', '/api/public/booking/cancel', { code: b1.code, phone: phone1, reason: 'ظرف طارئ' });
check(cx.booking.status === 'cancelled' && cx.booking.status_note.includes('طلبك'), 'customer cancellation succeeds and shows friendly note');
check(cx.booking.can_cancel === false && cx.booking.can_reschedule === false, 'cancelled booking cannot be managed further');
await call('POST', '/api/public/booking/cancel', { code: b1.code, phone: phone1 }, 409);
const freedSlots = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(freedSlots.slots.some((sl) => sl.start_at === start1), 'cancelled online booking releases the slot immediately');

/* ---------- Reschedule reallocates resources ---------- */
await refreshToken();
const slotList = freedSlots.slots;
const s1 = slotList[0].start_at;
// Pick a second slot that starts after the first booking's full block (30 min + 5 min buffer) so both can coexist.
const s1BlockEnd = new Date(new Date(s1).getTime() + 35 * 60000);
const s2Slot = slotList.find((sl) => new Date(sl.start_at) >= s1BlockEnd);
check(!!s2Slot, 'a non-overlapping second slot exists for reschedule test');
const s2 = s2Slot?.start_at || slotList[1].start_at;
const res2 = await call('POST', '/api/public/booking', body({ phone: phone2, full_name: 'عميلة إعادة الجدولة', start_at: s1 }));
const b2 = res2.booking;
check(b2.status === 'pending' && b2.start_at === s1, 'second booking created at first slot');
const resched = await call('POST', '/api/public/booking/reschedule', { code: b2.code, phone: phone2, start_at: s2 });
check(resched.booking.start_at === s2 && resched.booking.status === 'pending', 'customer reschedule moves booking to the new slot');
const dbAppt2 = dbGet('SELECT * FROM appointments WHERE code = ?', b2.code);
const dbItem2 = dbGet('SELECT * FROM appointment_items WHERE appointment_id = ?', dbAppt2.id);
const dbRes2 = dbGet('SELECT * FROM appointment_resources WHERE appointment_id = ?', dbAppt2.id);
check(dbRes2 && dbRes2.start_at === s2 && dbItem2.start_at === s2 && dbRes2.block_end === dbItem2.block_end && dbAppt2.start_at === s2, 'rescheduled booking reallocated concrete resource with new time',
  JSON.stringify({ s1, s2, dbRes2, item: { start_at: dbItem2?.start_at, block_end: dbItem2?.block_end }, appt: dbAppt2?.start_at }));
let afterResched = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(afterResched.slots.some((sl) => sl.start_at === s1) && !afterResched.slots.some((sl) => sl.start_at === s2), 'old slot is freed and new slot is held after reschedule',
  JSON.stringify({ s1, s2, slots: afterResched.slots.map((sl) => sl.start_at).slice(0, 8), res2: dbRes2 }));
// Rescheduling to the occupied s2 slot from another booking is rejected.
const res3 = await call('POST', '/api/public/booking', body({ phone: phone3, full_name: 'عميلة ثالثة', start_at: s1 }));
const b3 = res3.booking;
r = await raw('POST', '/api/public/booking/reschedule', { code: b3.code, phone: phone3, start_at: s2 });
check(r.status === 409 && r.data.code === 'slot_conflict', 'reschedule to an occupied slot is rejected', JSON.stringify(r.data));
// Cancel booking2 to free s1/s2 for the next steps.
await call('POST', '/api/public/booking/cancel', { code: b2.code, phone: phone2 });
await call('POST', '/api/public/booking/reschedule', { code: b2.code, phone: phone2, start_at: s2 }, 409);

/* ---------- Reception inbox: permissions, history, confirm / reject ---------- */
await login('accountant');
await call('GET', '/api/online/bookings', undefined, 403);
await call('POST', `/api/online/bookings/${dbAppt2.id}/confirm`, {}, 403);
await call('GET', '/api/online/overview', undefined, 403);
await login('mona');
await call('GET', '/api/online/bookings', undefined, 403);
await login('reception');
const recSettings = await call('GET', '/api/online/settings');
check(Number(recSettings.online_hold_minutes) === 60, 'reception can read online settings');
await call('PATCH', '/api/online/settings', { online_hold_minutes: 30 }, 403);
const ov1 = await call('GET', '/api/online/overview');
check(ov1.pending >= 1 && typeof ov1.confirmation_rate === 'number', 'overview returns live pending count and confirmation rate');
const inbox = await call('GET', '/api/online/bookings?status=pending');
check(inbox.bookings.every((x) => x.source === 'online' && x.status === 'pending' && x.customer_phone && x.items.length > 0), 'inbox lists pending online bookings with customer and items');
check(inbox.bookings.some((x) => x.code === b3.code && x.hold_expires_at), 'pending inbox row includes hold expiry');
const nonOnline = await call('GET', `/api/appointments?from=${ymd(new Date(Date.now() - 10 * 86400000))}&to=${ymd(new Date(Date.now() + 8 * 86400000))}`);
const nonOnlineAppt = nonOnline.find((a) => a.source !== 'online');
check(!!nonOnlineAppt, 'seeded non-online appointment exists for scope check');
if (nonOnlineAppt) await call('POST', `/api/online/bookings/${nonOnlineAppt.id}/confirm`, {}, 404);

const confirm3 = await call('POST', `/api/online/bookings/${dbGet('SELECT id FROM appointments WHERE code = ?', b3.code).id}/confirm`, {});
check(confirm3.status === 'confirmed' && confirm3.hold_expires_at === null, 'reception confirms pending online booking and clears hold');
check((confirm3.history || []).some((h) => h.action === 'online_confirmed'), 'confirmation is tracked in booking history');
await call('POST', `/api/online/bookings/${confirm3.id}/confirm`, {}, 409);
const afterConfirm = await call('GET', '/api/online/bookings?status=all&search=' + encodeURIComponent(b3.code));
check(afterConfirm.bookings.length === 1 && afterConfirm.bookings[0].status === 'confirmed', 'confirmed booking appears in inbox with confirmed status');

// Customer may still cancel a confirmed online booking before cutoff.
token = '';
const cx3 = await call('POST', '/api/public/booking/cancel', { code: b3.code, phone: phone3 });
check(cx3.booking.status === 'cancelled', 'customer can cancel a reception-confirmed booking before cutoff');

// Reject flow
await login('reception');
await refreshToken();
token = '';
const res4 = await call('POST', '/api/public/booking', body({ phone: phone4, full_name: 'عميلة الرفض', start_at: s1 }));
const b4 = res4.booking;
await login('reception');
const id4 = dbGet('SELECT id FROM appointments WHERE code = ?', b4.code).id;
await call('POST', `/api/online/bookings/${id4}/reject`, { reason: '' }, 400);
const rej4 = await call('POST', `/api/online/bookings/${id4}/reject`, { reason: 'الموعد غير مناسب للجدول' });
check(rej4.status === 'cancelled' && rej4.cancelled_reason.includes('رفض طلب الحجز الإلكتروني') && rej4.hold_expires_at === null, 'reception rejects request with mandatory reason');
check((rej4.history || []).some((h) => h.action === 'online_rejected'), 'rejection is tracked in booking history');
await call('POST', `/api/online/bookings/${id4}/reject`, { reason: 'مرة أخرى' }, 409);
await call('POST', `/api/online/bookings/${id4}/confirm`, {}, 409);
token = '';
const lk4 = await call('POST', '/api/public/booking/lookup', { code: b4.code, phone: phone4 });
check(lk4.booking.status === 'cancelled' && !lk4.booking.status_note.includes('غير مناسب'), 'public lookup hides internal rejection reason');
const afterRejectSlots = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(afterRejectSlots.slots.some((sl) => sl.start_at === s1), 'rejected slot released');

/* ---------- Settings: validation, disable/enable ---------- */
await login('manager');
await call('PATCH', '/api/online/settings', { online_hold_minutes: 5 }, 400);
await call('PATCH', '/api/online/settings', { online_max_advance_days: 500 }, 400);
await call('PATCH', '/api/online/settings', { online_enabled: 'maybe' }, 400);
await call('PATCH', '/api/online/settings', { online_cancel_cutoff_hours: -1 }, 400);
await call('PATCH', '/api/online/settings', { online_booking_policy: 'x'.repeat(2001) }, 400);
await call('PATCH', '/api/online/settings', { online_max_services: 0 }, 400);
const patched = await call('PATCH', '/api/online/settings', { online_hold_minutes: 45, online_cancel_cutoff_hours: 3, online_booking_policy: 'سياسة اختبار الحجز الإلكتروني', online_enabled: 0 });
check(patched.online_hold_minutes === 45 && patched.online_cancel_cutoff_hours === 3 && patched.online_enabled === 0, 'manager updates online settings');
token = '';
const infoOff = await call('GET', '/api/public/booking/info');
check(infoOff.enabled === false && infoOff.policy === 'سياسة اختبار الحجز الإلكتروني', 'public info reflects disabled state and new policy');
await call('GET', `/api/public/booking/services`, undefined, 403);
await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`, undefined, 403);
let rOff = await raw('POST', '/api/public/booking', body({ phone: phone5, form_token: formToken }));
check(rOff.status === 403 && rOff.data.code === 'booking_disabled', 'public booking creation is blocked while disabled');
token = '';
await login('manager');
await call('PATCH', '/api/online/settings', { online_enabled: 1 });

/* ---------- Hold expiry releases the slot ---------- */
await login('owner');
const ovBefore = await call('GET', '/api/online/overview');
await refreshToken();
token = '';
const res5 = await call('POST', '/api/public/booking', body({ phone: phone5, full_name: 'عميلة انتهاء المهلة', start_at: s1 }));
const b5 = res5.booking;
check(b5.status === 'pending' && b5.hold_expires_at, 'booking with hold created for expiry test');
dbRun("UPDATE appointments SET hold_expires_at = '2020-01-01T00:00:00' WHERE code = ?", b5.code);
const lk5 = await call('POST', '/api/public/booking/lookup', { code: b5.code, phone: phone5 });
check(lk5.booking.status === 'cancelled' && lk5.booking.status_note.includes('انتهت مهلة'), 'expired hold is auto-cancelled on next access with clear note');
const db5 = dbGet('SELECT * FROM appointments WHERE code = ?', b5.code);
check(db5.status === 'cancelled' && db5.cancelled_reason.includes('انتهاء مهلة'), 'expired hold stored as cancelled with expiry reason');
check(dbGet("SELECT COUNT(*) AS c FROM appointment_history WHERE appointment_id = ? AND action = 'expired'", db5.id).c === 1, 'expiry event is written to booking history');
await call('POST', '/api/public/booking/cancel', { code: b5.code, phone: phone5 }, 409);
await call('POST', '/api/public/booking/reschedule', { code: b5.code, phone: phone5, start_at: s2 }, 409);
const free5 = await call('GET', `/api/public/booking/slots?items=${svcA.id}&date=${date}`);
check(free5.slots.some((sl) => sl.start_at === s1), 'expired hold releases the slot');
await login('reception');
const rConfExpired = await raw('POST', `/api/online/bookings/${db5.id}/confirm`, {});
check(rConfExpired.status === 409, 'expired request cannot be confirmed', JSON.stringify(rConfExpired.data));
const ovAfter = await call('GET', '/api/online/overview');
check(ovAfter.expired >= 1 && ovAfter.expired > (ovBefore.expired || 0), 'overview counts expired requests');
check(ovAfter.pending === ovBefore.pending, 'pending count returns to previous level after expiry cleanup', `${ovBefore.pending} -> ${ovAfter.pending}`);

/* ---------- Cancel / modify cutoff window ---------- */
await login('owner');
await refreshToken();
token = '';
const res6 = await call('POST', '/api/public/booking', body({ phone: phone6, full_name: 'عميلة مهلة الإلغاء', start_at: s1 }));
const b6 = res6.booking;
const db6 = dbGet('SELECT id FROM appointments WHERE code = ?', b6.code);
const soon = new Date(Date.now() + 30 * 60000);
const soonStr = fmtLocal(soon);
const holdStr = fmtLocal(new Date(Date.now() + 90 * 60000));
dbRun('UPDATE appointments SET start_at = ?, end_at = ?, hold_expires_at = ? WHERE id = ?', soonStr, fmtLocal(new Date(Date.now() + 60 * 60000)), holdStr, db6.id);
const lk6 = await call('POST', '/api/public/booking/lookup', { code: b6.code, phone: phone6 });
check(lk6.booking.can_cancel === false && lk6.booking.can_reschedule === false && lk6.booking.window_open === false, 'inside cutoff window lookup disables cancel/reschedule');
let r6 = await raw('POST', '/api/public/booking/cancel', { code: b6.code, phone: phone6 });
check(r6.status === 409 && r6.data.code === 'cancel_window_closed', 'cancel inside cutoff window is rejected', JSON.stringify(r6.data));
r6 = await raw('POST', '/api/public/booking/reschedule', { code: b6.code, phone: phone6, start_at: s2 });
check(r6.status === 409 && r6.data.code === 'cancel_window_closed', 'reschedule inside cutoff window is rejected', JSON.stringify(r6.data));
// Reception can still reject the pending request inside the window.
await login('reception');
await call('POST', `/api/online/bookings/${db6.id}/reject`, { reason: 'طلب متأخر' });
check(dbGet('SELECT status FROM appointments WHERE id = ?', db6.id).status === 'cancelled', 'reception can reject a pending request even inside the customer cutoff window');

/* ---------- Rate limiting (last: consumes the remaining creation budget) ---------- */
token = '';
let hit429 = null, attempts = 0;
for (let i = 0; i < 30; i++) {
  attempts++;
  const rr = await raw('POST', '/api/public/booking', body({ phone: 'bad', start_at: start1 }));
  if (rr.status === 429) { hit429 = rr.data; break; }
}
check(!!hit429 && hit429.code === 'rate_limited', `rapid public submissions are rate limited (after ${attempts} attempts)`, JSON.stringify(hit429));

console.log(`\nOnline booking checks: ${checks - failures}/${checks} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
