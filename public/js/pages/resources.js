// Royal Resources — rooms, devices, stations, maintenance windows, utilization & service requirements
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, toastError, setLoading } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, fmtNum, fmtDate, fmtDateTime, timeRange, todayStr, nowStr, addDaysStr, downloadCSV, APP_STATUS, pad2, money
} from '../format.js';

const KIND_LABELS = { room: 'غرفة', device: 'جهاز', chair: 'كرسي', station: 'محطة', other: 'أخرى' };
const KIND_ICONS = { room: 'grid', device: 'activity', chair: 'user', station: 'scissors', other: 'box' };
const kindLabel = (k) => KIND_LABELS[k] || k || '';
const kindIcon = (k) => KIND_ICONS[k] || 'box';
const hoursLabel = (min) => `${fmtNum(Number(min || 0) / 60, 1)} س`;
const monthStart = () => todayStr().slice(0, 8) + '01';

function dtLocalValue(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}
function formErr(el, msg) { if (!el) return; el.textContent = msg; el.classList.remove('hidden'); }
function appStatusPill(status) {
  const m = APP_STATUS[status] || { label: status || '—', pill: 'neutral' };
  return `<span class="pill pill-${m.pill}">${esc(m.label)}</span>`;
}
function durLabel(min) {
  const m = Number(min || 0);
  const h = Math.floor(m / 60), rest = m % 60;
  return [h ? `${h} س` : '', rest ? `${rest} د` : ''].filter(Boolean).join(' ') || '—';
}

/* ======================= Modals ======================= */
async function openGroupModal(group, onDone) {
  const isEdit = !!group;
  const m = openModal({
    title: isEdit ? 'تعديل مجموعة الموارد' : 'مجموعة موارد جديدة', en: 'Resource Group', size: 'md',
    body: `<div class="form-grid">
      <div class="field span-2"><label>اسم المجموعة <span class="req">*</span></label><input class="input" id="rg-name" maxlength="80" value="${esc(group?.name || '')}" placeholder="مثال: غرف التجميل / أجهزة الليزر"></div>
      <div class="field"><label>النوع <span class="req">*</span></label><select class="select" id="rg-kind">${Object.entries(KIND_LABELS).map(([k, l]) => `<option value="${k}" ${((group?.kind || 'room') === k) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div class="field"><label>&nbsp;</label><label class="check" style="margin-top:8px"><input type="checkbox" id="rg-active" ${!group || group.is_active ? 'checked' : ''}><span>المجموعة نشطة ومتاحة للحجز</span></label></div>
      <div class="field span-2"><label>ملاحظات</label><textarea class="textarea" id="rg-notes" rows="2" maxlength="500">${esc(group?.notes || '')}</textarea></div>
      <div class="form-error span-2 hidden" id="rg-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="rg-save" type="button">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إنشاء المجموعة'}</button>`
  });
  const root = m.el;
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#rg-save', root).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const err = qs('#rg-err', root); err.classList.add('hidden');
    const body = {
      name: qs('#rg-name', root).value.trim(), kind: qs('#rg-kind', root).value,
      is_active: qs('#rg-active', root).checked, notes: qs('#rg-notes', root).value.trim()
    };
    if (body.name.length < 2) { formErr(err, 'اكتبي اسم مجموعة الموارد.'); return; }
    setLoading(btn, true);
    try {
      if (isEdit) await api.patch(`/api/resources/groups/${group.id}`, body);
      else await api.post('/api/resources/groups', body);
      toast(isEdit ? 'تم حفظ تعديلات المجموعة' : 'تم إنشاء مجموعة الموارد', 'success');
      m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(btn, false); }
  });
}

function openResourceModal(resource, groups, presetGroupId, onDone) {
  const isEdit = !!resource;
  if (!groups.length) { toast('أضيفي مجموعة موارد أولًا ثم أضيفي الموردين.', 'error'); return; }
  const preferredGroup = resource?.group_id || presetGroupId || groups.find((g) => g.is_active)?.id || groups[0].id;
  const m = openModal({
    title: isEdit ? 'تعديل المورد' : 'مورد / غرفة جديدة', en: 'Resource', size: 'md',
    body: `<div class="form-grid">
      <div class="field span-2"><label>المجموعة <span class="req">*</span></label><select class="select" id="rs-group">${groups.map((g) => `<option value="${g.id}" ${g.id === preferredGroup ? 'selected' : ''}>${esc(g.name)}${g.is_active ? '' : ' (موقوفة)'} — ${esc(kindLabel(g.kind))}</option>`).join('')}</select></div>
      <div class="field"><label>اسم المورد <span class="req">*</span></label><input class="input" id="rs-name" maxlength="100" value="${esc(resource?.name || '')}" placeholder="مثال: غرفة تجميل 9"></div>
      <div class="field"><label>الكود</label><input class="input ltr num" id="rs-code" maxlength="30" value="${esc(resource?.code || '')}" placeholder="تلقائي إن تُرك فارغًا" ${isEdit ? 'disabled' : ''}>${isEdit ? '<div class="hint">الكود ثابت ولا يمكن تغييره.</div>' : '<div class="hint">كود فريد للتعرف على المورد (مثل RM-09).</div>'}</div>
      <div class="field"><label>&nbsp;</label><label class="check" style="margin-top:8px"><input type="checkbox" id="rs-active" ${!resource || resource.is_active ? 'checked' : ''}><span>المورد نشط ومتاح للحجز</span></label></div>
      <div class="field span-2"><label>ملاحظات</label><textarea class="textarea" id="rs-notes" rows="2" maxlength="500">${esc(resource?.notes || '')}</textarea></div>
      <div class="notice info span-2">${icon('info', 16)}<div>إيقاف مورد مرتبط بحجز قائم غير مسموح — أعيدي جدولة الحجوزات أولًا.</div></div>
      <div class="form-error span-2 hidden" id="rs-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="rs-save" type="button">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إضافة المورد'}</button>`
  });
  const root = m.el;
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#rs-save', root).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const err = qs('#rs-err', root); err.classList.add('hidden');
    const body = {
      group_id: Number(qs('#rs-group', root).value), name: qs('#rs-name', root).value.trim(),
      is_active: qs('#rs-active', root).checked, notes: qs('#rs-notes', root).value.trim()
    };
    if (!isEdit) body.code = qs('#rs-code', root).value.trim();
    if (body.name.length < 2) { formErr(err, 'اكتبي اسم المورد أو الغرفة.'); return; }
    setLoading(btn, true);
    try {
      if (isEdit) await api.patch(`/api/resources/${resource.id}`, body);
      else await api.post('/api/resources', body);
      toast(isEdit ? 'تم حفظ تعديلات المورد' : 'تمت إضافة المورد', 'success');
      m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(btn, false); }
  });
}

function openMaintenanceModal(resources, onDone) {
  const active = resources.filter((r) => r.is_active);
  if (!active.length) { toast('لا توجد موارد نشطة لتسجيل توقف عليها.', 'error'); return; }
  const start = new Date(); start.setSeconds(0, 0); start.setMinutes(0); start.setHours(start.getHours() + 1);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const m = openModal({
    title: 'تسجيل صيانة أو توقف مورد', en: 'Maintenance Window', size: 'lg',
    body: `<div class="notice info mb-16">${icon('info', 16)}<div>خلال فترة التوقف لا يمكن حجز المورد، وأي حجز قائم يتعارض معها يجب إعادة جدولته أولًا.</div></div>
    <div class="form-grid">
      <div class="field span-2"><label>المورد <span class="req">*</span></label><select class="select" id="rm-resource">${active.map((r) => `<option value="${r.id}">${esc(r.name)} (${esc(r.code)}) — ${esc(r.group_name)}</option>`).join('')}</select></div>
      <div class="field"><label>من <span class="req">*</span></label><input class="input" id="rm-start" type="datetime-local" value="${dtLocalValue(start)}"></div>
      <div class="field"><label>إلى <span class="req">*</span></label><input class="input" id="rm-end" type="datetime-local" value="${dtLocalValue(end)}"></div>
      <div class="field span-2"><label>السبب <span class="req">*</span></label><textarea class="textarea" id="rm-reason" rows="2" maxlength="300" placeholder="مثال: صيانة دورية / عطل / تنظيف عميق"></textarea></div>
      <div class="form-error span-2 hidden" id="rm-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="rm-save" type="button">${icon('check', 16)} تسجيل التوقف</button>`
  });
  const root = m.el;
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#rm-save', root).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const err = qs('#rm-err', root); err.classList.add('hidden');
    const body = {
      resource_id: Number(qs('#rm-resource', root).value),
      start_at: qs('#rm-start', root).value, end_at: qs('#rm-end', root).value,
      reason: qs('#rm-reason', root).value.trim()
    };
    if (!body.start_at || !body.end_at) { formErr(err, 'حددي وقت البداية والنهاية.'); return; }
    if (body.end_at <= body.start_at) { formErr(err, 'وقت النهاية يجب أن يكون بعد وقت البداية.'); return; }
    if (body.reason.length < 2) { formErr(err, 'اكتبي سبب الصيانة أو التوقف.'); return; }
    setLoading(btn, true);
    try {
      await api.post('/api/resources/maintenance', body);
      toast('تم تسجيل فترة التوقف', 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(btn, false); }
  });
}

function openCancelMaintModal(item, onDone) {
  const m = openModal({
    title: 'إلغاء فترة التوقف', subtitle: `${item.resource_name} · ${fmtDateTime(item.start_at)} – ${fmtDateTime(item.end_at)}`, en: 'Cancel Downtime', size: 'sm',
    body: `<div class="field"><label>سبب الإلغاء <span class="req">*</span></label><textarea class="textarea" id="rc-reason" rows="3" maxlength="300" placeholder="مثال: تمت الصيانة مبكرًا"></textarea><div class="form-error hidden mt-12" id="rc-err"></div></div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">رجوع</button><button class="btn btn-danger" id="rc-save" type="button">${icon('x', 15)} إلغاء التوقف</button>`
  });
  const root = m.el;
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#rc-save', root).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const err = qs('#rc-err', root); err.classList.add('hidden');
    const reason = qs('#rc-reason', root).value.trim();
    if (reason.length < 2) { formErr(err, 'اكتبي سبب إلغاء التوقف.'); return; }
    setLoading(btn, true);
    try {
      await api.post(`/api/resources/maintenance/${item.id}/cancel`, { reason });
      toast('تم إلغاء فترة التوقف', 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(btn, false); }
  });
}

async function openRequirementsModal(service, groups, onDone) {
  let reqs = [];
  try { reqs = await api.get(`/api/services/${service.id}/resources`); } catch (e) { toastError(e); return; }
  const qtyByGroup = Object.fromEntries(reqs.map((r) => [r.group_id, r.quantity]));
  const activeGroups = groups.filter((g) => g.is_active);
  if (!activeGroups.length) { toast('لا توجد مجموعات موارد نشطة.', 'error'); return; }
  const m = openModal({
    title: `متطلبات الموارد — ${service.name}`, subtitle: 'اختاري المجموعات التي تحتاجها الخدمة عند الحجز والكمية المطلوبة من كل مجموعة.', en: 'Service Requirements', size: 'lg',
    body: `<div class="req-list">${activeGroups.map((g) => {
      const q = Number(qtyByGroup[g.id] || 0);
      const activeCount = Number(g.active_resource_count ?? g.resource_count ?? 0);
      return `<div class="req-row" data-group="${g.id}">
        <label class="check"><input type="checkbox" data-req-check ${q > 0 ? 'checked' : ''}><span><b>${esc(g.name)}</b> <small class="muted">· ${esc(kindLabel(g.kind))} · ${esc(activeCount)} مورد نشط</small></span></label>
        <div class="req-qty"><label>الكمية</label><input class="input num" type="number" min="1" max="10" step="1" data-req-qty value="${esc(q || 1)}" ${q > 0 ? '' : 'disabled'}></div>
      </div>`;
    }).join('')}</div>
    <div class="notice info mt-16">${icon('info', 16)}<div>عند الحفظ سيتم إعادة توزيع الموارد على الحجوزات القائمة لهذه الخدمة تلقائيًا؛ إذا لم تتوفر موارد كافية سيرفض النظام الحفظ دون تغيير شيء.</div></div>
    <div class="form-error hidden mt-12" id="rq-err"></div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="rq-save" type="button">${icon('check', 16)} حفظ المتطلبات</button>`
  });
  const root = m.el;
  qsa('.req-row', root).forEach((row) => {
    const chk = qs('[data-req-check]', row), input = qs('[data-req-qty]', row);
    chk.addEventListener('change', () => { input.disabled = !chk.checked; if (chk.checked && !(Number(input.value) > 0)) input.value = 1; });
  });
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#rq-save', root).addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const err = qs('#rq-err', root); err.classList.add('hidden');
    const requirements = [];
    let invalid = '';
    qsa('.req-row', root).forEach((row) => {
      if (!qs('[data-req-check]', row).checked) return;
      const quantity = Number(qs('[data-req-qty]', row).value);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) { invalid = 'الكمية يجب أن تكون عددًا صحيحًا من 1 إلى 10.'; return; }
      requirements.push({ group_id: Number(row.dataset.group), quantity });
    });
    if (invalid) { formErr(err, invalid); return; }
    setLoading(btn, true, 'جارٍ الحفظ وإعادة التوزيع…');
    try {
      const res = await api.put(`/api/services/${service.id}/resources`, { requirements });
      toast(res.updated_bookings ? `تم حفظ المتطلبات وإعادة توزيع الموارد على ${res.updated_bookings} حجز قائم` : 'تم حفظ متطلبات الموارد للخدمة', 'success');
      m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(btn, false); }
  });
}

/* ======================= Page ======================= */
export async function render(el, ctx) {
  const manage = can('resources.manage');
  const tabs = [
    ['overview', 'نظرة عامة', 'grid'],
    ['schedule', 'جدول الإشغال', 'calendar'],
    ['maintenance', 'الصيانة والتوقف', 'clock'],
    ['utilization', 'نسبة الإشغال', 'bar-chart'],
    ['requirements', 'متطلبات الخدمات', 'list']
  ];
  let tab = tabs.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : 'overview';
  const S = {
    groups: [], resources: [], services: [], reqs: null, maintRows: [], utilData: null,
    schedule: { from: todayStr(), to: todayStr(), resource_id: '' },
    maint: { from: todayStr(), to: addDaysStr(todayStr(), 30) },
    util: { from: monthStart(), to: todayStr() },
    req: { search: '' }
  };
  const today = todayStr();

  el.innerHTML = `
    ${pageHead('الغرف والموارد', 'إدارة الغرف والأجهزة والمحطات، ربط الخدمات بالموارد المطلوبة، نوافذ الصيانة والتوقف، ومتابعة الإشغال — أساس دقيق لمواعيد الحجز العام.', '', 'Royal Resources')}
    <div class="card">
      <div class="tabs" id="res-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}" type="button">${icon(ic, 15)} ${l}</button>`).join('')}</div>
      <div class="card-body" id="res-body">${loadingBlock()}</div>
    </div>`;

  const bodyEl = qs('#res-body');
  qsa('#res-tabs .tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  bodyEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn || !bodyEl.contains(btn)) return;
    const act = btn.dataset.act, id = Number(btn.dataset.id || 0);
    if (act === 'goto') { switchTab(btn.dataset.tab); return; }
    if (act === 'new-group') return openGroupModal(null, onResourceChange);
    if (act === 'edit-group') return openGroupModal(S.groups.find((g) => g.id === id), onResourceChange);
    if (act === 'new-resource') return openResourceModal(null, S.groups, Number(btn.dataset.group || 0), onResourceChange);
    if (act === 'edit-resource') return openResourceModal(S.resources.find((r) => r.id === id), S.groups, 0, onResourceChange);
    if (act === 'new-maint') return openMaintenanceModal(S.resources, paintTab);
    if (act === 'cancel-maint') {
      const item = S.maintRows.find((x) => x.id === id);
      if (item) return openCancelMaintModal(item, paintTab);
      return;
    }
    if (act === 'edit-req') {
      const svc = S.services.find((x) => x.id === id);
      if (svc) return openRequirementsModal(svc, S.groups, () => { S.reqs = null; paintTab(); });
    }
  });

  function onResourceChange() {
    S.resources = []; S.groups = [];
    paintTab();
  }
  function switchTab(name) {
    if (!tabs.some((t) => t[0] === name)) return;
    tab = name;
    qsa('#res-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
    paintTab();
  }
  function paintTab() {
    if (!qs('#res-body')) return;
    window.scrollTo({ top: 0 });
    if (tab === 'overview') loadOverview();
    else if (tab === 'schedule') loadSchedule();
    else if (tab === 'maintenance') loadMaintenance();
    else if (tab === 'utilization') loadUtilization();
    else if (tab === 'requirements') loadRequirements();
  }
  function fail(e, retryId) {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = errorBlock(e?.message || 'حدث خطأ غير متوقع', retryId);
    qs('#' + retryId)?.addEventListener('click', paintTab);
  }

  /* ---------------- Overview ---------------- */
  async function ensureResources() {
    if (!S.resources.length) S.resources = await api.get('/api/resources');
    if (!S.groups.length) S.groups = await api.get('/api/resources/groups');
  }

  async function loadOverview() {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = loadingBlock();
    let resources, groups, schedule, util;
    try {
      [resources, groups, schedule, util] = await Promise.all([
        api.get('/api/resources'), api.get('/api/resources/groups'),
        api.get('/api/resources/schedule', { from: today, to: today }),
        api.get('/api/resources/utilization', { from: S.util.from, to: S.util.to })
      ]);
    } catch (e) { if (tab === 'overview') fail(e, 'res-ov-retry'); return; }
    if (tab !== 'overview' || !qs('#res-body')) return;
    S.resources = resources; S.groups = groups;
    paintOverview(resources, groups, schedule, util);
  }

  function paintOverview(resources, groups, schedule, util) {
    const body = qs('#res-body'); if (!body) return;
    const now = nowStr();
    const utilByRes = new Map((util.rows || []).map((r) => [r.resource_id, r]));
    const activeNow = new Map();
    for (const b of schedule.bookings || []) {
      if (['pending', 'confirmed', 'arrived', 'in_progress'].includes(b.status) && b.start_at <= now && b.block_end > now) activeNow.set(b.resource_id, b);
    }
    const maintNow = new Map();
    for (const d of schedule.downtime || []) if (d.start_at <= now && d.end_at > now) maintNow.set(d.resource_id, d);
    const todayBookings = (schedule.bookings || []).filter((b) => b.start_at.slice(0, 10) === today);
    const activeGroups = groups.filter((g) => g.is_active).length;
    const activeRes = resources.filter((r) => r.is_active).length;
    const busyCount = resources.filter((r) => r.is_active && (activeNow.has(r.id) || maintNow.has(r.id))).length;
    const statusOf = (r) => {
      if (!r.is_active) return { key: 'inactive', label: 'موقوف', pill: 'neutral' };
      if (maintNow.has(r.id)) return { key: 'maintenance', label: 'تحت الصيانة', pill: 'amber' };
      if (activeNow.has(r.id)) return { key: 'busy', label: 'مشغول الآن', pill: 'red' };
      return { key: 'free', label: 'متاح', pill: 'green' };
    };
    const kpi = (ic, cls, label, value, sub) => `<div class="proc-kpi ${cls}">
      <span class="pk-ic">${icon(ic, 19)}</span>
      <div class="pk-main"><div class="pk-lbl">${esc(label)}</div><div class="pk-val num">${value}</div><div class="pk-sub">${sub}</div></div>
    </div>`;

    const groupHtml = groups.map((g) => {
      const list = resources.filter((r) => r.group_id === g.id);
      const cards = list.map((r) => {
        const st = statusOf(r);
        const b = activeNow.get(r.id), m = maintNow.get(r.id);
        const u = utilByRes.get(r.id);
        const dayCount = todayBookings.filter((x) => x.resource_id === r.id).length;
        const pct = Number(u?.utilization_pct || 0);
        let nowLine;
        if (st.key === 'busy' && b) nowLine = `${icon('clock', 13)} <b>${esc(timeRange(b.start_at, b.block_end))}</b> · ${esc(b.service_name)} — ${esc(b.customer_name)}`;
        else if (st.key === 'maintenance' && m) nowLine = `${icon('warning', 13)} صيانة: ${esc(m.reason)} · حتى ${esc(fmtDateTime(m.end_at))}`;
        else if (st.key === 'inactive') nowLine = 'المورد موقوف حاليًا ولا يدخل في التوزيع.';
        else nowLine = 'لا يوجد حجز جارٍ الآن.';
        return `<div class="res-card ${st.key}">
          <div class="res-card-head">
            <span class="res-ic">${icon(kindIcon(g.kind), 17)}</span>
            <div class="grow"><b>${esc(r.name)}</b><div class="res-code num ltr">${esc(r.code)}</div></div>
            <span class="pill pill-${st.pill}">${esc(st.label)}</span>
            ${manage ? `<button class="btn btn-ghost btn-sm res-edit" type="button" data-act="edit-resource" data-id="${r.id}" title="تعديل المورد" aria-label="تعديل ${esc(r.name)}">${icon('edit', 14)}</button>` : ''}
          </div>
          <div class="res-card-body">
            <div class="res-now ${st.key === 'free' || st.key === 'inactive' ? 'quiet' : ''}">${nowLine}</div>
            <div class="res-meta"><span>${icon('calendar', 12)} اليوم: ${esc(dayCount)} حجز</span><span>${icon('activity', 12)} إشغال الشهر: ${esc(pct)}%</span></div>
            <div class="res-bar"><span class="${pct >= 85 ? 'hot' : pct >= 50 ? 'mid' : ''}" style="width:${Math.min(100, Math.max(0, pct))}%"></span></div>
          </div>
        </div>`;
      }).join('');
      return `<section class="res-group ${g.is_active ? '' : 'inactive'}">
        <div class="res-group-head">
          <div class="res-group-title">
            <span class="res-ic lg">${icon(kindIcon(g.kind), 19)}</span>
            <div><h3>${esc(g.name)} ${g.is_active ? '' : '<span class="pill pill-neutral no-dot">موقوفة</span>'}</h3>
              <div class="small muted">${esc(kindLabel(g.kind))} · ${esc(g.active_resource_count ?? list.filter((r) => r.is_active).length)} مورد نشط من ${esc(g.resource_count ?? list.length)} · مرتبطة بـ ${esc(g.service_count || 0)} خدمة</div></div>
          </div>
          <div class="res-group-actions">
            ${manage && g.is_active ? `<button class="btn btn-ghost btn-sm" type="button" data-act="new-resource" data-group="${g.id}">${icon('plus', 14)} مورد جديد</button>` : ''}
            ${manage ? `<button class="btn btn-ghost btn-sm" type="button" data-act="edit-group" data-id="${g.id}">${icon('edit', 14)} تعديل</button>` : ''}
          </div>
        </div>
        ${cards ? `<div class="res-grid">${cards}</div>` : `<div class="res-empty">لا توجد موارد في هذه المجموعة بعد${manage && g.is_active ? ' — أضيفي أول مورد.' : '.'}</div>`}
      </section>`;
    }).join('');

    body.innerHTML = `
      <div class="proc-kpis">
        ${kpi('grid', '', 'مجموعات الموارد', esc(activeGroups), `${esc(groups.length)} مجموعة إجمالًا · نشطة ومتاحة للحجز`)}
        ${kpi('activity', 'ok', 'الموارد النشطة', esc(activeRes), `${esc(busyCount)} مشغول أو تحت الصيانة الآن`)}
        ${kpi('calendar', 'gold', 'حجوزات اليوم', esc(todayBookings.length), `${esc(today)} · حجوزات فعلية مسندة لموارد`)}
        ${kpi('bar-chart', '', 'إشغال الموارد هذا الشهر', `${esc(util.total.utilization_pct || 0)}%`, `${hoursLabel(util.total.booked_minutes)} محجوزة من ${hoursLabel(util.total.available_minutes)} متاحة`)}
      </div>
      <div class="proc-quick">
        <div class="proc-q"><span class="pq-ic">${icon('grid', 16)}</span><div><b class="num">${esc(groups.length)}</b><span>مجموعة موارد</span></div></div>
        <div class="proc-q"><span class="pq-ic green">${icon('activity', 16)}</span><div><b class="num">${esc(resources.length)}</b><span>مورد مسجل</span></div></div>
        <div class="proc-q"><span class="pq-ic amber">${icon('clock', 16)}</span><div><b class="num">${esc(busyCount)}</b><span>غير متاح الآن</span></div></div>
        <div class="proc-q-actions">
          ${manage ? `<button class="btn btn-ghost btn-sm" type="button" data-act="new-group">${icon('plus', 15)} مجموعة جديدة</button>` : ''}
          ${manage ? `<button class="btn btn-ghost btn-sm" type="button" data-act="new-resource">${icon('plus', 15)} مورد جديد</button>` : ''}
          ${manage ? `<button class="btn btn-primary btn-sm" type="button" data-act="new-maint">${icon('clock', 15)} تسجيل صيانة</button>` : ''}
          <button class="btn btn-ghost btn-sm" type="button" data-act="goto" data-tab="requirements">${icon('list', 15)} متطلبات الخدمات</button>
        </div>
      </div>
      ${groups.length ? `<div class="res-groups">${groupHtml}</div>` : emptyState('grid', 'لا توجد مجموعات موارد بعد', 'ابدئي بإنشاء مجموعة (مثل غرف التجميل أو أجهزة الليزر) ثم أضيفي الموارد داخلها.', manage ? `<button class="btn btn-primary btn-sm" type="button" data-act="new-group">${icon('plus', 15)} إنشاء مجموعة</button>` : '')}
      <div class="notice info mt-16">${icon('info', 16)}<div>أي حجز جديد لا يجد موردًا متاحًا من كل مجموعة مطلوبة للخدمة يُرفض تلقائيًا، وكذلك يُرفض تسجيل صيانة تتعارض مع حجز قائم. ربط الخدمات بالموارد يحدد سعة السنتر الحقيقية.</div></div>`;
  }

  /* ---------------- Schedule ---------------- */
  async function loadSchedule() {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = loadingBlock();
    try { await ensureResources(); } catch (e) { if (tab === 'schedule') fail(e, 'res-sch-retry'); return; }
    if (tab !== 'schedule' || !qs('#res-body')) return;
    const resources = S.resources;
    body.innerHTML = `
      <div class="res-toolbar">
        <div class="field"><label for="res-sch-from">من تاريخ</label><input class="input" id="res-sch-from" type="date" value="${esc(S.schedule.from)}"></div>
        <div class="field"><label for="res-sch-to">إلى تاريخ</label><input class="input" id="res-sch-to" type="date" value="${esc(S.schedule.to)}"></div>
        <div class="field res-toolbar-grow"><label for="res-sch-res">المورد</label><select class="select" id="res-sch-res"><option value="">كل الموارد</option>${resources.map((r) => `<option value="${r.id}" ${String(S.schedule.resource_id) === String(r.id) ? 'selected' : ''}>${esc(r.name)} (${esc(r.code)}) — ${esc(r.group_name)}</option>`).join('')}</select></div>
        <div class="res-toolbar-actions"><button class="btn btn-ghost btn-sm" id="res-sch-refresh" type="button">${icon('refresh', 14)} تحديث</button></div>
      </div>
      <div id="res-schedule-out">${loadingBlock()}</div>`;
    const bind = () => {
      qs('#res-sch-from').addEventListener('change', (e) => { S.schedule.from = e.target.value; refreshSchedule(); });
      qs('#res-sch-to').addEventListener('change', (e) => { S.schedule.to = e.target.value; refreshSchedule(); });
      qs('#res-sch-res').addEventListener('change', (e) => { S.schedule.resource_id = e.target.value; refreshSchedule(); });
      qs('#res-sch-refresh').addEventListener('click', refreshSchedule);
    };
    bind();
    refreshSchedule();
  }

  async function refreshSchedule() {
    const out = qs('#res-schedule-out'); if (!out) return;
    if (!S.schedule.from || !S.schedule.to || S.schedule.from > S.schedule.to) {
      out.innerHTML = errorBlock('فترة غير صحيحة — تأكدي أن تاريخ البداية قبل تاريخ النهاية.');
      return;
    }
    out.innerHTML = loadingBlock();
    let data;
    try { data = await api.get('/api/resources/schedule', { from: S.schedule.from, to: S.schedule.to, resource_id: S.schedule.resource_id || undefined }); }
    catch (e) { if (tab === 'schedule' && qs('#res-schedule-out')) out.innerHTML = errorBlock(e.message); return; }
    if (tab !== 'schedule' || !qs('#res-schedule-out')) return;
    paintSchedule(data);
  }

  function paintSchedule(data) {
    const out = qs('#res-schedule-out'); if (!out) return;
    const rows = [
      ...(data.bookings || []).map((b) => ({ kind: 'booking', start: b.start_at, end: b.block_end, b })),
      ...(data.downtime || []).map((d) => ({ kind: 'maint', start: d.start_at, end: d.end_at, d }))
    ].sort((a, b) => a.start.localeCompare(b.start) || a.kind.localeCompare(b.kind));
    if (!rows.length) {
      out.innerHTML = emptyState('calendar', 'لا توجد حجوزات أو توقفات في الفترة المحددة', 'جرّبي توسيع الفترة أو اختيار مورد آخر.');
      return;
    }
    const tableRows = rows.map((row) => {
      if (row.kind === 'booking') {
        const b = row.b;
        return `<tr>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(b.start_at))}</td>
          <td class="t-wide"><div class="cell-main">${esc(b.resource_name)}</div><div class="cell-sub"><span class="num ltr">${esc(b.resource_code)}</span> · ${esc(b.group_name)}</div></td>
          <td class="num" style="white-space:nowrap">${esc(timeRange(b.start_at, b.block_end))}</td>
          <td><span class="pill pill-blue no-dot">حجز</span></td>
          <td class="t-wide"><b>${esc(b.service_name)}</b><div class="cell-sub">${esc(b.customer_name)} · ${esc(b.employee_name)} · <span class="num ltr">${esc(b.appointment_code)}</span></div></td>
          <td>${appStatusPill(b.status)}</td>
        </tr>`;
      }
      const d = row.d;
      return `<tr class="res-maint-row">
        <td class="num" style="white-space:nowrap">${esc(fmtDate(d.start_at))}</td>
        <td class="t-wide"><div class="cell-main">${esc(d.resource_name)}</div><div class="cell-sub"><span class="num ltr">${esc(d.resource_code)}</span> · ${esc(d.group_name)}</div></td>
        <td class="num" style="white-space:nowrap">${esc(timeRange(d.start_at, d.end_at))}</td>
        <td><span class="pill pill-amber no-dot">صيانة / توقف</span></td>
        <td class="t-wide"><b>${esc(d.reason)}</b><div class="cell-sub">بواسطة ${esc(d.created_by_name || '—')}</div></td>
        <td><span class="pill pill-amber">متوقف</span></td>
      </tr>`;
    }).join('');
    out.innerHTML = `
      <div class="res-sum-line"><span>${icon('calendar', 14)} ${esc(fmtDate(data.from))} – ${esc(fmtDate(data.to))}</span><span>${esc((data.bookings || []).length)} حجز</span><span>${esc((data.downtime || []).length)} فترة توقف</span></div>
      <div class="table-wrap"><table class="table res-table table-reflow-auto cols-2">
        <thead><tr><th>التاريخ</th><th>المورد</th><th>الوقت</th><th>النوع</th><th>التفاصيل</th><th>الحالة</th></tr></thead>
        <tbody>${tableRows}</tbody>
      </table></div>`;
  }

  /* ---------------- Maintenance ---------------- */
  async function loadMaintenance() {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = loadingBlock();
    try { await ensureResources(); } catch (e) { if (tab === 'maintenance') fail(e, 'res-maint-retry'); return; }
    if (tab !== 'maintenance' || !qs('#res-body')) return;
    body.innerHTML = `
      <div class="res-toolbar">
        <div class="field"><label for="res-mt-from">من تاريخ</label><input class="input" id="res-mt-from" type="date" value="${esc(S.maint.from)}"></div>
        <div class="field"><label for="res-mt-to">إلى تاريخ</label><input class="input" id="res-mt-to" type="date" value="${esc(S.maint.to)}"></div>
        <div class="res-toolbar-actions">
          <button class="btn btn-ghost btn-sm" id="res-mt-refresh" type="button">${icon('refresh', 14)} تحديث</button>
          ${manage ? `<button class="btn btn-primary btn-sm" type="button" data-act="new-maint">${icon('plus', 15)} صيانة / توقف جديد</button>` : ''}
        </div>
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>فترات التوقف تمنع أي حجز جديد على المورد خلالها. إذا كان هناك حجز قائم خلال الفترة المطلوبة سيرفض النظام تسجيل التوقف — أعيدي جدولة الحجز أولًا.</div></div>
      <div id="res-maint-out">${loadingBlock()}</div>`;
    qs('#res-mt-from').addEventListener('change', (e) => { S.maint.from = e.target.value; refreshMaintenance(); });
    qs('#res-mt-to').addEventListener('change', (e) => { S.maint.to = e.target.value; refreshMaintenance(); });
    qs('#res-mt-refresh').addEventListener('click', refreshMaintenance);
    refreshMaintenance();
  }

  async function refreshMaintenance() {
    const out = qs('#res-maint-out'); if (!out) return;
    if (!S.maint.from || !S.maint.to || S.maint.from > S.maint.to) {
      out.innerHTML = errorBlock('فترة غير صحيحة — تأكدي أن تاريخ البداية قبل تاريخ النهاية.');
      return;
    }
    out.innerHTML = loadingBlock();
    let rows;
    try { rows = await api.get('/api/resources/maintenance', { from: S.maint.from, to: S.maint.to }); }
    catch (e) { if (tab === 'maintenance' && qs('#res-maint-out')) out.innerHTML = errorBlock(e.message); return; }
    if (tab !== 'maintenance' || !qs('#res-maint-out')) return;
    S.maintRows = rows;
    paintMaintenance(rows);
  }

  function paintMaintenance(rows) {
    const out = qs('#res-maint-out'); if (!out) return;
    if (!rows.length) {
      out.innerHTML = emptyState('clock', 'لا توجد فترات صيانة أو توقف في الفترة المحددة', manage ? 'سجّلي فترة توقف عند الحاجة لمنع الحجز على المورد خلالها.' : '');
      return;
    }
    const now = nowStr();
    const rowsHtml = rows.map((d) => {
      const isActive = d.status === 'active';
      const state = isActive ? (d.end_at < now ? 'منتهية' : (d.start_at <= now ? 'جارية الآن' : 'قادمة')) : 'ملغاة';
      const pillCls = !isActive ? 'neutral' : d.start_at <= now && d.end_at >= now ? 'red' : d.end_at < now ? 'neutral' : 'amber';
      return `<tr class="${isActive ? '' : 'res-cancelled-row'}">
        <td><div class="cell-main">${esc(d.resource_name)}</div><div class="cell-sub"><span class="num ltr">${esc(d.resource_code)}</span> · ${esc(d.group_name)}</div></td>
        <td class="num" style="white-space:nowrap">${esc(fmtDateTime(d.start_at))}</td>
        <td class="num" style="white-space:nowrap">${esc(fmtDateTime(d.end_at))}</td>
        <td class="num" style="white-space:nowrap">${hoursLabel((new Date(d.end_at) - new Date(d.start_at)) / 60000)}</td>
        <td class="t-wide"><b>${esc(d.reason)}</b><div class="cell-sub">سُجّل بواسطة ${esc(d.created_by_name || '—')} · ${esc(fmtDateTime(d.created_at))}</div></td>
        <td><span class="pill pill-${pillCls}">${esc(state)}</span></td>
        <td class="actions">${isActive && manage ? `<button class="btn btn-ghost btn-sm proc-danger-btn" type="button" data-act="cancel-maint" data-id="${d.id}">${icon('x', 14)} إلغاء</button>` : ''}</td>
      </tr>`;
    }).join('');
    out.innerHTML = `<div class="table-wrap"><table class="table res-table table-reflow-auto cols-2">
      <thead><tr><th>المورد</th><th>من</th><th>إلى</th><th>المدة</th><th>السبب</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  /* ---------------- Utilization ---------------- */
  async function loadUtilization() {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = `
      <div class="res-toolbar">
        <div class="field"><label for="res-ut-from">من تاريخ</label><input class="input" id="res-ut-from" type="date" value="${esc(S.util.from)}"></div>
        <div class="field"><label for="res-ut-to">إلى تاريخ</label><input class="input" id="res-ut-to" type="date" value="${esc(S.util.to)}"></div>
        <div class="res-toolbar-actions">
          <button class="btn btn-ghost btn-sm" id="res-ut-refresh" type="button">${icon('refresh', 14)} تحديث</button>
          <button class="btn btn-ghost btn-sm" id="res-ut-export" type="button">${icon('download', 14)} تصدير CSV</button>
        </div>
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>نسبة الإشغال = الوقت المحجوز فعليًا (شامل وقت التنظيف) ÷ ساعات العمل المتاحة للمورد بعد خصم فترات التوقف. تُحسب فقط أيام العمل وساعات فتح السنتر.</div></div>
      <div id="res-util-out">${loadingBlock()}</div>`;
    qs('#res-ut-from').addEventListener('change', (e) => { S.util.from = e.target.value; refreshUtilization(); });
    qs('#res-ut-to').addEventListener('change', (e) => { S.util.to = e.target.value; refreshUtilization(); });
    qs('#res-ut-refresh').addEventListener('click', refreshUtilization);
    qs('#res-ut-export').addEventListener('click', exportUtilization);
    refreshUtilization();
  }

  async function refreshUtilization() {
    const out = qs('#res-util-out'); if (!out) return;
    if (!S.util.from || !S.util.to || S.util.from > S.util.to) {
      out.innerHTML = errorBlock('فترة غير صحيحة — تأكدي أن تاريخ البداية قبل تاريخ النهاية.');
      return;
    }
    out.innerHTML = loadingBlock();
    let data;
    try { data = await api.get('/api/resources/utilization', { from: S.util.from, to: S.util.to }); }
    catch (e) { if (tab === 'utilization' && qs('#res-util-out')) out.innerHTML = errorBlock(e.message); return; }
    if (tab !== 'utilization' || !qs('#res-util-out')) return;
    S.utilData = data;
    paintUtilization(data);
  }

  function paintUtilization(data) {
    const out = qs('#res-util-out'); if (!out) return;
    const t = data.total || {};
    const kpi = (ic, cls, label, value, sub) => `<div class="proc-kpi ${cls}">
      <span class="pk-ic">${icon(ic, 19)}</span>
      <div class="pk-main"><div class="pk-lbl">${esc(label)}</div><div class="pk-val num">${value}</div><div class="pk-sub">${sub}</div></div>
    </div>`;
    const kpis = `<div class="proc-kpis">
      ${kpi('clock', '', 'الساعات المتاحة', `${esc(hoursLabel(t.available_minutes))}`, `${esc(hoursLabel(t.open_minutes))} تشغيل · ${esc(hoursLabel(t.downtime_minutes))} توقف`)}
      ${kpi('calendar', 'gold', 'الساعات المحجوزة', `${esc(hoursLabel(t.booked_minutes))}`, 'تشمل وقت الخدمة ووقت التنظيف المحجوز')}
      ${kpi('activity', 'ok', 'نسبة الإشغال', `${esc(t.utilization_pct || 0)}%`, 'متوسط إشغال الموارد النشطة خلال الفترة')}
      ${kpi('list', '', 'إسنادات الحجوزات', esc(t.appointments || 0), 'مجموع إسنادات الحجوزات النشطة أو المكتملة على الموارد')}
    </div>`;
    if (!data.rows || !data.rows.length) {
      out.innerHTML = kpis + `<div class="card card-pad">${emptyState('bar-chart', 'لا توجد موارد نشطة', 'أضيفي موارد أو فعّلي موارد موجودة لعرض تقرير الإشغال.')}</div>`;
      return;
    }
    const rowsHtml = data.rows.map((row) => {
      const p = Number(row.utilization_pct || 0);
      return `<tr>
        <td><div class="cell-main">${esc(row.name)}</div><div class="cell-sub"><span class="num ltr">${esc(row.code)}</span> · ${esc(row.group_name)}</div></td>
        <td class="num">${esc(hoursLabel(row.open_minutes))}</td>
        <td class="num">${esc(hoursLabel(row.downtime_minutes))}</td>
        <td class="num">${esc(hoursLabel(row.available_minutes))}</td>
        <td class="num bold">${esc(hoursLabel(row.booked_minutes))}</td>
        <td class="t-wide" style="min-width:150px"><div class="res-util-cell"><div class="res-bar"><span class="${p >= 85 ? 'hot' : p >= 50 ? 'mid' : ''}" style="width:${Math.min(100, Math.max(0, p))}%"></span></div><b class="num">${esc(p)}%</b></div></td>
        <td class="num">${esc(row.appointments || 0)}</td>
      </tr>`;
    }).join('');
    out.innerHTML = `${kpis}
      <div class="table-wrap"><table class="table res-table table-reflow-auto">
        <thead><tr><th>المورد</th><th>ساعات التشغيل</th><th>توقف</th><th>متاح</th><th>محجوز</th><th>نسبة الإشغال</th><th>حجوزات</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table></div>`;
  }

  function exportUtilization() {
    const data = S.utilData;
    if (!data) { toast('لا توجد بيانات جاهزة للتصدير بعد.', 'info'); return; }
    const rows = [
      ['الفترة', `${data.from} إلى ${data.to}`], [],
      ['الكود', 'المورد', 'المجموعة', 'النوع', 'ساعات التشغيل', 'ساعات التوقف', 'الساعات المتاحة', 'الساعات المحجوزة', 'نسبة الإشغال %', 'عدد الحجوزات'],
      ...data.rows.map((r) => [r.code, r.name, r.group_name, kindLabel(r.group_kind), (r.open_minutes / 60).toFixed(1), (r.downtime_minutes / 60).toFixed(1), (r.available_minutes / 60).toFixed(1), (r.booked_minutes / 60).toFixed(1), r.utilization_pct, r.appointments]),
      ['', 'الإجمالي', '', '', (data.total.open_minutes / 60).toFixed(1), (data.total.downtime_minutes / 60).toFixed(1), (data.total.available_minutes / 60).toFixed(1), (data.total.booked_minutes / 60).toFixed(1), data.total.utilization_pct, data.total.appointments]
    ];
    downloadCSV(`resource-utilization-${data.from}_${data.to}.csv`, rows);
    toast('تم تجهيز ملف الإشغال للتنزيل', 'success');
  }

  /* ---------------- Requirements ---------------- */
  async function loadRequirements() {
    const body = qs('#res-body'); if (!body) return;
    body.innerHTML = loadingBlock();
    let groups, svcRes, reqs;
    try {
      [groups, svcRes, reqs] = await Promise.all([
        api.get('/api/resources/groups'), api.get('/api/services'), api.get('/api/resources/requirements')
      ]);
    } catch (e) { if (tab === 'requirements') fail(e, 'res-req-retry'); return; }
    if (tab !== 'requirements' || !qs('#res-body')) return;
    S.groups = groups; S.services = svcRes.services || []; S.categories = svcRes.categories || []; S.reqs = reqs;
    body.innerHTML = `
      <div class="res-toolbar">
        <div class="input-group res-toolbar-grow">${icon('search', 16)}<input class="input" id="res-req-search" placeholder="ابحثي باسم الخدمة أو التصنيف أو المورد المطلوب…" value="${esc(S.req.search)}" autocomplete="off"></div>
        <div class="res-toolbar-actions"><span class="small muted" id="res-req-count"></span></div>
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>كل خدمة تحتاج موردًا أو أكثر (مثل غرفة تجميل + جهاز ليزر). بدون متطلبات موارد تُحجز الخدمة حسب توفر الأخصائية فقط. الحفظ يعيد توزيع الموارد على الحجوزات القائمة للخدمة.</div></div>
      <div id="res-req-out"></div>`;
    qs('#res-req-search').addEventListener('input', (e) => { S.req.search = e.target.value; paintRequirements(); });
    paintRequirements();
  }

  function paintRequirements() {
    const out = qs('#res-req-out'); if (!out) return;
    const services = S.services || [], cats = new Map((S.categories || []).map((c) => [c.id, c.name]));
    const reqsBySvc = new Map();
    for (const r of S.reqs || []) (reqsBySvc.get(r.service_id) || reqsBySvc.set(r.service_id, []).get(r.service_id)).push(r);
    const term = String(S.req.search || '').trim().toLowerCase();
    const list = services.filter((s) => {
      if (!term) return true;
      const reqText = (reqsBySvc.get(s.id) || []).map((r) => r.group_name).join(' ');
      return `${s.name} ${cats.get(s.category_id) || ''} ${reqText}`.toLowerCase().includes(term);
    });
    const countEl = qs('#res-req-count');
    if (countEl) countEl.textContent = `${fmtNum(list.length)} من ${fmtNum(services.length)} خدمة`;
    if (!list.length) {
      out.innerHTML = emptyState('list', 'لا توجد خدمات مطابقة', 'جرّبي كلمة بحث أخرى.');
      return;
    }
    const rowsHtml = list.map((s) => {
      const reqs = reqsBySvc.get(s.id) || [];
      const chips = reqs.length
        ? reqs.map((r) => `<span class="chip res-req-chip ${r.is_active ? '' : 'off'}">${icon(kindIcon(r.kind), 12)} ${esc(r.group_name)}${Number(r.quantity) > 1 ? ` × ${esc(r.quantity)}` : ''}</span>`).join('')
        : '<span class="chip muted">بدون متطلبات موارد</span>';
      return `<tr>
        <td><div class="cell-main">${esc(s.name)} ${s.is_active ? '' : '<span class="pill pill-neutral no-dot">موقوفة</span>'}</div><div class="cell-sub">${esc(cats.get(s.category_id) || '')}${s.description ? ' · ' + esc(s.description) : ''}</div></td>
        <td class="num" style="white-space:nowrap">${esc(durLabel(s.duration_min))}<div class="cell-sub">تنظيف ${esc(s.buffer_min || 0)} د</div></td>
        <td class="num" style="white-space:nowrap">${money(s.price)}</td>
        <td class="t-wide"><div class="res-req-chips">${chips}</div></td>
        <td class="actions">${manage ? `<button class="btn btn-ghost btn-sm" type="button" data-act="edit-req" data-id="${s.id}">${icon('edit', 14)} تعديل المتطلبات</button>` : ''}</td>
      </tr>`;
    }).join('');
    out.innerHTML = `<div class="table-wrap"><table class="table res-table table-reflow-auto cols-2">
      <thead><tr><th>الخدمة</th><th>المدة</th><th>السعر</th><th>الموارد المطلوبة</th><th></th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table></div>`;
  }

  await paintTab();
}
