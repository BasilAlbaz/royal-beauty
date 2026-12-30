import { all, get, run, tx, getSettings, openRegisterSession, audit } from '../db-core.js';
import { hasPerm } from '../auth.js';
import {
  HttpError, nowLocal, todayLocal, parseDT, addMin, weekdayIdx, minutesOf, atTime,
  round2, randomCode, overlap, isValidDateStr, fmtDT
} from '../util.js';
import { nextPaymentNo } from './numbers.js';
import { assertPeriodOpen } from './financial-controls.js';
import { allocateServiceResources } from './resources.js';

export const ACTIVE_STATUSES = ['pending', 'confirmed', 'arrived', 'in_progress'];
export const STATUS_LABELS = {
  pending: 'بانتظار التأكيد', confirmed: 'مؤكد', arrived: 'في الانتظار', in_progress: 'قيد التنفيذ',
  completed: 'مكتمل', cancelled: 'ملغي', no_show: 'لم تحضر'
};

export function getShiftsMap() {
  const map = {};
  for (const s of all('SELECT * FROM employee_shifts')) {
    (map[s.employee_id] ||= {})[s.weekday] = { start: s.start_time, end: s.end_time };
  }
  return map;
}

export function qualifiedEmployeeIds(serviceId) {
  return all('SELECT employee_id FROM service_employees WHERE service_id = ? ORDER BY employee_id', serviceId).map((r) => r.employee_id);
}

export function isEmployeeBusy(employeeId, startDT, blockEnd, excludeAppointmentId = null) {
  const row = get(
    `SELECT ai.id FROM appointment_items ai JOIN appointments a ON a.id = ai.appointment_id
     WHERE ai.employee_id = ? AND a.status IN ('pending','confirmed','arrived','in_progress')
       AND ai.block_end > ? AND ai.start_at < ? ${excludeAppointmentId ? 'AND a.id != ?' : ''} LIMIT 1`,
    ...(excludeAppointmentId ? [employeeId, startDT, blockEnd, excludeAppointmentId] : [employeeId, startDT, blockEnd])
  );
  return !!row;
}

function loadActiveServices(ids) {
  const map = {};
  for (const id of ids) {
    const s = get('SELECT * FROM services WHERE id = ?', id);
    if (!s || !s.is_active) throw new HttpError(400, 'فيه خدمة غير متاحة أو موقوفة', 'service_unavailable');
    map[id] = s;
  }
  return map;
}

/**
 * Build a sequential chain of appointment items starting at startDT.
 * items: [{service_id, employee_id|null}]  (null = any qualified available specialist)
 * opts: {ignoreShift?: boolean, excludeAppointmentId?: number, date: 'YYYY-MM-DD'}
 */
export function computeChain(date, startDT, rawItems, opts = {}) {
  if (!rawItems?.length) return null;
  const services = loadActiveServices(rawItems.map((i) => i.service_id));
  const shifts = getShiftsMap();
  const wd = weekdayIdx(date);
  const emps = all('SELECT * FROM employees WHERE is_active = 1 ORDER BY id');
  const empById = Object.fromEntries(emps.map((e) => [e.id, e]));
  const out = [];
  let cursor = startDT;
  for (const it of rawItems) {
    const svc = services[it.service_id];
    const dur = Number(svc.duration_min);
    const buf = Number(svc.buffer_min || 0);
    const qualified = qualifiedEmployeeIds(svc.id).filter((id) => empById[id]);
    let candidates;
    if (it.employee_id) {
      const eid = Number(it.employee_id);
      if (!qualified.includes(eid)) throw new HttpError(400, `الأخصائية المختارة غير مؤهلة لخدمة «${svc.name}»`, 'not_qualified');
      candidates = [eid];
    } else {
      candidates = qualified;
    }
    let chosen = null, chosenResources = null;
    const blockEnd = addMin(cursor, dur + buf);
    for (const eid of candidates) {
      const shift = shifts[eid]?.[wd];
      if (!shift && !opts.ignoreShift) continue;
      if (shift && !opts.ignoreShift) {
        const itemStartMin = minutesOf(cursor.slice(11, 16));
        if (itemStartMin < minutesOf(shift.start)) continue;
        // The specialist is blocked for duration + buffer, so the shift must cover block_end too.
        if (itemStartMin + dur + buf > minutesOf(shift.end)) continue;
      }
      if (isEmployeeBusy(eid, cursor, blockEnd, opts.excludeAppointmentId || null)) continue;
      const resourceIds = allocateServiceResources(svc.id, cursor, blockEnd, opts.excludeAppointmentId || null);
      if (resourceIds === null) continue;
      chosen = eid;
      chosenResources = resourceIds;
      break;
    }
    if (!chosen) return null;
    const endAt = addMin(cursor, dur);
    out.push({
      service_id: svc.id, employee_id: chosen, start_at: cursor, end_at: endAt, block_end: blockEnd,
      duration_min: dur, buffer_min: buf, price: round2(svc.price), service_name: svc.name, resource_ids: chosenResources || []
    });
    cursor = blockEnd;
  }
  return { items: out, start_at: out[0].start_at, end_at: out[out.length - 1].end_at, block_end: cursor, total_price: round2(out.reduce((a, b) => a + b.price, 0)) };
}

export function getSlots(date, rawItems, opts = {}) {
  const settings = getSettings();
  if (!isValidDateStr(date)) throw new HttpError(400, 'تاريخ غير صحيح');
  if (!Array.isArray(rawItems) || !rawItems.length) return { date, closed: false, slots: [] };
  const wd = weekdayIdx(date);
  if (!settings.working_days.includes(wd)) return { date, closed: true, slots: [] };
  const services = loadActiveServices(rawItems.map((i) => i.service_id));
  const totalSpan = rawItems.reduce((a, it) => { const s = services[it.service_id]; return a + s.duration_min + (s.buffer_min || 0); }, 0);
  const openMin = minutesOf(settings.open_time);
  const closeMin = minutesOf(settings.close_time);
  const step = Number(settings.slot_step || 15);
  const now = nowLocal();
  const allowPast = !!opts.allowPast;
  const slots = [];
  for (let m = openMin; m + totalSpan <= closeMin; m += step) {
    const hh = String(Math.floor(m / 60)).padStart(2, '0');
    const mm = String(m % 60).padStart(2, '0');
    const startDT = atTime(date, `${hh}:${mm}`);
    if (!allowPast && startDT <= now) continue;
    const chain = computeChain(date, startDT, rawItems);
    if (!chain) continue;
    slots.push({
      start_at: chain.start_at, end_at: chain.end_at, total_price: chain.total_price,
      items: chain.items.map((it) => ({ service_id: it.service_id, employee_id: it.employee_id, start_at: it.start_at, end_at: it.end_at, resource_ids: it.resource_ids }))
    });
    if (slots.length >= 96) break;
  }
  return { date, closed: false, total_duration: totalSpan, slots };
}

function normalizeItems(rawItems, allowEmpty = false) {
  if (!Array.isArray(rawItems) || (!rawItems.length && !allowEmpty)) throw new HttpError(400, 'أضيفي خدمة واحدة على الأقل');
  return rawItems.map((it) => ({
    service_id: Number(it.service_id),
    employee_id: it.employee_id ? Number(it.employee_id) : null
  }));
}

function genBookingCode(dateStr) {
  const ymd = dateStr.slice(2, 10).replace(/-/g, '');
  for (let i = 0; i < 20; i++) {
    const code = `BK-${ymd}-${randomCode(4)}`;
    if (!get('SELECT id FROM appointments WHERE code = ?', code)) return code;
  }
  return `BK-${ymd}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

export function roundNowUp(step = 15) {
  const now = nowLocal();
  const minutes = Number(now.slice(14, 16));
  const add = (step - (minutes % step)) % step;
  return addMin(now.slice(0, 17) + ':00', add);
}

function addHistory(appointmentId, action, details, userId) {
  run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
    appointmentId, action, details || '', userId || null, nowLocal());
}

export function createAppointment(user, body) {
  if (!hasPerm(user, 'appointments.manage')) throw new HttpError(403, 'ليس لديك صلاحية لإضافة حجوزات');
  return tx(() => {
    const settings = getSettings();
    const customer = get('SELECT * FROM customers WHERE id = ? AND is_archived = 0', Number(body.customer_id));
    if (!customer) throw new HttpError(400, 'اختاري عميلة صحيحة أولًا');
    const items = normalizeItems(body.items);
    const walkIn = !!body.walk_in;
    let startAt = walkIn ? roundNowUp(Number(settings.slot_step || 15)) : String(body.start_at || '');
    if (!parseDT(startAt) || startAt.length < 16) throw new HttpError(400, 'اختاري تاريخ ووقت صحيح');
    startAt = startAt.slice(0, 16) + ':00';
    const date = startAt.slice(0, 10);
    const now = nowLocal();
    if (!walkIn && startAt < now) throw new HttpError(400, 'لا يمكن الحجز في وقت سابق');
    const wd = weekdayIdx(date);
    const withinCenterHours = settings.working_days.includes(wd);
    let overrideNeeded = !withinCenterHours;
    // First try a normal chain
    let chain = withinCenterHours ? computeChain(date, startAt, items) : null;
    if (!chain) {
      const timeOk = (() => {
        if (!withinCenterHours) return false;
        const startMin = minutesOf(startAt.slice(11, 16));
        // end is checked after computing with shift ignored below
        return startMin >= minutesOf(settings.open_time);
      })();
      if (hasPerm(user, 'appointments.override')) {
        const trial = computeChain(date, startAt, items, { ignoreShift: true });
        if (trial) {
          // The specialist stays blocked until block_end (duration + buffer), so both must fit inside opening hours.
          const blockEndMin = minutesOf(trial.block_end.slice(11, 16)) + (trial.block_end.slice(0, 10) !== date ? 1441 : 0);
          const outside = !withinCenterHours || !timeOk || blockEndMin > minutesOf(settings.close_time) || !computeChain(date, startAt, items);
          if (outside) {
            chain = trial;
            overrideNeeded = true;
            if (!body.override_reason || !String(body.override_reason).trim()) {
              throw new HttpError(409, 'الموعد خارج ساعات العمل أو شيفت الأخصائية — اكتبي سبب الاستثناء', 'override_reason_required');
            }
          }
        }
      }
      if (!chain) throw new HttpError(409, 'الموعد المختار لم يعد متاحًا — اختاري موعدًا آخر', 'slot_conflict');
    } else {
      // Validate the full block (service end + buffer) — mirrors getSlots so a slot offered by the wizard is always accepted.
      const blockEndMin = minutesOf(chain.block_end.slice(11, 16)) + (chain.block_end.slice(0, 10) !== date ? 1441 : 0);
      if (minutesOf(startAt.slice(11, 16)) < minutesOf(settings.open_time) || blockEndMin > minutesOf(settings.close_time) || chain.block_end.slice(0, 10) !== date) {
        if (!hasPerm(user, 'appointments.override')) throw new HttpError(409, 'الموعد خارج ساعات العمل', 'outside_hours');
        if (!body.override_reason || !String(body.override_reason).trim()) throw new HttpError(409, 'الموعد خارج ساعات العمل — اكتبي سبب الاستثناء', 'override_reason_required');
        overrideNeeded = true;
      }
    }
    const code = genBookingCode(date);
    const status = walkIn ? 'arrived' : 'confirmed';
    const source = walkIn ? 'walk_in' : (body.source || 'phone');
    const createdAt = nowLocal();
    const appt = run(
      `INSERT INTO appointments(code, customer_id, start_at, end_at, status, source, notes, created_by, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      code, customer.id, chain.start_at, chain.end_at, status, source, String(body.notes || '').trim(), user.id, createdAt, createdAt
    );
    const appointmentId = appt.id;
    for (const it of chain.items) {
      const itemRes = run(
        `INSERT INTO appointment_items(appointment_id, service_id, employee_id, start_at, end_at, block_end, duration_min, buffer_min, price)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        appointmentId, it.service_id, it.employee_id, it.start_at, it.end_at, it.block_end, it.duration_min, it.buffer_min, it.price
      );
      for (const resourceId of it.resource_ids || []) run(
        'INSERT INTO appointment_resources(appointment_id, appointment_item_id, resource_id, start_at, block_end) VALUES(?,?,?,?,?)',
        appointmentId, itemRes.id, resourceId, it.start_at, it.block_end);
    }
    addHistory(appointmentId, 'created', walkIn ? 'حجز Walk-in — تسجيل حضور تلقائي' : 'إنشاء الحجز', user.id);
    if (overrideNeeded) addHistory(appointmentId, 'override', `استثناء خارج ساعات العمل/الشيفت: ${body.override_reason}`, user.id);

    // Optional deposit
    const dep = body.deposit;
    if (dep && Number(dep.amount) > 0) {
      assertPeriodOpen(nowLocal().slice(0, 10), 'تحصيل عربون');
      const amount = round2(Number(dep.amount));
      if (amount > chain.total_price) throw new HttpError(400, 'العربون لا يمكن أن يتجاوز إجمالي الخدمات');
      const methods = ['cash', 'card', 'wallet', 'transfer'];
      if (!methods.includes(dep.method)) throw new HttpError(400, 'طريقة دفع العربون غير صحيحة');
      const session = openRegisterSession();
      if (!session) throw new HttpError(400, 'الخزنة مغلقة — افتحي الخزنة أولًا لتحصيل العربون', 'register_closed');
      const receipt = nextPaymentNo();
      run(
        `INSERT INTO payments(receipt_no, type, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        receipt, 'deposit', appointmentId, customer.id, amount, dep.method, String(dep.reference || ''), session.id, user.id, nowLocal(), 'عربون حجز'
      );
      addHistory(appointmentId, 'deposit', `تحصيل عربون ${amount} ج.م (${dep.method}) — إيصال ${receipt}`, user.id);
    }
    audit(user.id, 'appointment.created', 'appointment', appointmentId, { code, start_at: chain.start_at, items: chain.items.map((i) => ({ s: i.service_id, e: i.employee_id })), source });
    return getAppointmentDetail(user, appointmentId);
  });
}

export function getAppointmentDetail(user, id) {
  const a = get(
    `SELECT a.*, c.full_name AS customer_name, c.code AS customer_code, c.phone AS customer_phone, c.tags AS customer_tags,
            c.medical_alerts AS customer_alerts, c.consent_whatsapp, c.email AS customer_email, c.notes AS customer_notes
     FROM appointments a JOIN customers c ON c.id = a.customer_id WHERE a.id = ?`, id);
  if (!a) throw new HttpError(404, 'الحجز غير موجود');
  const items = all(
    `SELECT ai.*, s.name AS service_name, s.category_id, sc.name AS category_name, e.full_name AS employee_name, e.color AS employee_color,
            (SELECT ii.invoice_id FROM invoice_items ii WHERE ii.appointment_item_id = ai.id LIMIT 1) AS invoice_id
     FROM appointment_items ai JOIN services s ON s.id = ai.service_id JOIN service_categories sc ON sc.id = s.category_id
     JOIN employees e ON e.id = ai.employee_id WHERE ai.appointment_id = ? ORDER BY ai.start_at, ai.id`, id);
  for (const it of items) it.resources = all(
    `SELECT r.id,r.code,r.name,g.name AS group_name,g.kind FROM appointment_resources ar
     JOIN resources r ON r.id=ar.resource_id JOIN resource_groups g ON g.id=r.group_id WHERE ar.appointment_item_id=? ORDER BY g.name,r.name`, it.id);
  if (user.role === 'specialist') {
    if (!user.employee_id || !items.some((it) => it.employee_id === user.employee_id)) throw new HttpError(403, 'هذا الحجز غير مسند إليك');
  }
  const deposits = all("SELECT * FROM payments WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL ORDER BY id", id);
  const depositTotal = round2(deposits.reduce((s, p) => s + p.amount, 0));
  const paidAll = all("SELECT receipt_no, type, amount, method, created_at FROM payments WHERE appointment_id = ? ORDER BY id", id);
  const invoice = get('SELECT id, number, status, total, paid_total, created_at FROM invoices WHERE appointment_id = ? ORDER BY id DESC LIMIT 1', id);
  const history = all(
    `SELECT h.*, u.full_name AS user_name FROM appointment_history h LEFT JOIN users u ON u.id = h.user_id
     WHERE h.appointment_id = ? ORDER BY h.id DESC`, id);
  const createdBy = get('SELECT full_name FROM users WHERE id = ?', a.created_by)?.full_name || '';
  const { customer_alerts, customer_notes, consent_whatsapp, customer_email, customer_tags, ...rest } = a;
  const out = {
    ...rest, customer: { id: a.customer_id, full_name: a.customer_name, code: a.customer_code, phone: a.customer_phone, tags: customer_tags, medical_alerts: customer_alerts, email: customer_email, consent_whatsapp },
    items, deposits, deposit_total: depositTotal, payments: paidAll, invoice: invoice || null, history, created_by_name: createdBy
  };
  if (user.role === 'specialist') {
    for (const it of out.items) { delete it.price; }
    delete out.deposits; delete out.payments; delete out.deposit_total; delete out.invoice;
    out.price_hidden = true;
  }
  return out;
}

export function listAppointments(user, query = {}) {
  const from = query.from || todayLocal();
  const to = query.to || from;
  const params = [];
  let sql = `
    SELECT a.*, c.full_name AS customer_name, c.phone AS customer_phone, c.code AS customer_code, c.tags AS customer_tags, c.medical_alerts AS customer_alerts,
      (SELECT COALESCE(SUM(p.amount),0) FROM payments p WHERE p.appointment_id = a.id AND p.type = 'deposit' AND p.invoice_id IS NULL) AS deposit_total,
      (SELECT i.id FROM invoices i WHERE i.appointment_id = a.id ORDER BY i.id DESC LIMIT 1) AS invoice_id
    FROM appointments a JOIN customers c ON c.id = a.customer_id
    WHERE a.start_at < ? AND a.end_at >= ?`;
  params.push(to + 'T23:59:59', from + 'T00:00:00');
  if (query.status) {
    const st = String(query.status).split(',').filter(Boolean);
    if (st.length) { sql += ` AND a.status IN (${st.map(() => '?').join(',')})`; params.push(...st); }
  }
  if (query.employee_id && user.role !== 'specialist') { sql += ' AND EXISTS (SELECT 1 FROM appointment_items ai WHERE ai.appointment_id = a.id AND ai.employee_id = ?)'; params.push(Number(query.employee_id)); }
  if (query.customer_id) { sql += ' AND a.customer_id = ?'; params.push(Number(query.customer_id)); }
  if (query.search) {
    const q = `%${String(query.search).trim()}%`;
    sql += ' AND (c.full_name LIKE ? OR c.phone LIKE ? OR a.code LIKE ?)'; params.push(q, q, q);
  }
  if (user.role === 'specialist') {
    if (!user.employee_id) return [];
    sql += ' AND EXISTS (SELECT 1 FROM appointment_items ai WHERE ai.appointment_id = a.id AND ai.employee_id = ?)'; params.push(user.employee_id);
  }
  sql += ' ORDER BY a.start_at, a.id' + (query.limit ? ` LIMIT ${Number(query.limit)}` : '');
  const rows = all(sql, ...params);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const items = all(
    `SELECT ai.*, s.name AS service_name, e.full_name AS employee_name, e.color AS employee_color
     FROM appointment_items ai JOIN services s ON s.id = ai.service_id JOIN employees e ON e.id = ai.employee_id
     WHERE ai.appointment_id IN (${ids.map(() => '?').join(',')}) ORDER BY ai.start_at, ai.id`, ...ids);
  const byA = {};
  for (const it of items) {
    it.resources = all(`SELECT r.id,r.code,r.name,g.name AS group_name,g.kind FROM appointment_resources ar
      JOIN resources r ON r.id=ar.resource_id JOIN resource_groups g ON g.id=r.group_id WHERE ar.appointment_item_id=? ORDER BY g.name,r.name`, it.id);
    (byA[it.appointment_id] ||= []).push(user.role === 'specialist' ? (({ price, ...rest }) => rest)(it) : it);
  }
  return rows.map((r) => ({ ...r, items: byA[r.id] || [] }));
}

export function changeAppointmentStatus(user, id, status) {
  return tx(() => {
    const a = get('SELECT * FROM appointments WHERE id = ?', id);
    if (!a) throw new HttpError(404, 'الحجز غير موجود');
    const items = all('SELECT * FROM appointment_items WHERE appointment_id = ?', id);
    const isOwn = user.role === 'specialist' && user.employee_id && items.some((it) => it.employee_id === user.employee_id);
    const manage = hasPerm(user, 'appointments.manage');
    const now = nowLocal();
    const allowed = {
      confirmed: ['pending'],
      arrived: ['confirmed'],
      in_progress: ['arrived']
    };
    if (status === 'in_progress' && isOwn && a.status === 'arrived') {
      // specialist may start own service
    } else if (!manage || !allowed[status]?.includes(a.status)) {
      throw new HttpError(400, `لا يمكن تغيير حالة الحجز من «${STATUS_LABELS[a.status]}» إلى «${STATUS_LABELS[status] || status}»`, 'invalid_transition');
    }
    if (status === 'completed') throw new HttpError(400, 'إتمام الخدمة يتم بإصدار الفاتورة من الكاشير', 'use_pos');
    run('UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?', status, now, id);
    addHistory(id, 'status', `تغيير الحالة: ${STATUS_LABELS[a.status]} ← ${STATUS_LABELS[status]}`, user.id);
    audit(user.id, 'appointment.status', 'appointment', id, { from: a.status, to: status });
    return getAppointmentDetail(user, id);
  });
}

export function rescheduleAppointment(user, id, body) {
  if (!hasPerm(user, 'appointments.manage')) throw new HttpError(403, 'ليس لديك صلاحية');
  return tx(() => {
    const a = get('SELECT * FROM appointments WHERE id = ?', id);
    if (!a) throw new HttpError(404, 'الحجز غير موجود');
    if (!['pending', 'confirmed'].includes(a.status)) throw new HttpError(400, 'إعادة الجدولة متاحة فقط للحجوزات غير المؤكدة أو المؤكدة', 'invalid_status');
    const existing = all('SELECT * FROM appointment_items WHERE appointment_id = ? ORDER BY start_at, id', id);
    const startAt = String(body.start_at || '').slice(0, 16) + ':00';
    if (!parseDT(startAt) || startAt < nowLocal()) throw new HttpError(400, 'اختاري وقتًا صحيحًا في المستقبل');
    const empOverride = {};
    if (Array.isArray(body.items)) for (const it of body.items) if (it.item_id && it.employee_id) empOverride[it.item_id] = Number(it.employee_id);
    const rawItems = existing.map((it) => ({ service_id: it.service_id, employee_id: empOverride[it.id] || it.employee_id }));
    const date = startAt.slice(0, 10);
    const settings = getSettings();
    if (!settings.working_days.includes(weekdayIdx(date))) throw new HttpError(409, 'السنتر مغلق في هذا اليوم', 'closed_day');
    const chain = computeChain(date, startAt, rawItems, { excludeAppointmentId: id });
    if (!chain) throw new HttpError(409, 'الموعد الجديد غير متاح — اختاري وقتًا آخر', 'slot_conflict');
    const blockEndMin = minutesOf(chain.block_end.slice(11, 16)) + (chain.block_end.slice(0, 10) !== date ? 1441 : 0);
    if (minutesOf(chain.start_at.slice(11, 16)) < minutesOf(settings.open_time) || blockEndMin > minutesOf(settings.close_time) || chain.block_end.slice(0, 10) !== date) {
      throw new HttpError(409, 'الموعد خارج ساعات العمل', 'outside_hours');
    }
    const now = nowLocal();
    run('DELETE FROM appointment_resources WHERE appointment_id=?', id);
    for (let i = 0; i < existing.length; i++) {
      const it = chain.items[i];
      run('UPDATE appointment_items SET employee_id = ?, start_at = ?, end_at = ?, block_end = ?, duration_min = ?, buffer_min = ?, price = ? WHERE id = ?',
        it.employee_id, it.start_at, it.end_at, it.block_end, it.duration_min, it.buffer_min, it.price, existing[i].id);
      for (const resourceId of it.resource_ids || []) run(
        'INSERT INTO appointment_resources(appointment_id, appointment_item_id, resource_id, start_at, block_end) VALUES(?,?,?,?,?)',
        id, existing[i].id, resourceId, it.start_at, it.block_end);
    }
    run('UPDATE appointments SET start_at = ?, end_at = ?, updated_at = ? WHERE id = ?', chain.start_at, chain.end_at, now, id);
    addHistory(id, 'rescheduled', `إعادة جدولة من ${a.start_at.slice(0, 16).replace('T', ' ')} إلى ${chain.start_at.slice(0, 16).replace('T', ' ')}${body.reason ? ' — ' + body.reason : ''}`, user.id);
    audit(user.id, 'appointment.rescheduled', 'appointment', id, { from: a.start_at, to: chain.start_at });
    return getAppointmentDetail(user, id);
  });
}

export function cancelAppointment(user, id, body) {
  if (!hasPerm(user, 'appointments.manage')) throw new HttpError(403, 'ليس لديك صلاحية');
  return tx(() => {
    const a = get('SELECT * FROM appointments WHERE id = ?', id);
    if (!a) throw new HttpError(404, 'الحجز غير موجود');
    const finalStatus = body.final_status === 'no_show' ? 'no_show' : 'cancelled';
    if (finalStatus === 'no_show' && a.status !== 'confirmed') throw new HttpError(400, 'عدم الحضور متاح فقط للحجز المؤكد');
    if (!['pending', 'confirmed', 'arrived'].includes(a.status)) throw new HttpError(400, 'لا يمكن إلغاء حجز في هذه الحالة', 'invalid_status');
    const deposits = all("SELECT * FROM payments WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", id);
    const depTotal = round2(deposits.reduce((s, p) => s + p.amount, 0));
    const reason = String(body.reason || '').trim();
    if (!reason) throw new HttpError(400, 'اكتبي سبب الإلغاء');
    const now = nowLocal();
    let depNote = '';
    if (depTotal > 0) {
      const action = body.deposit_action;
      if (!['refund', 'forfeit'].includes(action)) throw new HttpError(400, 'اختاري مصير العربون: استرداد للعميلة أو مصادرة', 'deposit_action_required');
      if (action === 'refund') {
        if (!hasPerm(user, 'pos.refund')) throw new HttpError(403, 'استرداد العربون يتطلب صلاحية مدير أو محاسبة', 'refund_forbidden');
        const session = openRegisterSession();
        if (!session) throw new HttpError(400, 'الخزنة مغلقة — افتحي الخزنة أولًا لاسترداد العربون', 'register_closed');
        const receipt = nextPaymentNo();
        run(`INSERT INTO payments(receipt_no, type, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note)
             VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          receipt, 'deposit_refund', id, a.customer_id, -depTotal, 'cash', '', session.id, user.id, now, `استرداد عربون — ${reason}`);
        run("UPDATE payments SET type = 'deposit_refunded' WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", id);
        depNote = `استرداد العربون (${depTotal} ج.م)`;
      } else {
        run("UPDATE payments SET type = 'deposit_forfeit', note = ? WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", `عربون مصادَر — ${reason}`, id);
        depNote = `مصادرة العربون (${depTotal} ج.م)`;
      }
    }
    run('UPDATE appointments SET status = ?, cancelled_reason = ?, cancelled_at = ?, updated_at = ? WHERE id = ?', finalStatus, reason, now, now, id);
    addHistory(id, finalStatus === 'no_show' ? 'no_show' : 'cancelled', `${finalStatus === 'no_show' ? 'تسجيل عدم حضور' : 'إلغاء الحجز'} — ${reason}${depNote ? ' — ' + depNote : ''}`, user.id);
    audit(user.id, finalStatus === 'no_show' ? 'appointment.no_show' : 'appointment.cancelled', 'appointment', id, { reason, deposit_action: body.deposit_action || null, deposit_total: depTotal });
    return getAppointmentDetail(user, id);
  });
}
