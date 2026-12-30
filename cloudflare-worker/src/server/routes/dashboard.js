import { all, get, getSettings } from '../db-core.js';
import { hasPerm } from '../auth.js';
import { nowLocal, todayLocal, addDays, weekdayIdx, minutesOf, round2 } from '../util.js';
import * as analytics from '../logic/analytics.js';
import * as apptLogic from '../logic/appointments.js';

const delta = (a, b) => (b !== null && b !== undefined && Math.abs(b) > 1e-9 ? round2(((a - b) / Math.abs(b)) * 100) : null);

export default function register(r) {
  r.get('/api/dashboard', 'dashboard.view', (ctx) => {
    const user = ctx.user;
    const range = analytics.rangeFor(String(ctx.query.range || '7d'));
    const today = todayLocal();
    const now = nowLocal();
    const fin = analytics.financeTotals(range.from, range.to);
    const prev = analytics.financeTotals(range.prevFrom, range.prevTo);
    const series = range.type === 'hour' ? analytics.hourlySeries(range.from) : analytics.dailySeries(range.from, range.to);
    const canFin = hasPerm(user, 'finance.view');
    const canProfit = hasPerm(user, 'finance.profit');
    const canInv = hasPerm(user, 'inventory.view');

    const todayList = apptLogic.listAppointments(user, { from: today, to: today });

    const settings = getSettings();
    const wd = weekdayIdx(today);
    const nowMin = minutesOf(now.slice(11, 16));
    const emps = all('SELECT * FROM employees WHERE is_active = 1 ORDER BY id');
    const shifts = apptLogic.getShiftsMap();
    const todayItems = all(
      `SELECT ai.employee_id, ai.start_at, ai.end_at, ai.block_end, a.status, a.id AS appointment_id
       FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id
       WHERE substr(ai.start_at, 1, 10) = ? AND a.status NOT IN ('cancelled', 'no_show')`, today);
    const team = emps.map((e) => {
      const shift = shifts[e.id]?.[wd] || null;
      const mine = todayItems.filter((i) => i.employee_id === e.id).sort((a, b) => a.start_at.localeCompare(b.start_at));
      let status = 'off', current = null, next = null;
      if (shift) {
        const s = minutesOf(shift.start), en = minutesOf(shift.end);
        if (nowMin < s) status = 'soon';
        else if (nowMin >= en) status = 'done';
        else status = 'available';
        if (nowMin >= s && nowMin < en) {
          const cur = mine.find((i) => i.start_at <= now && now < i.block_end && ['arrived', 'in_progress', 'confirmed'].includes(i.status));
          if (cur) { status = 'busy'; current = cur; }
        }
        next = mine.find((i) => i.start_at > now && ['confirmed', 'arrived', 'in_progress'].includes(i.status)) || null;
      }
      const bookedMin = mine.reduce((sm, i) => sm + Math.max(0, minutesOf(i.end_at.slice(11, 16)) - minutesOf(i.start_at.slice(11, 16))), 0);
      const shiftMin = shift ? minutesOf(shift.end) - minutesOf(shift.start) : 0;
      return {
        id: e.id, name: e.full_name, title: e.title, color: e.color, shift,
        status, now_appointment: current ? { start_at: current.start_at, end_at: current.end_at } : null,
        next_start: next?.start_at || null, today_count: mine.length,
        utilization: shiftMin > 0 ? Math.min(100, Math.round((bookedMin / shiftMin) * 100)) : 0
      };
    });

    const pendingCount = get("SELECT COUNT(*) AS c FROM appointments WHERE status = 'pending'").c;
    const arrivedNow = get("SELECT COUNT(*) AS c FROM appointments WHERE substr(start_at,1,10) = ? AND status IN ('arrived','in_progress')", today).c;

    const lowStock = canInv ? all(
      `SELECT id, name, kind, stock_qty, reorder_level, unit, expiry_date FROM products
       WHERE is_active = 1 AND stock_qty <= reorder_level ORDER BY (reorder_level - stock_qty) DESC LIMIT 8`) : [];
    const expiring = canInv ? all(
      `SELECT id, name, stock_qty, unit, expiry_date FROM products
       WHERE is_active = 1 AND expiry_date IS NOT NULL AND expiry_date <= ? ORDER BY expiry_date LIMIT 5`,
      addDays(today, 30)) : [];
    const latestInvoices = (canFin || hasPerm(user, 'pos.use')) ? all(
      `SELECT i.id, i.number, i.total, i.status, i.created_at, c.full_name AS customer_name,
              (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS items_count
       FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id ORDER BY i.id DESC LIMIT 6`) : [];

    return {
      range: { from: range.from, to: range.to, key: range.key, prev_from: range.prevFrom, prev_to: range.prevTo, type: range.type },
      can: { finance: canFin, profit: canProfit },
      kpis: {
        net_sales: fin.net_sales, collected: fin.collected, invoices_count: fin.invoices_count, avg_ticket: fin.avg_ticket,
        new_customers: fin.new_customers, bookings: fin.bookings, attendance_rate: fin.attendance_rate,
        deltas: {
          net_sales: delta(fin.net_sales, prev.net_sales), collected: delta(fin.collected, prev.collected),
          invoices_count: delta(fin.invoices_count, prev.invoices_count), avg_ticket: delta(fin.avg_ticket, prev.avg_ticket),
          new_customers: delta(fin.new_customers, prev.new_customers), bookings: delta(fin.bookings, prev.bookings)
        }
      },
      finance: canFin ? {
        net_sales: fin.net_sales, tax_collected: fin.tax_collected, revenue_ex_tax: fin.revenue_ex_tax,
        refunds: fin.refunds, cogs: fin.cogs, commissions: fin.commissions, expenses: fin.expenses,
        net_profit: fin.net_profit, margin: fin.revenue_ex_tax > 0 ? round2((fin.net_profit / fin.revenue_ex_tax) * 100) : 0
      } : null,
      series,
      today_appointments: todayList,
      team,
      latest_invoices: latestInvoices,
      low_stock: lowStock,
      expiring,
      ops: {
        today_bookings: todayList.filter((a) => a.status !== 'cancelled').length,
        pending_count: pendingCount, arrived_now: arrivedNow,
        no_shows_today: todayList.filter((a) => a.status === 'no_show').length,
        completed_today: todayList.filter((a) => a.status === 'completed').length
      }
    };
  });
}
