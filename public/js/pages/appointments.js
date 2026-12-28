// Royal Calendar — appointments day timeline, week board & list
import { api } from '../api.js';
import { store, can, refreshPendingCount } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, emptyState, toastError } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, money, fmtTime, fmtDate, dateFullAr, addDaysStr, todayStr, weekDates, weekdayOf, WEEKDAYS_AR, WEEKDAYS_SHORT, APP_STATUS, avatarHtml, to12h
} from '../format.js';
import { openAppointmentDrawer, statusPill } from '../shared.js';

const PPM = 1.05; // pixels per minute
const VIEWS = [['day', 'يوم', 'calendar'], ['week', 'أسبوع', 'list'], ['list', 'قائمة', 'list']];
const STATUS_OPTS = Object.entries(APP_STATUS).map(([k, v]) => [k, v.label]);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minOf = (dt) => Number(String(dt).slice(11, 13)) * 60 + Number(String(dt).slice(14, 16));

export async function render(el, ctx) {
  const q = ctx.query;
  const isMobile = window.innerWidth <= 820;
  const state = {
    date: q.date || todayStr(),
    view: q.view || (isMobile ? 'list' : 'day'),
    status: q.status || '',
    emp: q.emp || '',
    search: q.search || '',
    data: null, employees: []
  };
  if (q.view === 'list' && q.status) state.view = 'list';
  if (q.status && !q.view) state.view = 'list';
  const openId = q.open ? Number(q.open) : null;
  let loadSeq = 0;

  try { state.employees = await api.get('/api/employees'); } catch { state.employees = []; }

  const syncUrl = () => {
    const p = new URLSearchParams();
    p.set('date', state.date);
    if (state.view !== 'day') p.set('view', state.view);
    if (state.status) p.set('status', state.status);
    if (state.emp) p.set('emp', state.emp);
    if (state.search) p.set('search', state.search);
    try { history.replaceState(null, '', '#/appointments?' + p.toString()); } catch { /* ignore */ }
  };

  el.innerHTML = `
    ${pageHead('تقويم الحجوزات', 'نظّمي مواعيد المركز يومًا بيوم — بدون تعارض، مع معرفة لحظية بحالة كل حجز.', `
      ${can('appointments.manage') ? `<button class="btn btn-primary" id="ap-new">${icon('plus', 16)} حجز جديد</button>` : ''}`, 'Royal Calendar')}
    <div class="card cal-shell">
      <div class="cal-toolbar">
        <div class="cal-nav">
          <button class="btn btn-ghost btn-icon" id="ap-prev" title="السابق">${icon('chevron-right', 18)}</button>
          <button class="btn btn-ghost" id="ap-today">اليوم</button>
          <button class="btn btn-ghost btn-icon" id="ap-next" title="التالي">${icon('chevron-left', 18)}</button>
        </div>
        <div class="cal-title" id="ap-title"></div>
        <div class="grow"></div>
        <div class="segmented" id="ap-view">${VIEWS.map(([k, l, ic]) => `<button data-view="${k}" class="${k === state.view ? 'active' : ''}">${icon(ic, 14)} ${l}</button>`).join('')}</div>
      </div>
      <div class="cal-filters">
        <div class="segmented gold cal-status-pills" id="ap-status-quick">
          <button data-st="" class="${state.status === '' ? 'active' : ''}">الكل</button>
          <button data-st="pending" class="${state.status === 'pending' ? 'active' : ''}">بانتظار التأكيد</button>
          <button data-st="confirmed,arrived,in_progress" class="${state.status === 'confirmed,arrived,in_progress' ? 'active' : ''}">قادمة اليوم</button>
          <button data-st="completed" class="${state.status === 'completed' ? 'active' : ''}">مكتملة</button>
        </div>
        <div class="grow"></div>
        <select class="select input-sm cal-sel" id="ap-status" style="width:auto">
          <option value="">كل الحالات</option>${STATUS_OPTS.map(([k, l]) => `<option value="${k}" ${state.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        ${store.user.role !== 'specialist' ? `<select class="select input-sm cal-sel" id="ap-emp" style="width:auto"><option value="">كل الأخصائيات</option>${state.employees.filter((e) => e.is_active).map((e) => `<option value="${e.id}" ${String(e.id) === String(state.emp) ? 'selected' : ''}>${esc(e.full_name)}</option>`).join('')}</select>` : ''}
        <div class="input-group cal-search">${icon('search', 15)}<input class="input input-sm" id="ap-search" placeholder="بحث بالاسم أو الكود…" value="${esc(state.search)}"></div>
      </div>
      <div id="ap-body">${loadingBlock()}</div>
    </div>`;

  qs('#ap-new')?.addEventListener('click', () => { location.hash = `#/appointments/new?date=${state.date}`; });
  qs('#ap-view').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.view = b.dataset.view;
    qs('#ap-view').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    syncUrl(); load();
  });
  qs('#ap-status-quick').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.status = b.dataset.st;
    qs('#ap-status-quick').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    qs('#ap-status').value = STATUS_OPTS.some(([k]) => k === state.status) ? state.status : '';
    syncUrl(); load();
  });
  qs('#ap-prev').addEventListener('click', () => { state.date = addDaysStr(state.date, state.view === 'week' ? -7 : -1); syncUrl(); load(); });
  qs('#ap-next').addEventListener('click', () => { state.date = addDaysStr(state.date, state.view === 'week' ? 7 : 1); syncUrl(); load(); });
  qs('#ap-today').addEventListener('click', () => { state.date = todayStr(); syncUrl(); load(); });
  qs('#ap-status').addEventListener('change', (e) => {
    state.status = e.target.value; syncUrl(); syncQuick(); load();
  });
  qs('#ap-emp')?.addEventListener('change', (e) => { state.emp = e.target.value; syncUrl(); load(); });
  let searchTimer;
  qs('#ap-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = e.target.value.trim(); syncUrl(); load(); }, 350);
  });

  function syncQuick() {
    qs('#ap-status-quick').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.st === state.status));
  }

  async function load() {
    const requestSeq = ++loadSeq;
    const body = qs('#ap-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    const from = state.view === 'week' ? weekDates(state.date)[0] : state.date;
    const to = state.view === 'week' ? weekDates(state.date)[6] : state.date;
    const titleEl = qs('#ap-title');
    titleEl.innerHTML = state.view === 'week'
      ? `<b>${fmtDate(from, false)} – ${fmtDate(to)}</b><span class="small muted">${fmtDate(from).slice(-4) ? '' : ''}</span>`
      : `<b>${esc(dateFullAr(state.date))}</b>`;
    try {
      const params = { from, to };
      if (state.status) params.status = state.status;
      if (state.emp) params.employee_id = state.emp;
      if (state.search) params.search = state.search;
      const data = await api.get('/api/appointments', params);
      if (requestSeq !== loadSeq) return;
      state.data = data;
      if (state.view === 'day') renderDay(body, data);
      else if (state.view === 'week') renderWeek(body, data);
      else renderList(body, data);
      refreshPendingCount();
    } catch (e) {
      if (requestSeq !== loadSeq) return;
      body.innerHTML = `<div style="padding:20px">${errorBlock(e.message, 'ap-retry')}</div>`;
      qs('#ap-retry', body)?.addEventListener('click', load);
    }
  }

  async function renderDay(body, data) {
    const info = store.info || {};
    const openMin = toMin(info.open_time || '10:00'), closeMin = toMin(info.close_time || '22:00');
    const totalH = (closeMin - openMin) * PPM;
    const wd = weekdayOf(state.date);
    const working = (info.working_days || [0, 1, 2, 3, 4, 6]).includes(wd);
    let emps = state.employees.filter((e) => e.is_active);
    if (store.user.role === 'specialist') emps = emps.filter((e) => e.id === store.user.employee_id);
    if (state.emp) emps = emps.filter((e) => e.id === Number(state.emp));
    const shifted = emps.filter((e) => (e.shifts || []).some((s) => s.weekday === wd));
    const withAppts = emps.filter((e) => !shifted.includes(e) && data.some((a) => (a.items || []).some((i) => i.employee_id === e.id)));
    const cols = [...shifted, ...withAppts];
    if (!working) {
      const next = nextOpenDay(state.date, info.working_days || [0, 1, 2, 3, 4, 6]);
      body.innerHTML = emptyState('calendar', 'السنتر مغلق في هذا اليوم', `${WEEKDAYS_AR[wd]} يوم إجازة أسبوعية. أقرب يوم عمل: ${dateFullAr(next)}`,
        `<button class="btn btn-primary btn-sm" id="ap-gonext">${icon('calendar', 15)} الانتقال إلى ${fmtDate(next, false)}</button>`);
      qs('#ap-gonext', body).addEventListener('click', () => { state.date = next; syncUrl(); load(); });
      return;
    }
    if (!cols.length) {
      body.innerHTML = `<div style="padding:20px">${emptyState('users', 'لا توجد أخصائيات في هذا اليوم', 'لا يوجد شيفت لأي أخصائية مطابقة للفلتر الحالي.')}</div>`;
      return;
    }
    // appointment map by id, and items by employee
    const byId = Object.fromEntries(data.map((a) => [a.id, a]));
    const now = new Date();
    const isToday = state.date === todayStr();
    const nowMin = now.getHours() * 60 + now.getMinutes();

    const hours = [];
    for (let m = Math.ceil(openMin / 60) * 60; m <= closeMin; m += 60) hours.push(m);

    const head = `<div class="cal-headrow">
      <div class="cal-gutter-col"><span class="tiny muted">الوقت</span></div>
      ${cols.map((e) => {
        const shift = (e.shifts || []).find((s) => s.weekday === wd);
        const cnt = data.filter((a) => (a.items || []).some((i) => i.employee_id === e.id && !['cancelled', 'no_show'].includes(a.status))).length;
        return `<div class="cal-emp-head">${avatarHtml(e.full_name, e.color)}
          <div class="grow"><div class="bold ellipsis">${esc(e.full_name)}</div><div class="tiny muted">${shift ? `${to12h(shift.start_time)} – ${to12h(shift.end_time)}` : 'خارج الشيفت'} · ${cnt} حجز</div></div></div>`;
      }).join('')}
    </div>`;

    const timeCol = `<div class="cal-timecol" style="height:${totalH}px">
      ${hours.map((m) => `<span class="cal-hour" style="top:${(m - openMin) * PPM}px">${esc(to12h(hhmm(m)))}</span>`).join('')}
      ${isToday && nowMin >= openMin && nowMin <= closeMin ? `<span class="cal-now-label" style="top:${(nowMin - openMin) * PPM}px">${fmtTime(`${state.date}T${hhmm(nowMin)}:00`)}</span>` : ''}
    </div>`;

    const colHtml = cols.map((e) => {
      const shift = (e.shifts || []).find((s) => s.weekday === wd);
      const items = [];
      for (const a of data) for (const it of (a.items || [])) if (it.employee_id === e.id) items.push({ a, it });
      const evs = items.map(({ a, it }) => {
        const sMin = Math.max(openMin, itemMin(it.start_at, state.date, openMin));
        const eMin = Math.min(closeMin, itemMin(it.end_at, state.date, closeMin));
        const top = (sMin - openMin) * PPM;
        const h = Math.max(30, (eMin - sMin) * PPM - 3);
        const st = APP_STATUS[a.status] || { label: a.status };
        const compact = h < 52;
        return `<button type="button" class="cal-ev ev-${a.status} ${compact ? 'compact' : ''}" data-appt="${a.id}" style="top:${top}px;height:${h}px" title="${esc(fmtTime(it.start_at) + ' – ' + fmtTime(it.end_at) + ' · ' + a.customer_name + ' · ' + it.service_name + ' · ' + st.label)}">
          <span class="ev-time num">${fmtTime(it.start_at)}</span>
          <span class="ev-name">${esc(a.customer_name)}</span>
          ${compact ? '' : `<span class="ev-svc">${esc(it.service_name)}</span>`}
          ${a.invoice_id ? `<span class="ev-paid" title="تم إصدار فاتورة">${icon('receipt', 11)}</span>` : ''}
        </button>`;
      }).join('');
      const shadeStyle = shift ? shade(shift, openMin, closeMin) : 'display:none';
      return `<div class="cal-col" data-emp="${e.id}" style="height:${totalH}px;background-image:${lineGrad(totalH)}">
        ${shift ? `<div class="cal-shade" style="${shadeStyle}"></div>` : ''}
        ${isToday && nowMin >= openMin && nowMin <= closeMin ? `<div class="cal-now" style="top:${(nowMin - openMin) * PPM}px"></div>` : ''}
        ${evs}
      </div>`;
    }).join('');

    const infoBar = `<div class="cal-legend">
      <span><i class="lgd lg-pending"></i>بانتظار التأكيد</span><span><i class="lgd lg-confirmed"></i>مؤكد</span><span><i class="lgd lg-arrived"></i>وصلت</span><span><i class="lgd lg-in_progress"></i>جاري التنفيذ</span><span><i class="lgd lg-completed"></i>مكتمل</span><span><i class="lgd lg-off"></i>ملغي / لم يحضر</span>
      ${can('appointments.manage') ? `<span class="muted">${icon('info', 13)} اضغطي على أي مساحة فارغة لإضافة حجز في نفس الوقت</span>` : ''}
    </div>`;
    body.innerHTML = `${infoBar}<div class="cal-headwrap">${head}</div><div class="cal-scroll" id="cal-scroll"><div class="cal-grid" style="--cols:${cols.length}">${timeCol}<div class="cal-cols">${colHtml}</div></div></div>`;

    // events
    body.querySelectorAll('.cal-ev').forEach((b) => b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      openAppointmentDrawer(Number(b.dataset.appt), { onChanged: load });
    }));
    // empty-slot click → new booking prefilled
    if (can('appointments.manage')) {
      body.querySelectorAll('.cal-col').forEach((col) => col.addEventListener('click', (ev) => {
        if (ev.target.closest('.cal-ev')) return;
        const rect = col.getBoundingClientRect();
        const y = ev.clientY - rect.top;
        let m = openMin + Math.round(y / PPM / 15) * 15;
        if (m < openMin) m = openMin; if (m > closeMin - 15) m = closeMin - 15;
        location.hash = `#/appointments/new?date=${state.date}&time=${hhmm(m)}&employee=${col.dataset.emp}`;
      }));
    }
    // scroll to now (today) or opening hour
    const sc = qs('#cal-scroll', body);
    if (sc) {
      const target = isToday && nowMin > openMin && nowMin < closeMin ? (nowMin - openMin) * PPM - 140 : 0;
      sc.scrollTop = Math.max(0, target);
    }
    if (!data.length) {
      // overlay subtle hint is not required; the grid itself shows the empty day
    }
  }

  function renderWeek(body, data) {
    const info = store.info || {};
    const days = weekDates(state.date);
    const byDay = {};
    for (const a of data) (byDay[String(a.start_at).slice(0, 10)] ||= []).push(a);
    const wd0 = weekdayOf(state.date);
    const html = `<div class="week-grid">${days.map((d, i) => {
      const closed = !(info.working_days || [0, 1, 2, 3, 4, 6]).includes(i);
      const list = (byDay[d] || []).sort((a, b) => a.start_at.localeCompare(b.start_at));
      const isToday = d === todayStr();
      return `<div class="week-col ${closed ? 'closed' : ''} ${isToday ? 'today' : ''}">
        <div class="week-head">
          <div><div class="tiny muted">${WEEKDAYS_AR[i]}</div><div class="week-date"><b>${Number(d.slice(8, 10))}</b> ${fmtDate(d, false).split(' ')[1]}</div></div>
          <div class="flex gap-4">${isToday ? '<span class="pill pill-gold no-dot">اليوم</span>' : ''}
          ${!closed && can('appointments.manage') ? `<button class="btn btn-ghost btn-icon btn-sm" data-add="${d}" title="حجز جديد">${icon('plus', 15)}</button>` : ''}</div>
        </div>
        <div class="week-body">
          ${closed ? `<div class="week-closed">${icon('calendar', 18)}<span>مغلق</span></div>` : list.length ? list.map((a) => {
            const st = APP_STATUS[a.status] || { pill: 'neutral', label: a.status };
            const first = a.items[0];
            return `<button type="button" class="week-chip wc-${a.status}" data-appt="${a.id}">
              <div class="wc-top"><span class="num bold">${fmtTime(a.start_at)}</span><span class="pill pill-${st.pill}">${esc(st.label)}</span></div>
              <div class="wc-name">${esc(a.customer_name)}</div>
              <div class="wc-svc">${esc(a.items.map((x) => x.service_name).join('، '))}</div>
              <div class="wc-emp">${first ? `<span class="tag-dot" style="background:${first.employee_color || '#C6A15B'}"></span> ${esc([...new Set(a.items.map((x) => x.employee_name))].join('، '))}` : ''}</div>
            </button>`;
          }).join('') : `<div class="week-empty">لا توجد حجوزات</div>`}
        </div>
        ${!closed && list.length ? `<div class="week-foot"><button class="btn-link" data-day="${d}">عرض اليوم (${list.length}) ←</button></div>` : ''}
      </div>`;
    }).join('')}</div>`;
    body.innerHTML = html;
    body.querySelectorAll('[data-appt]').forEach((b) => b.addEventListener('click', () => openAppointmentDrawer(Number(b.dataset.appt), { onChanged: load })));
    body.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => { location.hash = `#/appointments/new?date=${b.dataset.add}`; }));
    body.querySelectorAll('[data-day]').forEach((b) => b.addEventListener('click', () => { state.date = b.dataset.day; state.view = 'day'; qs('#ap-view').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x.dataset.view === 'day')); syncUrl(); load(); }));
  }

  function renderList(body, data) {
    if (!data.length) {
      body.innerHTML = emptyState('calendar', 'لا توجد حجوزات مطابقة', 'جرّبي تغيير التاريخ أو الفلاتر أو أضيفي حجزًا جديدًا.',
        can('appointments.manage') ? `<button class="btn btn-primary btn-sm" id="ap-empty-new">${icon('plus', 15)} حجز جديد</button>` : '');
      qs('#ap-empty-new', body)?.addEventListener('click', () => { location.hash = `#/appointments/new?date=${state.date}`; });
      return;
    }
    const rows = data.map((a) => {
      const total = a.items.reduce((s, i) => s + Number(i.price || 0), 0);
      const hiddenPrice = a.items.some((i) => i.price === undefined);
      return `<tr class="clickable" data-appt="${a.id}">
        <td><div class="cell-main num">${fmtTime(a.start_at)}</div><div class="cell-sub num">${fmtTime(a.end_at)}</div></td>
        <td><div class="cell-main">${esc(a.customer_name)}</div><div class="cell-sub num ltr" style="display:inline-block">${esc(a.customer_phone || '')}</div></td>
        <td>${a.items.map((i) => `<div class="small">${esc(i.service_name)} <span class="muted tiny">· ${esc(i.employee_name)}</span></div>`).join('')}</td>
        <td>${statusPill(a.status)}${a.source ? `<div class="cell-sub">${esc({ phone: 'هاتف', whatsapp: 'واتساب', online: 'أونلاين', walk_in: 'حضور مباشر', instagram: 'إنستجرام', referrer: 'ترشيح', other: 'أخرى' }[a.source] || a.source)}</div>` : ''}</td>
        <td class="num">${a.deposit_total > 0 ? `<span class="pill pill-gold no-dot">${money(a.deposit_total)}</span>` : '<span class="muted">—</span>'}</td>
        <td class="num bold">${hiddenPrice ? '<span class="muted">—</span>' : money(total)}</td>
        <td class="num">${esc((a.start_at || '').slice(0, 10) === state.date ? '' : fmtDate(a.start_at, false))}</td>
      </tr>`;
    }).join('');
    body.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>الوقت</th><th>العميلة</th><th>الخدمات والأخصائيات</th><th>الحالة</th><th>العربون</th><th>القيمة</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <div class="list-foot small muted">${data.length} حجزًا · اضغطي على أي صف لعرض التفاصيل والإجراءات</div>`;
    body.querySelectorAll('[data-appt]').forEach((tr) => tr.addEventListener('click', () => openAppointmentDrawer(Number(tr.dataset.appt), { onChanged: load })));
  }

  await load();
  if (openId) { const url = location.hash.replace(/[?&]open=\d+/, '').replace(/[?&]$/, ''); try { history.replaceState(null, '', url); } catch { /* ignore */ } openAppointmentDrawer(openId, { onChanged: load }); }
}

function toMin(hhmmStr) { const [h, m] = String(hhmmStr).split(':').map(Number); return h * 60 + (m || 0); }
function itemMin(dt, date, fallback) {
  if (!dt) return fallback;
  const dPart = String(dt).slice(0, 10);
  const m = minOf(dt);
  if (dPart < date) return 0;
  if (dPart > date) return 24 * 60;
  return m;
}
function lineGrad(totalH) {
  // horizontal line every hour (60 * PPM px)
  const step = 60 * PPM;
  return `repeating-linear-gradient(to bottom, rgba(232,224,211,.9) 0, rgba(232,224,211,.9) 1px, transparent 1px, transparent ${step}px), repeating-linear-gradient(to bottom, transparent 0, transparent ${step / 2 - 1}px, rgba(240,234,224,.9) ${step / 2 - 1}px, rgba(240,234,224,.9) ${step / 2}px, transparent ${step / 2}px, transparent ${step}px)`;
}
function shade(shift, openMin, closeMin) {
  const s = Math.max(openMin, toMin(shift.start_time)), e = Math.min(closeMin, toMin(shift.end_time));
  const top = (s - openMin) * PPM, h = Math.max(0, (e - s) * PPM);
  return `top:${top}px;height:${h}px`;
}
function nextOpenDay(date, workingDays) {
  let d = date;
  for (let i = 0; i < 8; i++) { d = addDaysStr(d, 1); if (workingDays.includes(weekdayOf(d))) return d; }
  return addDaysStr(date, 1);
}
