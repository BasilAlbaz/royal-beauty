import { all, get, getSettings } from '../db-core.js';
import { todayLocal, addDays, round2, weekdayIdx, fmtDT, minutesOf, endMinutes } from '../util.js';

const dtFrom = (d) => d + 'T00:00:00';
const dtTo = (d) => d + 'T23:59:59';

const dayFmt = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });

export function rangeFor(range) {
  const today = todayLocal();
  if (range === 'today') {
    return { from: today, to: today, prevFrom: addDays(today, -1), prevTo: addDays(today, -1), type: 'hour', key: 'today' };
  }
  if (range === '30d' || range === '30') {
    return { from: addDays(today, -29), to: today, prevFrom: addDays(today, -59), prevTo: addDays(today, -30), type: 'day', key: '30d' };
  }
  if (range === 'month') {
    const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
    const from = `${today.slice(0, 7)}-01`;
    const prevStart = new Date(y, m - 2, 1);
    const prevEnd = new Date(y, m - 1, 0);
    return { from, to: today, prevFrom: fmtDT(prevStart).slice(0, 10), prevTo: fmtDT(prevEnd).slice(0, 10), type: 'day', key: 'month' };
  }
  return { from: addDays(today, -6), to: today, prevFrom: addDays(today, -13), prevTo: addDays(today, -7), type: 'day', key: '7d' };
}

export function financeTotals(from, to) {
  const inv = get(
    "SELECT COUNT(*) AS c, COALESCE(SUM(total),0) AS total, COALESCE(SUM(discount_total),0) AS discounts FROM invoices WHERE created_at BETWEEN ? AND ? AND status != 'voided'",
    dtFrom(from), dtTo(to));
  const ref = get("SELECT COALESCE(SUM(amount),0) AS total FROM refunds WHERE status='approved' AND COALESCE(approved_at,created_at) BETWEEN ? AND ?", dtFrom(from), dtTo(to));
  const collected = get('SELECT COALESCE(SUM(amount),0) AS total FROM payments WHERE created_at BETWEEN ? AND ?', dtFrom(from), dtTo(to));
  const expenses = get("SELECT COALESCE(SUM(amount),0) AS total FROM expenses WHERE expense_date BETWEEN ? AND ? AND status='approved'", from, to);
  const commissions = get('SELECT COALESCE(SUM(amount),0) AS total FROM commission_ledger WHERE created_at BETWEEN ? AND ?', dtFrom(from), dtTo(to));
  const productCogs = get(
    "SELECT COALESCE(SUM(-sm.qty * COALESCE(sm.cost_snapshot, 0)),0) AS v FROM stock_movements sm WHERE sm.type IN ('sale', 'refund_return') AND sm.created_at BETWEEN ? AND ?",
    dtFrom(from), dtTo(to));
  // Use the cost captured on each stock movement at consumption time — never today's product cost.
  const consumCogs = get(
    "SELECT COALESCE(SUM(-sm.qty * COALESCE(sm.cost_snapshot, p.cost_price)),0) AS v FROM stock_movements sm JOIN products p ON p.id = sm.product_id WHERE sm.type = 'service_consumption' AND sm.created_at BETWEEN ? AND ?",
    dtFrom(from), dtTo(to));
  const newCustomers = get('SELECT COUNT(*) AS c FROM customers WHERE created_at BETWEEN ? AND ?', dtFrom(from), dtTo(to));
  const invoiceTax = get(
    "SELECT COALESCE(SUM(tax_total),0) AS v FROM invoices WHERE created_at BETWEEN ? AND ? AND status != 'voided'",
    dtFrom(from), dtTo(to));
  const refundTax = get(
    `SELECT COALESCE(SUM(ri.tax_amount),0) AS v FROM refund_items ri
     JOIN refunds r ON r.id = ri.refund_id JOIN invoices i ON i.id = r.invoice_id
     WHERE r.status='approved' AND COALESCE(r.approved_at,r.created_at) BETWEEN ? AND ? AND i.status != 'voided'`,
    dtFrom(from), dtTo(to));
  const bookings = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status != 'cancelled'", dtFrom(from), dtTo(to));
  const noShows = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status = 'no_show'", dtFrom(from), dtTo(to));
  // Appointment status funnel: arrived = showed up at the center (waiting or being served or finished),
  // started = service actually began, completed = finished and billed. These must never be conflated.
  const arrived = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status IN ('arrived','in_progress','completed')", dtFrom(from), dtTo(to));
  const started = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status IN ('in_progress','completed')", dtFrom(from), dtTo(to));
  const completed = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status = 'completed'", dtFrom(from), dtTo(to));
  const cancelled = get("SELECT COUNT(*) AS c FROM appointments WHERE start_at BETWEEN ? AND ? AND status = 'cancelled'", dtFrom(from), dtTo(to));

  const netSales = round2(Number(inv.total) - Number(ref.total));
  const taxCollected = round2(Number(invoiceTax.v) - Number(refundTax.v));
  const revenueExTax = round2(netSales - taxCollected);
  const cogs = round2(Number(productCogs.v) + Number(consumCogs.v));
  const exp = round2(Number(expenses.total));
  const comm = round2(Number(commissions.total));
  const arrivedC = Number(arrived.c), noShowC = Number(noShows.c);
  return {
    net_sales: netSales, refunds: round2(Number(ref.total)), collected: round2(Number(collected.total)),
    tax_collected: taxCollected, revenue_ex_tax: revenueExTax,
    expenses: exp, commissions: comm, cogs, net_profit: round2(revenueExTax - cogs - comm - exp),
    discounts: round2(Number(inv.discounts)), invoices_count: Number(inv.c),
    avg_ticket: Number(inv.c) > 0 ? round2(netSales / Number(inv.c)) : 0,
    new_customers: Number(newCustomers.c), bookings: Number(bookings.c),
    arrived: arrivedC, started: Number(started.c), completed: Number(completed.c),
    cancelled: Number(cancelled.c), no_shows: noShowC,
    // attendance: of the clients expected to show up (showed + no-show), how many actually came.
    attendance_rate: arrivedC + noShowC > 0 ? round2(arrivedC / (arrivedC + noShowC) * 100) : null
  };
}

export function dailySeries(from, to) {
  const invRows = all("SELECT substr(created_at,1,10) AS d, SUM(total) AS v FROM invoices WHERE created_at BETWEEN ? AND ? AND status != 'voided' GROUP BY d", dtFrom(from), dtTo(to));
  const refRows = all("SELECT substr(COALESCE(approved_at,created_at),1,10) AS d, SUM(amount) AS v FROM refunds WHERE status='approved' AND COALESCE(approved_at,created_at) BETWEEN ? AND ? GROUP BY d", dtFrom(from), dtTo(to));
  const apptRows = all("SELECT substr(start_at,1,10) AS d, COUNT(*) AS v FROM appointments WHERE start_at BETWEEN ? AND ? AND status != 'cancelled' GROUP BY d", dtFrom(from), dtTo(to));
  const inv = Object.fromEntries(invRows.map((r) => [r.d, Number(r.v) || 0]));
  const ref = Object.fromEntries(refRows.map((r) => [r.d, Number(r.v) || 0]));
  const apt = Object.fromEntries(apptRows.map((r) => [r.d, Number(r.v) || 0]));
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    out.push({ date: d, label: dayFmt.format(new Date(d + 'T12:00:00')), value: round2((inv[d] || 0) - (ref[d] || 0)), bookings: apt[d] || 0 });
  }
  return out;
}

export function hourlySeries(date) {
  const settings = getSettings();
  const openH = Math.floor(minutesOf(settings.open_time) / 60);
  // A midnight close (00:00 → 1440) ends at hour 24; bucket by start hour, so cap at 23.
  const closeH = Math.min(23, Math.ceil(endMinutes(settings.close_time) / 60));
  const invRows = all("SELECT CAST(substr(created_at,12,2) AS INTEGER) AS h, SUM(total) AS v FROM invoices WHERE substr(created_at,1,10) = ? AND status != 'voided' GROUP BY h", date);
  const refRows = all("SELECT CAST(substr(COALESCE(approved_at,created_at),12,2) AS INTEGER) AS h, SUM(amount) AS v FROM refunds WHERE status='approved' AND substr(COALESCE(approved_at,created_at),1,10) = ? GROUP BY h", date);
  const aptRows = all("SELECT CAST(substr(start_at,12,2) AS INTEGER) AS h, COUNT(*) AS v FROM appointments WHERE substr(start_at,1,10) = ? AND status != 'cancelled' GROUP BY h", date);
  const inv = Object.fromEntries(invRows.map((r) => [r.h, Number(r.v) || 0]));
  const ref = Object.fromEntries(refRows.map((r) => [r.h, Number(r.v) || 0]));
  const apt = Object.fromEntries(aptRows.map((r) => [r.h, Number(r.v) || 0]));
  const label = (h) => (h < 12 ? `${h} ص` : h === 12 ? '12 م' : `${h - 12} م`);
  const out = [];
  for (let h = openH; h <= closeH; h++) {
    out.push({ date: `${date}T${String(h).padStart(2, '0')}:00:00`, label: label(h), value: round2((inv[h] || 0) - (ref[h] || 0)), bookings: apt[h] || 0 });
  }
  return out;
}

export function paymentBreakdown(from, to) {
  const rows = all('SELECT method, COALESCE(SUM(amount),0) AS total, COUNT(*) AS c FROM payments WHERE created_at BETWEEN ? AND ? GROUP BY method', dtFrom(from), dtTo(to));
  return rows.map((r) => ({ method: r.method, total: round2(Number(r.total)), count: Number(r.c) }));
}

export function expensesByCategory(from, to) {
  return all("SELECT category, COALESCE(SUM(amount),0) AS total, COUNT(*) AS c FROM expenses WHERE expense_date BETWEEN ? AND ? AND status='approved' GROUP BY category ORDER BY total DESC", from, to)
    .map((r) => ({ category: r.category, total: round2(Number(r.total)), count: Number(r.c) }));
}
