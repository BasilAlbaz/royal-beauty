// Rooms, equipment & resource assignment invariants. Run only via the disposable isolated harness.
const BASE = process.env.RB_URL;
if (!BASE || process.env.RB_ISOLATED_TEST !== '1') throw new Error('Run via npm run test:isolated; this suite mutates test data.');

let token = '', checks = 0, failures = 0;
function tokenFromResponse(res) {
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  for (const c of cookies) { const m = /(?:^|,\s*)rb_session=([^;]+)/.exec(c || ''); if (m && m[1]) return decodeURIComponent(m[1]); }
  return '';
}
async function raw(method, path, body) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data, cookieToken: tokenFromResponse(r) };
}
async function call(method, path, body, expected = 200) {
  const r = await raw(method, path, body);
  const ok = Array.isArray(expected) ? expected.includes(r.status) : r.status === expected;
  checks++; if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${method} ${path} -> ${r.status}${ok ? '' : ` expected ${expected} ${JSON.stringify(r.data).slice(0, 260)}`}`);
  return r.data;
}
function check(ok, label, detail = '') {
  checks++; if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} [assert] ${label}${ok ? '' : ` ${detail}`}`);
}
async function login(username) {
  token = '';
  const r = await raw('POST', '/api/auth/login', { username, password: 'royal123' });
  if (r.status !== 200 || !r.cookieToken) throw Error(`login ${username}: ${JSON.stringify(r.data)}`);
  token = r.cookieToken;
}
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtLocal = (d) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const parseLocal = (s) => new Date(s.length <= 16 ? s + ':00' : s);
const addMinutes = (dt, mins) => { const d = parseLocal(dt); d.setMinutes(d.getMinutes() + mins); return d; };
const hm = (dt) => String(dt).slice(11, 16);
const minsOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const fmtHm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

await login('owner');
let groups = await call('GET', '/api/resources/groups');
check(groups.length >= 3 && groups.some((g) => g.kind === 'room') && groups.some((g) => g.kind === 'device'), 'seeded resource groups include rooms and devices');
let resources = await call('GET', '/api/resources');
check(resources.length >= 10 && resources.every((r) => r.group_name), 'seeded resources are listed with their groups');
const seededSchedule = await call('GET', `/api/resources/schedule?from=${ymd(new Date())}&to=${ymd(addMinutes(new Date(), 60 * 24 * 14))}`);
check(seededSchedule.bookings.length > 0, 'seeded appointments carry concrete resource assignments', JSON.stringify(seededSchedule).slice(0, 200));
check(seededSchedule.bookings.every((b) => b.resource_id && b.resource_name && b.group_name), 'schedule rows include resource, group and booking details');

// Role permissions: reception views resources for booking, accountant/inventory cannot manage (or view) them.
await login('reception');
await call('GET', '/api/resources');
await call('GET', '/api/resources/schedule');
await call('GET', '/api/resources/utilization');
await call('POST', '/api/resources/groups', { name: 'مجموعة ممنوعة', kind: 'room' }, 403);
await call('PUT', '/api/services/1/resources', { requirements: [] }, 403);
await login('accountant');
await call('GET', '/api/resources', undefined, 403);
await call('GET', '/api/resources/utilization', undefined, 403);
await login('inventory');
await call('GET', '/api/resources', undefined, 403);
await login('manager');
await call('POST', '/api/resources/groups', { name: '', kind: 'room' }, 400);
await call('POST', '/api/resources/groups', { name: 'نوع خاطئ', kind: 'plane' }, 400);
await call('POST', '/api/resources/groups', { name: groups[0].name, kind: 'room' }, 409);
const g1 = await call('POST', '/api/resources/groups', { name: 'مجموعة اختبار السعة', kind: 'room', notes: 'اختبار' });
check(Number.isInteger(g1.id), 'manager creates a resource group');
await call('PATCH', `/api/resources/groups/${g1.id}`, { name: groups[0].name }, 409);
await call('PATCH', `/api/resources/groups/${g1.id}`, { name: 'مجموعة اختبار السعة', kind: 'plane' }, 400);
const r1 = await call('POST', '/api/resources', { group_id: g1.id, name: 'غرفة اختبار 1', code: 'TEST-R1' });
const r2 = await call('POST', '/api/resources', { group_id: g1.id, name: 'غرفة اختبار 2' });
check(/^RES-\d+$/.test(r2.code), 'resource code auto-generates when omitted', String(r2.code));
await call('POST', '/api/resources', { group_id: g1.id, name: 'غرفة مكررة', code: 'TEST-R1' }, 409);
await call('POST', '/api/resources', { group_id: g1.id, name: 'x' }, 400);
await call('POST', '/api/resources', { group_id: 99999, name: 'غرفة بلا مجموعة' }, 400);
await call('PATCH', `/api/resources/groups/${g1.id}`, { is_active: false }, 409);

// A one-resource group lets us prove resource capacity blocks double booking even when a second specialist is free.
const g2 = await call('POST', '/api/resources/groups', { name: 'جهاز اختبار السعة', kind: 'device' });
const r3 = await call('POST', '/api/resources', { group_id: g2.id, name: 'جهاز اختبار 1', code: 'TEST-D1' });

const svcRes = await call('GET', '/api/services');
const categoryId = svcRes.categories[0].id;
const emps = await call('GET', '/api/employees');
const activeEmps = emps.filter((e) => e.is_active && e.code === 'EMP-001' || e.code === 'EMP-002').sort((a, b) => a.id - b.id);
check(activeEmps.length === 2, 'two seeded specialists available for capacity tests');
const [e1, e2] = activeEmps;
const s1 = await call('POST', '/api/services', { name: 'خدمة اختبار الموارد أ', category_id: categoryId, duration_min: 30, buffer_min: 5, price: 120, employee_ids: [e1.id, e2.id], consumables: [] });
const s2 = await call('POST', '/api/services', { name: 'خدمة اختبار الموارد ب', category_id: categoryId, duration_min: 30, buffer_min: 5, price: 130, employee_ids: [e1.id, e2.id], consumables: [] });
let reqRes = await call('PUT', `/api/services/${s1.id}/resources`, { requirements: [{ group_id: g1.id, quantity: 1 }] });
check(reqRes.requirements.length === 1, 'service requires one resource from the two-resource group');
let reqList = await call('GET', `/api/services/${s1.id}/resources`);
check(reqList.length === 1 && reqList[0].group_id === g1.id && reqList[0].quantity === 1, 'service resource requirement is readable');
await call('PUT', `/api/services/${s1.id}/resources`, { requirements: [{ group_id: g1.id, quantity: 3 }] }, 409);
await call('PUT', `/api/services/${s1.id}/resources`, { requirements: [{ group_id: g1.id, quantity: 1 }] });
await call('PUT', `/api/services/${s2.id}/resources`, { requirements: [{ group_id: g2.id, quantity: 1 }] });
await call('PUT', `/api/services/${s1.id}/resources`, { requirements: [{ group_id: g1.id, quantity: 1 }, { group_id: g1.id, quantity: 1 }] }, 400);
await call('PUT', `/api/services/${s2.id}/resources`, { requirements: [{ group_id: g2.id, quantity: 0 }] }, 400);

// Pick a future working day at least a week ahead.
const pickDay = () => {
  const d = new Date(); d.setHours(12, 0, 0, 0);
  let found = 0;
  for (let i = 0; i < 31; i++) {
    d.setDate(d.getDate() + 1);
    const wd = (d.getDay() + 1) % 7;
    if ([0, 1, 2, 3, 4].includes(wd)) { found++; if (found >= 8) break; }
  }
  return d;
};
const day = pickDay();
const date = ymd(day);
const getSlotsFor = async (serviceId, employeeId) => (await call('GET', `/api/appointments/slots?date=${date}&items=${serviceId}:${employeeId}`)).slots;
const commonSlots = async (serviceId) => {
  const a = await getSlotsFor(serviceId, e1.id), b = await getSlotsFor(serviceId, e2.id);
  const times = new Set(b.map((s) => s.start_at));
  return a.filter((s) => times.has(s.start_at));
};
let slots = await call('GET', `/api/appointments/slots?date=${date}&items=${s1.id}:0`);
check(slots.slots.length > 6, 'slots are offered for a service with available resources', String(slots.slots.length));
const commonA = await commonSlots(s1.id);
check(commonA.length > 0, 'a slot where both specialists are free exists for the two-resource service');
const slotA = commonA[0];
// Two-resource group: first two parallel bookings succeed (one per resource), third is rejected.
const apptA1 = await call('POST', '/api/appointments', { customer_id: 1, start_at: slotA.start_at, items: [{ service_id: s1.id, employee_id: e1.id }], notes: 'اختبار الموارد أ1' });
const apptA2 = await call('POST', '/api/appointments', { customer_id: 2, start_at: slotA.start_at, items: [{ service_id: s1.id, employee_id: e2.id }], notes: 'اختبار الموارد أ2' });
const resA1 = apptA1.items[0].resources || [], resA2 = apptA2.items[0].resources || [];
check(resA1.length === 1 && resA2.length === 1, 'each booked item receives exactly one concrete resource');
check(resA1[0].id !== resA2[0].id, 'parallel bookings are assigned different resources from the group');
check([r1.id, r2.id].includes(resA1[0].id) && [r1.id, r2.id].includes(resA2[0].id), 'assigned resources belong to the required group');
const conflict = await raw('POST', '/api/appointments', { customer_id: 3, start_at: slotA.start_at, items: [{ service_id: s1.id, employee_id: e1.id }] });
check(conflict.status === 409 && conflict.data?.code === 'slot_conflict', 'third parallel booking is refused when the resource pool is exhausted', JSON.stringify(conflict));
slots = await call('GET', `/api/appointments/slots?date=${date}&items=${s1.id}:0`);
check(!slots.slots.some((s) => s.start_at === slotA.start_at), 'slot disappears from availability once all resources are occupied');

// Pick a slot for the second service after the first booking's blocked window, while both specialists are free.
const commonB = await commonSlots(s2.id);
check(commonB.length > 0, 'second test service has slots after the first parallel bookings');
const slotB = commonB.find((s) => s.start_at > slotA.items[0].end_at && minsOf(hm(s.start_at)) >= 600 && minsOf(hm(s.start_at)) <= 1140);
check(!!slotB, 'a distinct slot exists for the single-device service');

// One-resource group: first booking consumes the only device; the second specialist cannot double-book it.
const apptB = await call('POST', '/api/appointments', { customer_id: 4, start_at: slotB.start_at, items: [{ service_id: s2.id, employee_id: e1.id }], notes: 'اختبار الموارد ب' });
const resB = apptB.items[0].resources || [];
check(resB.length === 1 && resB[0].id === r3.id, 'single device is assigned to the booking');
const conflictB = await raw('POST', '/api/appointments', { customer_id: 5, start_at: slotB.start_at, items: [{ service_id: s2.id, employee_id: e2.id }] });
check(conflictB.status === 409 && conflictB.data?.code === 'slot_conflict', 'second specialist cannot book while the only device is busy', JSON.stringify(conflictB));
let slots2 = await call('GET', `/api/appointments/slots?date=${date}&items=${s2.id}:0`);
check(!slots2.slots.some((s) => s.start_at === slotB.start_at), 'device-backed slot disappears from availability');

// Reschedule reallocates resources and frees the old window.
const slotC = slots2.slots.find((s) => s.start_at !== slotB.start_at && s.start_at.slice(0, 10) === date);
const rescheduledB = await call('POST', `/api/appointments/${apptB.id}/reschedule`, { start_at: slotC.start_at, reason: 'اختبار إعادة الجدولة' });
check(rescheduledB.start_at === slotC.start_at && rescheduledB.items[0].resources.length === 1 && rescheduledB.items[0].resources[0].id === r3.id, 'reschedule re-assigns the same device at the new time');
slots2 = await call('GET', `/api/appointments/slots?date=${date}&items=${s2.id}:0`);
const scheduleR3 = await call('GET', `/api/resources/schedule?from=${date}&to=${date}&resource_id=${r3.id}`);
check(scheduleR3.bookings.some((b) => b.appointment_id === apptB.id && b.start_at === slotC.start_at), 'resource schedule reflects the rescheduled booking');
check(!scheduleR3.bookings.some((b) => b.appointment_id === apptB.id && b.start_at === slotB.start_at), 'old booking window is removed from the resource schedule');

// Upcoming booking protects the resource from deactivation or moving to another group.
await call('PATCH', `/api/resources/${r3.id}`, { is_active: false }, 409);
await call('PATCH', `/api/resources/${r3.id}`, { group_id: g1.id }, 409);
await call('PATCH', `/api/resources/${r3.id}`, { name: 'جهاز اختبار 1 معدل', notes: 'اسم جديد' });
check(true, 'resource details can still be edited while booked');

// Maintenance conflicts with active bookings and with other downtime windows.
const bStart = rescheduledB.start_at;
const bEnd = rescheduledB.items[0].block_end;
await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: bStart, end_at: bEnd, reason: 'تعارض حجز' }, 409);
await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: bStart.slice(0, 16), end_at: bStart.slice(0, 16), reason: 'فترة غير صحيحة' }, 400);
await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: bStart, end_at: bEnd, reason: ' ' }, 400);
const laterSlot = slots2.slots.find((s) => s.start_at > bEnd && s.start_at.slice(0, 10) === date && minsOf(hm(s.start_at)) + 45 <= 22 * 60);
check(!!laterSlot, 'a later free slot exists for maintenance testing');
const mStart = laterSlot.start_at, mEnd = fmtLocal(addMinutes(mStart, 45));
const maint = await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: mStart.slice(0, 16), end_at: mEnd.slice(0, 16), reason: 'صيانة دورية للجهاز' });
await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: mStart.slice(0, 16), end_at: mEnd.slice(0, 16), reason: 'تكرار' }, 409);
await call('POST', '/api/resources/maintenance', { resource_id: r3.id, start_at: fmtLocal(addMinutes(mStart, 15)).slice(0, 16), end_at: fmtLocal(addMinutes(mEnd, 15)).slice(0, 16), reason: 'تداخل' }, 409);
slots2 = await call('GET', `/api/appointments/slots?date=${date}&items=${s2.id}:0`);
check(!slots2.slots.some((s) => s.start_at === mStart), 'maintenance window removes the slot from availability');
const directDuringMaint = await raw('POST', '/api/appointments', { customer_id: 6, start_at: mStart, items: [{ service_id: s2.id, employee_id: e1.id }], notes: 'خلال الصيانة' });
check(directDuringMaint.status === 409 && directDuringMaint.data?.code === 'slot_conflict', 'booking directly during maintenance is refused');
const schedMaint = await call('GET', `/api/resources/schedule?from=${date}&to=${date}&resource_id=${r3.id}`);
check(schedMaint.downtime.some((d) => d.id === maint.id && d.resource_name && d.reason === 'صيانة دورية للجهاز'), 'resource schedule shows active maintenance windows');
await call('POST', `/api/resources/maintenance/${maint.id}/cancel`, { reason: '' }, 400);
const cancelled = await call('POST', `/api/resources/maintenance/${maint.id}/cancel`, { reason: 'تمت الصيانة مبكرًا' });
check(cancelled.status === 'cancelled', 'maintenance window cancels with a recorded reason');
await call('POST', `/api/resources/maintenance/${maint.id}/cancel`, { reason: 'مرة أخرى' }, 409);
slots2 = await call('GET', `/api/appointments/slots?date=${date}&items=${s2.id}:0`);
check(slots2.slots.some((s) => s.start_at === mStart), 'cancelling maintenance returns the slot to availability');
const activeMaintList = await call('GET', `/api/resources/maintenance?from=${date}&to=${date}`);
check(!activeMaintList.some((d) => d.id === maint.id && d.status === 'active'), 'cancelled maintenance is excluded from active view');

// Utilization report: booked minutes, available minutes and percentage are consistent.
const util = await call('GET', `/api/resources/utilization?from=${date}&to=${date}`);
const rowR3 = util.rows.find((r) => r.resource_id === r3.id);
check(!!rowR3 && rowR3.open_minutes === 720 && rowR3.available_minutes === 720, 'utilization uses opening hours for a working day', JSON.stringify(rowR3));
check(rowR3.booked_minutes > 0 && rowR3.utilization_pct > 0 && rowR3.appointments === 1, 'utilization counts the active booking and percentage', JSON.stringify(rowR3));
check(util.total.booked_minutes >= rowR3.booked_minutes && util.total.available_minutes === util.rows.length * 720, 'utilization totals aggregate all active resources');
const utilWeekend = await call('GET', `/api/resources/utilization?from=${date}&to=${date}`);
check(utilWeekend.rows.every((r) => r.utilization_pct >= 0), 'utilization percentages are non-negative');
await call('GET', '/api/resources/utilization?from=2026-01-01&to=2027-12-31', undefined, 400);
await call('GET', '/api/resources/schedule?from=2026-12-31&to=2026-12-01', undefined, 400);
await call('GET', '/api/resources/schedule?from=2026-01-01&to=2026-06-01', undefined, 400);
await call('GET', '/api/resources/schedule?from=bad-date&to=bad-date', undefined, 400);
await call('GET', '/api/resources/maintenance?from=2026-12-31&to=2026-12-01', undefined, 400);

// Cancel the future bookings so deactivation becomes possible, then verify cleanup of schedule.
const delA1 = await call('POST', `/api/appointments/${apptA1.id}/cancel`, { reason: 'اختبار الموارد' });
const delA2 = await call('POST', `/api/appointments/${apptA2.id}/cancel`, { reason: 'اختبار الموارد' });
const delB = await call('POST', `/api/appointments/${apptB.id}/cancel`, { reason: 'اختبار الموارد' });
check(delA1.status === 'cancelled' && delA2.status === 'cancelled' && delB.status === 'cancelled', 'future test appointments cancel cleanly');
const schedAfterCancel = await call('GET', `/api/resources/schedule?from=${date}&to=${date}&resource_id=${r3.id}`);
check(!schedAfterCancel.bookings.some((b) => b.appointment_id === apptB.id), 'cancelled booking frees the resource schedule');
const utilAfter = await call('GET', `/api/resources/utilization?from=${date}&to=${date}`);
const rowR3After = utilAfter.rows.find((r) => r.resource_id === r3.id);
check(rowR3After.booked_minutes === 0 && rowR3After.utilization_pct === 0, 'cancelled bookings are excluded from utilization', JSON.stringify(rowR3After));
const deact = await call('PATCH', `/api/resources/${r3.id}`, { is_active: false });
check(deact.id === r3.id, 'resource can be deactivated once no active bookings remain');
const groupsAfterRes = await call('GET', '/api/resources/groups');
const g2Row = groupsAfterRes.find((g) => g.id === g2.id);
check(g2Row.active_resource_count === 0, 'group reports zero active resources after deactivation');
await call('PATCH', `/api/resources/groups/${g2.id}`, { is_active: false }, 409);
await call('PUT', `/api/services/${s2.id}/resources`, { requirements: [] });
const deactGroup = await call('PATCH', `/api/resources/groups/${g2.id}`, { is_active: false });
check(deactGroup.id === g2.id, 'group deactivates only after its services and resources are detached');
await call('PUT', `/api/services/${s2.id}/resources`, { requirements: [{ group_id: g2.id, quantity: 1 }] }, 400);

console.log(`\n${failures === 0 ? 'ALL RESOURCE TESTS PASSED' : 'RESOURCE TEST FAILURES'} (${checks - failures}/${checks} checks)`);
if (failures) process.exit(1);
