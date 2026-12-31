import { all, get, run, tx, audit } from '../db-core.js';
import { hasPerm } from '../auth.js';
import { HttpError, nowLocal, todayLocal, round2, minutesOf, endMinutes } from '../util.js';
import { applyCatalogTemplate } from '../logic/catalog-template.js';

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function parseServiceBody(body, existing = null) {
  const b = body || {};
  const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
  const name = String(val('name', '')).trim();
  if (name.length < 2) throw new HttpError(400, 'اكتبي اسم الخدمة');
  const category_id = Number(val('category_id', 0));
  if (!get('SELECT id FROM service_categories WHERE id = ?', category_id)) throw new HttpError(400, 'اختاري التصنيف');
  const duration_min = Number(val('duration_min', 0));
  if (!Number.isFinite(duration_min) || duration_min < 10 || duration_min > 600) throw new HttpError(400, 'المدة لازم تكون بين 10 و600 دقيقة');
  const buffer_min = Number(val('buffer_min', 10));
  if (!Number.isFinite(buffer_min) || buffer_min < 0 || buffer_min > 120) throw new HttpError(400, 'وقت التنظيف بين 0 و120 دقيقة');
  const price = round2(Number(val('price', 0)));
  if (!Number.isFinite(price) || price <= 0) throw new HttpError(400, 'السعر لازم يكون أكبر من صفر');
  const is_active = val('is_active', true) ? 1 : 0;
  const employee_ids = Array.isArray(val('employee_ids', existing ? all('SELECT employee_id FROM service_employees WHERE service_id = ?', existing.id).map((x) => x.employee_id) : []))
    ? [...new Set(val('employee_ids', existing ? all('SELECT employee_id FROM service_employees WHERE service_id = ?', existing.id).map((x) => x.employee_id) : []).map(Number))] : [];
  for (const eid of employee_ids) if (!get('SELECT id FROM employees WHERE id = ?', eid)) throw new HttpError(400, 'أخصائية غير موجودة ضمن الاختيار');
  if (is_active && !employee_ids.length) throw new HttpError(400, 'اختاري أخصائية واحدة على الأقل مؤهلة للخدمة');
  const rawCons = Array.isArray(val('consumables', existing ? all('SELECT product_id, qty FROM service_consumables WHERE service_id = ?', existing.id) : [])) ? val('consumables', []) : [];
  const consumables = rawCons.map((c) => ({ product_id: Number(c.product_id), qty: round2(Number(c.qty || 1)) }))
    .filter((c) => c.product_id > 0);
  for (const c of consumables) {
    if (!(c.qty > 0)) throw new HttpError(400, 'كمية المستهلك لازم تكون أكبر من صفر');
    const p = get('SELECT id, kind FROM products WHERE id = ?', c.product_id);
    if (!p || p.kind !== 'consumable') throw new HttpError(400, 'المستهلكات لازم تكون منتجات من نوع «مستهلك»');
  }
  return {
    category_id, name, description: String(val('description', '') || '').trim(), duration_min: Math.round(duration_min),
    buffer_min: Math.round(buffer_min), price, is_active, employee_ids, consumables
  };
}

export default function register(r) {
  // ---------------- Services ----------------
  r.get('/api/services', ['services.view', 'pos.use'], () => {
    const categories = all('SELECT * FROM service_categories ORDER BY sort, id');
    const services = all('SELECT * FROM services ORDER BY category_id, id');
    const links = all('SELECT service_id, employee_id FROM service_employees');
    const cons = all(`SELECT sc.service_id, sc.product_id, sc.qty, p.name AS product_name, p.unit, p.stock_qty
                      FROM service_consumables sc JOIN products p ON p.id = sc.product_id`);
    const bySvcEmp = {}, bySvcCons = {};
    for (const l of links) (bySvcEmp[l.service_id] ||= []).push(l.employee_id);
    for (const c of cons) (bySvcCons[c.service_id] ||= []).push(c);
    return {
      categories,
      services: services.map((s) => ({ ...s, employee_ids: bySvcEmp[s.id] || [], consumables: bySvcCons[s.id] || [] }))
    };
  });

  // ---------------- Service categories ----------------
  r.post('/api/service-categories', 'services.manage', (ctx) => {
    const name = String(ctx.body?.name || '').trim();
    if (name.length < 2) throw new HttpError(400, 'اكتبي اسم التصنيف (حرفان على الأقل)');
    const existing = get('SELECT * FROM service_categories WHERE name = ?', name);
    if (existing) return existing;
    const maxSort = get('SELECT COALESCE(MAX(sort), 0) AS m FROM service_categories').m;
    const res = run('INSERT INTO service_categories(name, sort) VALUES(?,?)', name, Number(maxSort) + 1);
    audit(ctx.user.id, 'service_category.created', 'service_category', res.id, { name });
    return { id: res.id, name, sort: Number(maxSort) + 1 };
  });

  r.delete('/api/service-categories/:id', 'services.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const category = get('SELECT * FROM service_categories WHERE id = ?', id);
    if (!category) throw new HttpError(404, 'التصنيف غير موجود');
    const used = get('SELECT COUNT(*) AS c FROM services WHERE category_id = ?', id).c;
    if (Number(used) > 0) throw new HttpError(409, 'لا يمكن حذف تصنيف مرتبط بخدمات — انقلي خدماته أو احذفيها أولًا', 'category_in_use');
    run('DELETE FROM service_categories WHERE id = ?', id);
    audit(ctx.user.id, 'service_category.deleted', 'service_category', id, { name: category.name });
    return { ok: true };
  });

  // ---------------- Default catalog template (idempotent) ----------------
  r.post('/api/services/restore-catalog', 'services.manage', (ctx) => {
    const result = tx(() => applyCatalogTemplate({ run, get, all }, nowLocal()));
    audit(ctx.user.id, 'catalog.restored', 'catalog', null, result);
    return result;
  });

  r.post('/api/services', 'services.manage', (ctx) => {
    const data = parseServiceBody(ctx.body || {});
    return tx(() => {
      const res = run(
        'INSERT INTO services(category_id, name, description, duration_min, buffer_min, price, is_active, created_at) VALUES(?,?,?,?,?,?,?,?)',
        data.category_id, data.name, data.description, data.duration_min, data.buffer_min, data.price, data.is_active, nowLocal()
      );
      for (const eid of data.employee_ids) run('INSERT OR IGNORE INTO service_employees(service_id, employee_id) VALUES(?,?)', res.id, eid);
      for (const c of data.consumables) run('INSERT OR REPLACE INTO service_consumables(service_id, product_id, qty) VALUES(?,?,?)', res.id, c.product_id, c.qty);
      audit(ctx.user.id, 'service.created', 'service', res.id, { name: data.name, price: data.price });
      return { id: res.id };
    });
  });

  r.patch('/api/services/:id', 'services.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = get('SELECT * FROM services WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'الخدمة غير موجودة');
    const data = parseServiceBody(ctx.body || {}, existing);
    return tx(() => {
      run('UPDATE services SET category_id=?, name=?, description=?, duration_min=?, buffer_min=?, price=?, is_active=? WHERE id=?',
        data.category_id, data.name, data.description, data.duration_min, data.buffer_min, data.price, data.is_active, id);
      run('DELETE FROM service_employees WHERE service_id = ?', id);
      for (const eid of data.employee_ids) run('INSERT OR IGNORE INTO service_employees(service_id, employee_id) VALUES(?,?)', id, eid);
      run('DELETE FROM service_consumables WHERE service_id = ?', id);
      for (const c of data.consumables) run('INSERT OR REPLACE INTO service_consumables(service_id, product_id, qty) VALUES(?,?,?)', id, c.product_id, c.qty);
      audit(ctx.user.id, 'service.updated', 'service', id, { name: data.name, price: data.price, is_active: data.is_active });
      return { id };
    });
  });

  // ---------------- Employees ----------------
  r.get('/api/employees', '*', (ctx) => {
    const user = ctx.user;
    const withStats = ctx.query.with_stats === '1';
    const canComp = hasPerm(user, 'finance.view');
    const today = todayLocal();
    const monthStart = today.slice(0, 8) + '01';
    const emps = all('SELECT * FROM employees ORDER BY is_active DESC, id');
    const shifts = all('SELECT * FROM employee_shifts ORDER BY weekday');
    const links = all('SELECT service_id, employee_id FROM service_employees');
    const out = emps.map((e) => {
      const row = {
        id: e.id, code: e.code, full_name: e.full_name, title: e.title, phone: e.phone, color: e.color,
        is_active: !!e.is_active, hired_at: e.hired_at,
        shifts: shifts.filter((s) => s.employee_id === e.id).map((s) => ({ weekday: s.weekday, start_time: s.start_time, end_time: s.end_time })),
        service_ids: links.filter((l) => l.employee_id === e.id).map((l) => l.service_id)
      };
      if (canComp) {
        row.commission_type = e.commission_type; row.commission_value = e.commission_value; row.base_salary = e.base_salary;
      }
      if (withStats && hasPerm(user, 'employees.view')) {
        const rev = get(
          `SELECT COALESCE(SUM(ii.net_total), 0) AS v, COUNT(ii.id) AS c FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
           WHERE ii.employee_id = ? AND ii.item_type = 'service' AND i.status != 'voided' AND substr(i.created_at,1,10) BETWEEN ? AND ?`,
          e.id, monthStart, today);
        const comm = get('SELECT COALESCE(SUM(amount), 0) AS v FROM commission_ledger WHERE employee_id = ? AND substr(created_at,1,10) BETWEEN ? AND ?', e.id, monthStart, today);
        row.stats = { month_revenue: round2(Number(rev.v)), month_services: Number(rev.c), month_commission: canComp ? round2(Number(comm.v)) : null };
      }
      return row;
    });
    return out;
  });

  function parseEmployeeBody(body, existing = null) {
    const b = body || {};
    const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
    const full_name = String(val('full_name', '')).trim();
    if (full_name.length < 2) throw new HttpError(400, 'اكتبي اسم الأخصائية');
    const commission_type = ['percent', 'fixed', 'none'].includes(val('commission_type', 'percent')) ? val('commission_type', 'percent') : 'percent';
    const commission_value = round2(Number(val('commission_value', 0) || 0));
    if (commission_value < 0) throw new HttpError(400, 'قيمة العمولة غير صحيحة');
    if (commission_type === 'percent' && commission_value > 100) throw new HttpError(400, 'نسبة العمولة لا تتجاوز 100%');
    const base_salary = round2(Number(val('base_salary', 0) || 0));
    if (base_salary < 0) throw new HttpError(400, 'الراتب الأساسي غير صحيح');
    const is_active = val('is_active', true) ? 1 : 0;
    // Partial PATCH must preserve existing child rows when the field is omitted:
    // `existing` is the employees table row (no shifts/service_ids columns), so load them explicitly.
    const existingShifts = existing ? all('SELECT weekday, start_time, end_time FROM employee_shifts WHERE employee_id = ?', existing.id) : [];
    const existingServiceIds = existing ? all('SELECT service_id FROM service_employees WHERE employee_id = ?', existing.id).map((x) => x.service_id) : [];
    const rawShifts = Array.isArray(b.shifts) ? b.shifts : existingShifts;
    const seen = new Set();
    const shifts = rawShifts.map((s) => ({ weekday: Number(s.weekday), start_time: String(s.start_time || ''), end_time: String(s.end_time || '') }));
    for (const s of shifts) {
      if (!(s.weekday >= 0 && s.weekday <= 6) || seen.has(s.weekday)) throw new HttpError(400, 'أيام الشيفت غير صحيحة');
      seen.add(s.weekday);
      if (!TIME_RE.test(s.start_time) || !TIME_RE.test(s.end_time) || minutesOf(s.start_time) >= endMinutes(s.end_time)) throw new HttpError(400, 'مواعيد الشيفت غير صحيحة — وقت البداية لازم يكون قبل النهاية (ونهاية 00:00 تعني منتصف الليل)');
    }
    const service_ids = Array.isArray(b.service_ids)
      ? [...new Set(b.service_ids.map(Number))]
      : existingServiceIds;
    for (const sid of service_ids) if (!get('SELECT id FROM services WHERE id = ?', sid)) throw new HttpError(400, 'خدمة غير موجودة ضمن الاختيار');
    return {
      full_name, title: String(val('title', '') || '').trim(), phone: String(val('phone', '') || '').trim(),
      color: String(val('color', '#C6A15B') || '#C6A15B'), commission_type, commission_value, base_salary, is_active, shifts, service_ids
    };
  }

  function genEmpCode() {
    for (let i = 1; i < 1000; i++) {
      const code = `EMP-${String(i).padStart(3, '0')}`;
      if (!get('SELECT id FROM employees WHERE code = ?', code)) return code;
    }
    return `EMP-${Date.now()}`;
  }

  r.post('/api/employees', 'employees.manage', (ctx) => {
    const data = parseEmployeeBody(ctx.body || {});
    return tx(() => {
      const res = run(
        `INSERT INTO employees(code, full_name, title, phone, color, commission_type, commission_value, base_salary, is_active, hired_at, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        genEmpCode(), data.full_name, data.title, data.phone, data.color, data.commission_type, data.commission_value, data.base_salary,
        data.is_active, todayLocal(), nowLocal()
      );
      for (const s of data.shifts) run('INSERT INTO employee_shifts(employee_id, weekday, start_time, end_time) VALUES(?,?,?,?)', res.id, s.weekday, s.start_time, s.end_time);
      for (const sid of data.service_ids) run('INSERT OR IGNORE INTO service_employees(service_id, employee_id) VALUES(?,?)', sid, res.id);
      audit(ctx.user.id, 'employee.created', 'employee', res.id, { name: data.full_name, commission_type: data.commission_type, commission_value: data.commission_value });
      return { id: res.id };
    });
  });

  r.patch('/api/employees/:id', 'employees.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = get('SELECT * FROM employees WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'الأخصائية غير موجودة');
    const data = parseEmployeeBody(ctx.body || {}, existing);
    return tx(() => {
      if (!data.is_active) {
        const future = get(
          `SELECT COUNT(*) AS c FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id
           WHERE ai.employee_id = ? AND a.status IN ('pending','confirmed','arrived','in_progress')`, id).c;
        if (future > 0) throw new HttpError(409, `لا يمكن إيقاف الأخصائية لوجود ${future} حجز قادم/جاري — أعيدي جدولة الحجوزات أولًا`, 'employee_has_future_bookings');
      }
      run(
        `UPDATE employees SET full_name=?, title=?, phone=?, color=?, commission_type=?, commission_value=?, base_salary=?, is_active=? WHERE id=?`,
        data.full_name, data.title, data.phone, data.color, data.commission_type, data.commission_value, data.base_salary, data.is_active, id
      );
      run('DELETE FROM employee_shifts WHERE employee_id = ?', id);
      for (const s of data.shifts) run('INSERT INTO employee_shifts(employee_id, weekday, start_time, end_time) VALUES(?,?,?,?)', id, s.weekday, s.start_time, s.end_time);
      run('DELETE FROM service_employees WHERE employee_id = ?', id);
      for (const sid of data.service_ids) run('INSERT OR IGNORE INTO service_employees(service_id, employee_id) VALUES(?,?)', sid, id);
      audit(ctx.user.id, 'employee.updated', 'employee', id, { name: data.full_name, commission_type: data.commission_type, commission_value: data.commission_value, is_active: data.is_active });
      return { id };
    });
  });
}
