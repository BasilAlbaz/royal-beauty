import { all, get, run, tx, audit, getSettings } from '../db-core.js';
import { HttpError, nowLocal, parseDT, isValidDateStr, addDays, diffDays, weekdayIdx, minutesOf } from '../util.js';
import { allocateServiceResources } from '../logic/resources.js';

const KINDS = new Set(['room', 'device', 'chair', 'station', 'other']);
const BUSY_STATUSES = "('pending','confirmed','arrived','in_progress')";

function parseWindow(startRaw, endRaw) {
  const start = String(startRaw || '').trim(), end = String(endRaw || '').trim();
  if (!parseDT(start) || !parseDT(end) || start.length < 16 || end.length < 16 || start >= end) {
    throw new HttpError(400, 'حددي تاريخ ووقت بداية ونهاية صحيحين لنافذة التوقف');
  }
  return { start: start.length === 16 ? start + ':00' : start.slice(0, 19), end: end.length === 16 ? end + ':00' : end.slice(0, 19) };
}
function id(ctx, name = 'id') { const n = Number(ctx.params[name]); if (!Number.isInteger(n) || n <= 0) throw new HttpError(404, 'العنصر غير موجود'); return n; }

function parseRange(query, defaults = {}, maxDays = 366) {
  const today = nowLocal().slice(0, 10);
  const from = query.from || defaults.from || today;
  const to = query.to || defaults.to || from;
  if (!isValidDateStr(from) || !isValidDateStr(to)) throw new HttpError(400, 'حددي فترة صحيحة (من – إلى)');
  if (from > to) throw new HttpError(400, 'تاريخ البداية يجب أن يكون قبل تاريخ النهاية');
  if (diffDays(from, to) > maxDays) throw new HttpError(400, `الفترة طويلة جدًا — الحد الأقصى ${maxDays} يوم`);
  return { from, to };
}

function overlapMs(aStart, aEnd, bStart, bEnd) {
  const s = Math.max(parseDT(aStart).getTime(), parseDT(bStart).getTime());
  const e = Math.min(parseDT(aEnd).getTime(), parseDT(bEnd).getTime());
  return Math.max(0, e - s);
}

export default function register(r) {
  r.get('/api/resources', 'resources.view', () => all(
    `SELECT r.*, g.name AS group_name, g.kind AS group_kind,
       (SELECT COUNT(*) FROM service_resource_requirements sr WHERE sr.group_id=g.id) AS service_count,
       (SELECT COUNT(*) FROM resource_downtime d WHERE d.resource_id=r.id AND d.status='active' AND d.end_at>=?) AS upcoming_downtime
     FROM resources r JOIN resource_groups g ON g.id=r.group_id ORDER BY g.is_active DESC,g.name,r.name`, nowLocal()));

  r.get('/api/resources/groups', 'resources.view', () => all(
    `SELECT g.*,(SELECT COUNT(*) FROM resources r WHERE r.group_id=g.id) AS resource_count,
       (SELECT COUNT(*) FROM resources r WHERE r.group_id=g.id AND r.is_active=1) AS active_resource_count,
       (SELECT COUNT(*) FROM service_resource_requirements sr WHERE sr.group_id=g.id) AS service_count
     FROM resource_groups g ORDER BY g.is_active DESC,g.name`));

  r.post('/api/resources/groups', 'resources.manage', (ctx) => {
    const b = ctx.body || {}, name = String(b.name || '').trim().slice(0, 80), kind = String(b.kind || 'room');
    if (name.length < 2) throw new HttpError(400, 'اكتبي اسم مجموعة الموارد');
    if (!KINDS.has(kind)) throw new HttpError(400, 'نوع مورد غير صحيح');
    if (get('SELECT id FROM resource_groups WHERE name=?', name)) throw new HttpError(409, 'يوجد مجموعة موارد بنفس الاسم', 'resource_group_duplicate');
    return tx(() => {
      const res = run('INSERT INTO resource_groups(name,kind,branch_id,is_active,notes,created_at) VALUES(?,?,NULL,?,?,?)',
        name, kind, b.is_active === false ? 0 : 1, String(b.notes || '').trim().slice(0, 500), nowLocal());
      audit(ctx.user.id, 'resource_group.created', 'resource_group', res.id, { name, kind });
      return { id: res.id };
    });
  });

  r.patch('/api/resources/groups/:id', 'resources.manage', (ctx) => {
    const gid = id(ctx), g = get('SELECT * FROM resource_groups WHERE id=?', gid);
    if (!g) throw new HttpError(404, 'مجموعة الموارد غير موجودة');
    const b = ctx.body || {}, name = String(b.name ?? g.name).trim().slice(0, 80), kind = String(b.kind ?? g.kind);
    if (name.length < 2 || !KINDS.has(kind)) throw new HttpError(400, 'بيانات المجموعة غير صحيحة');
    const nextActive = b.is_active === undefined ? g.is_active : (b.is_active ? 1 : 0);
    if (get('SELECT id FROM resource_groups WHERE name=? AND id<>?', name, gid)) throw new HttpError(409, 'يوجد مجموعة موارد بنفس الاسم', 'resource_group_duplicate');
    if (!nextActive && g.is_active) {
      const activeResources = Number(get('SELECT COUNT(*) AS c FROM resources WHERE group_id=? AND is_active=1', gid).c);
      if (activeResources > 0) throw new HttpError(409, 'لا يمكن إيقاف مجموعة بها موارد نشطة — أوقفي الموارد أولًا', 'resource_group_has_resources');
      const activeServices = Number(get(`SELECT COUNT(*) AS c FROM service_resource_requirements sr JOIN services s ON s.id=sr.service_id WHERE sr.group_id=? AND s.is_active=1`, gid).c);
      if (activeServices > 0) throw new HttpError(409, 'المجموعة مرتبطة بخدمات نشطة — افصلي الخدمات عنها أولًا', 'resource_group_in_use');
    }
    run('UPDATE resource_groups SET name=?,kind=?,is_active=?,notes=? WHERE id=?',
      name, kind, nextActive, String(b.notes ?? g.notes).trim().slice(0, 500), gid);
    audit(ctx.user.id, 'resource_group.updated', 'resource_group', gid, { name, kind, is_active: nextActive });
    return { id: gid };
  });

  r.post('/api/resources', 'resources.manage', (ctx) => {
    const b = ctx.body || {}, groupId = Number(b.group_id), group = get('SELECT * FROM resource_groups WHERE id=? AND is_active=1', groupId);
    const name = String(b.name || '').trim().slice(0, 100);
    if (!group) throw new HttpError(400, 'اختاري مجموعة موارد نشطة');
    if (name.length < 2) throw new HttpError(400, 'اكتبي اسم المورد/الغرفة');
    return tx(() => {
      const code = String(b.code || '').trim().toUpperCase().slice(0, 30) || `RES-${String(Number(get('SELECT COALESCE(MAX(id),0)+1 AS n FROM resources').n)).padStart(3, '0')}`;
      if (get('SELECT id FROM resources WHERE code=?', code)) throw new HttpError(409, 'كود المورد مستخدم بالفعل', 'resource_code_duplicate');
      const res = run('INSERT INTO resources(group_id,code,name,branch_id,is_active,notes,created_at) VALUES(?,?,?,NULL,?,?,?)',
        groupId, code, name, b.is_active === false ? 0 : 1, String(b.notes || '').trim().slice(0, 500), nowLocal());
      audit(ctx.user.id, 'resource.created', 'resource', res.id, { code, name, group_id: groupId });
      return { id: res.id, code };
    });
  });

  r.patch('/api/resources/:id', 'resources.manage', (ctx) => {
    const rid = id(ctx), r0 = get('SELECT * FROM resources WHERE id=?', rid);
    if (!r0) throw new HttpError(404, 'المورد غير موجود');
    const b = ctx.body || {};
    const groupId = Number(b.group_id ?? r0.group_id);
    if (!get('SELECT id FROM resource_groups WHERE id=?', groupId)) throw new HttpError(400, 'مجموعة الموارد غير موجودة');
    const name = String(b.name ?? r0.name).trim().slice(0, 100);
    if (name.length < 2) throw new HttpError(400, 'اسم المورد غير صحيح');
    const nextActive = b.is_active === undefined ? r0.is_active : (b.is_active ? 1 : 0);
    const now = nowLocal();
    const upcoming = get(`SELECT a.code FROM appointment_resources ar JOIN appointments a ON a.id=ar.appointment_id
      WHERE ar.resource_id=? AND a.status IN ${BUSY_STATUSES} AND ar.block_end>? ORDER BY ar.start_at LIMIT 1`, rid, now);
    if (upcoming && (!nextActive || groupId !== r0.group_id)) {
      throw new HttpError(409, `المورد مرتبط بحجز نشط ${upcoming.code} — أعيدي جدولة الحجز قبل إيقافه أو نقله لمجموعة أخرى`, 'resource_in_use');
    }
    if (groupId !== r0.group_id && !Number(get('SELECT is_active FROM resource_groups WHERE id=?', groupId).is_active)) {
      throw new HttpError(400, 'المجموعة الجديدة غير نشطة');
    }
    run('UPDATE resources SET group_id=?,name=?,is_active=?,notes=? WHERE id=?',
      groupId, name, nextActive, String(b.notes ?? r0.notes).trim().slice(0, 500), rid);
    audit(ctx.user.id, 'resource.updated', 'resource', rid, { name, group_id: groupId, is_active: nextActive });
    return { id: rid };
  });

  r.get('/api/resources/maintenance', 'resources.view', (ctx) => {
    const { from, to } = parseRange(ctx.query, {}, 366);
    return all(`SELECT d.*,r.code AS resource_code,r.name AS resource_name,r.is_active AS resource_active,g.name AS group_name,u.full_name AS created_by_name
      FROM resource_downtime d JOIN resources r ON r.id=d.resource_id JOIN resource_groups g ON g.id=r.group_id LEFT JOIN users u ON u.id=d.created_by
      WHERE d.start_at<=? AND d.end_at>=? ORDER BY d.status='active' DESC,d.start_at,d.id`, to + 'T23:59:59', from + 'T00:00:00');
  });

  r.post('/api/resources/maintenance', 'resources.manage', (ctx) => {
    const b = ctx.body || {}, rid = Number(b.resource_id), resource = get('SELECT * FROM resources WHERE id=? AND is_active=1', rid);
    if (!resource) throw new HttpError(400, 'اختاري موردًا نشطًا');
    const { start, end } = parseWindow(b.start_at, b.end_at), reason = String(b.reason || '').trim();
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب الصيانة أو التوقف');
    return tx(() => {
      const existingDowntime = get("SELECT id FROM resource_downtime WHERE resource_id=? AND status='active' AND start_at<? AND end_at>? LIMIT 1", rid, end, start);
      if (existingDowntime) throw new HttpError(409, 'يوجد توقف مسجل بالفعل على هذا المورد خلال نفس الفترة', 'resource_downtime_overlap');
      const overlap = get(`SELECT ar.id,a.code FROM appointment_resources ar JOIN appointments a ON a.id=ar.appointment_id
        WHERE ar.resource_id=? AND a.status IN ${BUSY_STATUSES} AND ar.start_at<? AND ar.block_end>? LIMIT 1`, rid, end, start);
      if (overlap) throw new HttpError(409, `يوجد حجز ${overlap.code} يستخدم المورد خلال هذه الفترة — أعيدي جدولة الحجز أولًا`, 'resource_booked');
      const res = run("INSERT INTO resource_downtime(resource_id,start_at,end_at,reason,status,created_by,created_at) VALUES(?,?,?,?,'active',?,?)",
        rid, start, end, reason, ctx.user.id, nowLocal());
      audit(ctx.user.id, 'resource.maintenance_created', 'resource_downtime', res.id, { resource_id: rid, start_at: start, end_at: end, reason });
      return { id: res.id };
    });
  });

  r.post('/api/resources/maintenance/:id/cancel', 'resources.manage', (ctx) => {
    const mid = id(ctx), d = get('SELECT * FROM resource_downtime WHERE id=?', mid);
    if (!d) throw new HttpError(404, 'فترة التوقف غير موجودة');
    if (d.status !== 'active') throw new HttpError(409, 'فترة التوقف ملغاة بالفعل');
    const reason = String(ctx.body?.reason || '').trim();
    if (reason.length < 2) throw new HttpError(400, 'اكتبي سبب إلغاء التوقف');
    return tx(() => {
      run("UPDATE resource_downtime SET status='cancelled' WHERE id=?", mid);
      audit(ctx.user.id, 'resource.maintenance_cancelled', 'resource_downtime', mid, { resource_id: d.resource_id, reason });
      return { id: mid, status: 'cancelled' };
    });
  });

  r.get('/api/resources/requirements', 'resources.view', () => all(
    `SELECT sr.service_id,sr.group_id,sr.quantity,g.name AS group_name,g.kind,g.is_active
     FROM service_resource_requirements sr JOIN resource_groups g ON g.id=sr.group_id ORDER BY sr.service_id,g.name`));

  r.get('/api/resources/schedule', 'resources.view', (ctx) => {
    const { from, to } = parseRange(ctx.query, {}, 62);
    const rid = ctx.query.resource_id ? Number(ctx.query.resource_id) : null;
    if (rid !== null && (!Number.isInteger(rid) || rid <= 0)) throw new HttpError(400, 'المورد غير صحيح');
    const params = [to + 'T23:59:59', from + 'T00:00:00'];
    let resFilter = '';
    if (rid) { resFilter = ' AND ar.resource_id=?'; params.push(rid); }
    const bookings = all(`SELECT ar.id,ar.resource_id,ar.appointment_id,ar.appointment_item_id,ar.start_at,ar.block_end,
        a.code AS appointment_code,a.status,a.customer_id,cu.full_name AS customer_name,cu.phone AS customer_phone,
        ai.service_id,s.name AS service_name,e.full_name AS employee_name,
        r.code AS resource_code,r.name AS resource_name,g.name AS group_name,g.kind AS group_kind
      FROM appointment_resources ar
      JOIN appointments a ON a.id=ar.appointment_id
      JOIN appointment_items ai ON ai.id=ar.appointment_item_id
      JOIN customers cu ON cu.id=a.customer_id
      JOIN services s ON s.id=ai.service_id
      JOIN employees e ON e.id=ai.employee_id
      JOIN resources r ON r.id=ar.resource_id JOIN resource_groups g ON g.id=r.group_id
      WHERE a.status IN ('pending','confirmed','arrived','in_progress','completed') AND ar.start_at<=? AND ar.block_end>=?${resFilter}
      ORDER BY ar.start_at,ar.id`, ...params);
    const dParams = [to + 'T23:59:59', from + 'T00:00:00'];
    let dFilter = '';
    if (rid) { dFilter = ' AND d.resource_id=?'; dParams.push(rid); }
    const downtime = all(`SELECT d.*,r.code AS resource_code,r.name AS resource_name,g.name AS group_name,g.kind AS group_kind,u.full_name AS created_by_name
      FROM resource_downtime d JOIN resources r ON r.id=d.resource_id JOIN resource_groups g ON g.id=r.group_id LEFT JOIN users u ON u.id=d.created_by
      WHERE d.status='active' AND d.start_at<=? AND d.end_at>=?${dFilter} ORDER BY d.start_at,d.id`, ...dParams);
    return { from, to, bookings, downtime };
  });

  r.get('/api/resources/utilization', 'resources.view', ({ query }) => {
    const { from, to } = parseRange(query, {}, 366);
    const settings = getSettings();
    const workingDays = new Set((settings.working_days || []).map(Number));
    const resources = all(`SELECT r.id,r.code,r.name,r.is_active,g.id AS group_id,g.name AS group_name,g.kind AS group_kind
      FROM resources r JOIN resource_groups g ON g.id=r.group_id WHERE r.is_active=1 ORDER BY g.name,r.name`);
    const byResource = new Map(resources.map((row) => [row.id, {
      resource_id: row.id, code: row.code, name: row.name, group_name: row.group_name, group_kind: row.group_kind,
      open_minutes: 0, downtime_minutes: 0, available_minutes: 0, booked_minutes: 0, appointments: 0, utilization_pct: 0
    }]));
    // Opening windows across the range, excluding non-working days.
    const openWindows = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (!workingDays.has(weekdayIdx(d))) continue;
      const start = `${d}T${settings.open_time}:00`, end = `${d}T${settings.close_time}:00`;
      if (end <= start) continue;
      openWindows.push({ start, end });
      const openMin = (parseDT(end).getTime() - parseDT(start).getTime()) / 60000;
      for (const s of byResource.values()) s.open_minutes += openMin;
    }
    const round1 = (n) => Math.round(n * 10) / 10;
    const toMin = (ms) => ms / 60000;
    const timeParams = [to + 'T23:59:59', from + 'T00:00:00'];
    for (const row of byResource.values()) {
      const downtimeRows = all("SELECT start_at,end_at FROM resource_downtime WHERE resource_id=? AND status='active' AND start_at<=? AND end_at>=?", row.resource_id, ...timeParams);
      let downMin = 0;
      for (const w of openWindows) for (const dt of downtimeRows) downMin += toMin(overlapMs(dt.start_at, dt.end_at, w.start, w.end));
      row.downtime_minutes = round1(downMin);
      row.available_minutes = round1(Math.max(0, row.open_minutes - downMin));
    }
    const bookingRows = all(`SELECT ar.resource_id,ar.appointment_id,ar.start_at,ar.block_end
      FROM appointment_resources ar JOIN appointments a ON a.id=ar.appointment_id
      WHERE a.status IN ('pending','confirmed','arrived','in_progress','completed') AND ar.start_at<=? AND ar.block_end>=?
      ORDER BY ar.start_at,ar.id`, ...timeParams);
    const seenAppt = new Set();
    for (const b of bookingRows) {
      const row = byResource.get(b.resource_id);
      if (!row) continue;
      let bookedMin = 0;
      for (const w of openWindows) bookedMin += toMin(overlapMs(b.start_at, b.block_end, w.start, w.end));
      row.booked_minutes = round1(row.booked_minutes + bookedMin);
      const key = `${b.resource_id}:${b.appointment_id}`;
      if (!seenAppt.has(key)) { seenAppt.add(key); row.appointments += 1; }
    }
    const rows = [...byResource.values()].map((row) => ({
      ...row,
      utilization_pct: row.available_minutes > 0 ? Math.round((row.booked_minutes / row.available_minutes) * 1000) / 10 : 0
    }));
    const total = rows.reduce((acc, row) => ({
      open_minutes: acc.open_minutes + row.open_minutes, downtime_minutes: acc.downtime_minutes + row.downtime_minutes,
      available_minutes: acc.available_minutes + row.available_minutes, booked_minutes: acc.booked_minutes + row.booked_minutes,
      appointments: acc.appointments + row.appointments
    }), { open_minutes: 0, downtime_minutes: 0, available_minutes: 0, booked_minutes: 0, appointments: 0 });
    total.utilization_pct = total.available_minutes > 0 ? Math.round((total.booked_minutes / total.available_minutes) * 1000) / 10 : 0;
    return { from, to, rows, total };
  });

  r.get('/api/services/:id/resources', 'resources.view', (ctx) => {
    const sid = id(ctx, 'id');
    if (!get('SELECT id FROM services WHERE id=?', sid)) throw new HttpError(404, 'الخدمة غير موجودة');
    return all(`SELECT sr.service_id,sr.group_id,sr.quantity,g.name AS group_name,g.kind,g.is_active
      FROM service_resource_requirements sr JOIN resource_groups g ON g.id=sr.group_id WHERE sr.service_id=? ORDER BY g.name`, sid);
  });

  r.put('/api/services/:id/resources', 'resources.manage', (ctx) => {
    const sid = id(ctx, 'id');
    if (!get('SELECT id FROM services WHERE id=?', sid)) throw new HttpError(404, 'الخدمة غير موجودة');
    const raw = Array.isArray(ctx.body?.requirements) ? ctx.body.requirements : [];
    if (raw.length > 10) throw new HttpError(400, 'عدد متطلبات الموارد كبير جدًا');
    const reqs = [], seen = new Set();
    for (const x of raw) {
      const groupId = Number(x.group_id), quantity = Number(x.quantity);
      const g = get('SELECT * FROM resource_groups WHERE id=? AND is_active=1', groupId);
      if (!g) throw new HttpError(400, 'اختاري مجموعة موارد نشطة');
      if (seen.has(groupId)) throw new HttpError(400, 'مجموعة الموارد مكررة');
      seen.add(groupId);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new HttpError(400, 'الكمية المطلوبة من المجموعة لازم تكون عددًا صحيحًا من 1 إلى 10');
      const c = Number(get('SELECT COUNT(*) AS c FROM resources WHERE group_id=? AND is_active=1', groupId).c);
      if (c < quantity) throw new HttpError(409, `مجموعة «${g.name}» لا تحتوي موارد نشطة كافية`, 'resource_group_insufficient');
      reqs.push({ group_id: groupId, quantity });
    }
    return tx(() => {
      const items = all(`SELECT ai.id,ai.appointment_id,ai.start_at,ai.block_end,a.code FROM appointment_items ai JOIN appointments a ON a.id=ai.appointment_id
        WHERE ai.service_id=? AND a.status IN ${BUSY_STATUSES} AND ai.end_at>=? ORDER BY ai.start_at,ai.id`, sid, nowLocal());
      for (const it of items) run('DELETE FROM appointment_resources WHERE appointment_item_id=?', it.id);
      run('DELETE FROM service_resource_requirements WHERE service_id=?', sid);
      for (const r of reqs) run('INSERT INTO service_resource_requirements(service_id,group_id,quantity) VALUES(?,?,?)', sid, r.group_id, r.quantity);
      for (const it of items) {
        const assigned = allocateServiceResources(sid, it.start_at, it.block_end, it.appointment_id);
        if (!assigned) throw new HttpError(409, `لا توجد موارد كافية لتغطية الحجز ${it.code} — لا يمكن حفظ المتطلبات`, 'resource_conflict');
        for (const rid of assigned) run('INSERT INTO appointment_resources(appointment_id,appointment_item_id,resource_id,start_at,block_end) VALUES(?,?,?,?,?)', it.appointment_id, it.id, rid, it.start_at, it.block_end);
      }
      audit(ctx.user.id, 'service.resources_updated', 'service', sid, { requirements: reqs, rebooked_items: items.length });
      return { service_id: sid, requirements: reqs, updated_bookings: items.length };
    });
  });
}
