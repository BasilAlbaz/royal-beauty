import { all, get, run, tx, audit, openRegisterSession, getSettings } from '../db.js';
import { HttpError, nowLocal, todayLocal, addDays, round2, isValidDateStr } from '../util.js';
import * as analytics from '../logic/analytics.js';

function sessionSummary(sessionId) {
  const s = get('SELECT * FROM register_sessions WHERE id = ?', sessionId);
  if (!s) return null;
  const pays = all('SELECT method, COALESCE(SUM(amount),0) AS total, COUNT(*) AS c FROM payments WHERE register_session_id = ? GROUP BY method', sessionId);
  const cashIn = round2(Number(pays.find((p) => p.method === 'cash')?.total || 0));
  const cashOut = round2(Number(get("SELECT COALESCE(SUM(amount),0) AS v FROM expenses WHERE register_session_id = ? AND method = 'cash'", sessionId).v));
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
    return all(
      `SELECT e.*, u.full_name AS created_by_name, r.opened_at AS register_opened_at
       FROM expenses e LEFT JOIN users u ON u.id = e.created_by LEFT JOIN register_sessions r ON r.id = e.register_session_id
       WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date DESC, e.id DESC LIMIT 300`, from, to);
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
      let sessionId = null;
      if (method === 'cash') {
        const s = openRegisterSession();
        if (!s) throw new HttpError(400, 'المصروف النقدي يتطلب وجود خزنة مفتوحة', 'register_closed');
        sessionId = s.id;
      }
      const res = run('INSERT INTO expenses(category, description, amount, expense_date, method, register_session_id, created_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
        category, description, amount, date, method, sessionId, ctx.user.id, nowLocal());
      audit(ctx.user.id, 'expense.created', 'expense', res.id, { category, amount, method, date });
      return { id: res.id };
    });
  });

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
         WHERE e.expense_date BETWEEN ? AND ? ORDER BY e.id DESC LIMIT 400`, from, to);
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
      `SELECT ii.name, SUM(ii.qty) AS qty, ROUND(SUM(ii.net_total), 2) AS revenue
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.created_at BETWEEN ? AND ? AND i.status != 'voided' AND ii.item_type IN ('service', 'product')
       GROUP BY ii.name ORDER BY revenue DESC LIMIT 10`, dtF, dtT);
    const top_employees = all(
      `SELECT e.id, e.full_name AS name, e.color, COUNT(ii.id) AS services_count, ROUND(SUM(ii.net_total), 2) AS revenue
       FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id JOIN employees e ON e.id = ii.employee_id
       WHERE i.created_at BETWEEN ? AND ? AND i.status != 'voided' AND ii.item_type = 'service'
       GROUP BY e.id ORDER BY revenue DESC`, dtF, dtT)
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
    const completed = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status = 'completed'", dtF, dtT).c;
    const cancelled = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status = 'cancelled'", dtF, dtT).c;
    return {
      range, summary: { ...summary, completed_appointments: Number(completed), cancelled_appointments: Number(cancelled) },
      revenue_by_day: analytics.dailySeries(from, to),
      top_services, top_employees, top_customers,
      payment_methods: analytics.paymentBreakdown(from, to),
      expenses_by_category: analytics.expensesByCategory(from, to),
      inventory
    };
  });
}
