// HR & Payroll business logic — attendance, leave days, targets, payroll runs.
// NOTE: every function here is deliberately non-transactional. Callers wrap multi-step writes in tx().
import { all, get, run, getSettings, openRegisterSession, audit } from '../db-core.js';
import { HttpError, round2, todayLocal, nowLocal, addDays, weekdayIdx, minutesOf } from '../util.js';
import { assertPeriodOpen } from './financial-controls.js';

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const LEAVE_TYPES = ['annual', 'sick', 'unpaid', 'other'];
export const ADJUSTMENT_KINDS = ['bonus', 'deduction', 'advance'];
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidPeriod(p) { return PERIOD_RE.test(String(p || '')); }
export function currentPeriod() { return todayLocal().slice(0, 7); }

export function periodRange(period) {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, '0')}`, lastDay: last };
}

export function eachDate(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

export function shiftOn(employeeId, date) {
  return get('SELECT start_time, end_time FROM employee_shifts WHERE employee_id = ? AND weekday = ?', employeeId, weekdayIdx(date)) || null;
}

export function hasAnyShift(employeeId) {
  return !!get('SELECT 1 AS x FROM employee_shifts WHERE employee_id = ? LIMIT 1', employeeId);
}

// Days of a leave range that fall on one of the employee's scheduled weekdays.
// If the employee has no shifts configured at all, every calendar day counts.
export function leaveWorkingDates(employeeId, start, end) {
  const anyShift = hasAnyShift(employeeId);
  const out = [];
  for (const d of eachDate(start, end)) {
    if (!anyShift || shiftOn(employeeId, d)) out.push(d);
  }
  return out;
}

export function computeLateMinutes(employeeId, date, checkIn) {
  const sh = shiftOn(employeeId, date);
  if (!sh) return 0;
  const grace = Math.max(0, Number(getSettings().late_grace_minutes ?? 10));
  const [h, m] = String(checkIn).split(':').map(Number);
  return Math.max(0, h * 60 + m - (minutesOf(sh.start_time) + grace));
}

// Scheduled working dates covered by approved *unpaid* leave within [from, to] (deducted like absence).
export function unpaidLeaveDates(employeeId, from, to) {
  const leaves = all(
    "SELECT start_date, end_date FROM leave_requests WHERE employee_id = ? AND leave_type = 'unpaid' AND status = 'approved' AND start_date <= ? AND end_date >= ?",
    employeeId, to, from
  );
  const set = new Set();
  for (const l of leaves) {
    const s = l.start_date > from ? l.start_date : from;
    const e = l.end_date < to ? l.end_date : to;
    if (s > e) continue;
    for (const d of leaveWorkingDates(employeeId, s, e)) set.add(d);
  }
  return set;
}

// Unified specialist performance revenue definition:
// - completed service value only (sold/issued service lines are not enough)
// - net of approved refunded service value in the same period
// Commission ledger remains the authoritative commission record and is also netted on refunds.
export function revenueFor(employeeId, period) {
  const completed = get(
    `SELECT COALESCE(SUM(ii.net_total), 0) AS v
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     JOIN appointments a ON a.id = i.appointment_id
     WHERE ii.employee_id = ?
       AND ii.item_type = 'service'
       AND i.status != 'voided'
       AND a.status = 'completed'
       AND substr(a.start_at, 1, 7) = ?`,
    employeeId, period
  );
  const refunded = get(
    `SELECT COALESCE(SUM(rfi.amount), 0) AS v
     FROM refund_items rfi
     JOIN invoice_items ii ON ii.id = rfi.invoice_item_id
     JOIN invoices i ON i.id = ii.invoice_id
     JOIN appointments a ON a.id = i.appointment_id
     JOIN refunds r ON r.id = rfi.refund_id AND r.status = 'approved'
     WHERE ii.employee_id = ?
       AND ii.item_type = 'service'
       AND i.status != 'voided'
       AND a.status = 'completed'
       AND substr(r.approved_at, 1, 7) = ?`,
    employeeId, period
  );
  return round2(Math.max(0, Number(completed.v) - Number(refunded.v)));
}

export function commissionFor(employeeId, period) {
  const row = get(
    'SELECT COALESCE(SUM(amount), 0) AS v FROM commission_ledger WHERE employee_id = ? AND substr(created_at, 1, 7) = ?',
    employeeId, period
  );
  return round2(Number(row.v));
}

export function targetBonusFor(targetAmount, bonusRate, revenue) {
  if (!(targetAmount > 0) || !(bonusRate > 0) || revenue < targetAmount) return 0;
  return round2(targetAmount * bonusRate / 100);
}

export function computePayrollItems(period) {
  if (!isValidPeriod(period)) throw new HttpError(400, 'الشهر غير صحيح — الصيغة YYYY-MM');
  const settings = getSettings();
  const workDays = Math.max(1, Number(settings.payroll_work_days) || 30);
  const { from, to } = periodRange(period);
  const emps = all('SELECT * FROM employees ORDER BY id');
  const items = [];
  for (const e of emps) {
    const commission = commissionFor(e.id, period);
    const revenue = revenueFor(e.id, period);
    const target = get('SELECT * FROM employee_targets WHERE employee_id = ? AND period = ?', e.id, period);
    const target_amount = target ? round2(Number(target.target_amount)) : 0;
    const bonus_rate = target ? Number(target.bonus_rate || 0) : 0;
    const target_bonus = targetBonusFor(target_amount, bonus_rate, revenue);
    const attainment = target_amount > 0 ? round2(revenue / target_amount * 100) : null;

    const adjs = all("SELECT kind, amount FROM payroll_adjustments WHERE employee_id = ? AND period = ? AND status = 'pending'", e.id, period);
    const sumKind = (k) => round2(adjs.filter((a) => a.kind === k).reduce((s, a) => s + Number(a.amount), 0));
    const adjBonus = sumKind('bonus');
    const deduction = sumKind('deduction');
    const advance = sumKind('advance');

    const absentRows = all("SELECT work_date FROM attendance WHERE employee_id = ? AND status = 'absent' AND work_date BETWEEN ? AND ?", e.id, from, to);
    // A date counts once even if it is both an approved unpaid leave day and a manually marked absence.
    const absenceDates = new Set(absentRows.map((r) => r.work_date));
    for (const d of unpaidLeaveDates(e.id, from, to)) absenceDates.add(d);
    const absence_days = absenceDates.size;

    const base_salary = round2(Number(e.base_salary || 0));
    const absence_deduction = absence_days > 0 && base_salary > 0 ? round2(base_salary / workDays * absence_days) : 0;
    const bonus = round2(target_bonus + adjBonus);
    const net_pay = round2(Math.max(0, base_salary + commission + bonus - deduction - advance - absence_deduction));

    const hasAtt = !!get('SELECT 1 AS x FROM attendance WHERE employee_id = ? AND work_date BETWEEN ? AND ? LIMIT 1', e.id, from, to);
    const hasLeave = !!get(
      "SELECT 1 AS x FROM leave_requests WHERE employee_id = ? AND status IN ('approved', 'pending') AND start_date <= ? AND end_date >= ? LIMIT 1",
      e.id, to, from
    );
    // Active staff always appear. Inactive staff appear only when the period still carries money/attendance activity for them.
    const included = !!e.is_active || commission !== 0 || adjs.length > 0 || hasAtt || hasLeave;
    if (!included) continue;
    items.push({
      employee_id: e.id, base_salary, commission, bonus, deduction, advance,
      absence_days, absence_deduction, target_amount, revenue, target_attainment: attainment, net_pay
    });
  }
  return items;
}

function totalsOf(items) {
  const sum = (k) => round2(items.reduce((s, it) => s + Number(it[k] || 0), 0));
  return {
    total_base: sum('base_salary'), total_commission: sum('commission'), total_bonus: sum('bonus'),
    total_deduction: sum('deduction'), total_advance: sum('advance'),
    total_absence_deduction: sum('absence_deduction'), total_net: sum('net_pay'),
    payslip_count: items.length
  };
}

export function recalcDraftRun(runId) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  if (runRow.status !== 'draft') throw new HttpError(409, 'لا يمكن تعديل مسير تم اعتماده أو صرفه', 'payroll_locked');
  const items = computePayrollItems(runRow.period);
  run('DELETE FROM payroll_items WHERE run_id = ?', runId);
  for (const it of items) {
    run(
      `INSERT INTO payroll_items(run_id, employee_id, base_salary, commission, bonus, deduction, advance, absence_days, absence_deduction,
         target_amount, revenue, target_attainment, net_pay, notes)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      runId, it.employee_id, it.base_salary, it.commission, it.bonus, it.deduction, it.advance, it.absence_days, it.absence_deduction,
      it.target_amount, it.revenue, it.target_attainment, it.net_pay, ''
    );
  }
  const t = totalsOf(items);
  run(
    `UPDATE payroll_runs SET total_base=?, total_commission=?, total_bonus=?, total_deduction=?, total_advance=?,
       total_absence_deduction=?, total_net=?, payslip_count=? WHERE id=?`,
    t.total_base, t.total_commission, t.total_bonus, t.total_deduction, t.total_advance, t.total_absence_deduction, t.total_net, t.payslip_count, runId
  );
  return get('SELECT * FROM payroll_runs WHERE id = ?', runId);
}

export function createRun(period, notes, userId) {
  if (!isValidPeriod(period)) throw new HttpError(400, 'الشهر غير صحيح — الصيغة YYYY-MM');
  if (period > currentPeriod()) throw new HttpError(400, 'لا يمكن إنشاء مسير رواتب لشهر مستقبلي');
  const existing = get('SELECT id FROM payroll_runs WHERE period = ?', period);
  if (existing) throw new HttpError(409, 'يوجد مسير رواتب لهذا الشهر بالفعل', 'payroll_exists', { run_id: existing.id });
  const res = run(
    "INSERT INTO payroll_runs(period, status, notes, created_by, created_at) VALUES(?, 'draft', ?, ?, ?)",
    period, String(notes || '').trim().slice(0, 500), userId ?? null, nowLocal()
  );
  const fresh = recalcDraftRun(res.id);
  if (Number(fresh.payslip_count) === 0) {
    run('DELETE FROM payroll_runs WHERE id = ?', res.id);
    throw new HttpError(400, 'لا توجد موظفات مشمولات في هذا الشهر', 'empty_payroll');
  }
  audit(userId, 'hr.payroll_created', 'payroll_run', res.id, { period, total_net: fresh.total_net, payslip_count: fresh.payslip_count });
  return res.id;
}

export function approveRun(runId, userId) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  if (runRow.status === 'paid') throw new HttpError(409, 'تم صرف هذا المسير بالفعل', 'payroll_locked');
  if (runRow.status !== 'draft') throw new HttpError(409, 'المسير معتمد بالفعل', 'payroll_locked');
  // Refresh numbers right before locking so late commissions/adjustments are captured.
  const fresh = recalcDraftRun(runId);
  if (Number(fresh.payslip_count) === 0) throw new HttpError(400, 'لا توجد موظفات مشمولات في هذا الشهر', 'empty_payroll');
  run("UPDATE payroll_runs SET status='approved', approved_by=?, approved_at=? WHERE id=?", userId, nowLocal(), runId);
  audit(userId, 'hr.payroll_approved', 'payroll_run', runId, { period: runRow.period, total_net: fresh.total_net });
  return get('SELECT * FROM payroll_runs WHERE id = ?', runId);
}

export function revertRun(runId, userId) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  if (runRow.status === 'paid') throw new HttpError(409, 'تم صرف هذا المسير بالفعل ولا يمكن إعادته', 'payroll_locked');
  if (runRow.status !== 'approved') throw new HttpError(409, 'المسير ليس معتمدًا', 'payroll_not_approved');
  run("UPDATE payroll_runs SET status='draft', approved_by=NULL, approved_at=NULL WHERE id=?", runId);
  audit(userId, 'hr.payroll_reverted', 'payroll_run', runId, { period: runRow.period });
  return get('SELECT * FROM payroll_runs WHERE id = ?', runId);
}

export function payRun(runId, { method = 'cash', userId = null, at = null } = {}) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  if (runRow.status === 'paid') throw new HttpError(409, 'تم صرف هذا المسير بالفعل', 'payroll_locked');
  if (runRow.status !== 'approved') throw new HttpError(409, 'اعتمدي المسير أولًا قبل الصرف', 'payroll_not_approved');
  if (!['cash', 'card', 'wallet', 'transfer'].includes(method)) throw new HttpError(400, 'طريقة الصرف غير صحيحة');
  const paidAt = at || nowLocal();
  assertPeriodOpen(paidAt.slice(0, 10), 'صرف الرواتب');
  const totalNet = round2(Number(runRow.total_net));
  let expenseId = null;
  let sessionId = null;
  if (totalNet > 0) {
    if (method === 'cash') {
      const session = openRegisterSession();
      if (!session) throw new HttpError(400, 'صرف الرواتب نقدًا يتطلب وجود خزنة مفتوحة', 'register_closed');
      sessionId = session.id;
    }
    const n = Number(runRow.payslip_count);
    const desc = `مسير رواتب شهر ${runRow.period} — ${n} موظفة`;
    const res = run(
      'INSERT INTO expenses(category, description, amount, expense_date, method, register_session_id, created_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
      'رواتب وأجور', desc, totalNet, paidAt.slice(0, 10), method, sessionId, userId, paidAt
    );
    expenseId = res.id;
  }
  run(
    "UPDATE payroll_runs SET status='paid', paid_by=?, paid_at=?, payment_method=?, expense_id=? WHERE id=?",
    userId, paidAt, method, expenseId, runId
  );
  run(
    "UPDATE payroll_adjustments SET status='applied', applied_run_id=? WHERE period=? AND status='pending' AND employee_id IN (SELECT employee_id FROM payroll_items WHERE run_id=?)",
    runId, runRow.period, runId
  );
  audit(userId, 'hr.payroll_paid', 'payroll_run', runId, { period: runRow.period, total_net: totalNet, method, expense_id: expenseId });
  return get('SELECT * FROM payroll_runs WHERE id = ?', runId);
}

export function deleteDraftRun(runId, userId) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', runId);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  if (runRow.status !== 'draft') throw new HttpError(409, 'لا يمكن حذف مسير معتمد أو مصروف', 'payroll_locked');
  run('DELETE FROM payroll_runs WHERE id = ?', runId);
  audit(userId, 'hr.payroll_deleted', 'payroll_run', runId, { period: runRow.period, total_net: runRow.total_net });
}
