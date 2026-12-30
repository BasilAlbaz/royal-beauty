import { all, get, run, tx, audit } from '../db-core.js';
import { hasPerm } from '../auth.js';
import { HttpError, nowLocal, todayLocal, normalizePhone, isValidEgyptPhone, isValidDateStr } from '../util.js';
import { nextCustomerCode } from '../logic/numbers.js';

const BASE_SELECT = `
  SELECT c.*, e.full_name AS preferred_employee_name,
    (SELECT COUNT(*) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'completed') AS visits,
    (SELECT COUNT(*) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'no_show') AS no_shows,
    (SELECT MAX(a.start_at) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'completed') AS last_visit,
    (SELECT MIN(a.start_at) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'completed') AS first_visit,
    (SELECT COALESCE(SUM(i.total - i.refunded_total), 0) FROM invoices i WHERE i.customer_id = c.id AND i.status != 'voided') AS total_spent,
    (SELECT COALESCE(SUM(i.paid_total), 0) FROM invoices i WHERE i.customer_id = c.id AND i.status != 'voided') AS total_paid,
    (SELECT COALESCE(SUM(MAX(0, i.total - i.paid_total - i.refunded_total)), 0) FROM invoices i WHERE i.customer_id = c.id AND i.status != 'voided') AS dues,
    (SELECT COALESCE(SUM(l.points), 0) FROM loyalty_transactions l WHERE l.customer_id = c.id) AS points,
    (SELECT COALESCE(SUM(cpi.total_sessions - cpi.used_sessions), 0) FROM customer_package_items cpi
       JOIN customer_packages cp ON cp.id = cpi.customer_package_id
       WHERE cp.customer_id = c.id AND cp.status = 'active' AND cp.expires_at >= ?) AS remaining_sessions,
    (SELECT a.id FROM appointments a WHERE a.customer_id = c.id AND a.status IN ('pending','confirmed','arrived','in_progress') AND a.end_at >= ? ORDER BY a.start_at LIMIT 1) AS next_appt_id,
    (SELECT a.start_at FROM appointments a WHERE a.customer_id = c.id AND a.status IN ('pending','confirmed','arrived','in_progress') AND a.end_at >= ? ORDER BY a.start_at LIMIT 1) AS next_appt_at
  FROM customers c LEFT JOIN employees e ON e.id = c.preferred_employee_id`;

export function maskCustomerMoney(row, user) {
  if (!row) return row;
  if (hasPerm(user, 'customers.finance')) return row;
  return { ...row, total_spent: null, total_paid: null, dues: null };
}

function getCustomerOr404(id) {
  const c = get('SELECT * FROM customers WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'العميلة غير موجودة');
  return c;
}

export function assertCustomerAccess(user, customerId) {
  if (hasPerm(user, 'customers.manage') || hasPerm(user, 'customers.finance') || hasPerm(user, 'pos.use')) return;
  if (user.role === 'specialist') {
    const ok = get(
      `SELECT 1 AS ok FROM appointments a JOIN appointment_items ai ON ai.appointment_id = a.id
       WHERE a.customer_id = ? AND ai.employee_id = ? LIMIT 1`, customerId, user.employee_id || 0);
    if (ok) return;
  }
  throw new HttpError(403, 'ليس لديك صلاحية لعرض بيانات هذه العميلة', 'customer_forbidden');
}

function validateCustomerPayload(body, existing = null) {
  const b = body || {};
  const val = (key, fallback) => (b[key] !== undefined ? b[key] : (existing ? existing[key] : fallback));
  const full_name = String(val('full_name', '')).trim();
  if (full_name.length < 2) throw new HttpError(400, 'اكتبي اسم العميلة بالكامل');
  const phone = normalizePhone(val('phone', ''));
  if (!isValidEgyptPhone(phone)) throw new HttpError(400, 'رقم الموبايل غير صحيح — لازم يبدأ 010/011/012/015 و11 رقم');
  const email = String(val('email', '') || '').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'البريد الإلكتروني غير صحيح');
  let birth_date = val('birth_date', null);
  if (birth_date) {
    if (!isValidDateStr(birth_date)) throw new HttpError(400, 'تاريخ الميلاد غير صحيح');
    if (birth_date > todayLocal()) throw new HttpError(400, 'تاريخ الميلاد لا يمكن أن يكون في المستقبل');
  } else birth_date = null;
  let preferred_employee_id = val('preferred_employee_id', null);
  if (preferred_employee_id) {
    preferred_employee_id = Number(preferred_employee_id);
    if (!get('SELECT id FROM employees WHERE id = ?', preferred_employee_id)) throw new HttpError(400, 'الأخصائية المفضلة غير موجودة');
  } else preferred_employee_id = null;
  const dup = get('SELECT id, full_name FROM customers WHERE phone = ? AND id != ?', phone, existing ? existing.id : 0);
  if (dup) throw new HttpError(409, `رقم الموبايل مسجّل بالفعل للعميلة «${dup.full_name}»`, 'duplicate_phone', { customer_id: dup.id });
  return {
    full_name, phone, email, birth_date,
    address: String(val('address', '') || '').trim(),
    source: String(val('source', '') || '').trim(),
    tags: String(val('tags', '') || '').trim(),
    preferred_employee_id,
    preferred_contact: String(val('preferred_contact', '') || '').trim(),
    preferences: String(val('preferences', '') || '').trim(),
    notes: String(val('notes', '') || '').trim(),
    medical_alerts: String(val('medical_alerts', '') || '').trim(),
    consent_whatsapp: val('consent_whatsapp', true) ? 1 : 0,
    consent_marketing: val('consent_marketing', true) ? 1 : 0
  };
}

export default function register(r) {
  // ---- list / search (also used by POS customer picker) ----
  r.get('/api/customers', '*', (ctx) => {
    const user = ctx.user;
    if (!hasPerm(user, 'customers.view') && !hasPerm(user, 'pos.use')) throw new HttpError(403, 'ليس لديك صلاحية');
    const today = todayLocal();
    const params = [today, today, today];
    let sql = BASE_SELECT + ' WHERE c.is_archived = 0';
    if (ctx.query.search) {
      const q = `%${String(ctx.query.search).trim()}%`;
      sql += ' AND (c.full_name LIKE ? OR c.phone LIKE ? OR c.code LIKE ? OR c.tags LIKE ?)';
      params.push(q, q, q, q);
    }
    if (ctx.query.tag) { sql += ' AND c.tags LIKE ?'; params.push(`%${ctx.query.tag}%`); }
    if (user.role === 'specialist') {
      sql += ' AND EXISTS (SELECT 1 FROM appointments a JOIN appointment_items ai ON ai.appointment_id = a.id WHERE a.customer_id = c.id AND ai.employee_id = ?)';
      params.push(user.employee_id || 0);
    }
    const limit = Math.min(Number(ctx.query.limit) || 100, 300);
    sql += ` ORDER BY COALESCE(last_visit, c.created_at) DESC, c.id DESC LIMIT ${limit}`;
    const rows = all(sql, ...params).map((row) => maskCustomerMoney(row, user));
    return rows;
  });

  r.post('/api/customers', 'customers.manage', (ctx) => {
    const data = validateCustomerPayload(ctx.body || {});
    const now = nowLocal();
    const code = nextCustomerCode();
    const res = run(
      `INSERT INTO customers(code, full_name, phone, email, birth_date, address, source, tags, preferred_employee_id, preferred_contact, preferences, notes, medical_alerts,
        consent_whatsapp, consent_marketing, is_archived, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
      code, data.full_name, data.phone, data.email, data.birth_date, data.address, data.source, data.tags, data.preferred_employee_id,
      data.preferred_contact, data.preferences, data.notes, data.medical_alerts, data.consent_whatsapp, data.consent_marketing, now, now
    );
    audit(ctx.user.id, 'customer.created', 'customer', res.id, { name: data.full_name, phone: data.phone });
    const row = get(BASE_SELECT + ' WHERE c.id = ?', todayLocal(), todayLocal(), todayLocal(), res.id);
    return maskCustomerMoney(row, ctx.user);
  });

  r.get('/api/customers/:id', 'customers.view', (ctx) => {
    const id = Number(ctx.params.id);
    assertCustomerAccess(ctx.user, id);
    const row = get(BASE_SELECT + ' WHERE c.id = ?', todayLocal(), todayLocal(), todayLocal(), id);
    if (!row) throw new HttpError(404, 'العميلة غير موجودة');
    const no_shows = Number(row.no_shows || 0);
    const visits = Number(row.visits || 0);
    const totalSpent = Number(row.total_spent || 0);
    row.avg_ticket = visits > 0 ? Math.round((totalSpent / visits) * 100) / 100 : 0;
    const masked = maskCustomerMoney(row, ctx.user);
    const upcoming = all(
      `SELECT a.id, a.code, a.start_at, a.end_at, a.status, a.source,
              (SELECT GROUP_CONCAT(s.name, '، ') FROM appointment_items ai JOIN services s ON s.id = ai.service_id WHERE ai.appointment_id = a.id) AS services,
              (SELECT GROUP_CONCAT(DISTINCT e.full_name) FROM appointment_items ai JOIN employees e ON e.id = ai.employee_id WHERE ai.appointment_id = a.id) AS employees
       FROM appointments a WHERE a.customer_id = ? AND a.status IN ('pending','confirmed','arrived','in_progress') AND a.end_at >= ?
       ORDER BY a.start_at LIMIT 3`, id, nowLocal());
    const lastInvoice = get('SELECT id, number, total, created_at FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 1', id);
    return { customer: masked, upcoming, last_invoice: lastInvoice || null, can_finance: hasPerm(ctx.user, 'customers.finance') };
  });

  r.patch('/api/customers/:id', 'customers.manage', (ctx) => {
    const existing = getCustomerOr404(Number(ctx.params.id));
    const data = validateCustomerPayload(ctx.body || {}, existing);
    const now = nowLocal();
    run(
      `UPDATE customers SET full_name=?, phone=?, email=?, birth_date=?, address=?, source=?, tags=?, preferred_employee_id=?, preferred_contact=?,
        preferences=?, notes=?, medical_alerts=?, consent_whatsapp=?, consent_marketing=?, updated_at=? WHERE id=?`,
      data.full_name, data.phone, data.email, data.birth_date, data.address, data.source, data.tags, data.preferred_employee_id, data.preferred_contact,
      data.preferences, data.notes, data.medical_alerts, data.consent_whatsapp, data.consent_marketing, now, existing.id
    );
    const details = {};
    for (const k of ['full_name', 'phone', 'birth_date', 'notes', 'medical_alerts', 'consent_whatsapp', 'consent_marketing']) {
      if (String(existing[k] ?? '') !== String(data[k] ?? '')) details[k] = { from: existing[k], to: data[k] };
    }
    audit(ctx.user.id, 'customer.updated', 'customer', existing.id, details);
    const row = get(BASE_SELECT + ' WHERE c.id = ?', todayLocal(), todayLocal(), todayLocal(), existing.id);
    return maskCustomerMoney(row, ctx.user);
  });

  r.get('/api/customers/:id/appointments', 'customers.view', (ctx) => {
    const id = Number(ctx.params.id);
    assertCustomerAccess(ctx.user, id);
    const user = ctx.user;
    const rows = all(
      `SELECT a.*, (SELECT i.id FROM invoices i WHERE i.appointment_id = a.id) AS invoice_id
       FROM appointments a WHERE a.customer_id = ? ORDER BY a.start_at DESC LIMIT 200`, id);
    for (const a of rows) {
      a.items = all(
        `SELECT ai.*, s.name AS service_name, e.full_name AS employee_name, e.color AS employee_color
         FROM appointment_items ai JOIN services s ON s.id = ai.service_id JOIN employees e ON e.id = ai.employee_id
         WHERE ai.appointment_id = ? ORDER BY ai.start_at`, a.id);
      if (user.role === 'specialist') for (const it of a.items) delete it.price;
    }
    return rows;
  });

  r.get('/api/customers/:id/invoices', 'customers.finance', (ctx) => {
    const id = Number(ctx.params.id);
    assertCustomerAccess(ctx.user, id);
    return all(
      `SELECT i.id, i.number, i.status, i.total, i.paid_total, i.refunded_total, i.discount_total, i.created_at, i.appointment_id,
              (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS items_count
       FROM invoices i WHERE i.customer_id = ? ORDER BY i.id DESC LIMIT 100`, id);
  });

  r.get('/api/customers/:id/packages', 'customers.view', (ctx) => {
    const id = Number(ctx.params.id);
    assertCustomerAccess(ctx.user, id);
    const today = todayLocal();
    const packages = all(
      `SELECT cp.*, i.number AS invoice_number FROM customer_packages cp LEFT JOIN invoices i ON i.id = cp.invoice_id
       WHERE cp.customer_id = ? ORDER BY cp.id DESC`, id);
    for (const cp of packages) {
      cp.items = all(
        `SELECT cpi.*, s.name AS service_name FROM customer_package_items cpi JOIN services s ON s.id = cpi.service_id
         WHERE cpi.customer_package_id = ? ORDER BY cpi.id`, cp.id);
      cp.remaining = cp.items.reduce((s, it) => s + (it.total_sessions - it.used_sessions), 0);
      cp.effective_status = cp.remaining <= 0 ? 'exhausted' : (cp.expires_at < today ? 'expired' : cp.status);
    }
    const loyalty = all('SELECT * FROM loyalty_transactions WHERE customer_id = ? ORDER BY id DESC LIMIT 60', id);
    const balance = Number(get('SELECT COALESCE(SUM(points),0) AS p FROM loyalty_transactions WHERE customer_id = ?', id).p);
    return { packages, loyalty, points_balance: balance };
  });

  r.post('/api/loyalty/adjust', 'loyalty.adjust', (ctx) => {
    const customerId = Number(ctx.body?.customer_id);
    if (!Number.isSafeInteger(customerId) || customerId < 1) throw new HttpError(400, 'العميلة غير صحيحة');
    getCustomerOr404(customerId);

    const points = Number(ctx.body?.points);
    if (!Number.isSafeInteger(points) || points === 0) throw new HttpError(400, 'أدخلي عدد نقاط صحيح غير صفر.');
    const reason = String(ctx.body?.reason || '').trim();
    if (!reason) throw new HttpError(400, 'اكتبي سبب تعديل النقاط.');

    return tx(() => {
      const result = run(
        'INSERT INTO loyalty_transactions(customer_id, points, reason, invoice_id, created_by, created_at) VALUES(?,?,?,NULL,?,?)',
        customerId, points, reason, ctx.user.id, nowLocal()
      );
      audit(ctx.user.id, 'loyalty.adjusted', 'customer', customerId, { points, reason });
      const balance = Number(get('SELECT COALESCE(SUM(points),0) AS p FROM loyalty_transactions WHERE customer_id = ?', customerId).p);
      return { id: result.id, customer_id: customerId, points_balance: balance };
    });
  });
}
