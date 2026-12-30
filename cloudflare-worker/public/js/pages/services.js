// Services — menu management
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading, debounce, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtNum, avatarHtml, downloadCSV, todayStr } from '../format.js';

export async function render(el) {
  let data = null, employees = [], error = null;
  let cat = 'all', search = '';

  el.innerHTML = `${pageHead('الخدمات والقائمة', 'إدارة قائمة الخدمات: الأسعار، المدة، الأخصائيات المؤهلات والمستهلكات المستخدمة في كل جلسة.', `
      <button class="btn btn-ghost" id="sv-export">${icon('download', 16)} تصدير CSV</button>
      ${can('services.manage') ? `<button class="btn btn-ghost" id="sv-catalog" title="إضافة التصنيفات والخدمات والباقات الافتراضية">${icon('sparkles', 16)} الكتالوج الافتراضي</button>` : ''}
      ${can('services.manage') ? `<button class="btn btn-primary" id="sv-new">${icon('plus', 16)} خدمة جديدة</button>` : ''}`, 'Royal Services')}
    <div class="cat-tabs" id="sv-cats"></div>
    <div class="card"><div class="card-body">
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="sv-search" placeholder="ابحثي باسم الخدمة…"></div>
        <span class="small muted" id="sv-count"></span>
      </div>
      <div id="sv-list">${loadingBlock()}</div>
    </div></div>`;

  const applySearch = debounce((value) => { if (!qs('#sv-search')) return; search = value.trim(); paint(); }, 200);
  qs('#sv-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
  qs('#sv-export').addEventListener('click', exportCsv);
  qs('#sv-new')?.addEventListener('click', () => openServiceModal(null));
  qs('#sv-catalog')?.addEventListener('click', restoreCatalog);

  async function load() {
    error = null;
    qs('#sv-list').innerHTML = loadingBlock();
    try {
      [data, employees] = await Promise.all([api.get('/api/services'), api.get('/api/employees')]);
    } catch (e) { error = e; }
    paint();
  }

  const catName = (id) => data?.categories.find((c) => c.id === id)?.name || '—';
  const empById = (id) => employees.find((e) => e.id === id);

  function filtered() {
    let list = data.services || [];
    if (cat !== 'all') list = list.filter((s) => s.category_id === Number(cat));
    if (search) { const q = search.toLowerCase(); list = list.filter((s) => s.name.toLowerCase().includes(q) || String(s.description || '').toLowerCase().includes(q)); }
    return list;
  }

  function paintCats() {
    const wrap = qs('#sv-cats');
    if (!data) { wrap.innerHTML = ''; return; }
    const counts = {};
    for (const s of data.services) counts[s.category_id] = (counts[s.category_id] || 0) + 1;
    wrap.innerHTML = `<button class="cat-pill ${cat === 'all' ? 'active' : ''}" data-cat="all">كل الخدمات <span class="num">(${data.services.length})</span></button>` +
      data.categories.map((c) => `<button class="cat-pill ${String(cat) === String(c.id) ? 'active' : ''}" data-cat="${c.id}">${esc(c.name)} <span class="num">(${counts[c.id] || 0})</span></button>`).join('');
    wrap.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { cat = b.dataset.cat; paintCats(); paint(); }));
  }

  function paint() {
    paintCats();
    const listEl = qs('#sv-list'), countEl = qs('#sv-count');
    if (error) { listEl.innerHTML = errorBlock(error.message, 'sv-retry'); countEl.textContent = ''; qs('#sv-retry')?.addEventListener('click', load); return; }
    const list = filtered();
    countEl.textContent = `${list.length} خدمة`;
    if (!list.length) {
      listEl.innerHTML = emptyState('sparkles', 'لا توجد خدمات', 'لم يتم العثور على خدمات مطابقة للبحث أو التصنيف.',
        can('services.manage') ? `<button class="btn btn-primary btn-sm" id="sv-empty-new">${icon('plus', 15)} خدمة جديدة</button>` : '');
      qs('#sv-empty-new')?.addEventListener('click', () => openServiceModal(null));
      return;
    }
    listEl.innerHTML = `<div class="svc-admin-grid">${list.map((s) => {
      const emps = (s.employee_ids || []).map(empById).filter(Boolean);
      const cons = s.consumables || [];
      return `<div class="svc-admin-card ${s.is_active ? '' : 'inactive'}" data-id="${s.id}">
        <div class="sac-top">
          <div><b>${esc(s.name)}</b><div class="small muted mt-4">${icon('layers', 12)} ${esc(catName(s.category_id))}</div></div>
          <span class="sac-price num">${money(s.price)}</span>
        </div>
        <div class="sac-desc">${s.description ? esc(s.description) : 'بدون وصف'}</div>
        <div class="sac-chips">
          <span class="chip">${icon('clock', 12)} ${s.duration_min} دقيقة</span>
          ${s.buffer_min > 0 ? `<span class="chip">${icon('timer', 12)} تنظيف ${s.buffer_min} د</span>` : ''}
          <span class="pill pill-${s.is_active ? 'green' : 'neutral'} no-dot">${s.is_active ? 'متاحة للحجز' : 'متوقفة'}</span>
        </div>
        <div>
          <div class="tiny muted mb-4">الأخصائيات المؤهلات (${emps.length})</div>
          <div class="svc-emps" style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
            ${emps.length ? `<div class="avatar-stack">${emps.slice(0, 5).map((e) => avatarHtml(e.full_name, e.color, 'sm')).join('')}</div><span class="small muted">${emps.map((e) => esc(e.full_name.split(' ')[0])).join('، ')}</span>` : '<span class="small red">لا توجد أخصائية مؤهلة!</span>'}
          </div>
        </div>
        ${cons.length ? `<div><div class="tiny muted mb-4">المستهلكات لكل جلسة</div><div class="sac-chips">${cons.map((c) => `<span class="chip">${esc(c.product_name)} × ${c.qty}</span>`).join('')}</div></div>` : ''}
        <div class="sac-foot">
          <span class="tiny muted num">${esc(s.code || '')}</span>
          ${can('services.manage') ? `<button class="btn btn-ghost btn-sm" data-edit="${s.id}">${icon('edit', 14)} تعديل</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    listEl.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
      const svc = data.services.find((x) => x.id === Number(b.dataset.edit));
      if (svc) openServiceModal(svc);
    }));
  }

  function openServiceModal(svc) {
    const isEdit = !!svc;
    const cats = data.categories;
    const consumables = [];
    // We need products for consumables select: load via API when modal opens
    const m = openModal({
      title: isEdit ? `تعديل خدمة: ${svc.name}` : 'خدمة جديدة', en: 'Service', size: 'lg',
      body: `<div class="form-grid">
        <div class="field span-2"><label>اسم الخدمة <span class="req">*</span></label><input class="input" id="sf-name" value="${esc(svc?.name || '')}" placeholder="مثال: قص وتصفيف شعر"></div>
        <div class="field"><label>التصنيف <span class="req">*</span></label>
          <div class="cat-inline">
            <select class="select" id="sf-cat">${cats.map((c) => `<option value="${c.id}" ${svc && svc.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
            <button type="button" class="btn btn-ghost cat-add-btn" id="sf-cat-add" title="إضافة تصنيف جديد">${icon('plus', 16)}</button>
          </div>
          <div class="cat-inline-new hidden" id="sf-cat-new">
            <input class="input" id="sf-cat-name" placeholder="اسم التصنيف الجديد (مثال: العناية بالشعر)">
            <button type="button" class="btn btn-primary btn-sm" id="sf-cat-save">إضافة</button>
            <button type="button" class="btn btn-ghost btn-sm" id="sf-cat-cancel">إلغاء</button>
          </div>
          ${cats.length ? '' : '<div class="hint">لا توجد تصنيفات بعد — اضغطي + لإضافة أول تصنيف، أو استعيدي الكتالوج الافتراضي من زر «الكتالوج» أعلى الصفحة.</div>'}
        </div>
        <div class="field"><label>السعر (ج.م) <span class="req">*</span></label><input class="input" id="sf-price" type="number" min="1" step="0.01" value="${svc?.price ?? ''}" placeholder="0.00"></div>
        <div class="field"><label>المدة (دقيقة) <span class="req">*</span></label><input class="input" id="sf-dur" type="number" min="10" step="5" value="${svc?.duration_min ?? 45}"></div>
        <div class="field"><label>وقت التنظيف/الفاصل (دقيقة)</label><input class="input" id="sf-buf" type="number" min="0" step="5" value="${svc?.buffer_min ?? 10}"><div class="hint">وقت إضافي لمنع تداخل الحجوزات بعد الجلسة (BR-01).</div></div>
        <div class="field span-2"><label>الوصف</label><input class="input" id="sf-desc" value="${esc(svc?.description || '')}" placeholder="وصف مختصر يظهر للأخصائيات"></div>
        <div class="field span-2"><label class="check"><input type="checkbox" id="sf-active" ${!svc || svc.is_active ? 'checked' : ''}> <span>الخدمة متاحة للحجز (تظهر في شاشة الحجز ونقطة البيع)</span></label></div>
        <div class="field span-2"><label>الأخصائيات المؤهلات <span class="req">*</span></label>
          <div class="svc-check-grid" id="sf-emps">${employees.filter((e) => e.is_active).map((e) => `<label class="check"><input type="checkbox" value="${e.id}" ${svc?.employee_ids?.includes(e.id) ? 'checked' : ''}> ${avatarHtml(e.full_name, e.color, 'sm')} <span>${esc(e.full_name)} <span class="muted tiny">· ${esc(e.title || '')}</span></span></label>`).join('')}</div>
        </div>
        <div class="field span-2"><label>المستهلكات المستخدمة في الجلسة</label>
          <div id="sf-cons"></div>
          <button type="button" class="btn btn-ghost btn-sm mt-8" id="sf-add-con">${icon('plus', 14)} إضافة مستهلك</button>
          <div class="hint">تُخصم الكميات تلقائياً من المخزون عند إتمام الجلسة / إصدار الفاتورة (BR-05).</div>
        </div>
        <div class="form-error span-2 hidden" id="sf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="sf-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إضافة الخدمة'}</button>`
    });
    const modal = m.el;
    const consWrap = qs('#sf-cons', modal);
    const errEl = qs('#sf-err', modal);
    let consumableProducts = [];
    api.get('/api/inventory/products', { kind: 'consumable' }).then((r) => {
      consumableProducts = Array.isArray(r) ? r : (r.products || []);
      for (const c of (svc?.consumables || [])) consumables.push({ product_id: c.product_id, qty: c.qty });
      paintCons();
    }).catch(() => { paintCons(); });

    function paintCons() {
      if (!consumables.length) { consWrap.innerHTML = '<div class="small muted">لا توجد مستهلكات مرتبطة بهذه الخدمة.</div>'; return; }
      consWrap.innerHTML = consumables.map((c, i) => `<div class="consumable-row" data-i="${i}">
        <select class="select" data-f="product_id">${consumableProducts.map((p) => `<option value="${p.id}" ${Number(p.id) === Number(c.product_id) ? 'selected' : ''}>${esc(p.name)} (${esc(p.unit || '')})</option>`).join('')}</select>
        <input class="input" data-f="qty" type="number" min="0.01" step="0.5" value="${c.qty}">
        <button type="button" class="icon-btn" data-remove-con="${i}" title="حذف">${icon('trash', 15)}</button>
      </div>`).join('');
      consWrap.querySelectorAll('[data-remove-con]').forEach((b) => b.addEventListener('click', () => { consumables.splice(Number(b.dataset.removeCon), 1); paintCons(); }));
      consWrap.querySelectorAll('.consumable-row').forEach((row) => {
        row.querySelector('[data-f="product_id"]').addEventListener('change', (e) => { consumables[Number(row.dataset.i)].product_id = Number(e.target.value); });
        row.querySelector('[data-f="qty"]').addEventListener('input', (e) => { consumables[Number(row.dataset.i)].qty = Number(e.target.value); });
      });
    }
    qs('#sf-add-con', modal).addEventListener('click', () => {
      if (!consumableProducts.length) { toast('لا توجد منتجات من نوع «مستهلك» في المخزون — أضيفيها من صفحة المخزون أولاً', 'error'); return; }
      consumables.push({ product_id: consumableProducts[0].id, qty: 1 }); paintCons();
    });

    // ---- Quick-add a category from inside the service modal ----
    const catSelect = qs('#sf-cat', modal);
    const catAddBtn = qs('#sf-cat-add', modal);
    const catNew = qs('#sf-cat-new', modal);
    const catNameInput = qs('#sf-cat-name', modal);
    const catSaveBtn = qs('#sf-cat-save', modal);
    catAddBtn?.addEventListener('click', () => {
      catNew.classList.remove('hidden');
      catNameInput.focus();
    });
    qs('#sf-cat-cancel', modal)?.addEventListener('click', () => {
      catNew.classList.add('hidden');
      catNameInput.value = '';
    });
    async function submitNewCategory() {
      const name = catNameInput.value.trim();
      if (name.length < 2) { toast('اكتبي اسم التصنيف (حرفان على الأقل)', 'error'); catNameInput.focus(); return; }
      setLoading(catSaveBtn, true);
      try {
        const created = await api.post('/api/service-categories', { name });
        const cat = { id: created.id, name: created.name || name };
        if (!data.categories.some((c) => c.id === cat.id)) data.categories.push(cat);
        catSelect.innerHTML = data.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
        catSelect.value = String(cat.id);
        catNew.classList.add('hidden');
        catNameInput.value = '';
        toast('تمت إضافة التصنيف', 'success');
      } catch (e) {
        toast(e.message || 'تعذّر إضافة التصنيف', 'error');
      } finally {
        setLoading(catSaveBtn, false);
      }
    }
    catSaveBtn?.addEventListener('click', submitNewCategory);
    catNameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitNewCategory(); } });

    modal.querySelector('.modal-foot [data-close]').addEventListener('click', () => m.close());
    qs('#sf-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const employee_ids = qsa('#sf-emps input:checked', modal).map((i) => Number(i.value));
      const body = {
        name: qs('#sf-name', modal).value.trim(),
        category_id: Number(qs('#sf-cat', modal).value),
        price: Number(qs('#sf-price', modal).value),
        duration_min: Number(qs('#sf-dur', modal).value),
        buffer_min: Number(qs('#sf-buf', modal).value),
        description: qs('#sf-desc', modal).value.trim(),
        is_active: qs('#sf-active', modal).checked,
        employee_ids,
        consumables: consumables.map((c) => ({ product_id: Number(c.product_id), qty: Number(c.qty) })).filter((c) => c.product_id > 0)
      };
      if (body.name.length < 2) { errEl.textContent = 'اكتبي اسم الخدمة.'; errEl.classList.remove('hidden'); return; }
      if (!body.category_id) { errEl.textContent = 'اختاري التصنيف من القائمة، أو أضيفي تصنيفًا جديدًا بالزر + بجانب التصنيف.'; errEl.classList.remove('hidden'); return; }
      if (!(body.price > 0)) { errEl.textContent = 'اكتبي سعراً صحيحاً أكبر من صفر.'; errEl.classList.remove('hidden'); return; }
      if (body.is_active && !employee_ids.length) { errEl.textContent = 'اختاري أخصائية واحدة على الأقل مؤهلة للخدمة.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true);
      try {
        if (isEdit) await api.patch(`/api/services/${svc.id}`, body);
        else await api.post('/api/services', body);
        toast(isEdit ? 'تم تحديث الخدمة بنجاح' : 'تمت إضافة الخدمة بنجاح', 'success');
        m.close();
        await load();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  async function restoreCatalog() {
    const ok = await confirmDialog({
      title: 'استعادة الكتالوج الافتراضي',
      message: 'سيتم إضافة التصنيفات والخدمات والباقات الافتراضية (نفس قائمة البداية). العناصر الموجودة بالفعل بنفس الاسم لن تتكرر، ولن يتم المساس بالعملاء أو الفواتير أو الموظفات. الخدمات المستعادة بدون ربط بأخصائيات — يمكنك ربطهن من تعديل كل خدمة.',
      confirmText: 'إضافة الكتالوج',
      cancelText: 'إلغاء'
    });
    if (!ok) return;
    const btn = qs('#sv-catalog');
    setLoading(btn, true);
    try {
      const r = await api.post('/api/services/restore-catalog', {});
      toast(`تمت الإضافة: ${r.services_added ?? 0} خدمة و${r.packages_added ?? 0} باقة و${r.categories_added ?? 0} تصنيف جديد`, 'success');
      await load();
    } catch (e) {
      toast(e.message || 'تعذّرت استعادة الكتالوج', 'error');
    } finally {
      setLoading(btn, false);
    }
  }

  function exportCsv() {
    if (!data) return;
    const rows = [['الكود', 'الخدمة', 'التصنيف', 'المدة (دقيقة)', 'الفاصل', 'السعر', 'الحالة', 'الأخصائيات المؤهلات', 'المستهلكات']];
    for (const s of data.services) rows.push([
      s.code || '', s.name, catName(s.category_id), s.duration_min, s.buffer_min, s.price, s.is_active ? 'متاحة' : 'متوقفة',
      (s.employee_ids || []).map((id) => empById(id)?.full_name || '').join('، '),
      (s.consumables || []).map((c) => `${c.product_name} × ${c.qty}`).join('، ')
    ]);
    downloadCSV(`royal-beauty-services-${todayStr()}.csv`, rows);
  }

  await load();
}
