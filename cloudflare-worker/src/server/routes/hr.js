// HR & Payroll routes — attendance, leaves, targets, adjustments, payroll runs
import { all, get, run, tx, audit, getSettings } from '../db-core.js';
import { hasPerm } from '../auth.js';
import { HttpError, nowLocal, todayLocal, round2, isValidDateStr, weekdayIdx, diffDays } from '../util.js';
import {
  LEAVE_TYPES, ADJUSTMENT_KINDS, TIME_RE, isValidPeriod, currentPeriod, periodRange,
  shiftOn, leaveWorkingDates, computeLateMinutes, unpaidLeaveDates,
  revenueFor, commissionFor, targetBonusFor, computePayrollItems, recalcDraftRun,
  createRun, approveRun, revertRun, payRun, deleteDraftRun
} from '../logic/payroll.js';

function leaveById(id) {
  return get(
    `SELECT l.*, e.full_name AS employee_name, e.color AS employee_color, e.code AS employee_code,
            ru.full_name AS reviewer_name, cu.full_name AS created_by_name
     FROM leave_requests l JOIN employees e ON e.id = l.employee_id
     LEFT JOIN users ru ON ru.id = l.reviewed_by LEFT JOIN users cu ON cu.id = l.created_by
     WHERE l.id = ?`, id
  );
}

function runNames(runRow) {
  if (!runRow) return null;
  const { from, to } = periodRange(runRow.period);
  return {
    ...runRow,
    period_from: from, period_to: to,
    created_by_name: runRow.created_by ? (get('SELECT full_name FROM users WHERE id = ?', runRow.created_by)?.full_name || '') : '',
    approved_by_name: runRow.approved_by ? (get('SELECT full_name FROM users WHERE id = ?', runRow.approved_by)?.full_name || '') : null,
    paid_by_name: runRow.paid_by ? (get('SELECT full_name FROM users WHERE id = ?', runRow.paid_by)?.full_name || '') : null
  };
}

function runDetail(id) {
  const runRow = get('SELECT * FROM payroll_runs WHERE id = ?', id);
  if (!runRow) throw new HttpError(404, 'مسير الرواتب غير موجود');
  const items = all(
    `SELECT pi.*, e.code AS employee_code, e.full_name AS employee_name, e.title AS employee_title, e.color AS employee_color
     FROM payroll_items pi JOIN employees e ON e.id = pi.employee_id WHERE pi.run_id = ? ORDER BY e.id`, id
  );
  return { run: runNames(runRow), items };
}

function attendanceAggregate(employeeId, from, to) {
  const agg = get(
    `SELECT SUM(CASE WHEN status = 'present' THEN 1 ELSE 0 END) AS present_days,
            SUM(CASE WHEN status = 'late' THEN 1 ELSE 0 END) AS late_days,
            SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absent_days,
            SUM(CASE WHEN status = 'leave' THEN 1 ELSE 0 END) AS leave_days,
            COALESCE(SUM(late_minutes), 0) AS late_minutes
     FROM attendance WHERE employee_id = ? AND work_date BETWEEN ? AND ?`, employeeId, from, to
  );
  return {
    present_days: Number(agg.present_days || 0), late_days: Number(agg.late_days || 0),
    absent_days: Number(agg.absent_days || 0), leave_days: Number(agg.leave_days || 0),
    late_minutes: Number(agg.late_minutes || 0)
  };
}

export default function register(r) {
  // ---------------- Overview / lookups ----------------
  r.get('/api/hr/overview', ['hr.view', 'payroll.view'], () => {
    const settings = getSettings();
    const employees = all('SELECT id, code, full_name, title, color, is_active FROM employees ORDER BY is_active DESC, id');
    return {
      today: todayLocal(), period: currentPeriod(), employees,
      pending_leaves: Number(get("SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'pending'").c),
      latest_run: all('SELECT id, period, status FROM payroll_runs ORDER BY period DESC LIMIT 1')[0] || null,
      settings: { late_grace_minutes: Number(settings.late_grace_minutes ?? 10), payroll_work_days: Number(settings.payroll_work_days ?? 30) }
    };
  });

  // ---------------- Attendance ----------------
  r.get('/api/hr/attendance/board', 'hr.view', (ctx) => {
    const today = todayLocal();
    const date = isValidDateStr(ctx.query.date) ? ctx.query.date : today;
    if (date > today) throw new HttpError(400, 'لا يمكن عرض سجل حضور بتاريخ مستقبلي');
    const emps = all('SELECT id, code, full_name, title, color, is_active FROM employees ORDER BY is_active DESC, id');
    const recs = all('SELECT * FROM attendance WHERE work_date = ?', date);
    const leaves = all("SELECT * FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?", date, date);
    const shifts = all('SELECT employee_id, start_time, end_time FROM employee_shifts WHERE weekday = ?', weekdayIdx(date));
    const recBy = new Map(recs.map((x) => [x.employee_id, x]));
    const leaveBy = new Map(leaves.map((x) => [x.employee_id, x]));
    const shiftBy = new Map(shifts.map((x) => [x.employee_id, x]));
    const rows = emps.filter((e) => e.is_active || recBy.has(e.id) || leaveBy.has(e.id)).map((e) => {
      const rec = recBy.get(e.id) || null;
      const lv = leaveBy.get(e.id) || null;
      const sh = shiftBy.get(e.id) || null;
      return {
        employee_id: e.id, code: e.code, full_name: e.full_name, title: e.title, color: e.color, is_active: !!e.is_active,
        shift: sh ? { start_time: sh.start_time, end_time: sh.end_time } : null,
        record: rec,
        leave: lv ? { id: lv.id, leave_type: lv.leave_type, start_date: lv.start_date, end_date: lv.end_date } : null
      };
    });
    const counts = { present: 0, late: 0, absent: 0, leave: 0, none: 0 };
    for (const row of rows) {
      const st = row.record ? row.record.status : row.leave ? 'leave' : 'none';
      counts[st in counts ? st : 'none'] += 1;
    }
    return { date, weekday: weekdayIdx(date), today, rows, counts };
  });

  // Create / correct an attendance record (management). Derives late/status from the employee's shift and grace period.
  r.post('/api/hr/attendance', 'hr.manage', (ctx) => {
    const b = ctx.body || {};
    const employeeId = Number(b.employee_id);
    const emp = get('SELECT id, full_name FROM employees WHERE id = ?', employeeId);
    if (!emp) throw new HttpError(400, 'اختاري الموظفة');
    const work_date = String(b.work_date || '');
    if (!isValidDateStr(work_date)) throw new HttpError(400, 'التاريخ غير صحيح');
    const today = todayLocal();
    if (work_date > today) throw new HttpError(400, 'لا يمكن تسجيل حضور بتاريخ مستقبلي');
    const statusIn = String(b.status || 'present');
    if (!['present', 'absent', 'leave'].includes(statusIn)) throw new HttpError(400, 'حالة الحضور غير صحيحة');
    const notes = String(b.notes || '').trim().slice(0, 300);
    const nowHm = nowLocal().slice(11, 16);
    let check_in = null, check_out = null, late_minutes = 0, status = statusIn;
    if (statusIn === 'present') {
      check_in = String(b.check_in || '');
      if (!TIME_RE.test(check_in)) throw new HttpError(400, 'أدخلي وقت الحضور بصيغة صحيحة (HH:MM)');
      if (work_date === today && check_in > nowHm) throw new HttpError(400, 'وقت الحضور لا يمكن أن يكون في المستقبل');
      if (b.check_out) {
        check_out = String(b.check_out);
        if (!TIME_RE.test(check_out) || check_out <= check_in) throw new HttpError(400, 'وقت الانصراف لازم يكون بعد وقت الحضور');
        if (work_date === today && check_out > nowHm) throw new HttpError(400, 'وقت الانصراف لا يمكن أن يكون في المستقبل');
      }
      const leave = get("SELECT id FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?", employeeId, work_date, work_date);
      if (leave) throw new HttpError(409, 'الموظفة في إجازة معتمدة في هذا اليوم — ألغِي الإجازة أولًا لتسجيل الحضور', 'on_leave');
      late_minutes = computeLateMinutes(employeeId, work_date, check_in);
      status = late_minutes > 0 ? 'late' : 'present';
    }
    return tx(() => {
      run(
        `INSERT INTO attendance(employee_id, work_date, check_in, check_out, status, late_minutes, notes, recorded_by, created_at)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(employee_id, work_date) DO UPDATE SET
           check_in=excluded.check_in, check_out=excluded.check_out, status=excluded.status, late_minutes=excluded.late_minutes,
           notes=excluded.notes, recorded_by=excluded.recorded_by, created_at=excluded.created_at`,
        employeeId, work_date, check_in, check_out, status, late_minutes, notes, ctx.user.id, nowLocal()
      );
      const saved = get('SELECT * FROM attendance WHERE employee_id = ? AND work_date = ?', employeeId, work_date);
      audit(ctx.user.id, 'hr.attendance_recorded', 'attendance', saved.id, { employee_id: employeeId, work_date, status, check_in, check_out, late_minutes });
      return saved;
    });
  });

  r.delete('/api/hr/attendance/:id', 'hr.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const rec = get('SELECT * FROM attendance WHERE id = ?', id);
    if (!rec) throw new HttpError(404, 'سجل الحضور غير موجود');
    return tx(() => {
      run('DELETE FROM attendance WHERE id = ?', id);
      audit(ctx.user.id, 'hr.attendance_deleted', 'attendance', id, { employee_id: rec.employee_id, work_date: rec.work_date, status: rec.status });
      return { ok: true };
    });
  });

  // Self clock-in / clock-out — the server clock is the single source of truth.
  r.post('/api/hr/attendance/clock', 'hr.self', (ctx) => {
    const employeeId = ctx.user.employee_id;
    if (!employeeId) throw new HttpError(400, 'حسابك غير مرتبط بملف موظفة', 'no_employee_linked');
    const emp = get('SELECT id, full_name FROM employees WHERE id = ?', employeeId);
    if (!emp) throw new HttpError(404, 'ملف الموظفة غير موجود');
    const action = String(ctx.body?.action || '');
    if (!['in', 'out'].includes(action)) throw new HttpError(400, 'الإجراء غير صحيح');
    return tx(() => {
      const now = nowLocal();
      const date = now.slice(0, 10);
      const hm = now.slice(11, 16);
      const existing = get('SELECT * FROM attendance WHERE employee_id = ? AND work_date = ?', employeeId, date);
      if (action === 'in') {
        if (existing?.check_in) throw new HttpError(409, 'تم تسجيل حضورك اليوم بالفعل', 'already_checked_in');
        const leave = get("SELECT id FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?", employeeId, date, date);
        if (leave) throw new HttpError(409, 'لديكِ إجازة معتمدة اليوم — لا يمكن تسجيل الحضور', 'on_leave');
        const late = computeLateMinutes(employeeId, date, hm);
        const status = late > 0 ? 'late' : 'present';
        if (existing) {
          run('UPDATE attendance SET check_in=?, check_out=NULL, status=?, late_minutes=?, recorded_by=?, created_at=? WHERE id=?', hm, status, late, ctx.user.id, now, existing.id);
        } else {
          run('INSERT INTO attendance(employee_id, work_date, check_in, status, late_minutes, notes, recorded_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
            employeeId, date, hm, status, late, '', ctx.user.id, now);
        }
      } else {
        if (!existing?.check_in) throw new HttpError(409, 'لم يتم تسجيل حضورك اليوم بعد', 'not_checked_in');
        if (existing.check_out) throw new HttpError(409, 'تم تسجيل انصرافك اليوم بالفعل', 'already_checked_out');
        // Same-minute check-out is tolerated so a quick clock-in/clock-out never fails on the server clock.
        if (hm < existing.check_in) throw new HttpError(400, 'وقت الانصراف لازم يكون بعد وقت الحضور');
        run('UPDATE attendance SET check_out=? WHERE id=?', hm, existing.id);
      }
      const saved = get('SELECT * FROM attendance WHERE employee_id = ? AND work_date = ?', employeeId, date);
      audit(ctx.user.id, action === 'in' ? 'hr.clock_in' : 'hr.clock_out', 'attendance', saved.id, { employee_id: employeeId, date, time: hm, status: saved.status });
      return saved;
    });
  });

  r.get('/api/hr/attendance/summary', 'hr.view', (ctx) => {
    const period = isValidPeriod(ctx.query.period) ? ctx.query.period : currentPeriod();
    const { from, to } = periodRange(period);
    const workDays = Math.max(1, Number(getSettings().payroll_work_days) || 30);
    const emps = all('SELECT id, code, full_name, title, color, is_active, base_salary FROM employees ORDER BY is_active DESC, id');
    const rows = emps.map((e) => {
      const agg = attendanceAggregate(e.id, from, to);
      const unpaid = unpaidLeaveDates(e.id, from, to).size;
      const deducted = agg.absent_days + unpaid;
      return {
        employee_id: e.id, code: e.code, full_name: e.full_name, title: e.title, color: e.color, is_active: !!e.is_active,
        ...agg, unpaid_leave_days: unpaid, deducted_days: deducted,
        absence_deduction_est: round2(Number(e.base_salary || 0) / workDays * deducted)
      };
    });
    return { period, from, to, work_days: workDays, rows };
  });

  // ---------------- Leave requests ----------------
  r.get('/api/hr/leaves', ['hr.view', 'hr.manage', 'hr.self'], (ctx) => {
    const canAll = hasPerm(ctx.user, 'hr.view') || hasPerm(ctx.user, 'hr.manage');
    const where = [];
    const params = [];
    if (!canAll) {
      if (!ctx.user.employee_id) return [];
      where.push('l.employee_id = ?'); params.push(ctx.user.employee_id);
    } else if (ctx.query.employee_id) {
      where.push('l.employee_id = ?'); params.push(Number(ctx.query.employee_id));
    }
    if (['pending', 'approved', 'rejected', 'cancelled'].includes(ctx.query.status)) {
      where.push('l.status = ?'); params.push(ctx.query.status);
    }
    const cond = where.length ? where.join(' AND ') : '1=1';
    return all(
      `SELECT l.*, e.full_name AS employee_name, e.color AS employee_color, e.code AS employee_code,
              ru.full_name AS reviewer_name, cu.full_name AS created_by_name
       FROM leave_requests l JOIN employees e ON e.id = l.employee_id
       LEFT JOIN users ru ON ru.id = l.reviewed_by LEFT JOIN users cu ON cu.id = l.created_by
       WHERE ${cond}
       ORDER BY CASE l.status WHEN 'pending' THEN 0 ELSE 1 END, l.start_date DESC, l.id DESC LIMIT 200`,
      ...params
    );
  });

  r.post('/api/hr/leaves', ['hr.self', 'hr.manage'], (ctx) => {
    const b = ctx.body || {};
    const isMgr = hasPerm(ctx.user, 'hr.manage');
    let employeeId = ctx.user.employee_id;
    if (isMgr && b.employee_id) employeeId = Number(b.employee_id);
    if (!employeeId) throw new HttpError(400, 'اختاري الموظفة', 'no_employee_linked');
    const emp = get('SELECT id, full_name FROM employees WHERE id = ?', employeeId);
    if (!emp) throw new HttpError(400, 'ملف الموظفة غير موجود');
    const leave_type = LEAVE_TYPES.includes(b.leave_type) ? b.leave_type : 'annual';
    const start_date = String(b.start_date || ''), end_date = String(b.end_date || '');
    if (!isValidDateStr(start_date) || !isValidDateStr(end_date)) throw new HttpError(400, 'حددي تاريخ بداية ونهاية الإجازة');
    if (start_date > end_date) throw new HttpError(400, 'تاريخ البداية لازم يكون قبل النهاية');
    if (!isMgr && start_date < todayLocal()) throw new HttpError(400, 'لا يمكن طلب إجازة بتاريخ سابق');
    if (diffDays(start_date, end_date) > 60) throw new HttpError(400, 'مدة الإجازة لا تتجاوز 60 يومًا');
    const dates = leaveWorkingDates(employeeId, start_date, end_date);
    if (!dates.length) throw new HttpError(400, 'الفترة المختارة لا تتضمن أي أيام عمل لهذه الموظفة', 'no_working_days');
    const reason = String(b.reason || '').trim().slice(0, 500);
    return tx(() => {
      const overlap = get(
        "SELECT id FROM leave_requests WHERE employee_id = ? AND status IN ('pending', 'approved') AND start_date <= ? AND end_date >= ?",
        employeeId, end_date, start_date
      );
      if (overlap) throw new HttpError(409, 'يوجد طلب إجازة آخر متداخل مع نفس الفترة', 'leave_overlap');
      const res = run(
        "INSERT INTO leave_requests(employee_id, leave_type, start_date, end_date, days, reason, status, created_by, created_at) VALUES(?,?,?,?,?,?,'pending',?,?)",
        employeeId, leave_type, start_date, end_date, dates.length, reason, ctx.user.id, nowLocal()
      );
      audit(ctx.user.id, 'hr.leave_requested', 'leave_request', res.id, { employee_id: employeeId, leave_type, start_date, end_date, days: dates.length });
      return leaveById(res.id);
    });
  });

  r.post('/api/hr/leaves/:id/approve', 'hr.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const lv = get('SELECT * FROM leave_requests WHERE id = ?', id);
    if (!lv) throw new HttpError(404, 'طلب الإجازة غير موجود');
    if (lv.status !== 'pending') throw new HttpError(409, 'طلب الإجازة ليس قيد الانتظار', 'leave_not_pending');
    const note = String(ctx.body?.note || '').trim().slice(0, 300);
    return tx(() => {
      const overlap = get(
        "SELECT id FROM leave_requests WHERE employee_id = ? AND id != ? AND status = 'approved' AND start_date <= ? AND end_date >= ?",
        lv.employee_id, id, lv.end_date, lv.start_date
      );
      if (overlap) throw new HttpError(409, 'يوجد إجازة معتمدة أخرى متداخلة مع نفس الفترة', 'leave_overlap');
      run("UPDATE leave_requests SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?", ctx.user.id, nowLocal(), note, id);
      audit(ctx.user.id, 'hr.leave_approved', 'leave_request', id, { employee_id: lv.employee_id, leave_type: lv.leave_type, start_date: lv.start_date, end_date: lv.end_date, days: lv.days });
      return leaveById(id);
    });
  });

  r.post('/api/hr/leaves/:id/reject', 'hr.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const lv = get('SELECT * FROM leave_requests WHERE id = ?', id);
    if (!lv) throw new HttpError(404, 'طلب الإجازة غير موجود');
    if (lv.status !== 'pending') throw new HttpError(409, 'طلب الإجازة ليس قيد الانتظار', 'leave_not_pending');
    const note = String(ctx.body?.note || '').trim().slice(0, 300);
    return tx(() => {
      run("UPDATE leave_requests SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?", ctx.user.id, nowLocal(), note, id);
      audit(ctx.user.id, 'hr.leave_rejected', 'leave_request', id, { employee_id: lv.employee_id, start_date: lv.start_date, end_date: lv.end_date, note });
      return leaveById(id);
    });
  });

  r.post('/api/hr/leaves/:id/cancel', ['hr.self', 'hr.manage'], (ctx) => {
    const id = Number(ctx.params.id);
    const lv = get('SELECT * FROM leave_requests WHERE id = ?', id);
    if (!lv) throw new HttpError(404, 'طلب الإجازة غير موجود');
    const isMgr = hasPerm(ctx.user, 'hr.manage');
    if (!isMgr && lv.employee_id !== ctx.user.employee_id) throw new HttpError(403, 'ليس لديك صلاحية لتعديل هذا الطلب', 'forbidden');
    if (!['pending', 'approved'].includes(lv.status)) throw new HttpError(409, 'لا يمكن إلغاء هذا الطلب في حالته الحالية', 'leave_closed');
    if (lv.status === 'approved' && !isMgr && lv.start_date < todayLocal()) {
      throw new HttpError(409, 'لا يمكن إلغاء إجازة بدأت بالفعل — تواصلي مع الإدارة', 'leave_started');
    }
    return tx(() => {
      run("UPDATE leave_requests SET status = 'cancelled' WHERE id = ?", id);
      audit(ctx.user.id, 'hr.leave_cancelled', 'leave_request', id, { employee_id: lv.employee_id, previous_status: lv.status });
      return leaveById(id);
    });
  });

  // ---------------- Monthly targets ----------------
  r.get('/api/hr/targets', ['hr.view', 'payroll.view'], (ctx) => {
    const period = isValidPeriod(ctx.query.period) ? ctx.query.period : currentPeriod();
    const emps = all('SELECT id, code, full_name, title, color, is_active FROM employees ORDER BY is_active DESC, id');
    const targets = all('SELECT * FROM employee_targets WHERE period = ?', period);
    const tBy = new Map(targets.map((t) => [t.employee_id, t]));
    const rows = emps.map((e) => {
      const t = tBy.get(e.id) || null;
      const revenue = revenueFor(e.id, period);
      const commission = commissionFor(e.id, period);
      const target_amount = t ? round2(Number(t.target_amount)) : 0;
      const bonus_rate = t ? Number(t.bonus_rate || 0) : 0;
      return {
        employee_id: e.id, code: e.code, full_name: e.full_name, title: e.title, color: e.color, is_active: !!e.is_active,
        target_id: t?.id || null, target_amount, bonus_rate, revenue, commission,
        attainment: target_amount > 0 ? round2(revenue / target_amount * 100) : null,
        expected_bonus: targetBonusFor(target_amount, bonus_rate, revenue)
      };
    });
    return { period, rows };
  });

  r.post('/api/hr/targets', 'hr.manage', (ctx) => {
    const b = ctx.body || {};
    const employeeId = Number(b.employee_id);
    if (!get('SELECT id FROM employees WHERE id = ?', employeeId)) throw new HttpError(400, 'اختاري الموظفة');
    const period = String(b.period || '');
    if (!isValidPeriod(period)) throw new HttpError(400, 'الشهر غير صحيح — الصيغة YYYY-MM');
    if (period > currentPeriod()) throw new HttpError(400, 'لا يمكن تحديد مستهدف لشهر مستقبلي');
    const target_amount = round2(Number(b.target_amount));
    if (!Number.isFinite(target_amount) || target_amount < 0) throw new HttpError(400, 'قيمة المستهدف غير صحيحة');
    const bonus_rate = Number(b.bonus_rate ?? 0);
    if (!Number.isFinite(bonus_rate) || bonus_rate < 0 || bonus_rate > 100) throw new HttpError(400, 'نسبة الحافز لازم تكون بين 0 و100');
    return tx(() => {
      run(
        `INSERT INTO employee_targets(employee_id, period, target_amount, bonus_rate, created_by, created_at) VALUES(?,?,?,?,?,?)
         ON CONFLICT(employee_id, period) DO UPDATE SET target_amount=excluded.target_amount, bonus_rate=excluded.bonus_rate,
           created_by=excluded.created_by, created_at=excluded.created_at`,
        employeeId, period, target_amount, round2(bonus_rate), ctx.user.id, nowLocal()
      );
      const row = get('SELECT * FROM employee_targets WHERE employee_id = ? AND period = ?', employeeId, period);
      audit(ctx.user.id, 'hr.target_set', 'employee_target', row.id, { employee_id: employeeId, period, target_amount, bonus_rate });
      const draft = get("SELECT id FROM payroll_runs WHERE period = ? AND status = 'draft'", period);
      if (draft) recalcDraftRun(draft.id);
      return row;
    });
  });

  r.delete('/api/hr/targets/:id', 'hr.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const row = get('SELECT * FROM employee_targets WHERE id = ?', id);
    if (!row) throw new HttpError(404, 'المستهدف غير موجود');
    return tx(() => {
      run('DELETE FROM employee_targets WHERE id = ?', id);
      audit(ctx.user.id, 'hr.target_deleted', 'employee_target', id, { employee_id: row.employee_id, period: row.period });
      const draft = get("SELECT id FROM payroll_runs WHERE period = ? AND status = 'draft'", row.period);
      if (draft) recalcDraftRun(draft.id);
      return { ok: true };
    });
  });

  // ---------------- Payroll adjustments (bonus / deduction / advance) ----------------
  r.get('/api/hr/adjustments', ['payroll.view', 'payroll.manage', 'hr.view'], (ctx) => {
    const where = [];
    const params = [];
    if (isValidPeriod(ctx.query.period)) { where.push('a.period = ?'); params.push(ctx.query.period); }
    if (ctx.query.employee_id) { where.push('a.employee_id = ?'); params.push(Number(ctx.query.employee_id)); }
    if (['pending', 'applied', 'cancelled'].includes(ctx.query.status)) { where.push('a.status = ?'); params.push(ctx.query.status); }
    const cond = where.length ? where.join(' AND ') : '1=1';
    return all(
      `SELECT a.*, e.full_name AS employee_name, e.color AS employee_color, e.code AS employee_code, cu.full_name AS created_by_name
       FROM payroll_adjustments a JOIN employees e ON e.id = a.employee_id LEFT JOIN users cu ON cu.id = a.created_by
       WHERE ${cond} ORDER BY a.period DESC, a.id DESC LIMIT 300`, ...params
    );
  });

  r.post('/api/hr/adjustments', 'payroll.manage', (ctx) => {
    const b = ctx.body || {};
    const employeeId = Number(b.employee_id);
    if (!get('SELECT id FROM employees WHERE id = ?', employeeId)) throw new HttpError(400, 'اختاري الموظفة');
    const period = String(b.period || '');
    if (!isValidPeriod(period)) throw new HttpError(400, 'الشهر غير صحيح — الصيغة YYYY-MM');
    if (period > currentPeriod()) throw new HttpError(400, 'لا يمكن إضافة بدل أو خصم لشهر مستقبلي');
    const kind = String(b.kind || '');
    if (!ADJUSTMENT_KINDS.includes(kind)) throw new HttpError(400, 'نوع البدل أو الخصم غير صحيح');
    const amount = round2(Number(b.amount));
    if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, 'المبلغ لازم يكون أكبر من صفر');
    const reason = String(b.reason || '').trim().slice(0, 300);
    if (!reason) throw new HttpError(400, 'اكتبي سبب البدل أو الخصم');
    return tx(() => {
      const runRow = get('SELECT * FROM payroll_runs WHERE period = ?', period);
      if (runRow && runRow.status !== 'draft') throw new HttpError(409, 'مسير هذا الشهر معتمد أو مصروف — لا يمكن إضافة بدلات أو خصومات جديدة', 'payroll_locked');
      const res = run(
        "INSERT INTO payroll_adjustments(employee_id, period, kind, amount, reason, status, created_by, created_at) VALUES(?,?,?,?,?,'pending',?,?)",
        employeeId, period, kind, amount, reason, ctx.user.id, nowLocal()
      );
      audit(ctx.user.id, 'hr.adjustment_created', 'payroll_adjustment', res.id, { employee_id: employeeId, period, kind, amount, reason });
      if (runRow) recalcDraftRun(runRow.id);
      return get('SELECT * FROM payroll_adjustments WHERE id = ?', res.id);
    });
  });

  r.delete('/api/hr/adjustments/:id', 'payroll.manage', (ctx) => {
    const id = Number(ctx.params.id);
    return tx(() => {
      const adj = get('SELECT * FROM payroll_adjustments WHERE id = ?', id);
      if (!adj) throw new HttpError(404, 'البدل أو الخصم غير موجود');
      if (adj.status !== 'pending') throw new HttpError(409, 'تم تطبيق هذا البدل أو الخصم في مسير رواتب معتمد', 'payroll_locked');
      const runRow = get('SELECT * FROM payroll_runs WHERE period = ?', adj.period);
      if (runRow && runRow.status !== 'draft') throw new HttpError(409, 'مسير هذا الشهر معتمد أو مصروف — لا يمكن الحذف', 'payroll_locked');
      run('DELETE FROM payroll_adjustments WHERE id = ?', id);
      audit(ctx.user.id, 'hr.adjustment_deleted', 'payroll_adjustment', id, { employee_id: adj.employee_id, period: adj.period, kind: adj.kind, amount: adj.amount });
      if (runRow) recalcDraftRun(runRow.id);
      return { ok: true };
    });
  });

  // ---------------- Payroll runs ----------------
  r.get('/api/hr/payroll', 'payroll.view', () => {
    return all('SELECT * FROM payroll_runs ORDER BY period DESC, id DESC LIMIT 60').map(runNames);
  });

  r.get('/api/hr/payroll/:id', 'payroll.view', (ctx) => runDetail(Number(ctx.params.id)));

  r.post('/api/hr/payroll', 'payroll.manage', (ctx) => {
    const period = String(ctx.body?.period || '');
    return tx(() => {
      const id = createRun(period, ctx.body?.notes, ctx.user.id);
      return runDetail(id);
    });
  });

  r.post('/api/hr/payroll/:id/refresh', 'payroll.manage', (ctx) => {
    const id = Number(ctx.params.id);
    return tx(() => {
      recalcDraftRun(id);
      audit(ctx.user.id, 'hr.payroll_refreshed', 'payroll_run', id, {});
      return runDetail(id);
    });
  });

  r.post('/api/hr/payroll/:id/approve', 'payroll.approve', (ctx) => {
    const id = Number(ctx.params.id);
    return tx(() => {
      approveRun(id, ctx.user.id);
      return runDetail(id);
    });
  });

  r.post('/api/hr/payroll/:id/revert', 'payroll.approve', (ctx) => {
    const id = Number(ctx.params.id);
    return tx(() => {
      revertRun(id, ctx.user.id);
      return runDetail(id);
    });
  });

  r.post('/api/hr/payroll/:id/pay', 'payroll.approve', (ctx) => {
    const id = Number(ctx.params.id);
    const method = String(ctx.body?.method || 'cash');
    return tx(() => {
      payRun(id, { method, userId: ctx.user.id });
      return runDetail(id);
    });
  });

  r.delete('/api/hr/payroll/:id', 'payroll.manage', (ctx) => {
    const id = Number(ctx.params.id);
    return tx(() => {
      deleteDraftRun(id, ctx.user.id);
      return { ok: true };
    });
  });

  // ---------------- Specialist self-service ----------------
  r.get('/api/hr/me', 'hr.self', (ctx) => {
    const employeeId = ctx.user.employee_id;
    if (!employeeId) throw new HttpError(400, 'حسابك غير مرتبط بملف موظفة', 'no_employee_linked');
    const e = get(
      'SELECT id, code, full_name, title, phone, color, commission_type, commission_value, base_salary, is_active, hired_at FROM employees WHERE id = ?', employeeId
    );
    if (!e) throw new HttpError(404, 'ملف الموظفة غير موجود');
    const today = todayLocal();
    const period = currentPeriod();
    const { from, to } = periodRange(period);
    const shift = shiftOn(employeeId, today);
    const record = get('SELECT * FROM attendance WHERE employee_id = ? AND work_date = ?', employeeId, today) || null;
    const leave = get(
      "SELECT id, leave_type, start_date, end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ? ORDER BY id DESC LIMIT 1",
      employeeId, today, today
    ) || null;
    const target = get('SELECT * FROM employee_targets WHERE employee_id = ? AND period = ?', employeeId, period);
    const revenue = revenueFor(employeeId, period);
    const commission = commissionFor(employeeId, period);
    const target_amount = target ? round2(Number(target.target_amount)) : 0;
    const bonus_rate = target ? Number(target.bonus_rate || 0) : 0;
    const leaves = all(
      `SELECT l.*, ru.full_name AS reviewer_name FROM leave_requests l LEFT JOIN users ru ON ru.id = l.reviewed_by
       WHERE l.employee_id = ? ORDER BY l.id DESC LIMIT 12`, employeeId
    );
    const payslips = all(
      `SELECT pi.*, r.period, r.status AS run_status, r.paid_at, r.payment_method
       FROM payroll_items pi JOIN payroll_runs r ON r.id = pi.run_id
       WHERE pi.employee_id = ? AND r.status IN ('approved', 'paid') ORDER BY r.period DESC LIMIT 8`, employeeId
    );
    return {
      employee: e,
      today: { date: today, weekday: weekdayIdx(today), shift, record, leave, now: nowLocal() },
      period,
      month: attendanceAggregate(employeeId, from, to),
      target: target ? {
        target_amount, bonus_rate, revenue, commission,
        attainment: target_amount > 0 ? round2(revenue / target_amount * 100) : null,
        expected_bonus: targetBonusFor(target_amount, bonus_rate, revenue)
      } : null,
      leaves, payslips
    };
  });
}
