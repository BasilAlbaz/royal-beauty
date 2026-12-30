// New Appointment / Reschedule — booking wizard
import { api } from '../api.js';
import { store, can } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, toast, toastError, setLoading, emptyState } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, money, fmtTime, fmtDate, to12h, todayStr, addDaysStr, weekdayOf, WEEKDAYS_AR, WEEKDAYS_SHORT, MONTHS_AR, SOURCES, avatarHtml, debounce, fmtDateTime, timeRange, dateFullAr
} from '../format.js';
import { openCustomerForm } from '../shared.js';

const DEP_METHODS = { cash: 'نقدي', card: 'بطاقة', wallet: 'محفظة إلكترونية', transfer: 'تحويل / إنستاباي' };

export async function render(el, ctx) {
  const q = ctx.query;
  const today = todayStr();
  let S = null;
  try {
    const [svcRes, employees, reg, preCust] = await Promise.all([
      api.get('/api/services'),
      api.get('/api/employees'),
      can('pos.use') ? api.get('/api/finance/register/current').catch(() => null) : Promise.resolve(null),
      q.customer ? api.get(`/api/customers/${Number(q.customer)}`).catch(() => null) : Promise.resolve(null)
    ]);
    S = {
      services: svcRes.services.filter((s) => s.is_active),
      categories: svcRes.categories,
      employees: employees.filter((e) => e.is_active),
      allEmployees: employees,
      customer: preCust || null,
      items: [],
      date: q.date && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : today,
      selectedSlot: null,
      slots: [],
      slotsSeq: 0,
      cat: 'all',
      svcSearch: '',
      source: q.source || 'phone',
      notes: '',
      override: false,
      overrideDT: q.date && q.time ? `${q.date}T${q.time}` : '',
      overrideReason: '',
      depAmount: '',
      depMethod: 'cash',
      registerOpen: reg ? !!reg.session : true,
      reschedule: null,
      initialEmp: q.employee ? Number(q.employee) : null,
      initialTime: q.time || null,
      submitting: false
    };
    if (q.reschedule) {
      const d = await api.get(`/api/appointments/${q.reschedule}`);
      if (!['pending', 'confirmed'].includes(d.status)) {
        el.innerHTML = `<div class="card card-pad">${errorBlock('لا يمكن إعادة جدولة هذا الحجز — إعادة الجدولة متاحة فقط للحجوزات المؤقتة أو المؤكدة.')}<div class="mt-12"><a class="btn btn-ghost" href="#/appointments">${icon('arrow-right', 15)} العودة للتقويم</a></div></div>`;
        return;
      }
      S.reschedule = d;
      S.customer = d.customer;
      S.date = String(d.start_at).slice(0, 10) >= today ? String(d.start_at).slice(0, 10) : today;
      S.items = d.items.map((it, i) => ({ key: 'r' + i, service_id: it.service_id, employee_id: it.employee_id, item_id: it.id }));
      S.initialEmp = null; S.initialTime = null;
    }
  } catch (e) {
    el.innerHTML = `<div class="card card-pad">${errorBlock(e.message)}</div>`;
    return;
  }
  const svcById = (id) => S.services.find((s) => s.id === Number(id)) || S.reschedule?.items.find((i) => i.service_id === Number(id));
  const empById = (id) => S.allEmployees.find((e) => e.id === Number(id));
  const itemPrice = (it) => Number((svcById(it.service_id) || {}).price || 0);
  const itemDur = (it) => { const s = svcById(it.service_id) || {}; return Number(s.duration_min || 0) + Number(s.buffer_min || 0); };
  const qualified = (serviceId) => { const s = S.services.find((x) => x.id === Number(serviceId)); return s ? s.employee_ids.map((id) => empById(id)).filter(Boolean) : []; };
  const total = () => S.items.reduce((sum, it) => sum + itemPrice(it), 0);
  const neededMin = () => S.items.reduce((sum, it) => sum + itemDur(it), 0);

  /* ---------------- shell ---------------- */
  el.innerHTML = `
    ${pageHead(S.reschedule ? 'إعادة جدولة الحجز' : 'حجز موعد جديد', S.reschedule ? `الحجز ${S.reschedule.code} — اختاري موعدًا جديدًا يناسب العميلة.` : 'اختاري العميلة والخدمات ثم الوقت المناسب — النظام يمنع التعارض تلقائيًا.',
      `<a class="btn btn-ghost" href="#/appointments">${icon('arrow-right', 16)} العودة للتقويم</a>`, S.reschedule ? 'Reschedule' : 'New Appointment')}
    ${S.reschedule ? `<div class="notice info mb-16">${icon('info', 16)}<div><b>الموعد الحالي:</b> ${esc(dateFullAr(String(S.reschedule.start_at).slice(0, 10)))} · ${esc(timeRange(S.reschedule.start_at, S.reschedule.end_at))} · ${esc(S.reschedule.items.map((i) => i.service_name).join('، '))}. اختاري موعدًا جديدًا ثم أكّدي إعادة الجدولة.</div></div>` : ''}
    <div class="booking-layout">
      <div class="booking-main">
        ${S.reschedule ? '' : `
        <section class="card bk-card">
          <div class="bk-step"><span class="bk-num">1</span><div><h3>العميلة</h3><div class="small muted">ابحثي عن عميلة مسجلة أو أضيفي عميلة جديدة</div></div></div>
          <div class="card-body" id="bk-cust-wrap"></div>
        </section>`}
        <section class="card bk-card">
          <div class="bk-step"><span class="bk-num">${S.reschedule ? '1' : '2'}</span><div><h3>${S.reschedule ? 'الخدمات والأخصائيات' : 'الخدمات المطلوبة'}</h3><div class="small muted">${S.reschedule ? 'يمكنك تغيير الأخصائية لكل خدمة' : 'اضغطي على الخدمة لإضافتها — يمكن حجز أكثر من خدمة بالتتابع'}</div></div></div>
          <div class="card-body" id="bk-services-wrap"></div>
        </section>
        <section class="card bk-card">
          <div class="bk-step"><span class="bk-num">${S.reschedule ? '2' : '3'}</span><div><h3>اليوم والوقت</h3><div class="small muted">المواعيد المعروضة متاحة فعليًا حسب شيفتات الأخصائيات وعدم التعارض</div></div></div>
          <div class="card-body" id="bk-when-wrap"></div>
        </section>
        <section class="card bk-card">
          <div class="bk-step"><span class="bk-num">${S.reschedule ? '3' : '4'}</span><div><h3>تفاصيل إضافية</h3><div class="small muted">${S.reschedule ? 'سبب إعادة الجدولة (اختياري)' : 'المصدر، ملاحظات، والعربون'}</div></div></div>
          <div class="card-body" id="bk-extra-wrap"></div>
        </section>
      </div>
      <aside class="booking-aside">
        <div class="card bk-summary" id="bk-summary"></div>
        <div class="card bk-tips">
          <div class="flex gap-8"><span class="kpi-icon" style="width:32px;height:32px">${icon('sparkles', 16)}</span><div><b class="small">نصائح سريعة</b><div class="tiny muted">تظهر الأخصائيات المؤهلات فقط لكل خدمة، والمواعيد تُحسب تلقائيًا حسب مدة كل خدمة ووقت التنظيف بينها.</div></div></div>
        </div>
      </aside>
    </div>`;

  /* ---------------- customer ---------------- */
  function renderCustomer() {
    const w = qs('#bk-cust-wrap'); if (!w) return;
    if (S.customer) {
      const c = S.customer;
      w.innerHTML = `<div class="bk-customer">
        ${avatarHtml(c.full_name, null, 'lg')}
        <div class="grow">
          <div class="flex gap-8 flex-wrap"><b style="font-size:16px">${esc(c.full_name)}</b>${c.tags ? String(c.tags).split(',').filter(Boolean).slice(0, 3).map((t) => `<span class="chip">${esc(t.trim())}</span>`).join('') : ''}</div>
          <div class="small muted"><span class="num ltr" style="display:inline-block">${esc(c.phone)}</span>${c.code ? ` · ${esc(c.code)}` : ''}${c.preferred_employee_id && empById(c.preferred_employee_id) ? ` · تفضّل ${esc(empById(c.preferred_employee_id).full_name)}` : ''}</div>
          ${c.medical_alerts ? `<div class="notice danger mt-8">${icon('warning', 15)}<div><b>تنبيه طبي:</b> ${esc(c.medical_alerts)}</div></div>` : ''}
        </div>
        ${!S.reschedule ? `<button class="btn btn-ghost btn-sm" id="bk-cust-change">${icon('refresh', 14)} تغيير</button>` : ''}
      </div>`;
      qs('#bk-cust-change', w)?.addEventListener('click', () => { S.customer = null; S.selectedSlot = null; renderCustomer(); renderItems(); renderSummary(); loadSlots(); });
    } else {
      w.innerHTML = `<div class="picker">
        <div class="input-group">${icon('search', 17)}<input class="input" id="bk-cust-search" placeholder="ابحثي بالاسم أو رقم الموبايل أو الكود…" autocomplete="off"></div>
        <button class="btn btn-soft" id="bk-cust-new">${icon('user-plus', 16)} جديدة</button>
        <div class="picker-results hidden" id="bk-cust-results"></div>
      </div>
      <div class="tiny muted mt-8">أو ابحثي مباشرة واختاري العميلة من النتائج — إن لم تكن مسجلة اضغطي «جديدة».</div>`;
      const input = qs('#bk-cust-search', w), resEl = qs('#bk-cust-results', w);
      const search = async (term) => {
        try {
          const rows = await api.get('/api/customers', { search: term, limit: 8 });
          if (!rows.length) { resEl.innerHTML = `<div class="picker-empty">لا توجد نتائج — <button type="button" class="btn-link" id="bk-cust-new2">إضافة عميلة جديدة</button></div>`; resEl.classList.remove('hidden'); qs('#bk-cust-new2', resEl)?.addEventListener('click', createNew); return; }
          resEl.innerHTML = rows.map((c) => `<button type="button" class="picker-row" data-id="${c.id}">${avatarHtml(c.full_name, null, 'sm')}<span class="grow"><b>${esc(c.full_name)}</b><small class="num ltr">${esc(c.phone)}</small></span>${c.tags ? `<span class="chip">${esc(String(c.tags).split(',')[0].trim())}</span>` : ''}</button>`).join('');
          resEl.classList.remove('hidden');
        } catch (e) { resEl.innerHTML = `<div class="picker-empty">${esc(e.message)}</div>`; resEl.classList.remove('hidden'); }
      };
      const deb = debounce((v) => search(v), 220);
      input.addEventListener('input', () => deb(input.value.trim()));
      input.addEventListener('focus', () => search(input.value.trim()));
      resEl.addEventListener('click', (e) => {
        const row = e.target.closest('.picker-row'); if (!row) return;
        pickCustomer(Number(row.dataset.id));
      });
      async function pickCustomer(id) {
        try {
          const c = (await api.get('/api/customers', { limit: 300 })).find((x) => x.id === id);
          if (c) selectCustomer(c);
        } catch (e) { toastError(e); }
      }
      const createNew = () => openCustomerForm(null, { onSaved: (c) => selectCustomer(c) });
      qs('#bk-cust-new', w)?.addEventListener('click', createNew);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (resEl.querySelector('.picker-row')) resEl.querySelector('.picker-row').click(); } });
      document.addEventListener('click', function outside(ev) { if (!document.body.contains(w)) { document.removeEventListener('click', outside); return; } if (!w.contains(ev.target)) resEl.classList.add('hidden'); });
    }
  }
  function selectCustomer(c) {
    S.customer = c;
    // default preferred employee where qualified
    for (const it of S.items) {
      if (!it.employee_id && c.preferred_employee_id && qualified(it.service_id).some((e) => e.id === c.preferred_employee_id)) it.employee_id = c.preferred_employee_id;
    }
    renderCustomer(); renderItems(); renderSummary(); loadSlots();
  }

  /* ---------------- services catalog & selected items ---------------- */
  function renderServices() {
    const w = qs('#bk-services-wrap'); if (!w) return;
    if (S.reschedule) {
      w.innerHTML = `<div id="bk-items"></div>`;
      renderItems(); return;
    }
    const cats = [{ id: 'all', name: 'كل الخدمات' }, ...S.categories];
    w.innerHTML = `
      <div class="cat-pills" id="bk-cats">${cats.map((c) => `<button type="button" class="cat-pill ${String(S.cat) === String(c.id) ? 'active' : ''}" data-cat="${c.id}">${esc(c.name)}</button>`).join('')}</div>
      <div class="input-group mt-8">${icon('search', 15)}<input class="input input-sm" id="bk-svc-search" placeholder="ابحثي عن خدمة…" value="${esc(S.svcSearch)}"></div>
      <div class="svc-grid" id="bk-svcs"></div>
      <div class="sec-title">الخدمات المختارة <span class="sec-count" id="bk-items-count"></span></div>
      <div id="bk-items"></div>`;
    qs('#bk-cats', w).addEventListener('click', (e) => {
      const b = e.target.closest('.cat-pill'); if (!b) return;
      S.cat = b.dataset.cat; renderServices();
    });
    qs('#bk-svc-search', w).addEventListener('input', (e) => { S.svcSearch = e.target.value; renderSvcGrid(); });
    renderSvcGrid(); renderItems();
  }
  function renderSvcGrid() {
    const g = qs('#bk-svcs'); if (!g) return;
    const term = S.svcSearch.trim();
    const list = S.services.filter((s) => (S.cat === 'all' || s.category_id === Number(S.cat)) && (!term || s.name.includes(term) || (s.description || '').includes(term)));
    if (!list.length) { g.innerHTML = `<div class="empty small" style="grid-column:1/-1">لا توجد خدمات مطابقة</div>`; return; }
    g.innerHTML = list.map((s) => {
      const sec = Math.floor(s.duration_min / 60), min = s.duration_min % 60;
      const dur = `${sec ? sec + ' س' : ''}${min ? ' ' + min + ' د' : ''}`.trim();
      const added = S.items.some((it) => it.service_id === s.id);
      const emps = qualified(s.id);
      return `<button type="button" class="svc-card ${added ? 'added' : ''}" data-svc="${s.id}">
        <div class="svc-top"><b>${esc(s.name)}</b><span class="svc-price num">${money(s.price)}</span></div>
        <div class="svc-meta"><span>${icon('clock', 13)} ${esc(dur)}</span><span class="svc-emps"><span class="avatar-stack">${emps.slice(0, 3).map((e) => avatarHtml(e.full_name, e.color, 'sm')).join('')}</span></span></div>
        <span class="svc-add">${added ? `${icon('check', 13)} مضافة` : `${icon('plus', 13)} إضافة`}</span>
      </button>`;
    }).join('');
    g.querySelectorAll('.svc-card').forEach((b) => b.addEventListener('click', () => toggleService(Number(b.dataset.svc))));
  }
  function toggleService(serviceId) {
    const idx = S.items.findIndex((it) => it.service_id === serviceId && !it.item_id);
    if (idx >= 0) { S.items.splice(idx, 1); }
    else {
      let autoEmp = null;
      if (S.initialEmp && qualified(serviceId).some((e) => e.id === S.initialEmp)) { autoEmp = S.initialEmp; S.initialEmp = null; }
      S.items.push({ key: 'i' + Date.now() + Math.random().toString(36).slice(2, 6), service_id: serviceId, employee_id: autoEmp, item_id: null });
    }
    S.selectedSlot = null;
    renderSvcGrid(); renderItems(); renderSummary(); loadSlots();
  }
  function renderItems() {
    const w = qs('#bk-items'); if (!w) return;
    const cnt = qs('#bk-items-count'); if (cnt) cnt.textContent = S.items.length ? `(${S.items.length})` : '';
    if (!S.items.length) {
      w.innerHTML = `<div class="bk-empty-items">${icon('sparkles', 18)} لم تضيفي خدمات بعد — اختاري خدمة أو أكثر من القائمة أعلاه.</div>`;
      return;
    }
    w.innerHTML = S.items.map((it, idx) => {
      const s = svcById(it.service_id) || {};
      const emps = qualified(it.service_id);
      return `<div class="bk-item" data-key="${it.key}">
        <span class="bki-idx">${idx + 1}</span>
        <div class="grow">
          <div class="flex gap-8 flex-wrap"><b>${esc(s.name)}</b><span class="small muted num">${money(s.price)}</span><span class="tiny muted">${s.duration_min} د${s.buffer_min ? ` + ${s.buffer_min} د تنظيف` : ''}</span></div>
          <div class="bki-emp">
            <select class="select input-sm bk-emp" data-key="${it.key}">
              <option value="">تلقائي — أول أخصائية متاحة</option>
              ${emps.map((e) => `<option value="${e.id}" ${Number(it.employee_id) === e.id ? 'selected' : ''}>${esc(e.full_name)}${e.title ? ' — ' + esc(e.title) : ''}</option>`).join('')}
            </select>
          </div>
        </div>
        ${S.reschedule ? '' : `<button type="button" class="btn btn-ghost btn-icon btn-sm bk-remove" data-key="${it.key}" title="إزالة">${icon('x', 15)}</button>`}
      </div>`;
    }).join('');
    w.querySelectorAll('.bk-emp').forEach((sel) => sel.addEventListener('change', () => {
      const it = S.items.find((x) => x.key === sel.dataset.key);
      if (it) it.employee_id = sel.value ? Number(sel.value) : null;
      S.selectedSlot = null; renderSummary(); loadSlots();
    }));
    w.querySelectorAll('.bk-remove').forEach((b) => b.addEventListener('click', () => {
      S.items = S.items.filter((x) => x.key !== b.dataset.key);
      S.selectedSlot = null; renderSvcGrid(); renderItems(); renderSummary(); loadSlots();
    }));
  }

  /* ---------------- date & time ---------------- */
  function dayList() {
    const info = store.info || {};
    const working = info.working_days || [0, 1, 2, 3, 4, 6];
    const out = [];
    let d = today;
    for (let i = 0; i < 14 && out.length < 7; i++) { if (working.includes(weekdayOf(d))) out.push(d); d = addDaysStr(d, 1); }
    if (S.date >= today && !out.includes(S.date)) {
      if (working.includes(weekdayOf(S.date))) out.push(S.date); else out.unshift(S.date);
    }
    return out.sort();
  }
  function renderWhen() {
    const w = qs('#bk-when-wrap'); if (!w) return;
    const info = store.info || {};
    const days = dayList();
    const closed = !(info.working_days || [0, 1, 2, 3, 4, 6]).includes(weekdayOf(S.date));
    w.innerHTML = `
      <div class="bk-date-row">
        <div class="field" style="max-width:190px"><label>التاريخ</label><input class="input" type="date" id="bk-date" min="${today}" value="${esc(S.date)}"></div>
        <div class="day-chips" id="bk-day-chips">
          ${days.map((d) => {
            const dd = Number(d.slice(8, 10)), mm = Number(d.slice(5, 7)) - 1;
            const lbl = d === today ? 'اليوم' : d === addDaysStr(today, 1) ? 'غدًا' : WEEKDAYS_SHORT[weekdayOf(d)];
            return `<button type="button" class="day-chip ${d === S.date ? 'active' : ''}" data-date="${d}"><span>${lbl}</span><b class="num">${dd} ${MONTHS_AR[mm].slice(0, 4)}</b></button>`;
          }).join('')}
        </div>
      </div>
      <div id="bk-slots-wrap" class="mt-12"></div>
      ${can('appointments.override') && !S.reschedule ? `
      <div class="bk-override mt-16">
        <label class="check"><input type="checkbox" id="bk-ov-check" ${S.override ? 'checked' : ''}> <b>حجز استثنائي خارج ساعات العمل / شيفت الأخصائية</b></label>
        ${S.override ? `<div class="bk-override-box">
          <div class="form-grid">
            <div class="field"><label>وقت الموعد <span class="req">*</span></label><input class="input" type="datetime-local" id="bk-ov-datetime" value="${esc(S.overrideDT)}"></div>
            <div class="field"><label>سبب الاستثناء <span class="req">*</span></label><input class="input" id="bk-ov-reason" placeholder="مثال: طلب خاصة من العميلة" value="${esc(S.overrideReason)}"></div>
          </div>
          <div class="tiny muted mt-8">${icon('warning', 13)} يُسجَّل سبب الاستثناء في سجل الحجز والتدقيق.</div>
        </div>` : ''}
      </div>` : ''}`;
    const dateInput = qs('#bk-date', w);
    dateInput.addEventListener('change', () => { if (!dateInput.value || dateInput.value < today) { dateInput.value = S.date; return; } S.date = dateInput.value; S.selectedSlot = null; renderWhen(); renderSummary(); loadSlots(); });
    qs('#bk-day-chips', w).addEventListener('click', (e) => {
      const b = e.target.closest('.day-chip'); if (!b) return;
      S.date = b.dataset.date; S.selectedSlot = null; renderWhen(); renderSummary(); loadSlots();
    });
    qs('#bk-ov-check', w)?.addEventListener('change', (e) => {
      S.override = e.target.checked; S.selectedSlot = null;
      if (S.override) {
        if (!S.overrideDT) S.overrideDT = `${S.date}T${info.open_time || '10:00'}`;
        renderWhen(); renderSummary();
      } else { renderWhen(); renderSummary(); loadSlots(); }
    });
    if (S.override) {
      qs('#bk-ov-datetime', w)?.addEventListener('change', (e) => { S.overrideDT = e.target.value; renderSummary(); });
      qs('#bk-ov-reason', w)?.addEventListener('input', (e) => { S.overrideReason = e.target.value; renderSummary(); });
    }
    renderSlotsUi(closed);
  }

  function renderSlotsUi(closed) {
    const wrap = qs('#bk-slots-wrap'); if (!wrap) return;
    if (S.override) { wrap.innerHTML = `<div class="notice">${icon('info', 16)}<div>وضع الحجز الاستثنائي مفعّل — سيتم استخدام الوقت المحدد يدويًا بدلًا من المواعيد المتاحة.</div></div>`; return; }
    if (!S.items.length) { wrap.innerHTML = `<div class="bk-empty-items">${icon('clock', 17)} أضيفي الخدمات أولًا لعرض الأوقات المتاحة.</div>`; return; }
    if (closed) { wrap.innerHTML = `<div class="notice">${icon('calendar', 16)}<div>السنتر مغلق في هذا اليوم (${WEEKDAYS_AR[weekdayOf(S.date)]}). اختاري يومًا آخر من الأيام المتاحة.</div></div>`; return; }
    if (!S.slots.length) { wrap.innerHTML = `<div class="booking-hint">${icon('clock', 16)} <span>${S.slotsLoading ? 'جارٍ البحث عن مواعيد متاحة…' : 'لا توجد مواعيد متاحة لهذه الخدمات في هذا اليوم — جرّبي يومًا آخر أو غيّري الأخصائية.'}</span></div>`; return; }
    const groups = { صباحًا: [], ظهرًا: [], مساءً: [] };
    S.slots.forEach((sl, idx) => {
      const h = Number(sl.start_at.slice(11, 13));
      (h < 12 ? groups['صباحًا'] : h < 16 ? groups['ظهرًا'] : groups['مساءً']).push({ sl, idx });
    });
    wrap.innerHTML = Object.entries(groups).filter(([, arr]) => arr.length).map(([name, arr]) => `
      <div class="slot-group"><div class="slot-group-title">${name} <span class="tiny muted">${arr.length} موعد</span></div>
        <div class="slot-grid">${arr.map(({ sl, idx }) => {
          const active = S.selectedSlot && S.selectedSlot.start_at === sl.start_at;
          const emps = sl.items.map((x) => empById(x.employee_id)?.full_name || '').filter(Boolean).join('، ');
          return `<button type="button" class="slot-btn ${active ? 'active' : ''}" data-idx="${idx}" title="${esc(fmtTime(sl.start_at) + ' – ' + fmtTime(sl.end_at) + ' · ' + emps)}">
            <b class="num">${esc(fmtTime(sl.start_at))}</b><small class="num">حتى ${esc(fmtTime(sl.end_at))}</small></button>`;
        }).join('')}</div></div>`).join('');
    wrap.querySelectorAll('.slot-btn').forEach((b) => b.addEventListener('click', () => {
      S.selectedSlot = S.slots[Number(b.dataset.idx)] || null;
      wrap.querySelectorAll('.slot-btn').forEach((x) => x.classList.toggle('active', x === b));
      renderSummary();
    }));
  }

  async function loadSlots() {
    if (S.override) return;
    const seq = ++S.slotsSeq;
    if (!S.items.length) { S.slots = []; renderSlotsUi(false); return; }
    S.slotsLoading = true; renderSlotsUi(false);
    try {
      const itemsParam = S.items.map((it) => `${it.service_id}:${it.employee_id || 0}`).join(',');
      const res = await api.get('/api/appointments/slots', { date: S.date, items: itemsParam });
      if (seq !== S.slotsSeq) return;
      S.slots = res.slots || [];
      S.slotsLoading = false;
      if (S.selectedSlot) S.selectedSlot = S.slots.find((x) => x.start_at === S.selectedSlot.start_at) || null;
      // auto-pick if the prefilled time matches
      if (S.initialTime && !S.selectedSlot) {
        const hit = S.slots.find((x) => x.start_at.slice(11, 16) === S.initialTime);
        if (hit) S.selectedSlot = hit;
        S.initialTime = null;
      }
      renderSlotsUi(!!res.closed);
      renderSummary();
    } catch (e) {
      if (seq !== S.slotsSeq) return;
      S.slotsLoading = false; S.slots = [];
      const wrap = qs('#bk-slots-wrap');
      if (wrap) wrap.innerHTML = `<div class="notice danger">${icon('alert', 16)}<div>${esc(e.message)}</div></div>`;
    }
  }

  /* ---------------- extra ---------------- */
  function renderExtra() {
    const w = qs('#bk-extra-wrap'); if (!w) return;
    if (S.reschedule) {
      w.innerHTML = `<div class="field"><label>سبب إعادة الجدولة (اختياري)</label><textarea class="textarea" id="bk-notes" placeholder="مثال: بناءً على طلب العميلة">${esc(S.notes)}</textarea></div>`;
      qs('#bk-notes', w).addEventListener('input', (e) => { S.notes = e.target.value; });
      return;
    }
    w.innerHTML = `
      <div class="form-grid">
        <div class="field"><label>مصدر الحجز</label><select class="select" id="bk-source">${Object.entries(SOURCES).filter(([k]) => k !== 'walk_in').map(([k, v]) => `<option value="${k}" ${k === S.source ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="field"><label>العربون (اختياري)</label>
          <div class="flex gap-8"><div class="input-suffix grow"><input class="input" type="number" id="bk-dep-amount" min="0" step="1" placeholder="0" value="${esc(S.depAmount)}" ${S.registerOpen ? '' : 'disabled'}><span>ج.م</span></div>
          <select class="select" id="bk-dep-method" style="width:130px" ${S.registerOpen ? '' : 'disabled'}>${Object.entries(DEP_METHODS).map(([k, v]) => `<option value="${k}" ${k === S.depMethod ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
          <div class="hint">${S.registerOpen ? `يمكن تحصيل عربون لتثبيت الحجز (حتى 100% من قيمة الخدمات).` : `الخزنة مغلقة حاليًا — <a href="#/finance" style="color:var(--gold-deep);text-decoration:underline">افتحي الخزنة من المالية</a> لتحصيل العربون.`}</div>
        </div>
        <div class="field span-2"><label>ملاحظات الحجز</label><textarea class="textarea" id="bk-notes" placeholder="أي تفاصيل تخص العميلة أو الخدمة المطلوبة">${esc(S.notes)}</textarea></div>
      </div>`;
    qs('#bk-source', w).addEventListener('change', (e) => { S.source = e.target.value; });
    qs('#bk-notes', w).addEventListener('input', (e) => { S.notes = e.target.value; });
    qs('#bk-dep-amount', w).addEventListener('input', (e) => { S.depAmount = e.target.value; renderSummary(); });
    qs('#bk-dep-method', w).addEventListener('change', (e) => { S.depMethod = e.target.value; });
  }

  /* ---------------- summary ---------------- */
  function chosenStart() {
    if (S.override) return S.overrideDT ? (S.overrideDT.length === 16 ? S.overrideDT + ':00' : S.overrideDT) : null;
    return S.selectedSlot ? S.selectedSlot.start_at : null;
  }
  function renderSummary() {
    const w = qs('#bk-summary'); if (!w) return;
    const price = total(); const need = neededMin();
    const dep = Math.max(0, Number(S.depAmount || 0));
    const start = chosenStart();
    const startLabel = start ? `${dateFullAr(start.slice(0, 10))} · ${fmtTime(start)}` : null;
    const itemLines = S.items.length ? S.items.map((it) => {
      const s = svcById(it.service_id) || {};
      const aEmp = S.selectedSlot?.items.find((x) => x.service_id === it.service_id);
      const empName = it.employee_id ? empById(it.employee_id)?.full_name : (S.override ? 'تُحدَّد تلقائيًا' : aEmp ? empById(aEmp.employee_id)?.full_name : 'أول أخصائية متاحة');
      return `<div class="sum-item"><div><b>${esc(s.name)}</b><div class="tiny muted">${esc(empName || '')} · ${s.duration_min || 0} دقيقة</div></div><span class="num">${money(s.price)}</span></div>`;
    }).join('') : `<div class="sum-empty">لم يتم اختيار خدمات بعد</div>`;
    const endLabel = S.selectedSlot ? fmtTime(S.selectedSlot.end_at) : (S.override && start ? fmtTime(addMinutes(start, need)) : null);
    const ready = S.customer && S.items.length > 0 && (S.override ? (S.overrideDT && S.overrideReason.trim()) : !!S.selectedSlot);
    const depOk = dep === 0 || (S.registerOpen && dep <= price);
    const canSubmit = ready && depOk && !S.submitting;
    w.innerHTML = `
      <div class="sum-head"><div><h3>ملخص الحجز</h3><div class="tiny muted">${S.reschedule ? 'تعديل موعد حجز قائم' : 'راجعي التفاصيل قبل التأكيد'}</div></div><span class="sum-ic">${icon('calendar', 18)}</span></div>
      <div class="sum-block">
        <div class="sum-label">العميلة</div>
        ${S.customer ? `<div class="sum-cust">${avatarHtml(S.customer.full_name, null, 'sm')}<div><b>${esc(S.customer.full_name)}</b><div class="tiny muted num ltr" style="display:block;text-align:right">${esc(S.customer.phone)}</div></div></div>` : `<div class="sum-empty">لم يتم اختيار عميلة</div>`}
      </div>
      <div class="sum-block">
        <div class="sum-label">الخدمات <span class="tiny muted">${S.items.length ? `· ${S.items.length} خدمة · ${need} دقيقة` : ''}</span></div>
        ${itemLines}
      </div>
      <div class="sum-block">
        <div class="sum-label">الموعد</div>
        ${start ? `<div class="sum-when"><b>${esc(dateFullAr(start.slice(0, 10)))}</b><span class="num">${esc(fmtTime(start))}${endLabel ? ' – ' + esc(endLabel) : ''}</span>${S.override ? '<span class="pill pill-amber">حجز استثنائي</span>' : ''}</div>` : `<div class="sum-empty">${S.override ? 'حددي وقت الاستثناء' : 'اختاري موعدًا من الأوقات المتاحة'}</div>`}
      </div>
      <div class="sum-totals">
        <div class="sum-trow"><span>إجمالي الخدمات</span><b class="num">${money(price)}</b></div>
        ${dep > 0 ? `<div class="sum-trow"><span>العربون المطلوب الآن</span><b class="num">${money(dep)}</b></div><div class="sum-trow"><span>المتبقي وقت الزيارة</span><b class="num">${money(Math.max(0, price - dep))}</b></div>` : ''}
        <div class="sum-trow total"><span>الإجمالي</span><span class="num">${money(price)}</span></div>
      </div>
      <button type="button" class="btn btn-primary btn-lg btn-block" id="bk-submit" ${canSubmit ? '' : 'disabled'}>${icon('check-circle', 18)} ${S.reschedule ? 'تأكيد إعادة الجدولة' : 'تأكيد الحجز'}</button>
      ${(!S.reschedule && can('appointments.manage')) ? `<button type="button" class="btn btn-ghost btn-block mt-8" id="bk-walkin" ${S.customer && S.items.length && depOk && !S.submitting ? '' : 'disabled'} title="تسجيل حضور فوري الآن بدون موعد مسبق">${icon('user-plus', 16)} تسجيل حضور مباشر الآن (Walk-in)</button>` : ''}
      ${!ready ? `<div class="tiny muted mt-8" style="text-align:center">${!S.customer ? 'اختاري العميلة أولًا' : !S.items.length ? 'أضيفي خدمة واحدة على الأقل' : 'اختاري الموعد المناسب'}</div>` : ''}
      ${dep > price ? `<div class="tiny red mt-8" style="text-align:center">العربون أكبر من إجمالي الخدمات</div>` : ''}`;
    qs('#bk-submit', w)?.addEventListener('click', submitBooking);
    qs('#bk-walkin', w)?.addEventListener('click', submitWalkIn);
  }
  function addMinutes(startDT, mins) {
    const [h, m] = startDT.slice(11, 16).split(':').map(Number);
    const t = h * 60 + m + mins;
    return `${startDT.slice(0, 10)}T${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}:00`;
  }

  function baseItems() { return S.items.map((it) => ({ service_id: it.service_id, employee_id: it.employee_id || null })); }
  function depPayload() { const dep = Number(S.depAmount || 0); return dep > 0 ? { amount: dep, method: S.depMethod } : undefined; }

  async function submitBooking() {
    if (S.submitting) return;
    const btn = qs('#bk-submit');
    if (!S.customer) { toast('اختاري العميلة أولًا', 'error'); return; }
    if (!S.items.length) { toast('أضيفي خدمة واحدة على الأقل', 'error'); return; }
    if (S.override) {
      if (!S.overrideDT) { toast('حددي وقت الموعد الاستثنائي', 'error'); return; }
      if (!S.overrideReason.trim()) { toast('اكتبي سبب الاستثناء', 'error'); return; }
    } else if (!S.selectedSlot) { toast('اختاري موعدًا متاحًا', 'error'); return; }
    S.submitting = true; renderSummary();
    setLoading(btn, true, S.reschedule ? 'جارٍ الحفظ…' : 'جارٍ تأكيد الحجز…');
    try {
      if (S.reschedule) {
        const payload = {
          start_at: S.override ? S.overrideDT : S.selectedSlot.start_at,
          reason: S.notes.trim(),
          items: S.items.map((it) => ({ item_id: it.item_id, employee_id: it.employee_id || null }))
        };
        const res = await api.post(`/api/appointments/${S.reschedule.id}/reschedule`, payload);
        toast(`تمت إعادة الجدولة إلى ${fmtDate(res.start_at, false)} · ${fmtTime(res.start_at)}`, 'success', 4500);
        S.submitting = false;
        location.hash = `#/appointments?date=${String(res.start_at).slice(0, 10)}&open=${res.id}`;
        return;
      }
      const payload = {
        customer_id: S.customer.id, items: baseItems(), source: S.source, notes: S.notes.trim(),
        start_at: S.override ? S.overrideDT : S.selectedSlot.start_at, deposit: depPayload()
      };
      if (S.override) payload.override_reason = S.overrideReason.trim();
      const res = await api.post('/api/appointments', payload);
      toast(`تم تأكيد الحجز ${res.code} — ${fmtDate(res.start_at, false)} · ${fmtTime(res.start_at)}`, 'success', 4500);
      S.submitting = false;
      location.hash = `#/appointments?date=${String(res.start_at).slice(0, 10)}&open=${res.id}`;
    } catch (e) {
      S.submitting = false; setLoading(btn, false); renderSummary(); toastError(e);
      if (e.code === 'slot_conflict' || e.code === 'override_reason_required' || e.code === 'outside_hours') loadSlots();
      const btn2 = qs('#bk-submit'); if (btn2) btn2.disabled = false;
    }
  }

  async function submitWalkIn() {
    if (S.submitting) return;
    if (!S.customer || !S.items.length) return;
    S.submitting = true; renderSummary();
    const btn = qs('#bk-walkin');
    setLoading(btn, true, 'جارٍ تسجيل الحضور…');
    try {
      const payload = { customer_id: S.customer.id, items: baseItems(), walk_in: true, source: 'walk_in', notes: S.notes.trim(), deposit: depPayload() };
      const res = await api.post('/api/appointments', payload);
      toast(`تم تسجيل حضور ${res.customer_name} — الحجز ${res.code}. يمكنكِ إصدار الفاتورة من التفاصيل.`, 'success', 5000);
      S.submitting = false;
      location.hash = `#/appointments?date=${todayStr()}&open=${res.id}`;
    } catch (e) {
      S.submitting = false; setLoading(btn, false); renderSummary(); toastError(e);
    }
  }

  /* ---------------- initial render ---------------- */
  renderCustomer();
  renderServices();
  renderWhen();
  renderExtra();
  renderSummary();
  if (S.reschedule) {
    S.initialTime = null;
    renderItems();
    loadSlots();
  } else if (S.customer) {
    renderSummary(); loadSlots();
  } else if (S.initialTime && q.date) {
    // prefill from calendar: date + time + employee with no services yet → nothing to load until services chosen
    S.initialTime = q.time || null;
  }
  // auto-load slots for a prefilled date+time request once services chosen handled via loadSlots
}
