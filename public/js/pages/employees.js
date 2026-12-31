// Royal Team — employees & specialists
import { api } from '../api.js';
import { can, store } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtNum, avatarHtml, downloadCSV, todayStr, WEEKDAYS_AR } from '../format.js';

const COLORS = ['#C6A15B', '#B65C8A', '#3A8F8B', '#5B6FB0', '#C0603C', '#3A946D', '#7C5FB5', '#9A7B4F'];
const SHIFT_LABELS = ['السبت', 'الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];

export async function render(el) {
  let emps = null, services = null, error = null;
  let filter = 'all', search = '';

  el.innerHTML = `${pageHead('فريق رويال', 'فريق الأخصائيات: البيانات، الشيفتات، الخدمات المؤهلات لها، العمولات ومؤشرات الأداء الشهرية.', `
      <button class="btn btn-ghost" id="em-export">${icon('download', 16)} تصدير CSV</button>
      ${can('employees.manage') ? `<button class="btn btn-primary" id="em-new">${icon('user-plus', 16)} إضافة أخصائية</button>` : ''}`, 'Royal Team')}
    <div class="card mb-16"><div class="card-body">
      <div class="toolbar" style="margin-bottom:0">
        <div class="input-group">${icon('search', 17)}<input class="input" id="em-search" placeholder="ابحثي بالاسم أو التخصص…"></div>
        <div class="cal-status-pills" id="em-filter">
          <button class="pill-toggle active" data-f="all">الكل</button>
          <button class="pill-toggle" data-f="active">على رأس العمل</button>
          <button class="pill-toggle" data-f="inactive">موقوفات</button>
        </div>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="em-count"></span>
      </div>
    </div></div>
    <div id="em-list">${loadingBlock()}</div>`;

  const applySearch = debounced((value) => { if (!qs('#em-search')) return; search = value.trim(); paint(); });
  qs('#em-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
  qsa('#em-filter [data-f]').forEach((b) => b.addEventListener('click', () => {
    filter = b.dataset.f; qsa('#em-filter [data-f]').forEach((x) => x.classList.toggle('active', x === b)); paint();
  }));
  qs('#em-export').addEventListener('click', exportCsv);
  qs('#em-new')?.addEventListener('click', () => openEmpModal(null));

  async function load() {
    error = null; qs('#em-list').innerHTML = loadingBlock();
    try {
      [emps, services] = await Promise.all([
        api.get('/api/employees', { with_stats: 1 }),
        api.get('/api/services').catch(() => ({ services: [], categories: [] }))
      ]);
    } catch (e) { error = e; }
    paint();
  }

  const showStats = can('employees.view');
  const showComp = can('employees.view') && can('finance.view');

  function filtered() {
    let list = emps || [];
    if (filter === 'active') list = list.filter((e) => e.is_active);
    if (filter === 'inactive') list = list.filter((e) => !e.is_active);
    if (search) { const q = search.toLowerCase(); list = list.filter((e) => e.full_name.toLowerCase().includes(q) || String(e.title || '').toLowerCase().includes(q) || String(e.code || '').toLowerCase().includes(q)); }
    return list;
  }

  function paint() {
    const listEl = qs('#em-list'), countEl = qs('#em-count');
    if (error) { listEl.innerHTML = errorBlock(error.message, 'em-retry'); qs('#em-retry')?.addEventListener('click', load); return; }
    const list = filtered();
    countEl.textContent = `${list.length} أخصائية · ${(emps || []).filter((e) => e.is_active).length} على رأس العمل`;
    if (!list.length) {
      listEl.innerHTML = emptyState('users', 'لا توجد نتائج', 'لم يتم العثور على أخصائيات مطابقات للبحث.',
        can('employees.manage') ? `<button class="btn btn-primary btn-sm" id="em-empty-new">${icon('user-plus', 15)} إضافة أخصائية</button>` : '');
      qs('#em-empty-new')?.addEventListener('click', () => openEmpModal(null));
      return;
    }
    listEl.innerHTML = `<div class="emp-grid">${list.map((e) => {
      const svcNames = (e.service_ids || []).map((id) => (services?.services || []).find((s) => s.id === id)?.name).filter(Boolean);
      const compLabel = e.commission_type === 'percent' ? `${e.commission_value}%` : e.commission_type === 'fixed' ? `${money(e.commission_value)} / خدمة` : 'بدون عمولة';
      return `<div class="emp-card ${e.is_active ? '' : 'inactive'}" data-id="${e.id}">
        <div class="ec-head">
          ${avatarHtml(e.full_name, e.color)}
          <div class="grow" style="min-width:0">
            <b>${esc(e.full_name)}</b>
            <div class="small muted">${esc(e.title || 'أخصائية')} · <span class="num">${esc(e.code || '')}</span></div>
          </div>
          <span class="pill pill-${e.is_active ? 'green' : 'neutral'} no-dot">${e.is_active ? 'على رأس العمل' : 'موقوفة'}</span>
        </div>
        <div class="ec-meta">
          ${showComp ? `<span class="chip">${icon('percent', 12)} عمولة: ${esc(compLabel)}</span>` : ''}
          ${e.phone ? `<span class="chip num">${icon('phone', 12)} ${esc(e.phone)}</span>` : ''}
          <span class="chip">${icon('sparkles', 12)} ${svcNames.length} خدمة</span>
        </div>
        <div class="ec-shifts">${(e.shifts || []).length ? e.shifts.slice().sort((a, b) => a.weekday - b.weekday).map((s) => `<span class="shift-chip">${SHIFT_LABELS[s.weekday]} <span class="num">${s.start_time}–${s.end_time}</span></span>`).join('') : '<span class="small muted">لا توجد شيفتات محددة</span>'}</div>
        ${showStats && e.stats ? `<div class="ec-stats">
          <div><b class="num">${money(e.stats.month_revenue, false)}</b><span>إيراد الشهر (ج.م)</span></div>
          <div><b class="num">${fmtNum(e.stats.month_services)}</b><span>خدمة منجزة</span></div>
          <div><b class="num">${showComp && e.stats.month_commission !== null ? money(e.stats.month_commission, false) : '—'}</b><span>عمولة الشهر (ج.م)</span></div>
        </div>` : ''}
        <div class="ec-foot">
          <div class="avatar-stack" title="${esc(svcNames.join('، '))}">${(e.service_ids || []).slice(0, 6).map(() => '').length ? svcNames.slice(0, 4).map((n) => `<span class="chip" style="font-size:10.5px">${esc(n.split(' ').slice(0, 2).join(' '))}</span>`).join('') : '<span class="tiny muted">لم تُسند خدمات</span>'}</div>
          ${can('employees.manage') ? `<button class="btn btn-ghost btn-sm" data-edit="${e.id}">${icon('edit', 14)} تعديل</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    listEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const emp = emps.find((x) => x.id === Number(b.dataset.edit));
      if (emp) openEmpModal(emp);
    }));
  }

  function openEmpModal(emp) {
    const isEdit = !!emp;
    const svcList = (services?.services || []).filter((s) => s.is_active || (emp?.service_ids || []).includes(s.id));
    const cats = services?.categories || [];
    const shiftMap = new Map((emp?.shifts || []).map((s) => [s.weekday, s]));
    const defaultStart = '10:00', defaultEnd = '18:00';
    const m = openModal({
      title: isEdit ? `تعديل أخصائية: ${emp.full_name}` : 'إضافة أخصائية جديدة', en: 'Team', size: 'lg',
      body: `<div class="form-grid">
        <div class="field"><label>الاسم الكامل <span class="req">*</span></label><input class="input" id="ef-name" value="${esc(emp?.full_name || '')}" placeholder="مثال: موظفة تجريبية"></div>
        <div class="field"><label>المسمى / التخصص</label><input class="input" id="ef-title" value="${esc(emp?.title || '')}" placeholder="مثال: خبيرة شعر"></div>
        <div class="field"><label>رقم الموبايل</label><input class="input" id="ef-phone" value="${esc(emp?.phone || '')}" placeholder="01xxxxxxxxx" inputmode="tel"></div>
        <div class="field"><label>لون التمييز في التقويم</label>
          <div class="color-swatches" id="ef-colors">${COLORS.map((c) => `<button type="button" class="color-swatch ${((emp?.color || COLORS[0]).toLowerCase() === c.toLowerCase()) ? 'active' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>
          <input type="hidden" id="ef-color" value="${esc(emp?.color || COLORS[0])}">
        </div>
        ${showComp ? `
        <div class="field"><label>نوع العمولة</label>
          <select class="select" id="ef-ctype">
            <option value="percent" ${!emp || emp.commission_type === 'percent' ? 'selected' : ''}>نسبة مئوية من صافي الخدمة</option>
            <option value="fixed" ${emp?.commission_type === 'fixed' ? 'selected' : ''}>مبلغ ثابت لكل خدمة</option>
            <option value="none" ${emp?.commission_type === 'none' ? 'selected' : ''}>بدون عمولة</option>
          </select>
        </div>
        <div class="field"><label id="ef-cval-lbl">قيمة العمولة</label>
          <div class="input-suffix"><input class="input" id="ef-cval" type="number" min="0" step="0.01" value="${emp?.commission_value ?? 20}"><span id="ef-cval-suf">%</span></div>
          <div class="hint">تُحسب العمولة تلقائياً على بنود الخدمات بعد الخصم (BR-04)، ولا تُحسب على الباقات أو المنتجات.</div>
        </div>
        <div class="field"><label>الراتب الأساسي الشهري (ج.م)</label><div class="input-suffix"><input class="input" id="ef-salary" type="number" min="0" step="50" value="${emp?.base_salary ?? 0}"><span>ج.م</span></div></div>
        ` : ''}
        <div class="field"><label class="check"><input type="checkbox" id="ef-active" ${!emp || emp.is_active ? 'checked' : ''}> <span>على رأس العمل (تظهر في شاشة الحجز)</span></label></div>
        <div class="field span-full"><label>شيفتات العمل الأسبوعية</label>
          <div style="border:1px solid var(--line);border-radius:12px;padding:6px 12px;background:#FCFAF6">
            ${SHIFT_LABELS.map((lbl, idx) => {
              const s = shiftMap.get(idx);
              return `<div class="shift-row" data-day="${idx}">
                <label class="check"><input type="checkbox" class="sh-on" ${s ? 'checked' : ''}></label>
                <span class="shift-day">${lbl}</span>
                <input type="time" class="sh-start" value="${s?.start_time || defaultStart}" ${s ? '' : 'disabled'}>
                <span class="muted">إلى</span>
                <input type="time" class="sh-end" value="${s?.end_time || defaultEnd}" ${s ? '' : 'disabled'}>
              </div>`;
            }).join('')}
          </div>
        </div>
        <div class="field span-full"><label>الخدمات المؤهلة لها</label>
          <div class="svc-check-grid" id="ef-svcs">
            ${cats.map((c) => {
              const items = svcList.filter((s) => s.category_id === c.id);
              if (!items.length) return '';
              return `<div class="span-full" style="grid-column:1/-1"><div class="tiny muted" style="margin:4px 0 2px">${esc(c.name)}</div></div>` + items.map((s) => `<label class="check"><input type="checkbox" value="${s.id}" ${(emp?.service_ids || []).includes(s.id) ? 'checked' : ''}> <span>${esc(s.name)}</span></label>`).join('');
            }).join('')}
          </div>
        </div>
        <div class="form-error span-full hidden" id="ef-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="ef-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إضافة الأخصائية'}</button>`
    });
    const modal = m.el, errEl = qs('#ef-err', modal);
    modal.querySelectorAll('#ef-colors [data-color]').forEach((b) => b.addEventListener('click', () => {
      modal.querySelectorAll('#ef-colors [data-color]').forEach((x) => x.classList.toggle('active', x === b));
      qs('#ef-color', modal).value = b.dataset.color;
    }));
    modal.querySelectorAll('.shift-row').forEach((row) => {
      const cb = row.querySelector('.sh-on'), st = row.querySelector('.sh-start'), en = row.querySelector('.sh-end');
      cb.addEventListener('change', () => { st.disabled = !cb.checked; en.disabled = !cb.checked; });
    });
    const ctype = qs('#ef-ctype', modal);
    if (ctype) {
      const sync = () => {
        const t = ctype.value;
        qs('#ef-cval-lbl', modal).textContent = t === 'percent' ? 'نسبة العمولة (%)' : t === 'fixed' ? 'مبلغ العمولة لكل خدمة (ج.م)' : 'قيمة العمولة';
        qs('#ef-cval-suf', modal).textContent = t === 'percent' ? '%' : 'ج.م';
        qs('#ef-cval', modal).disabled = t === 'none';
      };
      ctype.addEventListener('change', sync); sync();
    }
    modal.querySelector('.modal-foot [data-close]').addEventListener('click', () => m.close());
    qs('#ef-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const shifts = [];
      modal.querySelectorAll('.shift-row').forEach((row) => {
        if (row.querySelector('.sh-on').checked) shifts.push({ weekday: Number(row.dataset.day), start_time: row.querySelector('.sh-start').value, end_time: row.querySelector('.sh-end').value });
      });
      const body = {
        full_name: qs('#ef-name', modal).value.trim(), title: qs('#ef-title', modal).value.trim(), phone: qs('#ef-phone', modal).value.trim(),
        color: qs('#ef-color', modal).value, is_active: qs('#ef-active', modal).checked, shifts,
        service_ids: qsa('#ef-svcs input:checked', modal).map((i) => Number(i.value))
      };
      if (showComp && ctype) {
        body.commission_type = ctype.value;
        body.commission_value = ctype.value === 'none' ? 0 : Number(qs('#ef-cval', modal).value || 0);
        body.base_salary = Number(qs('#ef-salary', modal).value || 0);
      }
      if (body.full_name.length < 2) { errEl.textContent = 'اكتبي اسم الأخصائية بالكامل.'; errEl.classList.remove('hidden'); return; }
      const shiftMin = (t) => { const [h, m] = String(t || '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
      for (const s of shifts) {
        const endEff = shiftMin(s.end_time) === 0 ? 1440 : shiftMin(s.end_time); // 00:00 = منتصف الليل
        if (!s.start_time || !s.end_time || shiftMin(s.start_time) >= endEff) { errEl.textContent = `مواعيد شيفت ${SHIFT_LABELS[s.weekday]} غير صحيحة — وقت البداية لازم يكون قبل النهاية (ونهاية 00:00 تعني منتصف الليل).`; errEl.classList.remove('hidden'); return; }
      }
      setLoading(ev.currentTarget, true);
      try {
        if (isEdit) await api.patch(`/api/employees/${emp.id}`, body);
        else await api.post('/api/employees', body);
        toast(isEdit ? 'تم تحديث بيانات الأخصائية' : 'تمت إضافة الأخصائية', 'success');
        m.close();
        await load();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  function exportCsv() {
    if (!emps) return;
    const rows = [['الكود', 'الاسم', 'التخصص', 'الموبايل', 'الحالة', 'الشيفتات', 'عدد الخدمات', ...(showComp ? ['نوع العمولة', 'قيمة العمولة', 'الراتب الأساسي'] : [])]];
    for (const e of emps) rows.push([e.code, e.full_name, e.title || '', e.phone || '', e.is_active ? 'على رأس العمل' : 'موقوفة', (e.shifts || []).map((s) => `${SHIFT_LABELS[s.weekday]} ${s.start_time}-${s.end_time}`).join(' | '), (e.service_ids || []).length, ...(showComp ? [e.commission_type, e.commission_value, e.base_salary] : [])]);
    downloadCSV(`royal-beauty-team-${todayStr()}.csv`, rows);
  }

  await load();
}

function debounced(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
