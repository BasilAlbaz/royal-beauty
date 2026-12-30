// ROYAL BEAUTY — Public online booking & reception inbox logic
// Real availability: every slot is computed by the same resource-aware engine used by reception.
import crypto from 'node:crypto';
import { all, get, run, tx, getSettings, writeSetting, audit } from '../db.js';
import { hasPerm } from '../auth.js';
import {
  HttpError, nowLocal, todayLocal, parseDT, addMin, addDays, weekdayIdx, minutesOf,
  round2, randomCode, isValidDateStr, normalizePhone, isValidEgyptPhone
} from '../util.js';
import * as A from './appointments.js';
import { nextCustomerCode } from './numbers.js';

export const HOLD_EXPIRED_REASON = 'انتهاء مهلة تأكيد الحجز الإلكتروني';

/* ----------------------------- Hold expiry ----------------------------- */
/** Release pending online requests whose confirmation hold has elapsed. Returns number expired. */
export function expireOnlineHolds() {
  const now = nowLocal();
  const rows = all(
    "SELECT id, code FROM appointments WHERE source = 'online' AND status = 'pending' AND hold_expires_at IS NOT NULL AND hold_expires_at < ?",
    now
  );
  if (!rows.length) return 0;
  tx(() => {
    let changed = 0;
    for (const a of rows) {
      const res = run(
        "UPDATE appointments SET status = 'cancelled', cancelled_reason = ?, cancelled_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND source = 'online'",
        HOLD_EXPIRED_REASON, now, now, a.id
      );
      if (!res.changes) continue;
      changed++;
      run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
        a.id, 'expired', 'انتهاء مهلة تأكيد الطلب الإلكتروني — تحرير الموعد تلقائيًا', null, now);
      audit(null, 'online.booking.expired', 'appointment', a.id, { code: a.code });
    }
    return changed;
  });
  return rows.length;
}

/* ----------------------------- Anti-abuse ----------------------------- */
const buckets = new Map();
function hitKey(key, limit, windowMs) {
  const now = Date.now();
  let arr = buckets.get(key);
  if (!arr) { arr = []; buckets.set(key, arr); }
  while (arr.length && arr[0] <= now - windowMs) arr.shift();
  if (arr.length >= limit) {
    const retry = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
    throw new HttpError(429, `عدد المحاولات كبير — حاولي مرة أخرى بعد ${retry} ثانية`, 'rate_limited', { retry_after: retry });
  }
  arr.push(now);
  if (buckets.size > 4000) {
    for (const [k, v] of buckets) { if (!v.length || v[v.length - 1] <= now - 3600000) buckets.delete(k); }
  }
}
export function resolveClientIp(req) {
  const socketIp = String(req?.socket?.remoteAddress || '').trim();
  const hops = Math.max(0, Number(process.env.RB_TRUST_PROXY_HOPS || 0));
  if (!hops) return socketIp || 'unknown';

  const realIp = String(req?.headers?.['x-real-ip'] || '').trim();
  if (realIp && !realIp.includes(',') && isPlainIp(realIp)) return realIp;

  const forwarded = String(req?.headers?.['x-forwarded-for'] || '').trim();
  if (!forwarded) return socketIp || 'unknown';
  const parts = forwarded.split(',').map((v) => v.trim()).filter(Boolean);
  const index = Math.max(0, parts.length - hops - 1);
  const candidate = parts[index] || parts[0] || ''
  return isPlainIp(candidate) ? candidate : (socketIp || 'unknown');
}

function isPlainIp(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (v.includes(':')) {
    // Accept a normalized IPv6 address, including scoped/link-local addresses, but exclude URL/port payloads.
    return /^[0-9A-Fa-f:.]+(?:%[0-9A-Za-z_.-]+)?$/.test(v);
  }
  const octets = v.split('.');
  return octets.length === 4 && octets.every((x) => /^\d{1,3}$/.test(x) && Number(x) >= 0 && Number(x) <= 255);
}

function hit(req, scope, limit, windowMs) {
  const ip = resolveClientIp(req);
  hitKey(`${scope}:${ip}`, limit, windowMs);
}

const FORM_SECRET = crypto.randomBytes(32);
const FORM_MIN_AGE_MS = 2500;
const FORM_MAX_AGE_MS = 2 * 60 * 60 * 1000;
function signTs(ts) { return crypto.createHmac('sha256', FORM_SECRET).update(String(ts)).digest('base64url'); }
export function issueFormToken() {
  const ts = Date.now();
  return `${ts}.${signTs(ts)}`;
}
function verifyFormToken(token) {
  const [tsStr, sig] = String(token || '').split('.');
  const ts = Number(tsStr);
  if (!ts || !Number.isFinite(ts) || !sig) throw new HttpError(400, 'انتهت صلاحية النموذج — حدّثي الصفحة وحاولي مرة أخرى', 'form_invalid');
  const expected = signTs(ts);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpError(400, 'انتهت صلاحية النموذج — حدّثي الصفحة وحاولي مرة أخرى', 'form_invalid');
  }
  const age = Date.now() - ts;
  if (age < 0 || age > FORM_MAX_AGE_MS) throw new HttpError(400, 'انتهت صلاحية النموذج — حدّثي الصفحة وحاولي مرة أخرى', 'form_invalid');
  if (age < FORM_MIN_AGE_MS) throw new HttpError(400, 'يرجى الانتظار لحظة قبل إرسال الطلب ثم المحاولة مرة أخرى', 'form_too_fast');
}

function assertEnabled(settings = getSettings()) {
  if (!Number(settings.online_enabled)) {
    throw new HttpError(403, 'الحجز الإلكتروني متوقف حاليًا — يرجى التواصل مع المركز', 'booking_disabled');
  }
}

/* ----------------------------- Public catalogue ----------------------------- */
export function getPublicInfo() {
  const s = getSettings();
  return {
    enabled: !!Number(s.online_enabled),
    center_name: s.center_name, center_name_ar: s.center_name_ar,
    center_phone: s.center_phone, center_address: s.center_address,
    currency: s.currency, open_time: s.open_time, close_time: s.close_time,
    working_days: s.working_days, slot_step: s.slot_step,
    deposit_percent: s.deposit_percent,
    max_services: s.online_max_services, max_advance_days: s.online_max_advance_days,
    min_notice_minutes: s.online_min_notice_minutes, cancel_cutoff_hours: s.online_cancel_cutoff_hours,
    hold_minutes: s.online_hold_minutes, policy: s.online_booking_policy,
    today: todayLocal(), now: nowLocal()
  };
}

export function getPublicServices() {
  assertEnabled();
  const cats = all('SELECT id, name FROM service_categories ORDER BY sort, id');
  const svcs = all('SELECT id, category_id, name, description, duration_min, price FROM services WHERE is_active = 1 ORDER BY category_id, id');
  const quals = all(
    `SELECT se.service_id, e.id, e.full_name FROM service_employees se JOIN employees e ON e.id = se.employee_id
     WHERE e.is_active = 1 ORDER BY e.id`
  );
  const bySvc = {};
  for (const q of quals) (bySvc[q.service_id] ||= []).push({ id: q.id, full_name: q.full_name });
  return {
    categories: cats.map((c) => ({
      id: c.id, name: c.name,
      services: svcs.filter((s) => s.category_id === c.id).map((s) => ({ ...s, price: round2(s.price), specialists: bySvc[s.id] || [] }))
    })).filter((c) => c.services.length)
  };
}

function sanitizeItemIds(rawIds, settings) {
  if (!Array.isArray(rawIds) || !rawIds.length) throw new HttpError(400, 'اختاري خدمة واحدة على الأقل', 'items_required');
  const ids = rawIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new HttpError(400, 'الخدمات المختارة غير صحيحة', 'invalid_items');
  if (new Set(ids).size !== ids.length) throw new HttpError(400, 'لا يمكن تكرار نفس الخدمة في الطلب الواحد', 'duplicate_service');
  const max = Number(settings.online_max_services || 3);
  if (ids.length > max) throw new HttpError(400, `يمكن اختيار ${max} خدمات كحد أقصى في الطلب الواحد`, 'too_many_services');
  for (const id of ids) {
    const s = get('SELECT id, name, is_active FROM services WHERE id = ?', id);
    if (!s || !s.is_active) throw new HttpError(400, 'إحدى الخدمات المختارة غير متاحة حاليًا — حدّثي الصفحة واختاري غيرها', 'service_unavailable');
  }
  return ids;
}

function assertPreferredEmployee(employeeId, firstServiceId) {
  if (!employeeId) return null;
  const eid = Number(employeeId);
  if (!Number.isInteger(eid) || eid <= 0) throw new HttpError(400, 'الأخصائية المختارة غير صحيحة', 'not_qualified');
  const ok = get(
    `SELECT 1 AS x FROM service_employees se JOIN employees e ON e.id = se.employee_id
     WHERE se.service_id = ? AND se.employee_id = ? AND e.is_active = 1`, firstServiceId, eid
  );
  if (!ok) throw new HttpError(400, 'الأخصائية المختارة غير متاحة لهذه الخدمة', 'not_qualified');
  return eid;
}

/* ----------------------------- Public slots ----------------------------- */
export function getPublicSlots(date, rawIds, employeeId, req) {
  hit(req, 'slots', 240, 60_000);
  expireOnlineHolds();
  const settings = getSettings();
  assertEnabled(settings);
  const ids = sanitizeItemIds(rawIds, settings);
  if (!isValidDateStr(date)) throw new HttpError(400, 'التاريخ المختار غير صحيح', 'invalid_date');
  const today = todayLocal();
  const maxAdvance = Number(settings.online_max_advance_days || 30);
  if (date < today) throw new HttpError(400, 'لا يمكن الحجز في تاريخ سابق', 'date_in_past');
  if (date > addDays(today, maxAdvance)) throw new HttpError(400, `يمكن الحجز حتى ${maxAdvance} يومًا مقدمًا فقط`, 'date_out_of_range');
  const prefEmp = employeeId ? assertPreferredEmployee(employeeId, ids[0]) : null;
  const rawItems = ids.map((sid, i) => ({ service_id: sid, employee_id: i === 0 ? prefEmp : null }));
  const res = A.getSlots(date, rawItems);
  const threshold = addMin(nowLocal(), Number(settings.online_min_notice_minutes || 0));
  const svcNames = {};
  for (const id of ids) svcNames[id] = get('SELECT name FROM services WHERE id = ?', id)?.name || '';
  const empNames = Object.fromEntries(all('SELECT id, full_name FROM employees').map((e) => [e.id, e.full_name]));
  const slots = (res.slots || []).filter((sl) => sl.start_at >= threshold).map((sl) => ({
    start_at: sl.start_at, end_at: sl.end_at, total_price: sl.total_price,
    items: sl.items.map((it) => ({
      service_id: it.service_id, service_name: svcNames[it.service_id] || '',
      employee_id: it.employee_id, employee_name: empNames[it.employee_id] || '', start_at: it.start_at, end_at: it.end_at
    }))
  }));
  return {
    date, closed: !!res.closed, slots, total_duration: res.total_duration || 0,
    min_notice_minutes: settings.online_min_notice_minutes, max_advance_days: maxAdvance
  };
}

/* ----------------------------- Helpers ----------------------------- */
function genOnlineCode(dateStr) {
  const ymd = dateStr.slice(2, 10).replace(/-/g, '');
  for (let i = 0; i < 30; i++) {
    const code = `BK-${ymd}-${randomCode(4)}`;
    if (!get('SELECT id FROM appointments WHERE code = ?', code)) return code;
  }
  return `BK-${ymd}-${Date.now().toString(36).toUpperCase().slice(-6)}`;
}

function loadOnlineAppointment(id) {
  return get(
    `SELECT a.*, c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.code AS customer_code
     FROM appointments a JOIN customers c ON c.id = a.customer_id WHERE a.id = ? AND a.source = 'online'`, id);
}

function publicItems(appointmentId) {
  return all(
    `SELECT ai.service_id, ai.start_at, ai.end_at, ai.price, ai.employee_id, s.name AS service_name, e.full_name AS employee_name
     FROM appointment_items ai JOIN services s ON s.id = ai.service_id JOIN employees e ON e.id = ai.employee_id
     WHERE ai.appointment_id = ? ORDER BY ai.start_at, ai.id`, appointmentId);
}

function publicBookingShape(a) {
  const s = getSettings();
  const now = nowLocal();
  const cutoffAt = addMin(now, Number(s.online_cancel_cutoff_hours || 0) * 60);
  const dep = Number(get(
    "SELECT COALESCE(SUM(amount), 0) AS v FROM payments WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", a.id
  ).v || 0);
  const active = ['pending', 'confirmed'].includes(a.status);
  const windowOpen = active && a.start_at >= cutoffAt;
  const items = publicItems(a.id).map((it) => ({ ...it, price: round2(it.price) }));
  const total = round2(items.reduce((sum, it) => sum + Number(it.price || 0), 0));
  let statusNote = '';
  if (a.status === 'pending') statusNote = 'طلبك بانتظار تأكيد الاستقبال — سنتواصل معك هاتفيًا.';
  else if (a.status === 'confirmed') statusNote = 'تم تأكيد موعدك — نتشرف بزيارتك في الموعد المحدد.';
  else if (a.status === 'cancelled') {
    if (a.cancelled_reason === HOLD_EXPIRED_REASON) statusNote = 'انتهت مهلة تأكيد الطلب دون مراجعة الاستقبال — يمكنك الحجز من جديد.';
    else if (String(a.cancelled_reason || '').startsWith('إلغاء من الصفحة العامة')) statusNote = 'تم إلغاء الحجز بناءً على طلبك.';
    else statusNote = 'تم إلغاء الطلب — يرجى التواصل مع المركز لمزيد من التفاصيل.';
  } else if (a.status === 'no_show') statusNote = 'لم يتم الحضور في الموعد المحدد.';
  else if (a.status === 'completed') statusNote = 'تمت الخدمة — شكرًا لزيارتك.';
  return {
    code: a.code, status: a.status, status_label: A.STATUS_LABELS[a.status] || a.status, status_note: statusNote,
    server_now: now, start_at: a.start_at, end_at: a.end_at, total_price: total, items,
    customer_name: a.customer_name,
    hold_expires_at: a.status === 'pending' ? a.hold_expires_at : null,
    created_at: a.created_at,
    can_cancel: windowOpen && dep <= 0,
    can_reschedule: windowOpen,
    window_open: windowOpen,
    has_deposit: dep > 0, deposit_total: round2(dep),
    deposit_percent: s.deposit_percent,
    deposit_due: round2(total * Number(s.deposit_percent || 0) / 100),
    cancel_cutoff_hours: s.online_cancel_cutoff_hours,
    hold_minutes: s.online_hold_minutes,
    min_notice_minutes: s.online_min_notice_minutes
  };
}

function findByCodePhone(rawCode, rawPhone) {
  const code = String(rawCode || '').trim().toUpperCase();
  const phone = normalizePhone(rawPhone);
  if (!/^BK-[0-9]{6}-[A-Z0-9]{4,8}$/.test(code) || !phone) {
    throw new HttpError(400, 'أدخلي كود الحجز ورقم الهاتف بشكل صحيح', 'invalid_lookup');
  }
  const a = get(
    `SELECT a.*, c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.code AS customer_code
     FROM appointments a JOIN customers c ON c.id = a.customer_id
     WHERE a.code = ? AND c.phone = ? AND a.source = 'online'`, code, phone);
  if (!a) throw new HttpError(404, 'بيانات الحجز غير صحيحة — تأكدي من كود الحجز ورقم الهاتف', 'booking_not_found');
  return a;
}

/* ----------------------------- Public create ----------------------------- */
export function createPublicBooking(body, req) {
  const settings = getSettings();
  assertEnabled(settings);

  // Honeypot: real visitors never see or fill this field.
  if (String(body?.website || '').trim() !== '') {
    throw new HttpError(400, 'تعذّر إرسال الطلب — حاولي مرة أخرى', 'spam_detected');
  }
  verifyFormToken(body?.form_token);
  hit(req, 'create', 20, 10 * 60 * 1000);

  const fullName = String(body.full_name || '').trim().replace(/\s+/g, ' ');
  if (fullName.length < 2 || fullName.length > 100) throw new HttpError(400, 'اكتبي الاسم بالكامل (حرفان على الأقل)', 'invalid_name');
  const phone = normalizePhone(body.phone);
  if (!isValidEgyptPhone(phone)) throw new HttpError(400, 'رقم الهاتف غير صحيح — اكتبي رقم مصري مكوّنًا من 11 رقمًا يبدأ بـ 010 أو 011 أو 012 أو 015', 'invalid_phone');
  const email = String(body.email || '').trim().toLowerCase();
  if (email && (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))) throw new HttpError(400, 'البريد الإلكتروني غير صحيح', 'invalid_email');
  const note = String(body.notes || '').trim();
  if (note.length > 500) throw new HttpError(400, 'الملاحظات طويلة جدًا (500 حرف كحد أقصى)', 'notes_too_long');
  if (!(body.consent === true || body.consent === 1 || body.consent === '1' || body.consent === 'true')) {
    throw new HttpError(400, 'يرجى الموافقة على التواصل معك لتأكيد الموعد', 'consent_required');
  }

  const ids = sanitizeItemIds(body.items, settings);
  const prefEmp = assertPreferredEmployee(body.preferred_employee_id, ids[0]);
  const rawStart = String(body.start_at || '');
  if (!parseDT(rawStart) || rawStart.length < 16) throw new HttpError(400, 'اختاري موعدًا صحيحًا', 'invalid_start');
  const startAt = rawStart.slice(0, 16) + ':00';
  const date = startAt.slice(0, 10);
  const today = todayLocal();
  const maxAdvance = Number(settings.online_max_advance_days || 30);
  if (date < today) throw new HttpError(400, 'لا يمكن الحجز في تاريخ سابق', 'date_in_past');
  if (date > addDays(today, maxAdvance)) throw new HttpError(400, `يمكن الحجز حتى ${maxAdvance} يومًا مقدمًا فقط`, 'date_out_of_range');
  if (startAt < addMin(nowLocal(), Number(settings.online_min_notice_minutes || 0))) {
    throw new HttpError(409, 'هذا الموعد قريب جدًا — يرجى اختيار موعد أبعد', 'too_soon');
  }
  if (!settings.working_days.includes(weekdayIdx(date))) throw new HttpError(409, 'المركز مغلق في هذا اليوم — يرجى اختيار يوم آخر', 'closed_day');
  // Only properly formed submissions count toward the per-phone throttle.
  hitKey(`phone-create:${phone}`, 4, 60 * 60 * 1000);

  return tx(() => {
    expireOnlineHolds();
    const rawItems = ids.map((sid, i) => ({ service_id: sid, employee_id: i === 0 ? prefEmp : null }));
    const chain = A.computeChain(date, startAt, rawItems);
    if (!chain) throw new HttpError(409, 'الموعد المختار لم يعد متاحًا — يرجى اختيار موعد آخر', 'slot_conflict');
    const blockEnd = chain.block_end;
    const blockEndMin = minutesOf(blockEnd.slice(11, 16)) + (blockEnd.slice(0, 10) !== date ? 1441 : 0);
    if (blockEnd.slice(0, 10) !== date || blockEndMin > minutesOf(settings.close_time)) {
      throw new HttpError(409, 'الموعد يمتد بعد ساعات العمل — يرجى اختيار موعد أبكر', 'outside_hours');
    }

    const now = nowLocal();
    let customer = get('SELECT * FROM customers WHERE phone = ?', phone);
    if (customer && customer.is_archived) throw new HttpError(409, 'يرجى التواصل مع المركز لإتمام الحجز', 'contact_center');
    if (!customer) {
      const id = run(
        `INSERT INTO customers(code, full_name, phone, email, source, consent_whatsapp, consent_marketing, created_at, updated_at)
         VALUES(?,?,?,?,?,1,0,?,?)`, nextCustomerCode(), fullName, phone, email, 'online', now, now
      ).id;
      customer = get('SELECT * FROM customers WHERE id = ?', id);
    } else if (email && !customer.email) {
      run('UPDATE customers SET email = ?, updated_at = ? WHERE id = ?', email, now, customer.id);
    }

    const clash = get(
      `SELECT a.code FROM appointments a JOIN appointment_items ai ON ai.appointment_id = a.id
       WHERE a.customer_id = ? AND a.status IN ('pending','confirmed','arrived','in_progress')
         AND ai.block_end > ? AND ai.start_at < ? LIMIT 1`,
      customer.id, chain.start_at, blockEnd);
    if (clash) {
      throw new HttpError(409, `لديك حجز قائم في نفس الوقت (${clash.code}) — يمكنك إدارة حجزك أو اختيار موعد آخر`, 'duplicate_booking');
    }
    const pendingCount = get("SELECT COUNT(*) AS c FROM appointments WHERE customer_id = ? AND source = 'online' AND status = 'pending'", customer.id).c;
    if (pendingCount >= 2) {
      throw new HttpError(429, 'لديك طلبان إلكترونيان بانتظار التأكيد — انتظري تأكيد أحدهما أو تواصلي مع المركز', 'too_many_pending');
    }

    const code = genOnlineCode(date);
    const holdExpires = addMin(now, Number(settings.online_hold_minutes || 60));
    const apptId = run(
      `INSERT INTO appointments(code, customer_id, start_at, end_at, status, source, notes, created_by, created_at, updated_at, hold_expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      code, customer.id, chain.start_at, chain.end_at, 'pending', 'online', note, null, now, now, holdExpires
    ).id;
    for (const it of chain.items) {
      const itemRes = run(
        `INSERT INTO appointment_items(appointment_id, service_id, employee_id, start_at, end_at, block_end, duration_min, buffer_min, price)
         VALUES(?,?,?,?,?,?,?,?,?)`,
        apptId, it.service_id, it.employee_id, it.start_at, it.end_at, it.block_end, it.duration_min, it.buffer_min, it.price
      );
      for (const resourceId of it.resource_ids || []) {
        run('INSERT INTO appointment_resources(appointment_id, appointment_item_id, resource_id, start_at, block_end) VALUES(?,?,?,?,?)',
          apptId, itemRes.id, resourceId, it.start_at, it.block_end);
      }
    }
    run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
      apptId, 'created', 'طلب حجز إلكتروني من الصفحة العامة', null, now);
    audit(null, 'online.booking.created', 'appointment', apptId, {
      code, start_at: chain.start_at, total_price: chain.total_price,
      items: chain.items.map((i) => ({ s: i.service_id, e: i.employee_id }))
    });
    return { booking: publicBookingShape(loadOnlineAppointment(apptId)) };
  });
}

/* ----------------------------- Public manage (lookup / cancel / reschedule) ----------------------------- */
export function publicLookup(body, req) {
  hit(req, 'lookup', 30, 10 * 60 * 1000);
  expireOnlineHolds();
  const a = findByCodePhone(body.code, body.phone);
  return { booking: publicBookingShape(a) };
}

export function publicCancel(body, req) {
  hit(req, 'manage', 15, 10 * 60 * 1000);
  return tx(() => {
    expireOnlineHolds();
    const a = findByCodePhone(body.code, body.phone);
    const now = nowLocal();
    if (a.status === 'cancelled' && a.cancelled_reason === HOLD_EXPIRED_REASON) {
      throw new HttpError(409, 'انتهت مهلة تأكيد الطلب وأُلغي تلقائيًا — يمكنك الحجز من جديد', 'hold_expired');
    }
    if (!['pending', 'confirmed'].includes(a.status)) throw new HttpError(409, 'لا يمكن إلغاء هذا الحجز في حالته الحالية', 'invalid_status');
    const settings = getSettings();
    const cutoffHours = Number(settings.online_cancel_cutoff_hours || 0);
    const cutoffAt = addMin(now, cutoffHours * 60);
    if (a.start_at < cutoffAt) {
      throw new HttpError(409, `لا يمكن إلغاء الحجز قبل أقل من ${cutoffHours} ساعة من الموعد — يرجى التواصل مع المركز`, 'cancel_window_closed');
    }
    const dep = Number(get("SELECT COALESCE(SUM(amount), 0) AS v FROM payments WHERE appointment_id = ? AND type = 'deposit' AND invoice_id IS NULL", a.id).v || 0);
    if (dep > 0) throw new HttpError(409, 'لهذا الحجز عربون مسدد — يرجى التواصل مع المركز لإتمام الإلغاء', 'contact_center');
    const reason = String(body.reason || '').trim().slice(0, 200);
    const fullReason = `إلغاء من الصفحة العامة${reason ? ' — ' + reason : ''}`;
    run("UPDATE appointments SET status = 'cancelled', cancelled_reason = ?, cancelled_at = ?, updated_at = ?, hold_expires_at = NULL WHERE id = ?",
      fullReason, now, now, a.id);
    run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
      a.id, 'cancelled', `إلغاء الحجز من الصفحة العامة${reason ? ' — ' + reason : ''}`, null, now);
    audit(null, 'online.booking.cancelled', 'appointment', a.id, { code: a.code, reason });
    return { booking: publicBookingShape(loadOnlineAppointment(a.id)) };
  });
}

export function publicReschedule(body, req) {
  hit(req, 'manage', 15, 10 * 60 * 1000);
  return tx(() => {
    expireOnlineHolds();
    const a = findByCodePhone(body.code, body.phone);
    const now = nowLocal();
    if (a.status === 'cancelled' && a.cancelled_reason === HOLD_EXPIRED_REASON) {
      throw new HttpError(409, 'انتهت مهلة تأكيد الطلب وأُلغي تلقائيًا — يمكنك الحجز من جديد', 'hold_expired');
    }
    if (!['pending', 'confirmed'].includes(a.status)) throw new HttpError(409, 'لا يمكن تعديل هذا الحجز في حالته الحالية', 'invalid_status');
    const settings = getSettings();
    const cutoffHours = Number(settings.online_cancel_cutoff_hours || 0);
    const cutoffAt = addMin(now, cutoffHours * 60);
    if (a.start_at < cutoffAt) {
      throw new HttpError(409, `لا يمكن تعديل الحجز قبل أقل من ${cutoffHours} ساعة من الموعد — يرجى التواصل مع المركز`, 'cancel_window_closed');
    }
    const rawStart = String(body.start_at || '');
    if (!parseDT(rawStart) || rawStart.length < 16) throw new HttpError(400, 'اختاري موعدًا صحيحًا', 'invalid_start');
    const startAt = rawStart.slice(0, 16) + ':00';
    const date = startAt.slice(0, 10);
    const today = todayLocal();
    const maxAdvance = Number(settings.online_max_advance_days || 30);
    if (date < today) throw new HttpError(400, 'لا يمكن الحجز في تاريخ سابق', 'date_in_past');
    if (date > addDays(today, maxAdvance)) throw new HttpError(400, `يمكن الحجز حتى ${maxAdvance} يومًا مقدمًا فقط`, 'date_out_of_range');
    if (!settings.working_days.includes(weekdayIdx(date))) throw new HttpError(409, 'المركز مغلق في هذا اليوم — يرجى اختيار يوم آخر', 'closed_day');
    if (startAt < addMin(now, Number(settings.online_min_notice_minutes || 0))) {
      throw new HttpError(409, 'هذا الموعد قريب جدًا — يرجى اختيار موعد أبعد', 'too_soon');
    }
    const existing = all('SELECT * FROM appointment_items WHERE appointment_id = ? ORDER BY start_at, id', a.id);
    const rawItems = existing.map((it) => ({ service_id: it.service_id, employee_id: null }));
    const chain = A.computeChain(date, startAt, rawItems, { excludeAppointmentId: a.id });
    if (!chain) throw new HttpError(409, 'الموعد الجديد غير متاح — يرجى اختيار وقت آخر', 'slot_conflict');
    const blockEnd = chain.block_end;
    const blockEndMin = minutesOf(blockEnd.slice(11, 16)) + (blockEnd.slice(0, 10) !== date ? 1441 : 0);
    if (blockEnd.slice(0, 10) !== date || blockEndMin > minutesOf(settings.close_time)) {
      throw new HttpError(409, 'الموعد يمتد بعد ساعات العمل — يرجى اختيار موعد أبكر', 'outside_hours');
    }
    const clash = get(
      `SELECT a.code FROM appointments a JOIN appointment_items ai ON ai.appointment_id = a.id
       WHERE a.customer_id = ? AND a.id != ? AND a.status IN ('pending','confirmed','arrived','in_progress')
         AND ai.block_end > ? AND ai.start_at < ? LIMIT 1`,
      a.customer_id, a.id, chain.start_at, blockEnd);
    if (clash) {
      throw new HttpError(409, `لديك حجز قائم في نفس الوقت (${clash.code}) — يرجى اختيار موعد آخر`, 'duplicate_booking');
    }
    run('DELETE FROM appointment_resources WHERE appointment_id = ?', a.id);
    for (let i = 0; i < existing.length; i++) {
      const it = chain.items[i];
      run('UPDATE appointment_items SET employee_id = ?, start_at = ?, end_at = ?, block_end = ?, duration_min = ?, buffer_min = ?, price = ? WHERE id = ?',
        it.employee_id, it.start_at, it.end_at, it.block_end, it.duration_min, it.buffer_min, it.price, existing[i].id);
      for (const resourceId of it.resource_ids || []) {
        run('INSERT INTO appointment_resources(appointment_id, appointment_item_id, resource_id, start_at, block_end) VALUES(?,?,?,?,?)',
          a.id, existing[i].id, resourceId, it.start_at, it.block_end);
      }
    }
    const holdExpires = a.status === 'pending' ? addMin(now, Number(settings.online_hold_minutes || 60)) : a.hold_expires_at;
    run('UPDATE appointments SET start_at = ?, end_at = ?, updated_at = ?, hold_expires_at = ? WHERE id = ?',
      chain.start_at, chain.end_at, now, holdExpires, a.id);
    const fromTxt = `${a.start_at.slice(0, 16).replace('T', ' ')}`;
    const toTxt = `${chain.start_at.slice(0, 16).replace('T', ' ')}`;
    run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
      a.id, 'rescheduled', `إعادة جدولة من الصفحة العامة: من ${fromTxt} إلى ${toTxt}`, null, now);
    audit(null, 'online.booking.rescheduled', 'appointment', a.id, { code: a.code, from: a.start_at, to: chain.start_at });
    return { booking: publicBookingShape(loadOnlineAppointment(a.id)) };
  });
}

/* ----------------------------- Reception / admin ----------------------------- */
export function getOnlineSettings() {
  const s = getSettings();
  return {
    online_enabled: Number(s.online_enabled) ? 1 : 0,
    online_hold_minutes: s.online_hold_minutes,
    online_min_notice_minutes: s.online_min_notice_minutes,
    online_max_advance_days: s.online_max_advance_days,
    online_cancel_cutoff_hours: s.online_cancel_cutoff_hours,
    online_max_services: s.online_max_services,
    online_booking_policy: s.online_booking_policy,
    deposit_percent: s.deposit_percent,
    center_phone: s.center_phone,
    public_path: '/book'
  };
}

export function updateOnlineSettings(user, body = {}) {
  if (!hasPerm(user, 'online.settings')) throw new HttpError(403, 'ليس لديك صلاحية لتعديل إعدادات الحجز الإلكتروني', 'forbidden');
  const cur = getSettings();
  const next = { ...cur };
  const intRules = [
    ['online_hold_minutes', 15, 480, 'مهلة حجز الطلب يجب أن تكون بين 15 و480 دقيقة'],
    ['online_min_notice_minutes', 0, 2880, 'أقل مهلة قبل الموعد يجب أن تكون بين 0 و2880 دقيقة'],
    ['online_max_advance_days', 1, 90, 'أقصى أيام للحجز المسبق يجب أن تكون بين 1 و90 يومًا'],
    ['online_cancel_cutoff_hours', 0, 72, 'مهلة الإلغاء والتعديل يجب أن تكون بين 0 و72 ساعة'],
    ['online_max_services', 1, 5, 'أقصى عدد خدمات للطلب يجب أن يكون بين 1 و5']
  ];
  if (body.online_enabled !== undefined) {
    const v = body.online_enabled;
    if (!(v === true || v === false || v === 1 || v === 0 || v === '1' || v === '0')) throw new HttpError(400, 'قيمة تفعيل الحجز الإلكتروني غير صحيحة');
    next.online_enabled = (v === true || v === 1 || v === '1') ? 1 : 0;
  }
  for (const [key, min, max, msg] of intRules) {
    if (body[key] === undefined) continue;
    const n = Number(body[key]);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, msg);
    next[key] = n;
  }
  if (body.online_booking_policy !== undefined) {
    const text = String(body.online_booking_policy).trim();
    if (text.length > 2000) throw new HttpError(400, 'سياسة الحجز طويلة جدًا (2000 حرف كحد أقصى)');
    next.online_booking_policy = text;
  }
  tx(() => {
    for (const key of ['online_enabled', ...intRules.map((r) => r[0]), 'online_booking_policy']) {
      if (next[key] !== cur[key]) {
        writeSetting(key, next[key]);
        audit(user.id, 'online.settings.updated', 'settings', null, { key, from: cur[key], to: next[key] });
      }
    }
  });
  return getOnlineSettings();
}

export function onlineOverview() {
  expireOnlineHolds();
  const now = nowLocal();
  const today = now.slice(0, 10);
  const count = (sql, ...params) => Number(get(sql, ...params).c || 0);
  const pending = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status = 'pending'");
  const upcomingConfirmed = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status IN ('confirmed','arrived','in_progress') AND end_at >= ?", now);
  const completed = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status = 'completed'");
  const cancelled = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status = 'cancelled'");
  const expired = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status = 'cancelled' AND cancelled_reason = ?", HOLD_EXPIRED_REASON);
  const noShow = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status = 'no_show'");
  const newToday = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND substr(created_at, 1, 10) = ?", today);
  const confirmedTotal = count("SELECT COUNT(*) AS c FROM appointments WHERE source = 'online' AND status IN ('confirmed','arrived','in_progress','completed')");
  const handled = confirmedTotal + cancelled;
  const confirmationRate = handled > 0 ? Math.round((confirmedTotal / handled) * 1000) / 10 : null;
  return {
    pending, upcoming_confirmed: upcomingConfirmed, completed, cancelled, expired, no_show: noShow,
    new_today: newToday, confirmed_total: confirmedTotal, confirmation_rate: confirmationRate, server_now: now
  };
}

export function listOnlineBookings(query = {}) {
  expireOnlineHolds();
  const now = nowLocal();
  const params = [];
  let sql = `
    SELECT a.*, c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email, c.code AS customer_code,
      (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.appointment_id = a.id AND p.type = 'deposit' AND p.invoice_id IS NULL) AS deposit_total
    FROM appointments a JOIN customers c ON c.id = a.customer_id
    WHERE a.source = 'online'`;
  const status = String(query.status || 'pending');
  if (status === 'pending') sql += " AND a.status = 'pending'";
  else if (status === 'confirmed') sql += " AND a.status IN ('confirmed','arrived','in_progress')";
  else if (status === 'closed') sql += " AND a.status IN ('cancelled','no_show')";
  else if (status === 'all') { /* no filter */ }
  else {
    const sts = status.split(',').filter((s) => A.STATUS_LABELS[s]);
    if (sts.length) { sql += ` AND a.status IN (${sts.map(() => '?').join(',')})`; params.push(...sts); }
  }
  if (query.search) {
    const q = `%${String(query.search).trim()}%`;
    sql += ' AND (a.code LIKE ? OR c.full_name LIKE ? OR c.phone LIKE ?)';
    params.push(q, q, q);
  }
  if (query.from) { sql += ' AND a.start_at >= ?'; params.push(String(query.from) + 'T00:00:00'); }
  if (query.to) { sql += ' AND a.start_at <= ?'; params.push(String(query.to) + 'T23:59:59'); }
  sql += status === 'pending'
    ? ' ORDER BY a.hold_expires_at IS NULL, a.hold_expires_at ASC, a.start_at ASC'
    : ' ORDER BY a.start_at DESC, a.id DESC';
  sql += ' LIMIT 300';
  const rows = all(sql, ...params);
  if (!rows.length) return { bookings: [], server_now: now };
  const ids = rows.map((r) => r.id);
  const items = all(
    `SELECT ai.*, s.name AS service_name, e.full_name AS employee_name, e.color AS employee_color
     FROM appointment_items ai JOIN services s ON s.id = ai.service_id JOIN employees e ON e.id = ai.employee_id
     WHERE ai.appointment_id IN (${ids.map(() => '?').join(',')}) ORDER BY ai.start_at, ai.id`, ...ids);
  const byA = {};
  for (const it of items) (byA[it.appointment_id] ||= []).push(it);
  return {
    bookings: rows.map((r) => ({
      ...r,
      items: (byA[r.id] || []).map((it) => ({
        ...it,
        resources: all(`SELECT r.id, r.code, r.name, g.name AS group_name, g.kind FROM appointment_resources ar
          JOIN resources r ON r.id = ar.resource_id JOIN resource_groups g ON g.id = r.group_id
          WHERE ar.appointment_item_id = ? ORDER BY g.name, r.name`, it.id)
      }))
    })),
    server_now: now
  };
}

export function confirmOnlineBooking(user, id) {
  if (!hasPerm(user, 'online.manage') || !hasPerm(user, 'appointments.manage')) {
    throw new HttpError(403, 'ليس لديك صلاحية لتأكيد الحجوزات الإلكترونية', 'forbidden');
  }
  return tx(() => {
    expireOnlineHolds();
    const a = get('SELECT * FROM appointments WHERE id = ?', Number(id));
    if (!a || a.source !== 'online') throw new HttpError(404, 'طلب الحجز الإلكتروني غير موجود', 'not_found');
    if (a.status !== 'pending') throw new HttpError(409, 'تم التعامل مع هذا الطلب بالفعل أو انتهت مهلته', 'invalid_status');
    run('UPDATE appointments SET hold_expires_at = NULL WHERE id = ?', a.id);
    A.changeAppointmentStatus(user, a.id, 'confirmed');
    run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
      a.id, 'online_confirmed', 'تأكيد طلب الحجز الإلكتروني من الاستقبال', user.id, nowLocal());
    audit(user.id, 'online.booking.confirmed', 'appointment', a.id, { code: a.code });
    return A.getAppointmentDetail(user, a.id);
  });
}

export function rejectOnlineBooking(user, id, body = {}) {
  if (!hasPerm(user, 'online.manage') || !hasPerm(user, 'appointments.manage')) {
    throw new HttpError(403, 'ليس لديك صلاحية لرفض الحجوزات الإلكترونية', 'forbidden');
  }
  const reason = String(body.reason || '').trim();
  return tx(() => {
    expireOnlineHolds();
    const a = get('SELECT * FROM appointments WHERE id = ?', Number(id));
    if (!a || a.source !== 'online') throw new HttpError(404, 'طلب الحجز الإلكتروني غير موجود', 'not_found');
    if (a.status !== 'pending') throw new HttpError(409, 'تم التعامل مع هذا الطلب بالفعل أو انتهت مهلته', 'invalid_status');
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب رفض الطلب', 'reason_required');
    if (reason.length > 300) throw new HttpError(400, 'سبب الرفض طويل جدًا', 'reason_too_long');
    A.cancelAppointment(user, a.id, { reason: `رفض طلب الحجز الإلكتروني — ${reason}` });
    run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)',
      a.id, 'online_rejected', `رفض الطلب الإلكتروني: ${reason}`, user.id, nowLocal());
    run('UPDATE appointments SET hold_expires_at = NULL WHERE id = ?', a.id);
    audit(user.id, 'online.booking.rejected', 'appointment', a.id, { code: a.code, reason });
    return A.getAppointmentDetail(user, a.id);
  });
}
