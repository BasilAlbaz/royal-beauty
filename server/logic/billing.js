import { all, get, run, tx, getSettings, openRegisterSession, audit } from '../db.js';
import { hasPerm, verifyPassword } from '../auth.js';
import { HttpError, nowLocal, round2, addDays, dateOnly } from '../util.js';
import { nextInvoiceNo, nextCreditNo, nextPaymentNo } from './numbers.js';

const METHODS = ['cash', 'card', 'wallet', 'transfer'];
const METHOD_LABELS = { cash: 'نقدي', card: 'بطاقة', wallet: 'محفظة إلكترونية', transfer: 'تحويل بنكي / إنستاباي' };
export const METHOD_KEYS = METHODS;

export function computeInvoiceStatus(total, paid, refundedTotal = 0) {
  if (refundedTotal > 0.005) return paid <= 0.005 ? 'refunded' : 'partially_refunded';
  if (total <= 0.005) return 'paid';
  if (paid <= 0.005) return 'unpaid';
  if (paid + 0.005 < total) return 'partially_paid';
  return 'paid';
}

function commissionFor(emp, basis, qty) {
  if (!emp) return { type: null, value: 0, amount: 0 };
  if (emp.commission_type === 'percent') return { type: 'percent', value: emp.commission_value, amount: round2(basis * emp.commission_value / 100) };
  if (emp.commission_type === 'fixed') return { type: 'fixed', value: emp.commission_value, amount: round2(emp.commission_value * qty) };
  return { type: 'none', value: 0, amount: 0 };
}

export function issueInvoice(user, body) {
  if (!hasPerm(user, 'pos.use')) throw new HttpError(403, 'ليس لديك صلاحية استخدام الكاشير');
  return tx(() => {
    const settings = getSettings();
    const now = nowLocal();
    const requestId = body.request_id ? String(body.request_id) : null;
    if (requestId) {
      const existing = get('SELECT id FROM invoices WHERE request_id = ?', requestId);
      if (existing) return getInvoiceDetail(user, existing.id);
    }
    const customerId = body.customer_id ? Number(body.customer_id) : null;
    const customer = customerId ? get('SELECT * FROM customers WHERE id = ?', customerId) : null;
    if (customerId && !customer) throw new HttpError(400, 'العميلة غير موجودة');
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) throw new HttpError(400, 'أضيفي خدمات أو منتجات للفاتورة أولًا');

    const lines = [];
    for (const raw of rawItems) {
      const type = raw.item_type;
      const refId = Number(raw.ref_id);
      const qty = Number(raw.qty || 1);
      if (!(qty > 0) || qty > 999) throw new HttpError(400, 'الكمية غير صحيحة');
      let discount = round2(Number(raw.discount_amount || 0) || 0);
      if (discount < 0) discount = 0;

      if (type === 'service') {
        const svc = get('SELECT * FROM services WHERE id = ?', refId);
        if (!svc || !svc.is_active) throw new HttpError(400, 'الخدمة غير متاحة');
        let empId = raw.employee_id ? Number(raw.employee_id) : null;
        let unit = round2(svc.price), redemptionId = null, allocated = 0;
        if (raw.redemption_item_id) {
          if (!customer) throw new HttpError(400, 'استبدال جلسة الباقة يتطلب اختيار العميلة');
          const cpi = get(
            `SELECT cpi.*, cp.customer_id, cp.status AS cp_status, cp.expires_at, cp.name AS package_name
             FROM customer_package_items cpi JOIN customer_packages cp ON cp.id = cpi.customer_package_id WHERE cpi.id = ?`,
            Number(raw.redemption_item_id));
          if (!cpi || cpi.customer_id !== customer.id) throw new HttpError(400, 'جلسة الباقة لا تخص هذه العميلة');
          if (cpi.cp_status !== 'active') throw new HttpError(400, 'الباقة غير نشطة');
          if (cpi.expires_at < now.slice(0, 10)) throw new HttpError(400, 'الباقة منتهية الصلاحية');
          if (cpi.service_id !== svc.id) throw new HttpError(400, 'الجلسة المختارة لا تطابق الخدمة');
          if (cpi.used_sessions >= cpi.total_sessions) throw new HttpError(409, 'لا توجد جلسات متبقية في الباقة', 'no_sessions_left');
          redemptionId = cpi.id; allocated = round2(cpi.unit_value); unit = 0; discount = 0;
        }
        if (!empId) throw new HttpError(400, `اختاري الأخصائية لخدمة «${svc.name}»`);
        const emp = get('SELECT * FROM employees WHERE id = ? AND is_active = 1', empId);
        if (!emp) throw new HttpError(400, 'الأخصائية غير متاحة');
        if (!get('SELECT 1 AS x FROM service_employees WHERE service_id = ? AND employee_id = ?', svc.id, empId)) {
          throw new HttpError(400, `الأخصائية «${emp.full_name}» غير مؤهلة لخدمة «${svc.name}»`, 'not_qualified');
        }
        if (discount > unit * qty + 0.005) throw new HttpError(400, 'الخصم أكبر من قيمة البند');
        lines.push({ item_type: 'service', ref_id: svc.id, name: svc.name, qty, unit_price: unit, discount_amount: redemptionId ? 0 : discount, employee: emp, redemption_item_id: redemptionId, allocated_value: allocated, appointment_item_id: raw.appointment_item_id ? Number(raw.appointment_item_id) : null, svc });
      } else if (type === 'product') {
        const p = get('SELECT * FROM products WHERE id = ?', refId);
        if (!p || !p.is_active || p.kind !== 'retail') throw new HttpError(400, 'المنتج غير متاح للبيع');
        if (discount > p.sale_price * qty + 0.005) throw new HttpError(400, 'الخصم أكبر من قيمة البند');
        lines.push({ item_type: 'product', ref_id: p.id, name: p.name, qty, unit_price: round2(p.sale_price), discount_amount: discount, product: p });
      } else if (type === 'package') {
        if (!customer) throw new HttpError(400, 'بيع الباقة يتطلب اختيار العميلة');
        const pkg = get('SELECT * FROM packages WHERE id = ? AND is_active = 1', refId);
        if (!pkg) throw new HttpError(400, 'الباقة غير متاحة');
        if (discount > pkg.price * qty + 0.005) throw new HttpError(400, 'الخصم أكبر من قيمة البند');
        lines.push({ item_type: 'package', ref_id: pkg.id, name: pkg.name, qty, unit_price: round2(pkg.price), discount_amount: discount, pkg });
      } else {
        throw new HttpError(400, 'نوع بند غير معروف');
      }
    }

    // Retail stock availability (aggregate per product)
    const productNeed = {};
    for (const l of lines) if (l.item_type === 'product') productNeed[l.ref_id] = (productNeed[l.ref_id] || 0) + l.qty;
    for (const [pid, qty] of Object.entries(productNeed)) {
      const p = get('SELECT id, name, stock_qty FROM products WHERE id = ?', Number(pid));
      if (qty > p.stock_qty + 0.0001) throw new HttpError(409, `المخزون غير كافٍ من «${p.name}» — المتاح ${p.stock_qty}`, 'insufficient_product_stock', { product: p.name, available: p.stock_qty });
    }

    // Totals
    let subtotal = 0, lineDiscountTotal = 0;
    for (const l of lines) {
      l.gross_total = round2(l.qty * l.unit_price);
      l.discount_amount = round2(l.discount_amount);
      l.line_total = round2(l.gross_total - l.discount_amount);
      subtotal += l.gross_total; lineDiscountTotal += l.discount_amount;
    }
    subtotal = round2(subtotal); lineDiscountTotal = round2(lineDiscountTotal);
    const base = round2(subtotal - lineDiscountTotal);

    // Invoice-level discount
    const invDisc = body.invoice_discount || {};
    let discountType = null, discountValue = 0, invDiscountAmount = 0;
    const discountReason = String(invDisc.reason || '').trim();
    if (Number(invDisc.value) > 0) {
      if (!hasPerm(user, 'pos.discount')) throw new HttpError(403, 'ليس لديك صلاحية إضافة خصومات');
      discountType = invDisc.type === 'amount' ? 'amount' : 'percent';
      discountValue = Number(invDisc.value);
      if (discountType === 'percent') {
        if (discountValue > 100) throw new HttpError(400, 'نسبة الخصم لا تتجاوز 100%');
        invDiscountAmount = round2(base * discountValue / 100);
      } else {
        invDiscountAmount = round2(discountValue);
        if (invDiscountAmount > base) throw new HttpError(400, 'قيمة الخصم أكبر من إجمالي الفاتورة');
      }
    }
    const discountTotal = round2(lineDiscountTotal + invDiscountAmount);
    if (discountTotal > 0 && !discountReason && (invDiscountAmount > 0 || lineDiscountTotal > 0)) {
      // reason is always required when any discount exists
      throw new HttpError(400, 'اكتبي سبب الخصم', 'discount_reason_required');
    }
    const taxRate = Number(settings.tax_rate || 0);
    const taxable = round2(base - invDiscountAmount);
    const taxTotal = taxRate > 0 ? round2(taxable * taxRate / 100) : 0;
    const total = round2(taxable + taxTotal);

    // Discount approval threshold
    let approvedBy = null, approvalNote = '';
    const pctOfGross = subtotal > 0 ? (discountTotal / subtotal) * 100 : 0;
    const needsApproval = discountTotal > 0 && (pctOfGross > Number(settings.discount_threshold_percent) + 1e-9 || discountTotal > Number(settings.discount_threshold_amount) + 1e-9);
    if (needsApproval) {
      const ap = body.approval || {};
      if (!ap.username || !ap.password) {
        throw new HttpError(403, `الخصم (${discountTotal} ج.م / ${pctOfGross.toFixed(1)}%) يتجاوز الحد المسموح — مطلوب اعتماد مدير`, 'approval_required', { discount_total: discountTotal, percent: round2(pctOfGross) });
      }
      const approver = get('SELECT * FROM users WHERE username = ? AND is_active = 1', String(ap.username).trim());
      if (!approver || !verifyPassword(ap.password, approver.password_hash) || !hasPerm(approver, 'pos.discount.approve')) {
        throw new HttpError(403, 'بيانات اعتماد المدير غير صحيحة أو لا تملك صلاحية اعتماد الخصومات', 'invalid_approval');
      }
      approvedBy = approver.id;
      approvalNote = `اعتماد: ${approver.full_name} (${approver.username})`;
    }

    // Allocate invoice-level discount proportionally across lines
    let allocatedSoFar = 0, baseSoFar = 0;
    lines.forEach((l, idx) => {
      const share = base > 0 ? round2(invDiscountAmount * l.line_total / base) : 0;
      l._invShare = share;
      baseSoFar += l.line_total; allocatedSoFar += share;
      l.net_total = round2(l.line_total - share);
    });
    // fix rounding difference on the last line with non-zero base
    const diff = round2(invDiscountAmount - allocatedSoFar);
    if (Math.abs(diff) > 0.0001 && base > 0) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (lines[i].line_total > 0) { lines[i].net_total = round2(lines[i].net_total - diff); break; }
      }
    }

    // Appointment
    let appointment = null, deposits = [];
    if (body.appointment_id) {
      appointment = get('SELECT * FROM appointments WHERE id = ?', Number(body.appointment_id));
      if (!appointment) throw new HttpError(404, 'الحجز غير موجود');
      if (customerId !== appointment.customer_id) throw new HttpError(400, 'العميلة لا تطابق صاحبة الحجز');
      if (get('SELECT id FROM invoices WHERE appointment_id = ?', appointment.id)) throw new HttpError(409, 'هذا الحجز صدرت له فاتورة بالفعل', 'already_invoiced');
      if (!['arrived', 'in_progress'].includes(appointment.status)) throw new HttpError(400, 'لا يمكن إصدار فاتورة لحجز في هذه الحالة', 'invalid_appointment_status');
      deposits = all("SELECT * FROM payments WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", appointment.id);
    }
    const depositApplied = round2(deposits.reduce((s, p) => s + p.amount, 0));
    if (depositApplied > total + 0.005) {
      throw new HttpError(400, `العربون المدفوع (${depositApplied} ج.م) أكبر من إجمالي الفاتورة (${total} ج.م) — عدّلي الفاتورة أو استردي الفرق`, 'deposit_exceeds_total');
    }

    // Payments
    const newPayments = (Array.isArray(body.payments) ? body.payments : [])
      .map((p) => ({ method: p.method, amount: round2(Number(p.amount) || 0), reference: String(p.reference || '').trim() }))
      .filter((p) => p.amount > 0);
    for (const p of newPayments) {
      if (!METHODS.includes(p.method)) throw new HttpError(400, 'طريقة دفع غير صحيحة');
    }
    const newPayTotal = round2(newPayments.reduce((s, p) => s + p.amount, 0));
    const paidTotal = round2(depositApplied + newPayTotal);
    if (paidTotal > total + 0.005) throw new HttpError(400, 'المبلغ المدفوع أكبر من إجمالي الفاتورة', 'overpaid');
    const isCredit = paidTotal + 0.005 < total;
    if (isCredit) {
      if (!body.allow_credit) throw new HttpError(400, `المتبقي ${round2(total - paidTotal)} ج.م — كمّلي التحصيل أو فعّلي البيع الآجل`, 'underpaid');
      if (!hasPerm(user, 'pos.credit')) throw new HttpError(403, 'البيع الآجل يتطلب صلاحية خاصة', 'credit_forbidden');
      if (!customer) throw new HttpError(400, 'البيع الآجل يتطلب اختيار العميلة');
    }
    const session = openRegisterSession();
    if (newPayments.length && !session) throw new HttpError(400, 'الخزنة مغلقة — افتحي الخزنة أولًا من شاشة المالية', 'register_closed');

    // Create invoice
    const number = nextInvoiceNo(now);
    const status = computeInvoiceStatus(total, paidTotal, 0);
    const inv = run(
      `INSERT INTO invoices(number, customer_id, appointment_id, status, subtotal, line_discount_total, invoice_discount, discount_total,
        discount_type, discount_value, discount_reason, tax_total, total, paid_total, refunded_total, approved_by, approval_note,
        notes, request_id, created_by, register_session_id, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      number, customerId, appointment?.id || null, status, subtotal, lineDiscountTotal, invDiscountAmount, discountTotal,
      discountType, discountValue, discountReason, taxTotal, total, paidTotal, 0, approvedBy, approvalNote,
      String(body.notes || '').trim(), requestId, user.id, session?.id || null, now
    );
    const invoiceId = inv.id;

    // Items + side effects
    const consumed = {}; // product_id -> qty
    const warnings = [];
    for (const l of lines) {
      let comm = { type: null, value: 0, amount: 0 };
      if (l.item_type === 'service') {
        const basis = l.redemption_item_id ? l.allocated_value : l.net_total;
        comm = commissionFor(l.employee, basis, l.qty);
      }
      const itemRes = run(
        `INSERT INTO invoice_items(invoice_id, item_type, ref_id, name, qty, unit_price, discount_amount, gross_total, line_total, net_total,
          employee_id, commission_type, commission_value, commission_amount, cost_snapshot, redemption_item_id, allocated_value, appointment_item_id)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        invoiceId, l.item_type, l.ref_id, l.name, l.qty, l.unit_price, l.discount_amount, l.gross_total, l.line_total, l.net_total,
        l.employee?.id || null, comm.type, comm.value, comm.amount,
        l.item_type === 'product' ? round2(l.product.cost_price) : 0,
        l.redemption_item_id || null, l.allocated_value || 0, l.appointment_item_id || null
      );
      if (l.item_type === 'service') {
        if (comm.amount) {
          run('INSERT INTO commission_ledger(employee_id, invoice_id, invoice_item_id, amount, kind, note, created_at) VALUES(?,?,?,?,?,?,?)',
            l.employee.id, invoiceId, itemRes.id, comm.amount, 'earning', `فاتورة ${number} — ${l.name}`, now);
        }
        if (l.redemption_item_id) {
          const upd = run('UPDATE customer_package_items SET used_sessions = used_sessions + 1 WHERE id = ? AND used_sessions < total_sessions', l.redemption_item_id);
          if (!upd.changes) throw new HttpError(409, 'الجلسة مستخدمة بالفعل — حدّثي بيانات الباقات', 'session_already_used');
          const cp = get('SELECT customer_package_id FROM customer_package_items WHERE id = ?', l.redemption_item_id);
          run(`UPDATE customer_packages SET status = 'exhausted' WHERE id = ? AND NOT EXISTS
               (SELECT 1 FROM customer_package_items WHERE customer_package_id = ? AND used_sessions < total_sessions)`, cp.customer_package_id, cp.customer_package_id);
        }
        const recipe = all('SELECT product_id, qty FROM service_consumables WHERE service_id = ?', l.ref_id);
        for (const r of recipe) consumed[r.product_id] = round2((consumed[r.product_id] || 0) + r.qty * l.qty);
      } else if (l.item_type === 'product') {
        run('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 3) WHERE id = ?', l.qty, l.ref_id);
        run('INSERT INTO stock_movements(product_id, type, qty, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?)',
          l.ref_id, 'sale', -l.qty, number, `بيع بالفاتورة ${number}`, user.id, now);
      } else if (l.item_type === 'package') {
        const pkgItems = all('SELECT pi.*, s.price AS list_price FROM package_items pi JOIN services s ON s.id = pi.service_id WHERE pi.package_id = ?', l.pkg.id);
        const listValue = pkgItems.reduce((s, pi) => s + pi.sessions * pi.list_price, 0);
        const pkgCount = Math.round(l.qty);
        const netPerPkg = pkgCount > 0 ? round2(l.net_total / pkgCount) : l.net_total;
        for (let n = 0; n < pkgCount; n++) {
          const cp = run(
            'INSERT INTO customer_packages(customer_id, package_id, name, price_paid, purchased_at, expires_at, invoice_id, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
            customer.id, l.pkg.id, l.pkg.name, netPerPkg, now, addDays(now, l.pkg.validity_days), invoiceId, 'active', now
          );
          for (const pi of pkgItems) {
            const unitValue = listValue > 0 ? round2(netPerPkg * (pi.sessions * pi.list_price) / listValue / pi.sessions) : 0;
            run('INSERT INTO customer_package_items(customer_package_id, service_id, total_sessions, used_sessions, unit_value) VALUES(?,?,?,0,?)', cp.id, pi.service_id, pi.sessions, unitValue);
          }
        }
      }
    }
    for (const [pid, qty] of Object.entries(consumed)) {
      const p = get('SELECT id, name, stock_qty FROM products WHERE id = ?', Number(pid));
      run('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 3) WHERE id = ?', qty, Number(pid));
      run('INSERT INTO stock_movements(product_id, type, qty, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?)',
        Number(pid), 'service_consumption', -qty, number, `استهلاك خدمات بالفاتورة ${number}`, user.id, now);
      if (p.stock_qty - qty < 0) warnings.push(`رصيد «${p.name}» أصبح سالبًا بعد استهلاك الخدمة (${round2(p.stock_qty - qty)}) — راجعي المخزون`);
    }

    // Apply appointment deposits
    for (const d of deposits) {
      run("UPDATE payments SET invoice_id = ?, type = 'deposit_applied' WHERE id = ?", invoiceId, d.id);
    }
    if (appointment) {
      run("UPDATE appointments SET status = 'completed', updated_at = ? WHERE id = ?", now, appointment.id);
      run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
        appointment.id, 'completed', `إتمام الخدمة وإصدار الفاتورة ${number}${depositApplied ? ` (عربون مطبق: ${depositApplied} ج.م)` : ''}`, user.id, now);
    }

    // New payments
    for (const p of newPayments) {
      const receipt = nextPaymentNo(now);
      run(
        `INSERT INTO payments(receipt_no, type, invoice_id, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        receipt, 'payment', invoiceId, appointment?.id || null, customerId, p.amount, p.method, p.reference, session.id, user.id, now, `تحصيل فاتورة ${number}`
      );
    }

    // Loyalty
    if (customer && total > 0) {
      const divisor = Number(settings.loyalty_divisor || 10);
      const pts = Math.floor(total / divisor);
      if (pts > 0) run('INSERT INTO loyalty_transactions(customer_id, points, reason, invoice_id, created_by, created_at) VALUES(?,?,?,?,?,?)',
        customer.id, pts, `نقاط فاتورة ${number}`, invoiceId, user.id, now);
    }

    audit(user.id, 'invoice.issued', 'invoice', invoiceId, { number, total, paid_total: paidTotal, deposit_applied: depositApplied, discount_total: discountTotal, approved_by: approvedBy, appointment_id: appointment?.id || null });
    const detail = getInvoiceDetail(user, invoiceId);
    if (warnings.length) detail.warnings = warnings;
    return detail;
  });
}

export function getInvoiceDetail(user, id) {
  const inv = get(
    `SELECT i.*, c.full_name AS customer_name, c.phone AS customer_phone, c.code AS customer_code,
            u.full_name AS created_by_name, ap.full_name AS approved_by_name, r.opened_at AS register_opened_at
     FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id
     LEFT JOIN users u ON u.id = i.created_by LEFT JOIN users ap ON ap.id = i.approved_by
     LEFT JOIN register_sessions r ON r.id = i.register_session_id WHERE i.id = ?`, id);
  if (!inv) throw new HttpError(404, 'الفاتورة غير موجودة');
  const items = all(
    `SELECT ii.*, e.full_name AS employee_name, e.color AS employee_color,
            s.duration_min AS service_duration, p.sku AS product_sku
     FROM invoice_items ii LEFT JOIN employees e ON e.id = ii.employee_id
     LEFT JOIN services s ON ii.item_type = 'service' AND s.id = ii.ref_id
     LEFT JOIN products p ON ii.item_type = 'product' AND p.id = ii.ref_id
     WHERE ii.invoice_id = ? ORDER BY ii.id`, id);
  const payments = all(
    `SELECT p.*, u.full_name AS created_by_name, rs.opened_at AS register_opened_at
     FROM payments p LEFT JOIN users u ON u.id = p.created_by LEFT JOIN register_sessions rs ON rs.id = p.register_session_id
     WHERE p.invoice_id = ? ORDER BY p.id`, id);
  const refunds = all('SELECT r.*, u.full_name AS created_by_name FROM refunds r LEFT JOIN users u ON u.id = r.created_by WHERE r.invoice_id = ? ORDER BY r.id DESC', id);
  for (const r of refunds) r.items = all('SELECT ri.*, ii.name, ii.item_type FROM refund_items ri JOIN invoice_items ii ON ii.id = ri.invoice_item_id WHERE ri.refund_id = ?', r.id);
  const appointment = inv.appointment_id ? get('SELECT id, code, start_at, end_at FROM appointments WHERE id = ?', inv.appointment_id) : null;
  return { ...inv, items, payments, refunds, appointment };
}

export function collectInvoicePayment(user, invoiceId, body) {
  if (!hasPerm(user, 'pos.use')) throw new HttpError(403, 'ليس لديك صلاحية تحصيل المدفوعات');
  return tx(() => {
    const inv = get('SELECT * FROM invoices WHERE id = ?', invoiceId);
    if (!inv) throw new HttpError(404, 'الفاتورة غير موجودة');
    if (inv.status === 'refunded' || inv.refunded_total >= inv.total - 0.005) {
      throw new HttpError(400, 'لا يمكن تحصيل دفعة على فاتورة مستردة بالكامل', 'invoice_refunded');
    }
    const remaining = round2(inv.total - inv.paid_total);
    if (remaining <= 0.005) throw new HttpError(400, 'الفاتورة مسددة بالكامل بالفعل', 'nothing_due');
    const amount = round2(Number(body?.amount || 0));
    if (!(amount > 0)) throw new HttpError(400, 'أدخلي مبلغ الدفعة');
    if (amount > remaining + 0.005) throw new HttpError(400, `المبلغ أكبر من المتبقي على الفاتورة (${remaining} ج.م)`, 'overpaid');
    const method = METHODS.includes(body?.method) ? body.method : 'cash';
    const session = openRegisterSession();
    if (!session) throw new HttpError(400, 'الخزنة مغلقة — افتحي الخزنة أولًا من شاشة المالية', 'register_closed');
    const now = nowLocal();
    const receipt = nextPaymentNo(now);
    run(
      `INSERT INTO payments(receipt_no, type, invoice_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      receipt, 'payment', invoiceId, inv.customer_id, amount, method, String(body?.reference || '').trim(), session.id, user.id, now,
      `تحصيل دفعة — فاتورة ${inv.number}`
    );
    const newPaid = round2(inv.paid_total + amount);
    const newStatus = computeInvoiceStatus(inv.total, newPaid, inv.refunded_total);
    run('UPDATE invoices SET paid_total = ?, status = ? WHERE id = ?', newPaid, newStatus, invoiceId);
    audit(user.id, 'invoice.payment_collected', 'invoice', invoiceId, { amount, method, receipt, paid_total: newPaid, status: newStatus });
    return getInvoiceDetail(user, invoiceId);
  });
}

export function createRefund(user, invoiceId, body) {
  if (!hasPerm(user, 'pos.refund')) throw new HttpError(403, 'ليس لديك صلاحية تنفيذ الاسترداد');
  return tx(() => {
    const inv = get('SELECT * FROM invoices WHERE id = ?', invoiceId);
    if (!inv) throw new HttpError(404, 'الفاتورة غير موجودة');
    // Zero-total invoices are normally non-refundable, except to reverse a package-session redemption (BR-08).
    const canReverseRedemption = !!get('SELECT 1 AS x FROM invoice_items WHERE invoice_id = ? AND redemption_item_id IS NOT NULL LIMIT 1', invoiceId);
    if (inv.paid_total <= 0.005 && !canReverseRedemption) throw new HttpError(400, 'لا يوجد مبلغ محصّل قابل للاسترداد في هذه الفاتورة');
    const reason = String(body.reason || '').trim();
    if (!reason) throw new HttpError(400, 'اكتبي سبب الاسترداد');
    const method = METHODS.includes(body.method) ? body.method : 'cash';
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (!rawItems.length) throw new HttpError(400, 'اختاري بنود الاسترداد');
    const now = nowLocal();
    const invItems = {};
    for (const it of all('SELECT * FROM invoice_items WHERE invoice_id = ?', invoiceId)) invItems[it.id] = it;

    const picks = [];
    let totalRefund = 0;
    for (const raw of rawItems) {
      const qty = Number(raw.qty);
      if (!(qty > 0)) continue;
      const item = invItems[Number(raw.item_id)];
      if (!item) throw new HttpError(400, 'بند غير موجود في الفاتورة');
      if (item.item_type === 'package') throw new HttpError(400, 'استرداد الباقات غير متاح من الكاشير — راجعي الإدارة', 'package_refund_blocked');
      const remaining = round2(item.qty - item.refunded_qty);
      if (qty > remaining + 0.0001) throw new HttpError(400, `الكمية المطلوبة أكبر من المتبقي القابل للاسترداد في «${item.name}» (${remaining})`);
      const amount = item.qty > 0 ? round2(item.net_total * qty / item.qty) : 0;
      const commissionReversal = item.commission_amount > 0 ? round2(item.commission_amount * qty / item.qty) : 0;
      const restockQty = item.item_type === 'product' ? qty : 0;
      picks.push({ item, qty, amount, commissionReversal, restockQty });
      totalRefund += amount;
    }
    if (!picks.length) throw new HttpError(400, 'اختاري كمية صحيحة لبند واحد على الأقل');
    totalRefund = round2(totalRefund);
    if (totalRefund > inv.paid_total + 0.005) {
      throw new HttpError(400, `إجمالي الاسترداد (${totalRefund} ج.م) أكبر من المبلغ المحصّل القابل للاسترداد (${round2(inv.paid_total)} ج.م)`, 'refund_exceeds_paid');
    }
    const session = openRegisterSession();
    if (!session) throw new HttpError(400, 'الخزنة مغلقة — افتحي الخزنة أولًا لتنفيذ الاسترداد', 'register_closed');

    const refundNo = nextCreditNo(now);
    const refund = run(
      'INSERT INTO refunds(number, invoice_id, amount, reason, method, register_session_id, created_by, approved_by, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      refundNo, invoiceId, totalRefund, reason, method, session.id, user.id, user.id, now
    );
    for (const p of picks) {
      run('INSERT INTO refund_items(refund_id, invoice_item_id, qty, amount, commission_reversal, restock_qty) VALUES(?,?,?,?,?,?)',
        refund.id, p.item.id, p.qty, p.amount, p.commissionReversal, p.restockQty);
      run('UPDATE invoice_items SET refunded_qty = refunded_qty + ? WHERE id = ?', p.qty, p.item.id);
      if (p.restockQty > 0) {
        run('UPDATE products SET stock_qty = ROUND(stock_qty + ?, 3) WHERE id = ?', p.restockQty, p.item.ref_id);
        run('INSERT INTO stock_movements(product_id, type, qty, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?)',
          p.item.ref_id, 'refund_return', p.restockQty, refundNo, `مرتجع بفاتورة ${inv.number} — ${p.item.name}`, user.id, now);
      }
      if (p.item.redemption_item_id) {
        const cpi = get('SELECT cpi.*, cp.status AS cp_status, cp.expires_at FROM customer_package_items cpi JOIN customer_packages cp ON cp.id = cpi.customer_package_id WHERE cpi.id = ?', p.item.redemption_item_id);
        if (cpi && cpi.cp_status !== 'expired' && cpi.expires_at >= now.slice(0, 10)) {
          run('UPDATE customer_package_items SET used_sessions = MAX(used_sessions - ?, 0) WHERE id = ?', p.qty, cpi.id);
          run("UPDATE customer_packages SET status = 'active' WHERE id = ? AND expires_at >= ?", cpi.customer_package_id, now.slice(0, 10));
        }
      }
      if (p.commissionReversal > 0 && p.item.employee_id) {
        run('INSERT INTO commission_ledger(employee_id, invoice_id, invoice_item_id, amount, kind, note, created_at) VALUES(?,?,?,?,?,?,?)',
          p.item.employee_id, invoiceId, p.item.id, -p.commissionReversal, 'reversal', `عكس عمولة — إشعار دائن ${refundNo}`, now);
      }
    }
    if (totalRefund > 0) {
      const receipt = nextPaymentNo(now);
      run(
        `INSERT INTO payments(receipt_no, type, invoice_id, customer_id, amount, method, reference, register_session_id, refund_id, created_by, created_at, note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        receipt, 'refund', invoiceId, inv.customer_id, -totalRefund, method, refundNo, session.id, refund.id, user.id, now, `استرداد ${refundNo} — ${reason}`
      );
    }
    const newPaid = round2(inv.paid_total - totalRefund);
    const newRefunded = round2(inv.refunded_total + totalRefund);
    const newStatus = computeInvoiceStatus(inv.total, newPaid, newRefunded);
    run('UPDATE invoices SET paid_total = ?, refunded_total = ?, status = ? WHERE id = ?', newPaid, newRefunded, newStatus, invoiceId);
    audit(user.id, 'invoice.refunded', 'invoice', invoiceId, { refund_no: refundNo, amount: totalRefund, reason, method });
    const refundRow = get('SELECT r.*, u.full_name AS created_by_name FROM refunds r LEFT JOIN users u ON u.id = r.created_by WHERE r.id = ?', refund.id);
    refundRow.items = all('SELECT ri.*, ii.name, ii.item_type FROM refund_items ri JOIN invoice_items ii ON ii.id = ri.invoice_item_id WHERE ri.refund_id = ?', refund.id);
    return { refund: refundRow, invoice: getInvoiceDetail(user, invoiceId) };
  });
}
