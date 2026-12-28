// ROYAL BEAUTY — Suppliers & Procurement logic
// Purchase orders → goods receipt → purchase invoices → supplier payments / returns / statement.
// Money is always rounded to 2 decimals; quantities to 2 decimals (compatible with inventory movements).
import { all, get, run, tx, audit, openRegisterSession } from '../db.js';
import { nextSupplierCode, nextPONo, nextPurchaseNo, nextSupplierPayNo, nextReturnNo } from './numbers.js';
import { HttpError, nowLocal, todayLocal, addDays, round2, isValidDateStr, diffDays } from '../util.js';
import { assertPeriodOpen } from './financial-controls.js';

export const PAY_METHODS = ['cash', 'card', 'transfer', 'wallet'];
export const PURCHASE_EXPENSE_CATEGORY = 'مستلزمات ومخزون';
export const EPS = 0.005;
const r2 = (n) => round2(Number(n) || 0);
const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);

/* ======================= Balances & statuses ======================= */

/** Amount the center still owes the supplier: opening + (invoiced − returned) − paid. Negative = supplier credit. */
export function supplierBalance(supplierId) {
  const s = get('SELECT opening_balance FROM suppliers WHERE id = ?', supplierId);
  if (!s) return 0;
  const inv = get("SELECT COALESCE(SUM(total - returned_total), 0) AS v FROM purchase_invoices WHERE supplier_id = ? AND status != 'voided'", supplierId).v;
  const pay = get('SELECT COALESCE(SUM(amount), 0) AS v FROM supplier_payments WHERE supplier_id = ?', supplierId).v;
  return r2(Number(s.opening_balance) + Number(inv) - Number(pay));
}

export function invoiceBalance(inv) {
  return r2(Number(inv.total) - Number(inv.returned_total) - Number(inv.paid_total));
}

export function computeInvoiceStatus(inv) {
  if (inv.status === 'voided') return 'voided';
  const remaining = invoiceBalance(inv);
  if (remaining <= EPS) return Number(inv.returned_total) >= Number(inv.total) - EPS ? 'returned' : 'paid';
  if (Number(inv.paid_total) > EPS) return 'partially_paid';
  return 'unpaid';
}

export function refreshInvoiceStatus(invoiceId) {
  const inv = get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId);
  if (!inv) return null;
  const status = computeInvoiceStatus(inv);
  if (status !== inv.status) run('UPDATE purchase_invoices SET status = ? WHERE id = ?', status, invoiceId);
  return status;
}

/* ======================= Suppliers ======================= */

function parseSupplier(body, existing = null) {
  const b = body || {};
  const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
  const name = str(val('name', ''), 120);
  if (name.length < 2) throw new HttpError(400, 'اكتبي اسم المورد');
  const email = str(val('email', ''), 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'البريد الإلكتروني للمورد غير صحيح');
  const phone = str(val('phone', ''), 30);
  const terms = Number(val('payment_terms', 0));
  if (!Number.isInteger(terms) || terms < 0 || terms > 180) throw new HttpError(400, 'مهلة السداد لازم تكون عدد أيام صحيح من 0 إلى 180');
  const opening = val('opening_balance', 0) === '' ? 0 : r2(val('opening_balance', 0));
  if (!Number.isFinite(opening) || opening < 0) throw new HttpError(400, 'الرصيد الافتتاحي للمورد غير صحيح');
  const dup = get('SELECT id, name FROM suppliers WHERE lower(name) = lower(?) AND id != ?', name, existing ? existing.id : 0);
  if (dup) throw new HttpError(409, `يوجد مورد مسجّل بنفس الاسم: «${dup.name}»`, 'duplicate_supplier');
  return {
    name, contact_name: str(val('contact_name', ''), 100), phone, email,
    category: str(val('category', ''), 80), payment_terms: terms, tax_number: str(val('tax_number', ''), 60),
    address: str(val('address', ''), 200), opening_balance: opening, notes: str(val('notes', ''), 1000),
    is_active: val('is_active', true) ? 1 : 0
  };
}

export function createSupplier(body, userId) {
  const d = parseSupplier(body);
  return tx(() => {
    const code = nextSupplierCode();
    const id = run(
      `INSERT INTO suppliers(code, name, contact_name, phone, email, category, payment_terms, tax_number, address, opening_balance, notes, is_active, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code, d.name, d.contact_name, d.phone, d.email, d.category, d.payment_terms, d.tax_number, d.address, d.opening_balance, d.notes, d.is_active, nowLocal()
    ).id;
    audit(userId, 'supplier.created', 'supplier', id, { name: d.name, code, payment_terms: d.payment_terms, opening_balance: d.opening_balance });
    return { id, code };
  });
}

export function updateSupplier(id, body, userId) {
  return tx(() => {
    const existing = get('SELECT * FROM suppliers WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'المورد غير موجود');
    const d = parseSupplier(body, existing);
    if (Math.abs(d.opening_balance - Number(existing.opening_balance)) > EPS) {
      const activity = Number(get('SELECT COUNT(*) AS c FROM purchase_invoices WHERE supplier_id = ?', id).c)
        + Number(get('SELECT COUNT(*) AS c FROM supplier_payments WHERE supplier_id = ?', id).c)
        + Number(get('SELECT COUNT(*) AS c FROM purchase_returns WHERE supplier_id = ?', id).c);
      if (activity > 0) throw new HttpError(409, 'لا يمكن تعديل الرصيد الافتتاحي لمورد له حركات — استخدمي سدادًا أو تسوية بدلًا من ذلك', 'supplier_has_activity');
    }
    run(
      `UPDATE suppliers SET name=?, contact_name=?, phone=?, email=?, category=?, payment_terms=?, tax_number=?, address=?, opening_balance=?, notes=?, is_active=? WHERE id=?`,
      d.name, d.contact_name, d.phone, d.email, d.category, d.payment_terms, d.tax_number, d.address, d.opening_balance, d.notes, d.is_active, id
    );
    audit(userId, 'supplier.updated', 'supplier', id, { name: d.name, payment_terms: d.payment_terms, is_active: !!d.is_active });
    return { id };
  });
}

export function listSuppliers(query = {}) {
  const today = todayLocal();
  const params = [today];
  let sql = `
    SELECT s.*,
      ROUND(s.opening_balance
        + COALESCE((SELECT SUM(pi.total - pi.returned_total) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status != 'voided'), 0)
        - COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0), 2) AS balance,
      (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status != 'voided') AS invoice_count,
      (SELECT MAX(pi.invoice_date) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status != 'voided') AS last_purchase_date,
      (SELECT COALESCE(SUM(pi.total - pi.returned_total - pi.paid_total), 0) FROM purchase_invoices pi
        WHERE pi.supplier_id = s.id AND pi.status IN ('unpaid', 'partially_paid') AND pi.due_date < ? AND (pi.total - pi.returned_total - pi.paid_total) > 0.005) AS overdue_amount
    FROM suppliers s WHERE 1=1`;
  if (query.status === 'active') sql += ' AND s.is_active = 1';
  else if (query.status === 'inactive') sql += ' AND s.is_active = 0';
  else if (query.status === 'due') sql += ` AND ROUND(s.opening_balance
      + COALESCE((SELECT SUM(pi.total - pi.returned_total) FROM purchase_invoices pi WHERE pi.supplier_id = s.id AND pi.status != 'voided'), 0)
      - COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0), 2) > 0.005`;
  if (query.category) { sql += ' AND s.category = ?'; params.push(String(query.category)); }
  if (query.search) {
    sql += ' AND (s.name LIKE ? OR s.code LIKE ? OR s.phone LIKE ? OR s.contact_name LIKE ? OR s.category LIKE ?)';
    const q = `%${String(query.search).trim()}%`;
    params.push(q, q, q, q, q);
  }
  sql += ' ORDER BY s.is_active DESC, s.name COLLATE NOCASE';
  return all(sql, ...params).map((s) => ({
    ...s, is_active: !!s.is_active,
    balance: r2(s.balance), overdue_amount: r2(s.overdue_amount),
    invoice_count: Number(s.invoice_count), last_purchase_date: s.last_purchase_date || null
  }));
}

export function supplierDetail(id) {
  const sup = get('SELECT * FROM suppliers WHERE id = ?', id);
  if (!sup) throw new HttpError(404, 'المورد غير موجود');
  const today = todayLocal();
  const invoices = all(
    `SELECT pi.*, (pi.total - pi.returned_total - pi.paid_total) AS balance,
            (SELECT COUNT(*) FROM purchase_invoice_items x WHERE x.invoice_id = pi.id) AS item_count
     FROM purchase_invoices pi WHERE pi.supplier_id = ? ORDER BY pi.invoice_date DESC, pi.id DESC`, id
  ).map((i) => {
    const balance = r2(i.balance);
    const overdue = ['unpaid', 'partially_paid'].includes(i.status) && balance > EPS && i.due_date < today;
    return { ...i, balance, overdue, days_overdue: overdue ? diffDays(i.due_date, today) : 0 };
  });
  const payments = all(
    `SELECT sp.*, pi.number AS invoice_number, u.full_name AS created_by_name
     FROM supplier_payments sp LEFT JOIN purchase_invoices pi ON pi.id = sp.invoice_id LEFT JOIN users u ON u.id = sp.created_by
     WHERE sp.supplier_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`, id
  );
  const returns = all(
    `SELECT pr.*, pi.number AS invoice_number, u.full_name AS created_by_name
     FROM purchase_returns pr JOIN purchase_invoices pi ON pi.id = pr.invoice_id LEFT JOIN users u ON u.id = pr.created_by
     WHERE pr.supplier_id = ? ORDER BY pr.return_date DESC, pr.id DESC`, id
  );
  const orders = all(
    `SELECT po.*, (SELECT COUNT(*) FROM purchase_order_items x WHERE x.order_id = po.id) AS item_count
     FROM purchase_orders po WHERE po.supplier_id = ? ORDER BY po.id DESC`, id
  );
  // Running statement: invoice = credit (we owe more), payment/return = debit (we owe less).
  const raw = [];
  if (Number(sup.opening_balance) > EPS) raw.push({ date: String(sup.created_at).slice(0, 10), type: 'opening', ref: '—', desc: 'رصيد افتتاحي مستحق للمورد', debit: 0, credit: r2(sup.opening_balance), sort: 0, id: 0 });
  for (const i of invoices) if (i.status !== 'voided') raw.push({ date: i.invoice_date, type: 'invoice', ref: i.number, desc: `فاتورة مشتريات${i.supplier_invoice_no ? ' — مرجع المورد ' + i.supplier_invoice_no : ''}`, debit: 0, credit: r2(i.total), sort: 1, id: i.id });
  for (const r of returns) raw.push({ date: r.return_date, type: 'return', ref: r.number, desc: `مرتجع مشتريات — ${r.reason}`, debit: r2(r.total), credit: 0, sort: 2, id: r.id });
  for (const p of payments) raw.push({ date: p.payment_date, type: 'payment', ref: p.number, desc: p.invoice_id ? `سداد فاتورة ${p.invoice_number || ''}${p.reference ? ' — ' + p.reference : ''}` : `سداد على الحساب${p.reference ? ' — ' + p.reference : ''}`, debit: r2(p.amount), credit: 0, sort: 3, id: p.id });
  raw.sort((a, b) => (a.date === b.date ? ((a.sort - b.sort) || (a.id - b.id)) : a.date.localeCompare(b.date)));
  let running = 0;
  const statement = raw.map((e) => { running = r2(running + e.credit - e.debit); return { ...e, balance: running }; });
  const balance = supplierBalance(id);
  return {
    supplier: { ...sup, is_active: !!sup.is_active },
    balance,
    totals: {
      opening_balance: r2(sup.opening_balance),
      invoiced: r2(invoices.filter((i) => i.status !== 'voided').reduce((s, i) => s + Number(i.total), 0)),
      returned: r2(returns.reduce((s, r) => s + Number(r.total), 0)),
      paid: r2(payments.reduce((s, p) => s + Number(p.amount), 0)),
      overdue_amount: r2(invoices.filter((i) => i.overdue).reduce((s, i) => s + i.balance, 0))
    },
    invoices, payments, returns, orders, statement
  };
}

/* ======================= Purchase orders ======================= */

function parseLines(rawItems, { requireActive = true } = {}) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw new HttpError(400, 'أضيفي صنفًا واحدًا على الأقل');
  if (rawItems.length > 100) throw new HttpError(400, 'عدد البنود كبير جدًا');
  const today = todayLocal();
  const seen = new Set();
  return rawItems.map((it, i) => {
    const productId = Number(it?.product_id);
    const product = get('SELECT * FROM products WHERE id = ?', productId);
    if (!product) throw new HttpError(400, `الصنف في السطر ${i + 1} غير موجود`);
    if (requireActive && !product.is_active) throw new HttpError(400, `الصنف «${product.name}» موقوف — لا يمكن شراؤه`);
    if (seen.has(productId)) throw new HttpError(400, `الصنف «${product.name}» مكرر في البنود — اجمعي الكميات في سطر واحد`);
    seen.add(productId);
    const qty = r2(num(it.qty));
    if (!Number.isFinite(qty) || !(qty > 0)) throw new HttpError(400, `كمية «${product.name}» لازم تكون أكبر من صفر`);
    const unitCost = r2(num(it.unit_cost));
    if (!Number.isFinite(unitCost) || !(unitCost > 0)) throw new HttpError(400, `تكلفة وحدة «${product.name}» لازم تكون أكبر من صفر`);
    let expiry = it.expiry_date || null;
    if (expiry) {
      if (!isValidDateStr(expiry)) throw new HttpError(400, `تاريخ صلاحية «${product.name}» غير صحيح`);
      if (expiry < today) throw new HttpError(400, `تاريخ صلاحية «${product.name}» منتهي — راجعي التاريخ`);
    }
    return { product, product_id: productId, qty, unit_cost: unitCost, expiry_date: expiry, notes: str(it.notes, 200) };
  });
}

function parseInvoiceAmounts(subtotal, discountRaw, taxRaw) {
  const discount = discountRaw === undefined || discountRaw === null || discountRaw === '' ? 0 : r2(num(discountRaw));
  if (!Number.isFinite(discount) || discount < 0) throw new HttpError(400, 'قيمة الخصم غير صحيحة');
  if (discount > subtotal + EPS) throw new HttpError(400, 'الخصم أكبر من إجمالي قيمة البنود');
  const tax = taxRaw === undefined || taxRaw === null || taxRaw === '' ? 0 : r2(num(taxRaw));
  if (!Number.isFinite(tax) || tax < 0) throw new HttpError(400, 'قيمة الضريبة غير صحيحة');
  const total = r2(subtotal - discount + tax);
  if (!(total > 0)) throw new HttpError(400, 'إجمالي الفاتورة لازم يكون أكبر من صفر');
  return { subtotal: r2(subtotal), discount, tax, total };
}

function assertUniqueSupplierInvoice(supplierId, supplierInvoiceNo, excludeId = 0) {
  if (!supplierInvoiceNo) return;
  const dup = get(
    "SELECT id, number FROM purchase_invoices WHERE supplier_id = ? AND lower(supplier_invoice_no) = lower(?) AND status != 'voided' AND id != ?",
    supplierId, supplierInvoiceNo, excludeId
  );
  if (dup) throw new HttpError(409, `رقم فاتورة المورد «${supplierInvoiceNo}» مسجّل بالفعل في فاتورة المشتريات ${dup.number}`, 'duplicate_supplier_invoice');
}

function parseOrderBody(body, existing = null) {
  const b = body || {};
  const supplierId = b.supplier_id !== undefined ? Number(b.supplier_id) : (existing ? existing.supplier_id : 0);
  const supplier = get('SELECT * FROM suppliers WHERE id = ?', supplierId);
  if (!supplier) throw new HttpError(400, 'اختاري المورد');
  if (!supplier.is_active && (!existing || existing.supplier_id !== supplierId)) throw new HttpError(400, 'المورد موقوف — لا يمكن إنشاء أمر شراء جديد عليه');
  const today = todayLocal();
  let orderDate = b.order_date && isValidDateStr(b.order_date) ? b.order_date : (existing ? existing.order_date : today);
  if (orderDate > today) throw new HttpError(400, 'لا يمكن إنشاء أمر شراء بتاريخ مستقبلي');
  let expectedDate = b.expected_date !== undefined ? (b.expected_date || null) : (existing ? existing.expected_date : null);
  if (expectedDate) {
    if (!isValidDateStr(expectedDate)) throw new HttpError(400, 'تاريخ التسليم المتوقع غير صحيح');
    if (expectedDate < orderDate) throw new HttpError(400, 'تاريخ التسليم المتوقع لازم يكون بعد تاريخ الأمر أو مساويًا له');
  }
  const items = b.items !== undefined ? parseLines(b.items) : null;
  if (!existing && !items) throw new HttpError(400, 'أضيفي صنفًا واحدًا على الأقل');
  return {
    supplierId, orderDate, expectedDate, notes: b.notes !== undefined ? str(b.notes, 500) : (existing ? existing.notes : ''),
    items
  };
}

export function createOrder(body, userId) {
  const d = parseOrderBody(body);
  return tx(() => {
    const subtotal = r2(d.items.reduce((s, l) => s + l.qty * l.unit_cost, 0));
    const number = nextPONo(d.orderDate);
    const id = run(
      `INSERT INTO purchase_orders(number, supplier_id, order_date, expected_date, status, notes, subtotal, created_by, created_at)
       VALUES(?,?,?,?,'draft',?,?,?,?)`,
      number, d.supplierId, d.orderDate, d.expectedDate, d.notes, subtotal, userId, nowLocal()
    ).id;
    for (const l of d.items) {
      run('INSERT INTO purchase_order_items(order_id, product_id, qty, unit_cost, expiry_date, notes) VALUES(?,?,?,?,?,?)',
        id, l.product_id, l.qty, l.unit_cost, l.expiry_date, l.notes);
    }
    audit(userId, 'po.created', 'purchase_order', id, { number, supplier_id: d.supplierId, subtotal, items: d.items.length });
    return { id, number, subtotal };
  });
}

export function updateOrder(id, body, userId) {
  return tx(() => {
    const order = get('SELECT * FROM purchase_orders WHERE id = ?', id);
    if (!order) throw new HttpError(404, 'أمر الشراء غير موجود');
    if (order.status !== 'draft') throw new HttpError(409, 'لا يمكن تعديل أمر شراء بعد إرساله للمورد', 'po_locked');
    const d = parseOrderBody(body, order);
    let subtotal = Number(order.subtotal);
    if (d.items) {
      subtotal = r2(d.items.reduce((s, l) => s + l.qty * l.unit_cost, 0));
      run('DELETE FROM purchase_order_items WHERE order_id = ?', id);
      for (const l of d.items) {
        run('INSERT INTO purchase_order_items(order_id, product_id, qty, unit_cost, expiry_date, notes) VALUES(?,?,?,?,?,?)',
          id, l.product_id, l.qty, l.unit_cost, l.expiry_date, l.notes);
      }
    }
    run('UPDATE purchase_orders SET supplier_id=?, order_date=?, expected_date=?, notes=?, subtotal=? WHERE id=?',
      d.supplierId, d.orderDate, d.expectedDate, d.notes, subtotal, id);
    audit(userId, 'po.updated', 'purchase_order', id, { number: order.number, subtotal });
    return { id, number: order.number, subtotal };
  });
}

export function sendOrder(id, userId) {
  return tx(() => {
    const order = get('SELECT * FROM purchase_orders WHERE id = ?', id);
    if (!order) throw new HttpError(404, 'أمر الشراء غير موجود');
    if (order.status !== 'draft') throw new HttpError(409, 'أمر الشراء ليس مسودة — لا يمكن إرساله مرة أخرى', 'po_state');
    const itemCount = Number(get('SELECT COUNT(*) AS c FROM purchase_order_items WHERE order_id = ?', id).c);
    if (!itemCount) throw new HttpError(400, 'أمر الشراء بدون أصناف');
    run("UPDATE purchase_orders SET status = 'ordered', ordered_by = ?, ordered_at = ? WHERE id = ?", userId, nowLocal(), id);
    audit(userId, 'po.ordered', 'purchase_order', id, { number: order.number });
    return { id, status: 'ordered' };
  });
}

export function cancelOrder(id, body, userId) {
  return tx(() => {
    const order = get('SELECT * FROM purchase_orders WHERE id = ?', id);
    if (!order) throw new HttpError(404, 'أمر الشراء غير موجود');
    if (!['draft', 'ordered', 'partially_received'].includes(order.status)) throw new HttpError(409, 'لا يمكن إلغاء أمر شراء في حالته الحالية', 'po_state');
    const reason = str(body?.reason, 300);
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب الإلغاء');
    run("UPDATE purchase_orders SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?, cancel_reason = ? WHERE id = ?", userId, nowLocal(), reason, id);
    audit(userId, 'po.cancelled', 'purchase_order', id, { number: order.number, reason, previous_status: order.status });
    return { id, status: 'cancelled' };
  });
}

/** Adds purchased stock, refreshes the latest product cost / expiry, and writes a stock movement. */
function stockIn(product, qty, unitCost, expiryDate, invoiceNumber, note, userId) {
  const newStock = r2(Number(product.stock_qty) + qty);
  const expiry = expiryDate || product.expiry_date || null;
  run('UPDATE products SET stock_qty = ?, cost_price = ?, expiry_date = ? WHERE id = ?', newStock, unitCost, expiry, product.id);
  run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    product.id, 'purchase', qty, unitCost, unitCost, invoiceNumber, note, userId, nowLocal());
  return newStock;
}

export function receiveOrder(id, body, userId) {
  return tx(() => {
    const order = get('SELECT * FROM purchase_orders WHERE id = ?', id);
    if (!order) throw new HttpError(404, 'أمر الشراء غير موجود');
    if (!['ordered', 'partially_received'].includes(order.status)) throw new HttpError(409, 'الاستلام متاح فقط لأمر شراء مُرسل للمورد وغير مُستلم بالكامل', 'po_state');
    const supplier = get('SELECT * FROM suppliers WHERE id = ?', order.supplier_id);
    if (!supplier) throw new HttpError(400, 'المورد غير موجود');
    const orderItems = all('SELECT * FROM purchase_order_items WHERE order_id = ? ORDER BY id', id);
    const b = body || {};
    const rawItems = Array.isArray(b.items) ? b.items : [];
    if (!rawItems.length) throw new HttpError(400, 'حددي الكميات المستلمة');
    const today = todayLocal();
    const seen = new Set();
    const lines = [];
    for (const it of rawItems) {
      const oi = orderItems.find((x) => x.id === Number(it?.order_item_id));
      if (!oi) throw new HttpError(400, 'بند أمر الشراء غير موجود');
      if (seen.has(oi.id)) throw new HttpError(400, 'بند مكرر في الاستلام');
      seen.add(oi.id);
      const product = get('SELECT * FROM products WHERE id = ?', oi.product_id);
      if (!product) throw new HttpError(400, 'الصنف غير موجود');
      const qty = r2(num(it.qty));
      if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, `كمية الاستلام لـ«${product.name}» غير صحيحة`);
      if (qty === 0) continue;
      const remaining = r2(Number(oi.qty) - Number(oi.received_qty));
      if (qty > remaining + EPS) throw new HttpError(409, `الكمية المستلمة من «${product.name}» أكبر من المتبقي (${remaining})`, 'over_receipt');
      const unitCost = it.unit_cost !== undefined && it.unit_cost !== '' && it.unit_cost !== null ? r2(num(it.unit_cost)) : r2(oi.unit_cost);
      if (!Number.isFinite(unitCost) || !(unitCost > 0)) throw new HttpError(400, `تكلفة وحدة «${product.name}» لازم تكون أكبر من صفر`);
      let expiry = it.expiry_date || oi.expiry_date || null;
      if (expiry) {
        if (!isValidDateStr(expiry)) throw new HttpError(400, `تاريخ صلاحية «${product.name}» غير صحيح`);
        if (expiry < today) throw new HttpError(400, `تاريخ صلاحية «${product.name}» منتهي — راجعي التاريخ`);
      }
      lines.push({ oi, product, qty, unit_cost: unitCost, expiry_date: expiry });
    }
    if (!lines.length) throw new HttpError(400, 'أدخلي كمية مستلمة لصنف واحد على الأقل');
    let invoiceDate = b.invoice_date && isValidDateStr(b.invoice_date) ? b.invoice_date : today;
    if (invoiceDate > today) throw new HttpError(400, 'لا يمكن تسجيل فاتورة مشتريات بتاريخ مستقبلي');
    assertPeriodOpen(invoiceDate, 'تسجيل فاتورة مشتريات');
    let dueDate = b.due_date && isValidDateStr(b.due_date) ? b.due_date : addDays(invoiceDate, Number(supplier.payment_terms || 0));
    if (dueDate < invoiceDate) throw new HttpError(400, 'تاريخ الاستحقاق لازم يكون بعد تاريخ الفاتورة أو مساويًا له');
    const supplierInvoiceNo = str(b.supplier_invoice_no, 60);
    assertUniqueSupplierInvoice(order.supplier_id, supplierInvoiceNo);
    const subtotal = r2(lines.reduce((s, l) => s + l.qty * l.unit_cost, 0));
    const amounts = parseInvoiceAmounts(subtotal, b.discount, b.tax);
    const number = nextPurchaseNo(invoiceDate);
    const invId = run(
      `INSERT INTO purchase_invoices(number, supplier_invoice_no, supplier_id, order_id, invoice_date, due_date, subtotal, discount, tax, total, status, notes, created_by, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,'unpaid',?,?,?)`,
      number, supplierInvoiceNo, order.supplier_id, order.id, invoiceDate, dueDate, amounts.subtotal, amounts.discount, amounts.tax, amounts.total, str(b.notes, 500), userId, nowLocal()
    ).id;
    for (const l of lines) {
      run('INSERT INTO purchase_invoice_items(invoice_id, product_id, order_item_id, qty, unit_cost, line_total, expiry_date) VALUES(?,?,?,?,?,?,?)',
        invId, l.product.id, l.oi.id, l.qty, l.unit_cost, r2(l.qty * l.unit_cost), l.expiry_date);
      run('UPDATE purchase_order_items SET received_qty = ROUND(received_qty + ?, 2) WHERE id = ?', l.qty, l.oi.id);
      stockIn(l.product, l.qty, l.unit_cost, l.expiry_date, number, `استلام أمر شراء ${order.number} — فاتورة مشتريات ${number}`, userId);
    }
    const after = all('SELECT qty, received_qty FROM purchase_order_items WHERE order_id = ?', id);
    const done = after.every((x) => Number(x.received_qty) >= Number(x.qty) - EPS);
    const status = done ? 'received' : 'partially_received';
    run('UPDATE purchase_orders SET status = ? WHERE id = ?', status, id);
    audit(userId, 'po.received', 'purchase_order', id, { number: order.number, invoice_id: invId, invoice_number: number, total: amounts.total, status });
    audit(userId, 'purchase_invoice.created', 'purchase_invoice', invId, { number, supplier_id: order.supplier_id, order_id: id, total: amounts.total });
    return { invoice_id: invId, number, total: amounts.total, order_status: status };
  });
}

/* ======================= Purchase invoices ======================= */

export function createDirectInvoice(body, userId) {
  const b = body || {};
  const supplierId = Number(b.supplier_id);
  const supplier = get('SELECT * FROM suppliers WHERE id = ?', supplierId);
  if (!supplier) throw new HttpError(400, 'اختاري المورد');
  if (!supplier.is_active) throw new HttpError(400, 'المورد موقوف — لا يمكن تسجيل مشتريات جديدة عليه');
  const today = todayLocal();
  let invoiceDate = b.invoice_date && isValidDateStr(b.invoice_date) ? b.invoice_date : today;
  if (invoiceDate > today) throw new HttpError(400, 'لا يمكن تسجيل فاتورة مشتريات بتاريخ مستقبلي');
  let dueDate = b.due_date && isValidDateStr(b.due_date) ? b.due_date : addDays(invoiceDate, Number(supplier.payment_terms || 0));
  if (dueDate < invoiceDate) throw new HttpError(400, 'تاريخ الاستحقاق لازم يكون بعد تاريخ الفاتورة أو مساويًا له');
  const items = parseLines(b.items);
  const supplierInvoiceNo = str(b.supplier_invoice_no, 60);
  const subtotal = r2(items.reduce((s, l) => s + l.qty * l.unit_cost, 0));
  const amounts = parseInvoiceAmounts(subtotal, b.discount, b.tax);
  return tx(() => {
    assertPeriodOpen(invoiceDate, 'تسجيل فاتورة مشتريات');
    assertUniqueSupplierInvoice(supplierId, supplierInvoiceNo);
    const number = nextPurchaseNo(invoiceDate);
    const invId = run(
      `INSERT INTO purchase_invoices(number, supplier_invoice_no, supplier_id, order_id, invoice_date, due_date, subtotal, discount, tax, total, status, notes, created_by, created_at)
       VALUES(?,?,?,NULL,?,?,?,?,?,?,'unpaid',?,?,?)`,
      number, supplierInvoiceNo, supplierId, invoiceDate, dueDate, amounts.subtotal, amounts.discount, amounts.tax, amounts.total, str(b.notes, 500), userId, nowLocal()
    ).id;
    for (const l of items) {
      run('INSERT INTO purchase_invoice_items(invoice_id, product_id, order_item_id, qty, unit_cost, line_total, expiry_date) VALUES(?,?,NULL,?,?,?,?)',
        invId, l.product_id, l.qty, l.unit_cost, r2(l.qty * l.unit_cost), l.expiry_date);
      stockIn(l.product, l.qty, l.unit_cost, l.expiry_date, number, `فاتورة مشتريات ${number} — ${supplier.name}`, userId);
    }
    audit(userId, 'purchase_invoice.created', 'purchase_invoice', invId, { number, supplier_id: supplierId, total: amounts.total, items: items.length });
    return { id: invId, number, total: amounts.total };
  });
}

export function recordSupplierPayment(body, userId) {
  const b = body || {};
  return tx(() => {
    const supplierId = Number(b.supplier_id);
    const supplier = get('SELECT * FROM suppliers WHERE id = ?', supplierId);
    if (!supplier) throw new HttpError(400, 'اختاري المورد');
    const invoiceId = b.invoice_id !== undefined && b.invoice_id !== null && b.invoice_id !== '' ? Number(b.invoice_id) : null;
    let invoice = null;
    if (invoiceId) {
      invoice = get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId);
      if (!invoice) throw new HttpError(404, 'فاتورة المشتريات غير موجودة');
      if (invoice.supplier_id !== supplierId) throw new HttpError(400, 'الفاتورة لا تخص هذا المورد');
      if (invoice.status === 'voided') throw new HttpError(409, 'لا يمكن سداد فاتورة ملغاة', 'invoice_voided');
    }
    const amount = r2(num(b.amount));
    if (!Number.isFinite(amount) || !(amount > 0)) throw new HttpError(400, 'أدخلي مبلغ السداد');
    if (!PAY_METHODS.includes(b.method)) throw new HttpError(400, 'اختاري طريقة السداد');
    const method = b.method;
    const today = todayLocal();
    const paymentDate = b.payment_date && isValidDateStr(b.payment_date) ? b.payment_date : today;
    if (paymentDate > today) throw new HttpError(400, 'لا يمكن تسجيل سداد بتاريخ مستقبلي');
    assertPeriodOpen(paymentDate, 'تسجيل سداد للمورد');
    let due;
    if (invoice) {
      due = invoiceBalance(invoice);
      if (due <= EPS) throw new HttpError(409, 'الفاتورة مسددة بالكامل — لا يوجد رصيد مستحق', 'invoice_settled');
      if (amount > due + EPS) throw new HttpError(400, `المبلغ أكبر من المتبقي على الفاتورة (${due})`);
    } else {
      due = supplierBalance(supplierId);
      if (due <= EPS) throw new HttpError(409, 'لا يوجد رصيد مستحق لهذا المورد', 'no_balance_due');
      if (amount > due + EPS) throw new HttpError(400, `المبلغ أكبر من إجمالي المستحق للمورد (${due})`);
    }
    let sessionId = null;
    if (method === 'cash') {
      const s = openRegisterSession();
      if (!s) throw new HttpError(400, 'السداد النقدي يُسجَّل كمصروف من الخزنة ويتطلب خزنة مفتوحة', 'register_closed');
      sessionId = s.id;
    }
    const number = nextSupplierPayNo(paymentDate);
    const now = nowLocal();
    const desc = `سداد ${invoice ? `فاتورة مشتريات ${invoice.number}` : 'على الحساب'} — ${supplier.name} (${number})`;
    const expenseId = run(
      'INSERT INTO expenses(category, description, amount, expense_date, method, register_session_id, created_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
      PURCHASE_EXPENSE_CATEGORY, desc, amount, paymentDate, method, sessionId, userId, now
    ).id;
    const payId = run(
      `INSERT INTO supplier_payments(number, supplier_id, invoice_id, amount, method, payment_date, reference, notes, expense_id, session_id, created_by, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      number, supplierId, invoiceId, amount, method, paymentDate, str(b.reference, 80), str(b.notes, 300), expenseId, sessionId, userId, now
    ).id;
    if (invoiceId) {
      run('UPDATE purchase_invoices SET paid_total = ROUND(paid_total + ?, 2) WHERE id = ?', amount, invoiceId);
      refreshInvoiceStatus(invoiceId);
    }
    audit(userId, 'supplier_payment.created', 'supplier_payment', payId, { number, supplier_id: supplierId, invoice_id: invoiceId, amount, method, expense_id: expenseId });
    return {
      id: payId, number, expense_id: expenseId, amount, method,
      invoice: invoiceId ? get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId) : null,
      supplier_balance: supplierBalance(supplierId)
    };
  });
}

export function createInvoiceReturn(invoiceId, body, userId) {
  const b = body || {};
  return tx(() => {
    const inv = get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId);
    if (!inv) throw new HttpError(404, 'فاتورة المشتريات غير موجودة');
    if (inv.status === 'voided') throw new HttpError(409, 'لا يمكن عمل مرتجع لفاتورة ملغاة', 'invoice_voided');
    const today = todayLocal();
    const returnDate = b.return_date && isValidDateStr(b.return_date) ? b.return_date : today;
    if (returnDate > today) throw new HttpError(400, 'لا يمكن تسجيل مرتجع بتاريخ مستقبلي');
    assertPeriodOpen(returnDate, 'تسجيل مرتجع مشتريات');
    const reason = str(b.reason, 300);
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب المرتجع');
    const invItems = all('SELECT * FROM purchase_invoice_items WHERE invoice_id = ? ORDER BY id', invoiceId);
    const rawItems = Array.isArray(b.items) ? b.items : [];
    const seen = new Set();
    const lines = [];
    for (const it of rawItems) {
      const ii = invItems.find((x) => x.id === Number(it?.invoice_item_id));
      if (!ii) throw new HttpError(400, 'بند الفاتورة غير موجود');
      if (seen.has(ii.id)) throw new HttpError(400, 'بند مكرر في المرتجع');
      seen.add(ii.id);
      const qty = r2(num(it.qty));
      if (!Number.isFinite(qty) || qty < 0) throw new HttpError(400, 'كمية المرتجع غير صحيحة');
      if (qty === 0) continue;
      const returnable = r2(Number(ii.qty) - Number(ii.returned_qty));
      if (qty > returnable + EPS) throw new HttpError(409, `كمية المرتجع أكبر من المتاح للإرجاع (${returnable})`, 'over_return');
      const product = get('SELECT * FROM products WHERE id = ?', ii.product_id);
      if (!product) throw new HttpError(400, 'الصنف غير موجود');
      if (Number(product.stock_qty) + EPS < qty) throw new HttpError(409, `رصيد «${product.name}» الحالي (${product.stock_qty}) لا يكفي لإرجاع ${qty}`, 'insufficient_stock');
      lines.push({ ii, product, qty, amount: r2(qty * Number(ii.unit_cost)) });
    }
    if (!lines.length) throw new HttpError(400, 'حددي كمية مرتجع لصنف واحد على الأقل');
    const total = r2(lines.reduce((s, l) => s + l.amount, 0));
    if (total > Number(inv.total) - Number(inv.returned_total) + EPS) throw new HttpError(400, 'قيمة المرتجع أكبر من المتبقي من الفاتورة');
    const number = nextReturnNo(returnDate);
    const now = nowLocal();
    const retId = run(
      'INSERT INTO purchase_returns(number, invoice_id, supplier_id, return_date, reason, total, created_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
      number, invoiceId, inv.supplier_id, returnDate, reason, total, userId, now
    ).id;
    for (const l of lines) {
      run('INSERT INTO purchase_return_items(return_id, invoice_item_id, product_id, qty, unit_cost, amount) VALUES(?,?,?,?,?,?)',
        retId, l.ii.id, l.product.id, l.qty, l.ii.unit_cost, l.amount);
      run('UPDATE purchase_invoice_items SET returned_qty = ROUND(returned_qty + ?, 2) WHERE id = ?', l.qty, l.ii.id);
      run('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 2) WHERE id = ?', l.qty, l.product.id);
      run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        l.product.id, 'purchase_return', -l.qty, l.ii.unit_cost, l.ii.unit_cost, number, `مرتجع مشتريات ${number} — فاتورة ${inv.number}: ${reason}`, userId, now);
    }
    run('UPDATE purchase_invoices SET returned_total = ROUND(returned_total + ?, 2) WHERE id = ?', total, invoiceId);
    refreshInvoiceStatus(invoiceId);
    audit(userId, 'purchase_return.created', 'purchase_return', retId, { number, invoice_id: invoiceId, total, reason });
    return { id: retId, number, total, invoice: get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId) };
  });
}

export function voidInvoice(invoiceId, body, userId) {
  return tx(() => {
    const inv = get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId);
    if (!inv) throw new HttpError(404, 'فاتورة المشتريات غير موجودة');
    if (inv.status === 'voided') throw new HttpError(409, 'الفاتورة ملغاة بالفعل', 'invoice_voided');
    assertPeriodOpen(todayLocal(), 'إلغاء فاتورة مشتريات');
    assertPeriodOpen(inv.invoice_date, 'عكس فاتورة مشتريات');
    const reason = str(body?.reason, 300);
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب الإلغاء');
    if (Number(inv.paid_total) > EPS) throw new HttpError(409, 'لا يمكن إلغاء فاتورة عليها مدفوعات — سجّلي مرتجع مشتريات للكمية المطلوبة بدلًا من ذلك', 'invoice_has_payments');
    if (Number(inv.returned_total) > EPS) throw new HttpError(409, 'لا يمكن إلغاء فاتورة عليها مرتجعات — سجّلي مرتجعًا للكمية المتبقية أو استخدمي تسوية مخزون', 'invoice_has_returns');
    const items = all('SELECT * FROM purchase_invoice_items WHERE invoice_id = ? ORDER BY id', invoiceId);
    for (const ii of items) {
      const p = get('SELECT * FROM products WHERE id = ?', ii.product_id);
      if (!p) throw new HttpError(400, 'الصنف غير موجود');
      if (Number(p.stock_qty) + EPS < Number(ii.qty)) {
        throw new HttpError(409, `رصيد «${p.name}» الحالي (${p.stock_qty}) لا يكفي لعكس الكمية المشتراة (${ii.qty}) — سجّلي مرتجعًا للكمية المتاحة بدلًا من الإلغاء`, 'insufficient_stock');
      }
    }
    const now = nowLocal();
    // Undo goods receipt on the linked purchase order (only when the order is still in a received state).
    if (inv.order_id) {
      const po = get('SELECT * FROM purchase_orders WHERE id = ?', inv.order_id);
      if (po && ['partially_received', 'received'].includes(po.status)) {
        for (const ii of items) {
          if (ii.order_item_id) run('UPDATE purchase_order_items SET received_qty = MAX(0, ROUND(received_qty - ?, 2)) WHERE id = ?', ii.qty, ii.order_item_id);
        }
        const left = all('SELECT COALESCE(SUM(received_qty), 0) AS v FROM purchase_order_items WHERE order_id = ?', po.id)[0].v;
        run('UPDATE purchase_orders SET status = ? WHERE id = ?', Number(left) <= EPS ? 'ordered' : 'partially_received', po.id);
      }
    }
    for (const ii of items) {
      const p = get('SELECT * FROM products WHERE id = ?', ii.product_id);
      run('UPDATE products SET stock_qty = ROUND(stock_qty - ?, 2) WHERE id = ?', ii.qty, ii.product_id);
      run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        ii.product_id, 'purchase_return', -Number(ii.qty), Number(ii.unit_cost), Number(ii.unit_cost), `VOID-${inv.number}`, `إلغاء فاتورة مشتريات ${inv.number}: ${reason} (${p?.name || ''})`, userId, now);
    }
    run("UPDATE purchase_invoices SET status = 'voided', voided_by = ?, voided_at = ?, void_reason = ? WHERE id = ?", userId, now, reason, invoiceId);
    audit(userId, 'purchase_invoice.voided', 'purchase_invoice', invoiceId, { number: inv.number, reason, total: inv.total });
    return { invoice: get('SELECT * FROM purchase_invoices WHERE id = ?', invoiceId) };
  });
}

/* ======================= Lists & details ======================= */

export function listOrders(query = {}) {
  const params = [];
  let sql = `
    SELECT po.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone,
      (SELECT COUNT(*) FROM purchase_order_items x WHERE x.order_id = po.id) AS item_count,
      (SELECT COALESCE(SUM(x.received_qty * x.unit_cost), 0) FROM purchase_order_items x WHERE x.order_id = po.id) AS received_value,
      (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.order_id = po.id AND pi.status != 'voided') AS invoice_count,
      u.full_name AS created_by_name
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id LEFT JOIN users u ON u.id = po.created_by WHERE 1=1`;
  if (query.status === 'open') sql += " AND po.status IN ('draft','ordered','partially_received')";
  else if (query.status && query.status !== 'all') { sql += ' AND po.status = ?'; params.push(String(query.status)); }
  if (query.supplier_id) { sql += ' AND po.supplier_id = ?'; params.push(Number(query.supplier_id)); }
  if (query.from && isValidDateStr(query.from)) { sql += ' AND po.order_date >= ?'; params.push(query.from); }
  if (query.to && isValidDateStr(query.to)) { sql += ' AND po.order_date <= ?'; params.push(query.to); }
  if (query.search) {
    sql += ' AND (po.number LIKE ? OR s.name LIKE ? OR po.notes LIKE ?)';
    const q = `%${String(query.search).trim()}%`; params.push(q, q, q);
  }
  sql += ' ORDER BY po.id DESC LIMIT 300';
  return all(sql, ...params).map((o) => ({
    ...o,
    item_count: Number(o.item_count), invoice_count: Number(o.invoice_count),
    received_value: r2(o.received_value),
    received_pct: Number(o.subtotal) > 0 ? Math.min(100, Math.round((Number(o.received_value) / Number(o.subtotal)) * 100)) : 0
  }));
}

export function orderDetail(id) {
  const order = get(
    `SELECT po.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone, s.contact_name AS supplier_contact,
            s.payment_terms, u.full_name AS created_by_name, ou.full_name AS ordered_by_name, cu.full_name AS cancelled_by_name
     FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
     LEFT JOIN users u ON u.id = po.created_by LEFT JOIN users ou ON ou.id = po.ordered_by LEFT JOIN users cu ON cu.id = po.cancelled_by
     WHERE po.id = ?`, id
  );
  if (!order) throw new HttpError(404, 'أمر الشراء غير موجود');
  const items = all(
    `SELECT oi.*, p.name AS product_name, p.sku, p.unit, p.stock_qty, p.cost_price AS current_cost, p.is_active AS product_active
     FROM purchase_order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ? ORDER BY oi.id`, id
  ).map((x) => ({
    ...x,
    remaining: Math.max(0, r2(Number(x.qty) - Number(x.received_qty))),
    line_total: r2(Number(x.qty) * Number(x.unit_cost)),
    received_value: r2(Number(x.received_qty) * Number(x.unit_cost)),
    product_active: !!x.product_active
  }));
  const invoices = all(
    `SELECT pi.id, pi.number, pi.invoice_date, pi.due_date, pi.total, pi.returned_total, pi.paid_total, pi.status
     FROM purchase_invoices pi WHERE pi.order_id = ? ORDER BY pi.id`, id
  ).map((i) => ({ ...i, balance: invoiceBalance(i) }));
  const receivedValue = r2(items.reduce((s, x) => s + x.received_value, 0));
  return {
    order: { ...order, received_value: receivedValue, received_pct: Number(order.subtotal) > 0 ? Math.min(100, Math.round((receivedValue / Number(order.subtotal)) * 100)) : 0 },
    items, invoices
  };
}

export function listInvoices(query = {}) {
  const today = todayLocal();
  const params = [];
  let sql = `
    SELECT pi.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone,
      po.number AS order_number,
      ROUND(pi.total - pi.returned_total - pi.paid_total, 2) AS balance,
      (SELECT COUNT(*) FROM purchase_invoice_items x WHERE x.invoice_id = pi.id) AS item_count,
      (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.invoice_id = pi.id) AS payments_count,
      u.full_name AS created_by_name
    FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id
    LEFT JOIN purchase_orders po ON po.id = pi.order_id LEFT JOIN users u ON u.id = pi.created_by WHERE 1=1`;
  if (query.status === 'overdue') {
    sql += " AND pi.status IN ('unpaid','partially_paid') AND pi.due_date < ? AND (pi.total - pi.returned_total - pi.paid_total) > 0.005";
    params.push(today);
  } else if (query.status === 'open') {
    sql += " AND pi.status IN ('unpaid','partially_paid')";
  } else if (query.status && query.status !== 'all') {
    sql += ' AND pi.status = ?'; params.push(String(query.status));
  }
  if (query.supplier_id) { sql += ' AND pi.supplier_id = ?'; params.push(Number(query.supplier_id)); }
  if (query.from && isValidDateStr(query.from)) { sql += ' AND pi.invoice_date >= ?'; params.push(query.from); }
  if (query.to && isValidDateStr(query.to)) { sql += ' AND pi.invoice_date <= ?'; params.push(query.to); }
  if (query.search) {
    sql += ' AND (pi.number LIKE ? OR pi.supplier_invoice_no LIKE ? OR s.name LIKE ?)';
    const q = `%${String(query.search).trim()}%`; params.push(q, q, q);
  }
  sql += ' ORDER BY pi.invoice_date DESC, pi.id DESC LIMIT 300';
  return all(sql, ...params).map((i) => {
    const balance = r2(i.balance);
    const open = ['unpaid', 'partially_paid'].includes(i.status);
    const overdue = open && balance > EPS && i.due_date < today;
    return {
      ...i, balance, overdue, days_overdue: overdue ? diffDays(i.due_date, today) : 0,
      item_count: Number(i.item_count), payments_count: Number(i.payments_count)
    };
  });
}

export function invoiceDetail(id) {
  const today = todayLocal();
  const inv = get(
    `SELECT pi.*, s.name AS supplier_name, s.code AS supplier_code, s.phone AS supplier_phone, s.email AS supplier_email,
            s.contact_name AS supplier_contact, s.payment_terms, s.address AS supplier_address, s.tax_number AS supplier_tax_number,
            po.number AS order_number, u.full_name AS created_by_name, vu.full_name AS voided_by_name
     FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id
     LEFT JOIN purchase_orders po ON po.id = pi.order_id LEFT JOIN users u ON u.id = pi.created_by LEFT JOIN users vu ON vu.id = pi.voided_by
     WHERE pi.id = ?`, id
  );
  if (!inv) throw new HttpError(404, 'فاتورة المشتريات غير موجودة');
  const items = all(
    `SELECT ii.*, p.name AS product_name, p.sku, p.unit, p.kind, p.stock_qty
     FROM purchase_invoice_items ii JOIN products p ON p.id = ii.product_id WHERE ii.invoice_id = ? ORDER BY ii.id`, id
  ).map((x) => ({
    ...x,
    returnable: Math.max(0, r2(Number(x.qty) - Number(x.returned_qty))),
    returnable_value: r2(Math.max(0, Number(x.qty) - Number(x.returned_qty)) * Number(x.unit_cost))
  }));
  const payments = all(
    `SELECT sp.*, u.full_name AS created_by_name FROM supplier_payments sp LEFT JOIN users u ON u.id = sp.created_by
     WHERE sp.invoice_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`, id
  );
  const returns = all(
    `SELECT pr.*, u.full_name AS created_by_name FROM purchase_returns pr LEFT JOIN users u ON u.id = pr.created_by
     WHERE pr.invoice_id = ? ORDER BY pr.id DESC`, id
  );
  for (const r of returns) {
    r.items = all('SELECT ri.*, p.name AS product_name, p.unit FROM purchase_return_items ri JOIN products p ON p.id = ri.product_id WHERE ri.return_id = ? ORDER BY ri.id', r.id);
  }
  const balance = invoiceBalance(inv);
  const overdue = ['unpaid', 'partially_paid'].includes(inv.status) && balance > EPS && inv.due_date < today;
  return {
    invoice: { ...inv, balance, overdue, days_overdue: overdue ? diffDays(inv.due_date, today) : 0 },
    items, payments, returns
  };
}

export function listPayments(query = {}) {
  const params = [];
  let sql = `
    SELECT sp.*, s.name AS supplier_name, s.code AS supplier_code, pi.number AS invoice_number, u.full_name AS created_by_name
    FROM supplier_payments sp JOIN suppliers s ON s.id = sp.supplier_id
    LEFT JOIN purchase_invoices pi ON pi.id = sp.invoice_id LEFT JOIN users u ON u.id = sp.created_by WHERE 1=1`;
  if (query.supplier_id) { sql += ' AND sp.supplier_id = ?'; params.push(Number(query.supplier_id)); }
  if (query.method) { sql += ' AND sp.method = ?'; params.push(String(query.method)); }
  if (query.from && isValidDateStr(query.from)) { sql += ' AND sp.payment_date >= ?'; params.push(query.from); }
  if (query.to && isValidDateStr(query.to)) { sql += ' AND sp.payment_date <= ?'; params.push(query.to); }
  if (query.invoice_id) { sql += ' AND sp.invoice_id = ?'; params.push(Number(query.invoice_id)); }
  sql += ' ORDER BY sp.payment_date DESC, sp.id DESC LIMIT 300';
  return all(sql, ...params);
}

/* ======================= Overview & reports ======================= */

export function procurementOverview() {
  const today = todayLocal();
  const monthStart = `${today.slice(0, 7)}-01`;
  const suppliers = listSuppliers({ status: 'active' });
  const allSuppliers = all('SELECT id, is_active FROM suppliers');
  let payable = 0, credit = 0;
  for (const s of allSuppliers) {
    const b = supplierBalance(s.id);
    if (b > EPS) payable += b; else if (b < -EPS) credit += -b;
  }
  const openInv = all(
    `SELECT pi.*, s.name AS supplier_name, ROUND(pi.total - pi.returned_total - pi.paid_total, 2) AS balance
     FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id
     WHERE pi.status IN ('unpaid', 'partially_paid') ORDER BY pi.due_date, pi.id`
  ).map((i) => {
    const overdue = i.due_date < today && Number(i.balance) > EPS;
    return { ...i, balance: r2(i.balance), overdue, days_overdue: overdue ? diffDays(i.due_date, today) : 0 };
  });
  const overdue = openInv.filter((i) => i.overdue);
  const monthInv = get("SELECT COUNT(*) AS c, COALESCE(SUM(total), 0) AS total FROM purchase_invoices WHERE invoice_date BETWEEN ? AND ? AND status != 'voided'", monthStart, today);
  const monthPay = get('SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM supplier_payments WHERE payment_date BETWEEN ? AND ?', monthStart, today);
  const openOrders = listOrders({ status: 'open' }).slice(0, 8);
  const lowStock = all(
    `SELECT id, sku, name, kind, unit, stock_qty, reorder_level, cost_price FROM products
     WHERE is_active = 1 AND stock_qty <= reorder_level ORDER BY (stock_qty - reorder_level) ASC, name LIMIT 8`
  );
  return {
    today,
    suppliers_count: allSuppliers.length,
    active_suppliers: suppliers.length,
    payable_total: r2(payable),
    credit_total: r2(credit),
    overdue_count: overdue.length,
    overdue_total: r2(overdue.reduce((s, i) => s + i.balance, 0)),
    open_orders_count: Number(get("SELECT COUNT(*) AS c FROM purchase_orders WHERE status IN ('draft','ordered','partially_received')").c),
    draft_orders_count: Number(get("SELECT COUNT(*) AS c FROM purchase_orders WHERE status = 'draft'").c),
    purchases_month: r2(monthInv.total),
    purchases_month_count: Number(monthInv.c),
    payments_month: r2(monthPay.total),
    payments_month_count: Number(monthPay.c),
    low_stock_count: Number(get('SELECT COUNT(*) AS c FROM products WHERE is_active = 1 AND stock_qty <= reorder_level').c),
    low_stock: lowStock,
    open_orders: openOrders,
    overdue_invoices: overdue.slice(0, 8),
    upcoming: openInv.filter((i) => !i.overdue).slice(0, 6),
    recent_invoices: listInvoices({}).slice(0, 6),
    suppliers: listSuppliers({}).map((s) => ({ id: s.id, code: s.code, name: s.name, payment_terms: s.payment_terms, balance: s.balance, is_active: s.is_active }))
  };
}

export function procurementReport(from, to) {
  const today = todayLocal();
  const invs = all("SELECT * FROM purchase_invoices WHERE invoice_date BETWEEN ? AND ? AND status != 'voided'", from, to);
  const returns = all('SELECT * FROM purchase_returns WHERE return_date BETWEEN ? AND ?', from, to);
  const pays = all('SELECT * FROM supplier_payments WHERE payment_date BETWEEN ? AND ?', from, to);
  const purchases = r2(invs.reduce((s, i) => s + Number(i.total), 0));
  const returnsTotal = r2(returns.reduce((s, r) => s + Number(r.total), 0));
  const paymentsTotal = r2(pays.reduce((s, p) => s + Number(p.amount), 0));

  const supplierMap = new Map();
  const bucket = (name) => { if (!supplierMap.has(name)) supplierMap.set(name, { purchases: 0, invoices: 0, returns: 0, payments: 0 }); return supplierMap.get(name); };
  for (const i of invs) { const b = bucket(i.supplier_id); b.purchases += Number(i.total); b.invoices += 1; }
  for (const r of returns) bucket(r.supplier_id).returns += Number(r.total);
  for (const p of pays) bucket(p.supplier_id).payments += Number(p.amount);
  const supRows = all('SELECT id, code, name, opening_balance FROM suppliers');
  const by_supplier = supRows.map((s) => {
    const b = supplierMap.get(s.id) || { purchases: 0, invoices: 0, returns: 0, payments: 0 };
    return {
      id: s.id, code: s.code, name: s.name,
      purchases: r2(b.purchases), invoices: b.invoices, returns: r2(b.returns), payments: r2(b.payments),
      balance: supplierBalance(s.id)
    };
  }).filter((r) => r.purchases || r.returns || r.payments || Math.abs(r.balance) > EPS)
    .sort((a, b) => b.purchases - a.purchases);

  const top_products = all(
    `SELECT p.id, p.name, p.sku, p.unit, ROUND(SUM(ii.qty), 2) AS qty, ROUND(SUM(ii.line_total), 2) AS amount
     FROM purchase_invoice_items ii JOIN purchase_invoices pi ON pi.id = ii.invoice_id JOIN products p ON p.id = ii.product_id
     WHERE pi.invoice_date BETWEEN ? AND ? AND pi.status != 'voided'
     GROUP BY p.id ORDER BY amount DESC LIMIT 8`, from, to
  );

  // 6-month trend ending with the month of `to`.
  const trend = [];
  let y = Number(to.slice(0, 4)), m = Number(to.slice(5, 7));
  const months = [];
  for (let i = 0; i < 6; i++) { months.unshift(`${y}-${String(m).padStart(2, '0')}`); m -= 1; if (m === 0) { m = 12; y -= 1; } }
  const invByMonth = all("SELECT substr(invoice_date, 1, 7) AS k, COALESCE(SUM(total), 0) AS v FROM purchase_invoices WHERE status != 'voided' GROUP BY k");
  const retByMonth = all('SELECT substr(return_date, 1, 7) AS k, COALESCE(SUM(total), 0) AS v FROM purchase_returns GROUP BY k');
  const payByMonth = all('SELECT substr(payment_date, 1, 7) AS k, COALESCE(SUM(amount), 0) AS v FROM supplier_payments GROUP BY k');
  const toMap = (rows) => Object.fromEntries(rows.map((r) => [r.k, r2(r.v)]));
  const im = toMap(invByMonth), rm = toMap(retByMonth), pm = toMap(payByMonth);
  for (const key of months) trend.push({ month: key, purchases: im[key] || 0, returns: rm[key] || 0, payments: pm[key] || 0 });

  // Payables aging (as of today): current / 1-30 / 31-60 / 61+ days overdue.
  const aging = { current: { amount: 0, count: 0 }, d1_30: { amount: 0, count: 0 }, d31_60: { amount: 0, count: 0 }, d61_plus: { amount: 0, count: 0 } };
  const openRows = all("SELECT * FROM purchase_invoices WHERE status IN ('unpaid', 'partially_paid')");
  for (const i of openRows) {
    const bal = invoiceBalance(i);
    if (bal <= EPS) continue;
    const late = i.due_date < today ? diffDays(i.due_date, today) : 0;
    const k = late <= 0 ? 'current' : late <= 30 ? 'd1_30' : late <= 60 ? 'd31_60' : 'd61_plus';
    aging[k].amount = r2(aging[k].amount + bal); aging[k].count += 1;
  }
  let payables = 0;
  for (const s of supRows) { const b = supplierBalance(s.id); if (b > EPS) payables += b; }
  return {
    range: { from, to },
    totals: {
      purchases, invoices_count: invs.length,
      subtotal: r2(invs.reduce((s, i) => s + Number(i.subtotal), 0)),
      discounts: r2(invs.reduce((s, i) => s + Number(i.discount), 0)),
      tax: r2(invs.reduce((s, i) => s + Number(i.tax), 0)),
      returns: returnsTotal, returns_count: returns.length,
      payments_total: paymentsTotal, payments_count: pays.length,
      payables_total: r2(payables)
    },
    by_supplier, top_products, trend, aging
  };
}
