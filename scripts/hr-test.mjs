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
const weekdayIdx = (s) => (new Date(s + 'T12:00:00').getDay() + 1) % 7; // 0 = Saturday … 6 = Friday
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
function findDate(start, dir, pred) {
  let d = start;
  for (let i = 0; i < 60; i++) { if (pred(d)) return d; d = addDaysStr(d, dir); }
  return null;
}
function nextMonth(period) {
  const [y, m] = period.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}
function shiftPeriod(period, delta) {
  let [y, m] = period.split('-').map(Number);
  m += delta;
  while (m < 1) { m += 12; y -= 1; }
  while (m > 12) { m -= 12; y += 1; }
  return `${y}-${pad(m)}`;
}

const today = ymd(new Date());
const curPeriod = today.slice(0, 7);
const prevPeriod = addDaysStr(`${curPeriod}-01`, -1).slice(0, 7);
const suffix = String(Date.now()).slice(-6);
const monaWorks = (d) => [0, 1, 2, 3, 4].includes(weekdayIdx(d));

// ---------- 0. Setup ----------
await as('owner');
const overview = await call('GET', '/api/hr/overview');
check(overview.period === curPeriod && Array.isArray(overview.employees) && overview.employees.length >= 6, 'overview returns current period and employees');
const employees = await call('GET', '/api/employees');
const mona = employees.find((e) => e.code === 'EMP-001');
const nour = employees.find((e) => e.code === 'EMP-002');
const monaId = mona.id, nourId = nour.id;
check(mona.base_salary === 8000 && mona.commission_value === 20, 'seeded salaries/commissions visible to finance roles');

let reg = await call('GET', '/api/finance/register/current');
if (!reg?.session) reg = await call('POST', '/api/finance/register/open', { opening_balance: 500 });

const testEmp = await call('POST', '/api/employees', {
  full_name: `موظفة اختبار الرواتب ${suffix}`, title: 'اختبار', phone: '', color: '#3A8F8B',
  commission_type: 'none', commission_value: 0, base_salary: 6000, is_active: true,
  shifts: [0, 1, 2, 3, 4, 5, 6].map((wd) => ({ weekday: wd, start_time: '10:00', end_time: '18:00' })),
  service_ids: []
});
const testEmpId = testEmp.id;

// ---------- 1. Permissions ----------
for (const user of ['reception', 'inventory']) {
  await as(user);
  const a = await raw('GET', '/api/hr/attendance/board');
  const b = await raw('GET', '/api/hr/payroll');
  const c = await raw('GET', '/api/hr/leaves');
  check(a.status === 403 && b.status === 403 && c.status === 403, `${user} is denied all HR endpoints`);
}
await as('mona');
check((await raw('GET', '/api/hr/attendance/board')).status === 403, 'specialist cannot open the HR attendance board');
check((await raw('GET', '/api/hr/payroll')).status === 403, 'specialist cannot list payroll runs');
check((await raw('GET', '/api/hr/overview')).status === 403, 'specialist cannot open the HR overview');
const ownLeaves = await call('GET', '/api/hr/leaves');
check(ownLeaves.every((l) => l.employee_id === monaId), 'specialist sees only her own leave requests');
const me0 = await call('GET', '/api/hr/me');
check(me0.employee.id === monaId && me0.today.date === today, 'specialist self-service returns her own profile and today');
check((await raw('GET', '/api/hr/targets')).status === 403, 'specialist cannot open the team targets report');
check((await raw('GET', '/api/hr/adjustments')).status === 403, 'specialist cannot open payroll adjustments');
check(typeof me0.target?.revenue === 'number' && me0.target?.target_amount > 0, 'specialist self page carries her own target, revenue and commission', JSON.stringify(me0.target));
// A specialist cannot file a leave on someone else's behalf: body employee_id is ignored.
const otherEmp = employees.find((e) => e.id !== monaId && e.is_active);
const scopeDate = findDate(addDaysStr(today, 45), 1, (d) => monaWorks(d));
const foreignLeave = await call('POST', '/api/hr/leaves', { employee_id: otherEmp.id, leave_type: 'annual', start_date: scopeDate, end_date: scopeDate, reason: 'نطاق' });
check(foreignLeave.employee_id === monaId, 'specialist leave request is forced onto her own employee file');
await call('POST', `/api/hr/leaves/${foreignLeave.id}/cancel`);

await as('accountant');
const accTargets = await call('GET', '/api/hr/targets');
const monaTargetRow = accTargets.rows.find((r) => r.employee_id === monaId);
check(!!monaTargetRow && typeof monaTargetRow.revenue === 'number' && monaTargetRow.target_amount > 0, 'targets report includes live revenue and seeded target');
const accPay = await call('GET', '/api/hr/payroll');
check(Array.isArray(accPay) && accPay.some((r) => r.period === prevPeriod && r.status === 'paid'), 'accountant can view payroll history');
check((await raw('POST', '/api/hr/attendance', { employee_id: monaId, work_date: today, status: 'present', check_in: '10:00' })).status === 403, 'accountant cannot record attendance');
check((await raw('POST', '/api/hr/targets', { employee_id: monaId, period: curPeriod, target_amount: 1000, bonus_rate: 5 })).status === 403, 'accountant cannot edit targets');
await as('owner');

// ---------- 2. Attendance management ----------
const D1 = findDate(addDaysStr(today, -1), -1, monaWorks);
const r1 = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:25', check_out: '18:05' });
check(r1.status === 'late' && r1.late_minutes === 15, 'check-in 25 min after shift start with 10-min grace = 15 late minutes', JSON.stringify(r1));
const r2 = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:08' });
check(r2.id === r1.id && r2.status === 'present' && r2.late_minutes === 0, 'upsert on same day; within grace = on time');
const r3 = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:10' });
check(r3.status === 'present' && r3.late_minutes === 0, 'exactly at grace limit = on time');
const r4 = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:11' });
check(r4.status === 'late' && r4.late_minutes === 1, 'one minute past grace = 1 late minute');
await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:00', check_out: '09:59' }, 400);
const futureDate = addDaysStr(today, 2);
await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: futureDate, status: 'present', check_in: '10:00' }, 400);
const abs = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'absent', notes: 'اختبار' });
check(abs.status === 'absent' && abs.check_in === null && abs.late_minutes === 0, 'marking absent clears times and lateness');
await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: D1, status: 'present', check_in: '10:00', check_out: '18:00' });

const approvedLeaves = await call('GET', '/api/hr/leaves?status=approved');
const nourLeave = approvedLeaves.find((l) => l.employee_id === nourId);
check(!!nourLeave, 'seeded approved leave for nour exists');
const clash = await raw('POST', '/api/hr/attendance', { employee_id: nourId, work_date: nourLeave.start_date, status: 'present', check_in: '11:00' });
check(clash.status === 409 && clash.data.code === 'on_leave', 'cannot record attendance on an approved leave day', JSON.stringify(clash.data));

const offDay = findDate(addDaysStr(today, -1), -1, (d) => !monaWorks(d));
const offRec = await call('POST', '/api/hr/attendance', { employee_id: monaId, work_date: offDay, status: 'present', check_in: '10:30', check_out: '15:00' });
check(offRec.status === 'present' && offRec.late_minutes === 0, 'no shift on that weekday = never late');
await call('DELETE', `/api/hr/attendance/${offRec.id}`);
await call('DELETE', `/api/hr/attendance/${offRec.id}`, undefined, 404);

const board = await call('GET', `/api/hr/attendance/board?date=${D1}`);
const monaBoard = board.rows.find((r) => r.employee_id === monaId);
check(!!monaBoard && monaBoard.record?.check_in === '10:00' && !!monaBoard.shift, 'board shows the saved record and shift');
const countsTotal = Object.values(board.counts).reduce((a, b) => a + b, 0);
check(countsTotal === board.rows.length, 'board counts add up to the row count');
await call('GET', `/api/hr/attendance/board?date=${futureDate}`, undefined, 400);

// ---------- 3. Self clock-in / clock-out ----------
await as('owner');
const todayBoard = await call('GET', `/api/hr/attendance/board?date=${today}`);
const monaTodayRow = todayBoard.rows.find((r) => r.employee_id === monaId);
if (monaTodayRow?.record) await call('DELETE', `/api/hr/attendance/${monaTodayRow.record.id}`);
await as('mona');
const cin = await call('POST', '/api/hr/attendance/clock', { action: 'in' });
check(/^\d{2}:\d{2}$/.test(cin.check_in || '') && ['present', 'late'].includes(cin.status), 'clock-in records the server time', JSON.stringify(cin));
const cin2 = await raw('POST', '/api/hr/attendance/clock', { action: 'in' });
check(cin2.status === 409 && cin2.data.code === 'already_checked_in', 'second clock-in is rejected', JSON.stringify(cin2.data));
const cout = await call('POST', '/api/hr/attendance/clock', { action: 'out' });
check(/^\d{2}:\d{2}$/.test(cout.check_out || ''), 'clock-out is recorded');
const cout2 = await raw('POST', '/api/hr/attendance/clock', { action: 'out' });
check(cout2.status === 409 && cout2.data.code === 'already_checked_out', 'second clock-out is rejected');
const me1 = await call('GET', '/api/hr/me');
check(me1.today.record?.check_in === cin.check_in && me1.today.record?.check_out === cout.check_out, 'self page reflects today clock-in and clock-out');
check((await raw('POST', '/api/hr/attendance', { employee_id: monaId, work_date: today, status: 'absent' })).status === 403, 'specialist cannot use the management attendance endpoint');

// ---------- 4. Leave requests ----------
const f1 = findDate(addDaysStr(today, 1), 1, monaWorks);
const f2 = findDate(addDaysStr(f1, 1), 1, monaWorks);
const lv1 = await call('POST', '/api/hr/leaves', { leave_type: 'annual', start_date: f1, end_date: f2, reason: 'اختبار إجازة' });
check(lv1.status === 'pending' && lv1.days === 2 && lv1.employee_id === monaId, 'specialist submits a leave request; working days computed', JSON.stringify(lv1));
await call('POST', '/api/hr/leaves', { leave_type: 'annual', start_date: f1, end_date: f1, reason: 'تداخل' }, 409);
await call('POST', '/api/hr/leaves', { leave_type: 'annual', start_date: D1, end_date: D1, reason: 'ماضي' }, 400);
check((await raw('POST', `/api/hr/leaves/${lv1.id}/approve`)).status === 403, 'specialist cannot approve her own leave');
check((await raw('POST', `/api/hr/leaves/${lv1.id}/reject`)).status === 403, 'specialist cannot reject her own leave');
const lv1c = await call('POST', `/api/hr/leaves/${lv1.id}/cancel`);
check(lv1c.status === 'cancelled', 'specialist cancels her pending leave');
const lv2 = await call('POST', '/api/hr/leaves', { leave_type: 'annual', start_date: f1, end_date: f2, reason: 'إجازة ثانية' });
check(lv2.status === 'pending', 'a cancelled request frees the dates for a new request');
await as('owner');
const lv2a = await call('POST', `/api/hr/leaves/${lv2.id}/approve`, { note: 'موافقة' });
check(lv2a.status === 'approved' && !!lv2a.reviewed_at && !!lv2a.reviewer_name, 'manager approves the leave');
await call('POST', `/api/hr/leaves/${lv2.id}/approve`, {}, 409);
await as('mona');
const lv2c = await call('POST', `/api/hr/leaves/${lv2.id}/cancel`);
check(lv2c.status === 'cancelled', 'specialist can cancel an approved future leave');

await as('owner');
const lv3 = await call('POST', '/api/hr/leaves', { employee_id: monaId, leave_type: 'annual', start_date: D1, end_date: D1, reason: 'إجازة بأثر رجعي' });
check(lv3.days === 1 && lv3.status === 'pending', 'manager can backdate a leave request for a working day');
await call('POST', `/api/hr/leaves/${lv3.id}/approve`, {});
await as('mona');
const lv3c = await raw('POST', `/api/hr/leaves/${lv3.id}/cancel`);
check(lv3c.status === 409 && lv3c.data.code === 'leave_started', 'specialist cannot cancel an approved leave that already started', JSON.stringify(lv3c.data));
await as('owner');
const lv3m = await call('POST', `/api/hr/leaves/${lv3.id}/cancel`);
check(lv3m.status === 'cancelled', 'manager can cancel a started leave');
const lv4 = await call('POST', '/api/hr/leaves', { employee_id: testEmpId, leave_type: 'annual', start_date: addDaysStr(today, 5), end_date: addDaysStr(today, 6), reason: 'اختبار رفض' });
const lv4r = await call('POST', `/api/hr/leaves/${lv4.id}/reject`, { note: 'رفض اختباري' });
check(lv4r.status === 'rejected' && lv4r.review_note === 'رفض اختباري', 'manager rejects a pending leave');
await call('POST', `/api/hr/leaves/${lv4.id}/approve`, {}, 409);

// Unpaid leave (deducted like absence) inside the current period, on dates already reached.
const curFrom = `${curPeriod}-01`;
const cand = [addDaysStr(today, -2), addDaysStr(today, -1), today].filter((d) => d.slice(0, 7) === curPeriod);
const unpaidDates = cand.slice(0, 2);
const unpaidStart = unpaidDates[0];
const unpaidEnd = unpaidDates[unpaidDates.length - 1];
const lv5 = await call('POST', '/api/hr/leaves', { employee_id: testEmpId, leave_type: 'unpaid', start_date: unpaidStart, end_date: unpaidEnd, reason: 'إجازة بدون أجر' });
check(lv5.days === unpaidDates.length, 'unpaid leave working days computed', `${lv5.days} vs ${unpaidDates.length}`);
await call('POST', `/api/hr/leaves/${lv5.id}/approve`, {});
const absenceDate = findDate(curFrom, 1, (d) => d <= today && d.slice(0, 7) === curPeriod && !unpaidDates.includes(d));
if (absenceDate) await call('POST', '/api/hr/attendance', { employee_id: testEmpId, work_date: absenceDate, status: 'absent', notes: 'غياب اختباري' });
const expectedAbsenceDays = unpaidDates.length + (absenceDate ? 1 : 0);
const summary = await call('GET', `/api/hr/attendance/summary?period=${curPeriod}`);
const testSummary = summary.rows.find((r) => r.employee_id === testEmpId);
const workDays = summary.work_days;
const expectedAbsDed = close2(6000 / workDays * expectedAbsenceDays);
check(testSummary.unpaid_leave_days === unpaidDates.length && testSummary.absent_days === (absenceDate ? 1 : 0), 'attendance summary separates absence from unpaid leave', JSON.stringify(testSummary));
check(testSummary.deducted_days === expectedAbsenceDays && testSummary.absence_deduction_est === expectedAbsDed, 'absence deduction estimate = base / work_days × deducted days', `${testSummary.absence_deduction_est} vs ${expectedAbsDed}`);

// ---------- 5. Adjustments & targets ----------
const adjReason = 'اختبار';
const aBonus = await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 500, reason: adjReason });
const aDed = await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'deduction', amount: 200, reason: adjReason });
const aAdv = await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'advance', amount: 300, reason: adjReason });
await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 0, reason: adjReason }, 400);
await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 100, reason: '' }, 400);
await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: nextMonth(curPeriod), kind: 'bonus', amount: 100, reason: adjReason }, 400);
await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'gift', amount: 100, reason: adjReason }, 400);
check(!!aBonus.id && !!aDed.id && !!aAdv.id, 'bonus / deduction / advance created');

const targetsBefore = await call('GET', `/api/hr/targets?period=${curPeriod}`);
const monaTargetBefore = targetsBefore.rows.find((r) => r.employee_id === monaId);
const monaRevenue = monaTargetBefore.revenue;
const targetAmount = monaRevenue > 0 ? Math.max(1, Math.floor(monaRevenue)) : 100;
const expectedTargetBonus = monaRevenue > 0 ? close2(targetAmount * 10 / 100) : 0;
await call('POST', '/api/hr/targets', { employee_id: monaId, period: curPeriod, target_amount: targetAmount, bonus_rate: 10 });
const targetsAfter = await call('GET', `/api/hr/targets?period=${curPeriod}`);
const monaTargetAfter = targetsAfter.rows.find((r) => r.employee_id === monaId);
check(monaTargetAfter.expected_bonus === expectedTargetBonus && monaTargetAfter.attainment !== null, 'target bonus = target × rate when revenue reaches target', JSON.stringify(monaTargetAfter));
if (monaRevenue > 0) check(monaTargetAfter.attainment >= 100, 'attainment percent ≥ 100 when target reached');
await call('POST', '/api/hr/targets', { employee_id: monaId, period: curPeriod, target_amount: 1000, bonus_rate: 150 }, 400);
await call('POST', '/api/hr/targets', { employee_id: monaId, period: nextMonth(curPeriod), target_amount: 1000, bonus_rate: 5 }, 400);

// ---------- 6. Payroll run lifecycle ----------
const detail = await call('POST', '/api/hr/payroll', { period: curPeriod, notes: 'اختبار' });
const runId = detail.run.id;
const items = detail.items || [];
const testItem = items.find((it) => it.employee_id === testEmpId);
const monaItem = items.find((it) => it.employee_id === monaId);
check(detail.run.status === 'draft' && detail.run.period === curPeriod, 'draft run created for the current period');
check(!!testItem && testItem.base_salary === 6000 && testItem.commission === 0 && testItem.bonus === 500 && testItem.deduction === 200 && testItem.advance === 300, 'test employee item carries salary, adjustments', JSON.stringify(testItem));
check(testItem.absence_days === expectedAbsenceDays && testItem.absence_deduction === expectedAbsDed, 'test employee item carries absence days & deduction', `${testItem.absence_days}/${testItem.absence_deduction} vs ${expectedAbsenceDays}/${expectedAbsDed}`);
const expectedTestNet = close2(6000 + 500 - 200 - 300 - expectedAbsDed);
check(testItem.net_pay === expectedTestNet, 'net pay = base + commission + bonus − deduction − advance − absence', `${testItem.net_pay} vs ${expectedTestNet}`);

const monaAdj = await call('GET', `/api/hr/adjustments?period=${curPeriod}&employee_id=${monaId}&status=pending`);
const monaBonusAdj = sumBy(monaAdj.filter((a) => a.kind === 'bonus'), (a) => a.amount);
const monaTotalBonus = close2(monaBonusAdj + expectedTargetBonus);
check(monaItem.bonus === monaTotalBonus, 'specialist bonus combines target bonus + manual bonus adjustments', `${monaItem.bonus} vs ${monaTotalBonus}`);
const monaAdjDed = sumBy(monaAdj.filter((a) => a.kind === 'deduction'), (a) => a.amount);
const monaAdjAdv = sumBy(monaAdj.filter((a) => a.kind === 'advance'), (a) => a.amount);
const monaAbsDays = monaItem.absence_days;
const monaExpectedNet = close2(Math.max(0, 8000 + monaItem.commission + monaItem.bonus - monaAdjDed - monaAdjAdv - monaItem.absence_deduction));
check(monaItem.absence_deduction === close2(8000 / workDays * monaAbsDays) && monaItem.net_pay === monaExpectedNet, 'specialist item math is consistent', `absDays=${monaAbsDays}`);

const sumNet = sumBy(items, (it) => it.net_pay);
const sumBase = sumBy(items, (it) => it.base_salary);
const sumComm = sumBy(items, (it) => it.commission);
const sumBonus = sumBy(items, (it) => it.bonus);
const sumAbs = sumBy(items, (it) => it.absence_deduction);
check(detail.run.total_net === sumNet && detail.run.payslip_count === items.length, 'run total net = sum of item nets');
check(detail.run.total_base === sumBase && detail.run.total_commission === sumComm && detail.run.total_bonus === sumBonus && detail.run.total_absence_deduction === sumAbs, 'run totals match item sums');

await call('POST', '/api/hr/payroll', { period: curPeriod }, 409);
await call('POST', '/api/hr/payroll', { period: nextMonth(curPeriod) }, 400);
await call('POST', '/api/hr/payroll', { period: 'abc' }, 400);

// Auto-recalculation of the draft when adjustments / targets change
const aExtra = await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 100, reason: 'إضافي' });
let d2 = await call('GET', `/api/hr/payroll/${runId}`);
let t2 = d2.items.find((it) => it.employee_id === testEmpId);
check(t2.bonus === 600 && t2.net_pay === close2(expectedTestNet + 100) && d2.run.total_net === close2(sumNet + 100), 'draft run recalculates automatically when an adjustment is added');
await call('DELETE', `/api/hr/adjustments/${aExtra.id}`);
d2 = await call('GET', `/api/hr/payroll/${runId}`);
t2 = d2.items.find((it) => it.employee_id === testEmpId);
check(t2.bonus === 500 && d2.run.total_net === sumNet, 'draft run recalculates when the adjustment is removed');
const targetChange = await call('POST', '/api/hr/targets', { employee_id: testEmpId, period: curPeriod, target_amount: 0, bonus_rate: 0 });
check(!!targetChange && d2.run.status === 'draft', 'setting a target on a draft period succeeds');
await call('POST', `/api/hr/payroll/${runId}/refresh`);
await as('accountant');
check((await raw('POST', `/api/hr/payroll/${runId}/approve`)).status === 403, 'accountant can prepare but cannot approve payroll');
await as('owner');
const approved = await call('POST', `/api/hr/payroll/${runId}/approve`);
check(approved.run.status === 'approved' && !!approved.run.approved_at && !!approved.run.approved_by_name, 'manager/owner approves the run');
const expectedNetFinal = approved.run.total_net;

// Locked once approved
const lockedAdj = await raw('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 10, reason: 'بعد الاعتماد' });
check(lockedAdj.status === 409 && lockedAdj.data.code === 'payroll_locked', 'new adjustment is blocked once the run is approved');
const monaPendingAdj = (await call('GET', `/api/hr/adjustments?period=${curPeriod}&employee_id=${monaId}&status=pending`))[0];
const lockedDel = await raw('DELETE', `/api/hr/adjustments/${monaPendingAdj.id}`);
check(lockedDel.status === 409 && lockedDel.data.code === 'payroll_locked', 'deleting a pending adjustment is blocked once the run is approved');
check((await raw('POST', `/api/hr/payroll/${runId}/refresh`)).status === 409, 'approved run cannot be refreshed');
check((await raw('DELETE', `/api/hr/payroll/${runId}`)).status === 409, 'approved run cannot be deleted');
const reverted = await call('POST', `/api/hr/payroll/${runId}/revert`);
check(reverted.run.status === 'draft' && !reverted.run.approved_at, 'approved run can be reverted to draft before payment');
const reapproved = await call('POST', `/api/hr/payroll/${runId}/approve`);
check(reapproved.run.status === 'approved', 'run re-approved');

// Paying the run
let regNow = await call('GET', '/api/finance/register/current');
if (!regNow?.session) {
  const failPay = await raw('POST', `/api/hr/payroll/${runId}/pay`, { method: 'cash' });
  check(failPay.status === 400 && failPay.data.code === 'register_closed', 'cash payroll requires an open register');
  regNow = await call('POST', '/api/finance/register/open', { opening_balance: 500 });
}
const regSessionId = regNow.session.id;
const paidRes = await call('POST', `/api/hr/payroll/${runId}/pay`, { method: 'cash' });
check(paidRes.run.status === 'paid' && paidRes.run.payment_method === 'cash' && !!paidRes.run.paid_at && !!paidRes.run.expense_id, 'paying by cash creates an expense and marks the run paid', JSON.stringify(paidRes.run));
check(paidRes.run.total_net === expectedNetFinal, 'paid total equals the approved total');

const exps = await call('GET', `/api/finance/expenses?from=${today}&to=${today}`);
const payExp = exps.find((e) => e.id === paidRes.run.expense_id);
check(!!payExp && payExp.category === 'رواتب وأجور' && payExp.amount === paidRes.run.total_net && payExp.method === 'cash' && payExp.register_session_id === regSessionId && payExp.expense_date === today, 'payroll expense is linked to the register session with category رواتب وأجور', JSON.stringify(payExp));

const monaApplied = await call('GET', `/api/hr/adjustments?period=${curPeriod}&employee_id=${monaId}`);
const monaAdjNow = monaApplied.find((a) => a.id === monaPendingAdj.id);
check(monaAdjNow.status === 'applied' && monaAdjNow.applied_run_id === runId, 'pending adjustments are marked applied with the paid run');
const testApplied = await call('GET', `/api/hr/adjustments?period=${curPeriod}&employee_id=${testEmpId}`);
check(testApplied.length >= 3 && testApplied.every((a) => a.status === 'applied' && a.applied_run_id === runId), 'all test employee adjustments are applied');

const payAgain = await raw('POST', `/api/hr/payroll/${runId}/pay`, { method: 'cash' });
check(payAgain.status === 409 && payAgain.data.code === 'payroll_locked', 'a paid run cannot be paid again');
check((await raw('POST', `/api/hr/payroll/${runId}/approve`)).status === 409, 'a paid run cannot be approved again');
check((await raw('POST', `/api/hr/payroll/${runId}/revert`)).status === 409, 'a paid run cannot be reverted');
check((await raw('DELETE', `/api/hr/payroll/${runId}`)).status === 409, 'a paid run cannot be deleted');
const afterPayAdj = await raw('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: curPeriod, kind: 'bonus', amount: 10, reason: 'بعد الصرف' });
check(afterPayAdj.status === 409 && afterPayAdj.data.code === 'payroll_locked', 'new adjustments are blocked after payment');

// Specialist sees her payslip
await as('mona');
const me2 = await call('GET', '/api/hr/me');
const slip = me2.payslips.find((p) => p.period === curPeriod);
const paidDetail = await (async () => { await as('owner'); return call('GET', `/api/hr/payroll/${runId}`); })();
const monaPaidItem = paidDetail.items.find((it) => it.employee_id === monaId);
check(!!slip && slip.run_status === 'paid' && slip.net_pay === monaPaidItem.net_pay, 'specialist self-service shows her paid payslip', JSON.stringify(slip));

// Payroll list & seeded previous-month history
const runs = await call('GET', '/api/hr/payroll');
const prevRun = runs.find((r) => r.period === prevPeriod);
check(!!prevRun && prevRun.status === 'paid' && prevRun.payment_method === 'transfer', 'seeded previous-month payroll exists and is paid by transfer');
const prevDetail = await call('GET', `/api/hr/payroll/${prevRun.id}`);
check(prevDetail.items.length === 6 && prevDetail.run.total_net === sumBy(prevDetail.items, (it) => it.net_pay), 'previous-month run has 6 payslips and consistent totals');
const prevDateRange = await call('GET', `/api/finance/expenses?from=${prevRun.period_from}&to=${prevRun.period_to}`);
const prevExp = prevDateRange.find((e) => e.id === prevRun.expense_id);
check(!!prevExp && prevExp.amount === prevRun.total_net && prevExp.expense_date === prevRun.period_to, 'previous-month payroll expense is dated inside that month');

// Draft deletion
const twoAgo = shiftPeriod(curPeriod, -2);
const draftRun = await call('POST', '/api/hr/payroll', { period: twoAgo });
check(draftRun.run.status === 'draft' && draftRun.items.length >= 6, 'draft run can be created for an earlier month');
await call('DELETE', `/api/hr/payroll/${draftRun.run.id}`);
await call('GET', `/api/hr/payroll/${draftRun.run.id}`, undefined, 404);

// delete a pending adjustment works when there is a draft: create run for previous-previous month, add adjustment then delete it
const threeAgo = shiftPeriod(curPeriod, -3);
const draftRun2 = await call('POST', '/api/hr/payroll', { period: threeAgo });
const adjOld = await call('POST', '/api/hr/adjustments', { employee_id: testEmpId, period: threeAgo, kind: 'bonus', amount: 250, reason: 'قديم' });
let dOld = await call('GET', `/api/hr/payroll/${draftRun2.run.id}`);
check(dOld.items.find((it) => it.employee_id === testEmpId).bonus === 250, 'adjustment in a draft period recalculates that draft');
await call('DELETE', `/api/hr/adjustments/${adjOld.id}`);
dOld = await call('GET', `/api/hr/payroll/${draftRun2.run.id}`);
check(dOld.items.find((it) => it.employee_id === testEmpId).bonus === 0, 'deleting the adjustment recalculates the draft');
await call('DELETE', `/api/hr/payroll/${draftRun2.run.id}`);

console.log(`\n${failures === 0 ? 'ALL HR TESTS PASSED' : 'HR TESTS FAILED'} — ${checks - failures}/${checks} checks passed${failures ? `, ${failures} failed` : ''}`);
if (failures) process.exitCode = 1;
