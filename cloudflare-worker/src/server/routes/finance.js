import { all, get, run, tx, audit, openRegisterSession, getSettings } from '../db-core.js';
import { hasPerm } from '../auth.js';
import { HttpError, nowLocal, todayLocal, addDays, round2, isValidDateStr, parseDT, fmtDT } from '../util.js';
import * as analytics from '../logic/analytics.js';
import { approveRefund, rejectRefund } from '../logic/billing.js';
import { assertPeriodOpen, validatePeriod, isPeriodLocked } from '../logic/financial-controls.js';

function sessionSummary(sessionId) {
  const s = get('SELECT * FROM register_sessions WHERE id = ?', sessionId);
  if (!s) return null;
  const pays = all('SELECT method, COALESCE(SUM(amount),0) AS total, COUNT(*) AS c FROM payments WHERE register_session_id = ? GROUP BY method', sessionId);
  const cashIn = round2(Number(pays.find((p) => p.method === 'cash')?.total || 0));
  const operatingCashOut = round2(Number(get("SELECT COALESCE(SUM(amount),0) AS v FROM expenses WHERE register_session_id = ? AND method = 'cash' AND status = 'approved'", sessionId).v));
  const supplierCashOut = round2(Number(get("SELECT COALESCE(SUM(amount),0) AS v FROM supplier_payments WHERE session_id = ? AND method = 'cash'", sessionId).v));
  const cashOut = round2(operatingCashOut + supplierCashOut);
  const opening = round2(Number(s.opening_balance));
  const expected = round2(opening + cashIn - cashOut);
  return {
    session: {
      ...s,
      opened_by_name: get('SELECT full_name FROM users WHERE id = ?', s.opened_by)?.full_name || '',
      closed_by_name: s.closed_by ? (get('SELECT full_name FROM users WHERE id = ?', s.closed_by)?.full_name || '') : null
    },
    summary: {
      opening_balance: opening, cash_in: cashIn, cash_out: cashOut,
      operating_cash_out: operatingCashOut, supplier_cash_out: supplierCashOut,
      net_payments: round2(pays.reduce((a, p) => a + Number(p.total), 0)),
      expected_cash: expected,
      by_method: pays.map((p) => ({ method: p.method, total: round2(Number(p.total)), count: Number(p.c) })),
      payments_count: pays.reduce((a, p) => a + Number(p.c), 0),
      expenses_count: Number(get('SELECT COUNT(*) AS c FROM expenses WHERE register_session_id = ?', sessionId).c)
    }
  };
}

export default function register(r) {
  // ---------------- Cash register ----------------
  r.get('/api/finance/register/current', ['finance.register', 'finance.view', 'pos.use'], () => {
    const s = openRegisterSession();
    return s ? sessionSummary(s.id) : { session: null, summary: null };
  });

  r.get('/api/finance/register/history', ['finance.view', 'finance.register'], () => {
    return all('SELECT * FROM register_sessions WHERE status = ? ORDER BY id DESC LIMIT 40', 'closed').map((s) => ({
      ...s,
      opened_by_name: get('SELECT full_name FROM users WHERE id = ?', s.opened_by)?.full_name || '',
      closed_by_name: s.closed_by ? (get('SELECT full_name FROM users WHERE id = ?', s.closed_by)?.full_name || '') : null
    }));
  });

  r.post('/api/finance/register/open', 'finance.register', (ctx) => {
    const opening = round2(Number(ctx.body?.opening_balance ?? 0));
    if (!Number.isFinite(opening) || opening < 0) throw new HttpError(400, 'الرصيد الافتتاحي غير صحيح');
    return tx(() => {
      if (openRegisterSession()) throw new HttpError(409, 'توجد خزنة مفتوحة بالفعل', 'register_already_open');
      const res = run("INSERT INTO register_sessions(opened_by, opened_at, opening_balance, status) VALUES(?,?,?,'open')", ctx.user.id, nowLocal(), opening);
      audit(ctx.user.id, 'register.opened', 'register_session', res.id, { opening_balance: opening });
      return sessionSummary(res.id);
    });
  });

  r.post('/api/finance/register/close', 'finance.register', (ctx) => {
    const counted = round2(Number(ctx.body?.counted_cash));
    if (!Number.isFinite(counted) || counted < 0) throw new HttpError(400, 'أدخلي المبلغ الفعلي الموجود في الدرج');
    return tx(() => {
      assertPeriodOpen(todayLocal(), 'إقفال الخزنة');
      const s = openRegisterSession();
      if (!s) throw new HttpError(400, 'لا توجد خزنة مفتوحة لإقفالها', 'register_closed');
      const before = sessionSummary(s.id);
      const expected = before.summary.expected_cash;
      const diff = round2(counted - expected);
      run("UPDATE register_sessions SET status='closed', closed_by=?, closed_at=?, counted_cash=?, expected_cash=?, difference=?, notes=? WHERE id=?",
        ctx.user.id, nowLocal(), counted, expected, diff, String(ctx.body?.notes || '').trim(), s.id);
      audit(ctx.user.id, 'register.closed', 'register_session', s.id, { expected, counted, difference: diff, notes: ctx.body?.notes || '' });
      return sessionSummary(s.id);
    });
  });

  // ---------------- Expenses ----------------
  r.get('/api/finance/expenses', 'finance.view', (ctx) => {
    const from = ctx.query.from || addDays(todayLocal(), -30);
    const to = ctx.query.to || todayLocal();
    const status = ctx.query.status || 'all';
    return all(
      `SELECT e.*, u.full_name AS created_by_name, au.full_name AS approved_by_name, ru.full_name AS rejected_by_name, r.opened_at AS register_opened_at
       FROM expenses e LEFT JOIN users u ON u.id = e.created_by LEFT JOIN users au ON au.id = e.approved_by
       LEFT JOIN users ru ON ru.id = e.rejected_by LEFT JOIN register_sessions r ON r.id = e.register_session_id
       WHERE e.expense_date BETWEEN ? AND ? AND (? = 'all' OR e.status = ?) ORDER BY e.expense_date DESC, e.id DESC LIMIT 500`, from, to, status, status);
  });

  r.post('/api/finance/expenses', 'finance.manage', (ctx) => {
    const b = ctx.body || {};
    const category = String(b.category || '').trim();
    const description = String(b.description || '').trim();
    const amount = round2(Number(b.amount));
    const method = ['cash', 'card', 'transfer', 'wallet'].includes(b.method) ? b.method : 'cash';
    const date = b.expense_date && isValidDateStr(b.expense_date) ? b.expense_date : todayLocal();
    if (!category) throw new HttpError(400, 'اختاري بند المصروف');
    if (!description) throw new HttpError(400, 'اكتبي وصف المصروف');
    if (!(amount > 0)) throw new HttpError(400, 'أدخلي مبلغ المصروف');
    if (date > todayLocal()) throw new HttpError(400, 'لا يمكن تسجيل مصروف بتاريخ مستقبلي');
    return tx(() => {
      assertPeriodOpen(date, 'تسجيل مصروف');
      const threshold = Number(getSettings().expense_approval_threshold || 0);
      const needsApproval = amount > threshold;
      let sessionId = null;
      if (!needsApproval && method === 'cash') {
        const s = openRegisterSession();
        if (!s) throw new HttpError(400, 'المصروف النقدي يتطلب وجود خزنة مفتوحة', 'register_closed');
        sessionId = s.id;
      }
      const now = nowLocal();
      const res = run(
        `INSERT INTO expenses(category, description, amount, expense_date, method, register_session_id, created_by, created_at, status, approved_by, approved_at)
         VALUES(?,?,?,?,?,?,?,?,'pending',NULL,NULL)`,
        category, description, amount, date, method, sessionId, ctx.user.id, now);
      if (!needsApproval) run("UPDATE expenses SET status='approved', approved_by=?, approved_at=? WHERE id=?", ctx.user.id, now, res.id);
      audit(ctx.user.id, needsApproval ? 'expense.approval_requested' : 'expense.created', 'expense', res.id,
        { category, amount, method, date, status: needsApproval ? 'pending' : 'approved', threshold });
      return { id: res.id, status: needsApproval ? 'pending' : 'approved', approval_required: needsApproval };
    });
  });

  r.post('/api/finance/expenses/:id/approve', 'finance.expense.approve', (ctx) => tx(() => {
    const id = Number(ctx.params.id);
    const expense = get('SELECT * FROM expenses WHERE id = ?', id);
    if (!expense) throw new HttpError(404, 'المصروف غير موجود');
    if (expense.status !== 'pending') throw new HttpError(409, 'طلب المصروف ليس قيد الاعتماد', 'expense_not_pending');
    if (expense.created_by === ctx.user.id) throw new HttpError(403, 'لا يمكن اعتماد مصروف أنشأتِه بنفسك — يلزم اعتماد مستخدم آخر', 'self_approval_forbidden');
    assertPeriodOpen(expense.expense_date, 'اعتماد مصروف');
    let sessionId = null;
    if (expense.method === 'cash') {
      const session = openRegisterSession();
      if (!session) throw new HttpError(400, 'اعتماد المصروف النقدي يتطلب خزنة مفتوحة', 'register_closed');
      sessionId = session.id;
    }
    const now = nowLocal();
    run("UPDATE expenses SET status='approved', approved_by=?, approved_at=?, approval_note=?, register_session_id=? WHERE id=? AND status='pending'",
      ctx.user.id, now, String(ctx.body?.note || '').trim(), sessionId, id);
    audit(ctx.user.id, 'expense.approved', 'expense', id, { amount: expense.amount, method: expense.method, expense_date: expense.expense_date, register_session_id: sessionId });
    return { id, status: 'approved' };
  }));

  r.post('/api/finance/expenses/:id/reject', 'finance.expense.approve', (ctx) => tx(() => {
    const id = Number(ctx.params.id), reason = String(ctx.body?.reason || '').trim();
    const expense = get('SELECT * FROM expenses WHERE id = ?', id);
    if (!expense) throw new HttpError(404, 'المصروف غير موجود');
    if (expense.status !== 'pending') throw new HttpError(409, 'طلب المصروف ليس قيد الاعتماد', 'expense_not_pending');
    if (expense.created_by === ctx.user.id) throw new HttpError(403, 'لا يمكن رفض مصروف أنشأتِه بنفسك', 'self_approval_forbidden');
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب رفض المصروف');
    run("UPDATE expenses SET status='rejected', rejected_by=?, rejected_at=?, rejection_reason=? WHERE id=? AND status='pending'", ctx.user.id, nowLocal(), reason, id);
    audit(ctx.user.id, 'expense.rejected', 'expense', id, { amount: expense.amount, reason });
    return { id, status: 'rejected' };
  }));

  // A pending request is overdue once it has waited 48 hours from created_at (server time).
  const APPROVAL_OVERDUE_HOURS = 48;
  const approvalOverdueCutoff = (serverNow) => {
    const d = parseDT(serverNow);
    return d ? fmtDT(new Date(d.getTime() - APPROVAL_OVERDUE_HOURS * 3600 * 1000)) : '';
  };

  r.get('/api/finance/approvals/summary', ['finance.expense.approve', 'pos.refund.approve'], (ctx) => {
    const now = nowLocal();
    const cutoff = approvalOverdueCutoff(now);
    const expensesCount = hasPerm(ctx.user, 'finance.expense.approve')
      ? Number(get("SELECT COUNT(*) AS c FROM expenses WHERE status='pending'").c) : 0;
    const refundsCount = hasPerm(ctx.user, 'pos.refund.approve')
      ? Number(get("SELECT COUNT(*) AS c FROM refunds WHERE status='pending'").c) : 0;
    const expensesOverdue = hasPerm(ctx.user, 'finance.expense.approve')
      ? Number(get("SELECT COUNT(*) AS c FROM expenses WHERE status='pending' AND created_at <= ?", cutoff).c) : 0;
    const refundsOverdue = hasPerm(ctx.user, 'pos.refund.approve')
      ? Number(get("SELECT COUNT(*) AS c FROM refunds WHERE status='pending' AND created_at <= ?", cutoff).c) : 0;
    const total = expensesCount + refundsCount;
    return {
      total, expenses: expensesCount, refunds: refundsCount,
      expenses_overdue: expensesOverdue, refunds_overdue: refundsOverdue,
      overdue: expensesOverdue + refundsOverdue,
      overdue_hours: APPROVAL_OVERDUE_HOURS, overdue_cutoff: cutoff,
      server_now: now,
      action_required: total > 0,
      label: total ? `${total} طلبات مالية بانتظار القرار` : 'لا توجد اعتمادات معلقة'
    };
  });

  r.get('/api/finance/approvals', ['finance.expense.approve', 'pos.refund.approve'], (ctx) => {
    const now = nowLocal();
    const cutoff = approvalOverdueCutoff(now);
    const expenses = hasPerm(ctx.user, 'finance.expense.approve') ? all(
      `SELECT e.*, u.full_name AS created_by_name FROM expenses e LEFT JOIN users u ON u.id=e.created_by WHERE e.status='pending' ORDER BY e.expense_date, e.id`)
      .map((e) => ({ ...e, overdue: String(e.created_at || '') <= cutoff })) : [];
    const refunds = hasPerm(ctx.user, 'pos.refund.approve') ? all(
      `SELECT r.*, i.number AS invoice_number, i.customer_id, c.full_name AS customer_name, u.full_name AS created_by_name
       FROM refunds r JOIN invoices i ON i.id=r.invoice_id LEFT JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=r.created_by
       WHERE r.status='pending' ORDER BY r.created_at, r.id`).map((r) => ({
         ...r, overdue: String(r.created_at || '') <= cutoff,
         items: all('SELECT ri.*, ii.name, ii.item_type FROM refund_items ri JOIN invoice_items ii ON ii.id=ri.invoice_item_id WHERE ri.refund_id=? ORDER BY ri.id', r.id)
       })) : [];
    const expenseHistory = hasPerm(ctx.user, 'finance.expense.approve') ? all(
      `SELECT e.*, u.full_name AS created_by_name, au.full_name AS approved_by_name, ru.full_name AS rejected_by_name
       FROM expenses e LEFT JOIN users u ON u.id=e.created_by LEFT JOIN users au ON au.id=e.approved_by LEFT JOIN users ru ON ru.id=e.rejected_by
       WHERE e.status IN ('approved','rejected') ORDER BY COALESCE(e.approved_at,e.rejected_at,e.created_at) DESC LIMIT 100`) : [];
    const refundHistory = hasPerm(ctx.user, 'pos.refund.approve') ? all(
      `SELECT r.*, i.number AS invoice_number, c.full_name AS customer_name, u.full_name AS created_by_name,
              au.full_name AS approved_by_name, ru.full_name AS rejected_by_name
       FROM refunds r JOIN invoices i ON i.id=r.invoice_id LEFT JOIN customers c ON c.id=i.customer_id
       LEFT JOIN users u ON u.id=r.created_by LEFT JOIN users au ON au.id=r.approved_by LEFT JOIN users ru ON ru.id=r.rejected_by
       WHERE r.status IN ('approved','rejected') ORDER BY COALESCE(r.approved_at,r.rejected_at,r.created_at) DESC LIMIT 100`) : [];
    return { expenses, refunds, history: { expenses: expenseHistory, refunds: refundHistory }, server_now: now, overdue_hours: APPROVAL_OVERDUE_HOURS, overdue_cutoff: cutoff };
  });

  r.post('/api/finance/refunds/:id/approve', 'pos.refund.approve', (ctx) => approveRefund(ctx.user, Number(ctx.params.id)));
  r.post('/api/finance/refunds/:id/reject', 'pos.refund.approve', (ctx) => rejectRefund(ctx.user, Number(ctx.params.id), ctx.body?.reason));

  r.get('/api/finance/periods', 'finance.view', () => all(
    `SELECT l.*, u.full_name AS locked_by_name, uu.full_name AS unlocked_by_name
     FROM financial_period_locks l LEFT JOIN users u ON u.id=l.locked_by LEFT JOIN users uu ON uu.id=l.unlocked_by ORDER BY l.period DESC LIMIT 36`));
  r.post('/api/finance/periods/:period/lock', 'finance.period.manage', (ctx) => tx(() => {
    const period = validatePeriod(ctx.params.period);
    if (period > todayLocal().slice(0, 7)) throw new HttpError(400, 'لا يمكن قفل فترة مستقبلية');
    if (isPeriodLocked(period)) throw new HttpError(409, 'الفترة مقفلة بالفعل', 'period_already_locked');
    const pendingExpense = get("SELECT id FROM expenses WHERE status='pending' AND substr(expense_date,1,7)=? LIMIT 1", period);
    const pendingRefund = get("SELECT id FROM refunds WHERE status='pending' AND substr(created_at,1,7)=? LIMIT 1", period);
    if (pendingExpense || pendingRefund) throw new HttpError(409, 'لا يمكن قفل الفترة مع وجود طلبات مالية معلقة — اعتمديها أو ارفضيها أولًا', 'pending_financial_approvals');
    const now = nowLocal();
    run(`INSERT INTO financial_period_locks(period, locked_by, locked_at, unlocked_by, unlocked_at, unlock_reason) VALUES(?,?,?,NULL,NULL,'')
         ON CONFLICT(period) DO UPDATE SET locked_by=excluded.locked_by, locked_at=excluded.locked_at, unlocked_by=NULL, unlocked_at=NULL, unlock_reason=''`, period, ctx.user.id, now);
    audit(ctx.user.id, 'finance.period_locked', 'financial_period', null, { period });
    return { period, locked: true, locked_at: now };
  }));
  r.post('/api/finance/periods/:period/unlock', 'finance.period.manage', (ctx) => tx(() => {
    const period = validatePeriod(ctx.params.period), reason = String(ctx.body?.reason || '').trim();
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب إعادة فتح الفترة المالية');
    const lock = get('SELECT * FROM financial_period_locks WHERE period=? AND unlocked_at IS NULL', period);
    if (!lock) throw new HttpError(409, 'الفترة غير مقفلة', 'period_not_locked');
    const now = nowLocal();
    run('UPDATE financial_period_locks SET unlocked_by=?, unlocked_at=?, unlock_reason=? WHERE period=? AND unlocked_at IS NULL', ctx.user.id, now, reason, period);
    audit(ctx.user.id, 'finance.period_unlocked', 'financial_period', null, { period, reason });
    return { period, locked: false, unlocked_at: now };
  }));

  // ---------------- Overview & transactions ----------------
  r.get('/api/finance/overview', 'finance.view', (ctx) => {
    const from = ctx.query.from && isValidDateStr(ctx.query.from) ? ctx.query.from : addDays(todayLocal(), -29);
    const to = ctx.query.to && isValidDateStr(ctx.query.to) ? ctx.query.to : todayLocal();
    if (from > to) throw new HttpError(400, 'الفترة غير صحيحة');
    return {
      range: { from, to },
      totals: analytics.financeTotals(from, to),
      by_method: analytics.paymentBreakdown(from, to),
      expenses_by_category: analytics.expensesByCategory(from, to),
      series: analytics.dailySeries(from, to)
    };
  });

  r.get('/api/finance/transactions', 'finance.view', (ctx) => {
    const from = ctx.query.from || addDays(todayLocal(), -29);
    const to = ctx.query.to || todayLocal();
    const kind = ctx.query.kind || 'all';
    const rows = [];
    if (kind === 'all' || kind === 'payments') {
      const pays = all(
        `SELECT p.id, p.created_at AS dt, p.type, p.amount, p.method, p.reference, p.note, p.receipt_no,
                c.full_name AS customer_name, i.number AS invoice_number, u.full_name AS user_name, r.opened_at AS register_opened_at
         FROM payments p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN users u ON u.id = p.created_by LEFT JOIN register_sessions r ON r.id = p.register_session_id
         WHERE p.created_at BETWEEN ? AND ? ORDER BY p.id DESC LIMIT 400`, from + 'T00:00:00', to + 'T23:59:59');
      for (const p of pays) rows.push({ kind: 'payment', id: p.id, dt: p.dt, subtype: p.type, description: p.note || p.receipt_no, ref: p.invoice_number || p.receipt_no, customer_name: p.customer_name, method: p.method, amount: p.amount, user_name: p.user_name });
    }
    if (kind === 'all' || kind === 'expenses') {
      const exps = all(
        `SELECT e.*, u.full_name AS user_name FROM expenses e LEFT JOIN users u ON u.id = e.created_by
         WHERE e.expense_date BETWEEN ? AND ? AND e.status='approved' ORDER BY e.id DESC LIMIT 400`, from, to);
      for (const e of exps) rows.push({ kind: 'expense', id: e.id, dt: e.created_at, subtype: 'expense', description: e.description, ref: e.category, customer_name: null, method: e.method, amount: -e.amount, user_name: e.user_name });
    }
    rows.sort((a, b) => String(b.dt).localeCompare(String(a.dt)));
    return rows.slice(0, 400);
  });

  // ---------------- Reports ----------------
  r.get('/api/reports', 'reports.view', (ctx) => {
    const today = todayLocal();
    const from = ctx.query.from && isValidDateStr(ctx.query.from) ? ctx.query.from : addDays(today, -29);
    const to = ctx.query.to && isValidDateStr(ctx.query.to) ? ctx.query.to : today;
    if (from > to) throw new HttpError(400, 'الفترة غير صحيحة');
    const dtF = from + 'T00:00:00', dtT = to + 'T23:59:59';
    const summary = analytics.financeTotals(from, to);
    const range = { from, to };
    const top_services = all(
      `SELECT ii.name, SUM(ii.qty - ii.refunded_qty) AS qty,
              ROUND(SUM(ii.net_total - COALESCE((SELECT SUM(ri.amount - ri.tax_amount) FROM refund_items ri
                JOIN refunds r ON r.id = ri.refund_id WHERE ri.invoice_item_id = ii.id AND r.status='approved' AND COALESCE(r.approved_at,r.created_at) BETWEEN ? AND ?), 0)), 2) AS revenue
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.created_at BETWEEN ? AND ? AND i.status != 'voided' AND ii.item_type IN ('service', 'product')
       GROUP BY ii.name ORDER BY revenue DESC LIMIT 10`, dtF, dtT, dtF, dtT);
    const top_employees = all(
      `SELECT e.id, e.full_name AS name, e.color, SUM(ii.qty - ii.refunded_qty) AS services_count,
              ROUND(SUM(ii.net_total - COALESCE((SELECT SUM(ri.amount - ri.tax_amount) FROM refund_items ri
                JOIN refunds r ON r.id = ri.refund_id WHERE ri.invoice_item_id = ii.id AND r.status='approved' AND COALESCE(r.approved_at,r.created_at) BETWEEN ? AND ?), 0)), 2) AS revenue
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id JOIN employees e ON e.id = ii.employee_id
       WHERE i.created_at BETWEEN ? AND ? AND i.status != 'voided' AND ii.item_type = 'service'
       GROUP BY e.id ORDER BY revenue DESC`, dtF, dtT, dtF, dtT)
      .map((e) => ({
        ...e,
        commission: round2(Number(get('SELECT COALESCE(SUM(amount),0) AS v FROM commission_ledger WHERE employee_id = ? AND created_at BETWEEN ? AND ?', e.id, dtF, dtT).v))
      }));
    const top_customers = all(
      `SELECT c.id, c.full_name AS name, c.phone, COUNT(i.id) AS invoices_count, ROUND(SUM(i.total - i.refunded_total), 2) AS spent
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       WHERE i.created_at BETWEEN ? AND ? AND i.status != 'voided'
       GROUP BY c.id ORDER BY spent DESC LIMIT 10`, dtF, dtT);
    const inventory = {
      sku_count: Number(get('SELECT COUNT(*) AS c FROM products WHERE is_active = 1').c),
      retail_cost_value: round2(Number(get("SELECT COALESCE(SUM(stock_qty * cost_price),0) AS v FROM products WHERE is_active = 1 AND kind = 'retail'").v)),
      consumables_cost_value: round2(Number(get("SELECT COALESCE(SUM(stock_qty * cost_price),0) AS v FROM products WHERE is_active = 1 AND kind = 'consumable'").v)),
      low_stock_count: Number(get('SELECT COUNT(*) AS c FROM products WHERE is_active = 1 AND stock_qty <= reorder_level').c),
      expiring_count: Number(get("SELECT COUNT(*) AS c FROM products WHERE is_active = 1 AND expiry_date IS NOT NULL AND expiry_date BETWEEN ? AND ?", today, addDays(today, 30)).c)
    };
    return {
      range, summary: { ...summary, completed_appointments: summary.completed, cancelled_appointments: summary.cancelled },
      revenue_by_day: analytics.dailySeries(from, to),
      top_services, top_employees, top_customers,
      payment_methods: analytics.paymentBreakdown(from, to),
      expenses_by_category: analytics.expensesByCategory(from, to),
      inventory
    };
  });
}
