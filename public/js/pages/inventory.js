// Inventory — products, stock levels & movements
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading, debounce } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtDate, fmtTime, fmtDateTime, fmtNum, downloadCSV, todayStr, MOVE_TYPES } from '../format.js';

export async function render(el) {
  let products = null, moves = null, error = null;
  const st = { tab: 'products', search: '', kind: 'all', cat: 'all', status: 'all', mvType: 'all', mvProduct: 'all' };

  el.innerHTML = `${pageHead('المخزون', 'متابعة المنتجات المعروضة للبيع والمستهلكات الداخلية: الأرصدة، حد إعادة الطلب، الصلاحية وحركات المخزون.', `
      <button class="btn btn-ghost" id="in-export">${icon('download', 16)} تصدير CSV</button>
      ${can('inventory.manage') ? `<button class="btn btn-primary" id="in-new">${icon('plus', 16)} منتج جديد</button>` : ''}`, 'Royal Inventory')}
    <div class="stock-summary" id="in-summary"></div>
    <div class="card">
      <div class="tabs" id="in-tabs">
        <button class="tab active" data-tab="products">${icon('box', 15)} المنتجات والأرصدة</button>
        <button class="tab" data-tab="moves">${icon('activity', 15)} حركات المخزون</button>
      </div>
      <div class="card-body" id="in-body">${loadingBlock()}</div>
    </div>`;

  qsa('#in-tabs .tab').forEach((b) => b.addEventListener('click', () => {
    st.tab = b.dataset.tab; qsa('#in-tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); paintTab();
  }));
  qs('#in-new')?.addEventListener('click', () => openProductModal(null));
  qs('#in-export').addEventListener('click', exportCsv);

  async function load() {
    error = null;
    try {
      [products, moves] = await Promise.all([api.get('/api/inventory/products'), api.get('/api/inventory/movements', { limit: 300 })]);
    } catch (e) { error = e; }
    paintSummary(); paintTab();
  }

  function paintSummary() {
    const wrap = qs('#in-summary');
    if (error || !products) { wrap.innerHTML = ''; return; }
    const costValue = products.reduce((s, p) => s + Number(p.stock_qty || 0) * Number(p.cost_price || 0), 0);
    const low = products.filter((p) => p.low && !p.out && p.is_active).length;
    const out = products.filter((p) => p.out && p.is_active).length;
    const exp = products.filter((p) => p.expiring_soon || p.expired).length;
    wrap.innerHTML = `
      <div class="mini-stat"><span class="ms-ic">${icon('box', 18)}</span><div><b class="num">${fmtNum(products.length)}</b><span>منتج مسجّل · ${products.filter((p) => p.kind === 'retail').length} للبيع · ${products.filter((p) => p.kind === 'consumable').length} مستهلك</span></div></div>
      <div class="mini-stat"><span class="ms-ic" style="background:var(--green-soft);color:var(--green)">${icon('wallet', 18)}</span><div><b class="num">${money(costValue)}</b><span>قيمة المخزون الحالية بسعر التكلفة</span></div></div>
      <div class="mini-stat"><span class="ms-ic" style="background:var(--amber-soft);color:var(--amber)">${icon('alert', 18)}</span><div><b class="num">${low + out}</b><span>تحت حد إعادة الطلب · <span class="red">${out} نافذ</span></span></div></div>
      <div class="mini-stat"><span class="ms-ic" style="background:var(--red-soft);color:var(--red)">${icon('calendar', 18)}</span><div><b class="num">${exp}</b><span>قريبة انتهاء الصلاحية (30 يوم) أو منتهية</span></div></div>`;
  }

  function paintTab() {
    const body = qs('#in-body');
    if (error) { body.innerHTML = errorBlock(error.message, 'in-retry'); qs('#in-retry')?.addEventListener('click', load); return; }
    if (!products) { body.innerHTML = loadingBlock(); return; }
    if (st.tab === 'products') paintProducts(); else paintMoves();
  }

  function categories() { return [...new Set(products.map((p) => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar')); }

  function paintProducts() {
    const body = qs('#in-body');
    const cats = categories();
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="in-search" placeholder="ابحثي بالاسم أو الكود أو الباركود…" value="${esc(st.search)}"></div>
        <select class="select" id="in-kind" style="width:auto;min-width:130px"><option value="all">كل الأنواع</option><option value="retail" ${st.kind === 'retail' ? 'selected' : ''}>منتجات للبيع</option><option value="consumable" ${st.kind === 'consumable' ? 'selected' : ''}>مستهلكات خدمة</option></select>
        <select class="select" id="in-cat" style="width:auto;min-width:130px"><option value="all">كل التصنيفات</option>${cats.map((c) => `<option value="${esc(c)}" ${st.cat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <select class="select" id="in-status" style="width:auto;min-width:140px">
          <option value="all">كل الحالات</option><option value="low" ${st.status === 'low' ? 'selected' : ''}>تحت حد الطلب</option><option value="out" ${st.status === 'out' ? 'selected' : ''}>نافذ</option><option value="exp" ${st.status === 'exp' ? 'selected' : ''}>قريبة الانتهاء</option><option value="ok" ${st.status === 'ok' ? 'selected' : ''}>سليمة</option>
        </select>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="in-count"></span>
      </div>
      <div id="in-table"></div>`;
    const applySearch = debounce((value) => { if (!qs('#in-search')) return; st.search = value.trim(); paintProductRows(); }, 200);
    qs('#in-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
    qs('#in-kind').addEventListener('change', (e) => { st.kind = e.target.value; paintProductRows(); });
    qs('#in-cat').addEventListener('change', (e) => { st.cat = e.target.value; paintProductRows(); });
    qs('#in-status').addEventListener('change', (e) => { st.status = e.target.value; paintProductRows(); });
    paintProductRows();
  }

  function paintProductRows() {
    const wrap = qs('#in-table'), countEl = qs('#in-count');
    if (!wrap) return;
    let list = products.slice();
    if (st.kind !== 'all') list = list.filter((p) => p.kind === st.kind);
    if (st.cat !== 'all') list = list.filter((p) => p.category === st.cat);
    if (st.status === 'low') list = list.filter((p) => p.low && !p.out && p.is_active);
    else if (st.status === 'out') list = list.filter((p) => p.out && p.is_active);
    else if (st.status === 'exp') list = list.filter((p) => p.expiring_soon || p.expired);
    else if (st.status === 'ok') list = list.filter((p) => !p.out && !p.low && !p.expiring_soon && !p.expired && p.is_active);
    if (st.search) { const q = st.search.toLowerCase(); list = list.filter((p) => p.name.toLowerCase().includes(q) || String(p.sku || '').toLowerCase().includes(q) || String(p.barcode || '').toLowerCase().includes(q)); }
    countEl.textContent = `${list.length} منتج`;
    if (!list.length) {
      wrap.innerHTML = emptyState('box', 'لا توجد منتجات مطابقة', 'جرّبي تغيير عوامل التصفية أو أضيفي منتجاً جديداً.',
        can('inventory.manage') ? `<button class="btn btn-primary btn-sm" id="in-empty-new">${icon('plus', 15)} منتج جديد</button>` : '');
      qs('#in-empty-new')?.addEventListener('click', () => openProductModal(null));
      return;
    }
    wrap.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>المنتج</th><th>النوع</th><th>الرصيد</th><th>التكلفة</th><th>سعر البيع</th><th>الصلاحية</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${list.map((p) => {
        const qty = Number(p.stock_qty || 0), reorder = Number(p.reorder_level || 0);
        const pct = reorder > 0 ? Math.min(100, Math.round((qty / reorder) * 50)) : (qty > 0 ? 100 : 0);
        const rowCls = p.out && p.is_active ? 'out-row' : (p.low && p.is_active ? 'low-row' : '');
        const stockCls = p.out ? 'out' : (p.low ? 'low' : '');
        return `<tr class="${rowCls}">
          <td><div class="bold">${esc(p.name)}</div><div class="cell-sub"><span class="num ltr">${esc(p.sku || '')}</span>${p.barcode ? ` · <span class="ltr num">${esc(p.barcode)}</span>` : ''}${p.category ? ` · ${esc(p.category)}` : ''}</div></td>
          <td><span class="kind-chip"><span class="kind-dot" style="background:${p.kind === 'retail' ? 'var(--blue)' : 'var(--gold)'}"></span>${p.kind === 'retail' ? 'للبيع' : 'مستهلك خدمة'}</span></td>
          <td><b class="num" style="font-size:14.5px">${fmtNum(qty)}</b> <span class="small muted">${esc(p.unit || '')}</span>
            <div class="progress-stock ${stockCls}"><span style="width:${pct}%"></span></div>
            <div class="cell-sub">حد الطلب: ${fmtNum(reorder)}</div></td>
          <td class="num">${p.cost_price ? money(p.cost_price) : '—'}</td>
          <td class="num">${p.kind === 'retail' && p.sale_price ? `<b>${money(p.sale_price)}</b>` : '<span class="muted">—</span>'}</td>
          <td class="num">${p.expiry_date ? `<span class="${p.expired ? 'red bold' : (p.expiring_soon ? 'bold' : '')}">${esc(fmtDate(p.expiry_date))}</span>${p.expired ? '<div class="cell-sub red">منتهي الصلاحية</div>' : (p.expiring_soon ? '<div class="cell-sub">قريب الانتهاء</div>' : '')}` : '<span class="muted">—</span>'}</td>
          <td><div style="display:flex;gap:4px;flex-wrap:wrap">
            ${!p.is_active ? '<span class="pill pill-neutral no-dot">موقوف</span>' : p.out ? '<span class="pill pill-red no-dot">نافد</span>' : (p.low ? '<span class="pill pill-amber no-dot">تحت الحد</span>' : '<span class="pill pill-green no-dot">متوفر</span>')}
            ${p.expired ? '<span class="pill pill-red no-dot">صلاحية منتهية</span>' : (p.expiring_soon ? '<span class="pill pill-amber no-dot">قريب الانتهاء</span>' : '')}
          </div></td>
          <td class="text-left"><div style="display:inline-flex;gap:4px;flex-wrap:wrap;justify-content:flex-end">
            <button class="btn btn-ghost btn-sm" data-moves="${p.id}" title="حركة مخزون">${icon('activity', 14)} <span class="hide-sm">حركة</span></button>
            ${can('inventory.manage') ? `<button class="btn btn-ghost btn-sm" data-edit="${p.id}">${icon('edit', 14)} تعديل</button>` : ''}
          </div></td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    wrap.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openProductModal(products.find((p) => p.id === Number(b.dataset.edit)))));
    wrap.querySelectorAll('[data-moves]').forEach((b) => b.addEventListener('click', () => openMoveModal(products.find((p) => p.id === Number(b.dataset.moves)))));
  }

  function paintMoves() {
    const body = qs('#in-body');
    const listM = moves || [];
    body.innerHTML = `
      <div class="toolbar">
        <select class="select" id="mv-product" style="width:auto;min-width:190px;max-width:280px"><option value="all">كل المنتجات</option>${products.map((p) => `<option value="${p.id}" ${String(st.mvProduct) === String(p.id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <select class="select" id="mv-type" style="width:auto;min-width:140px"><option value="all">كل أنواع الحركة</option>${Object.entries(MOVE_TYPES).map(([k, v]) => `<option value="${k}" ${st.mvType === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="mv-count"></span>
      </div>
      <div id="mv-table"></div>`;
    qs('#mv-product').addEventListener('change', (e) => { st.mvProduct = e.target.value; paintMoveRows(); });
    qs('#mv-type').addEventListener('change', (e) => { st.mvType = e.target.value; paintMoveRows(); });
    paintMoveRows();
  }

  function paintMoveRows() {
    const wrap = qs('#mv-table'); if (!wrap) return;
    let list = (moves || []).slice();
    if (st.mvProduct !== 'all') list = list.filter((m) => m.product_id === Number(st.mvProduct));
    if (st.mvType !== 'all') list = list.filter((m) => m.type === st.mvType);
    qs('#mv-count').textContent = `${list.length} حركة`;
    if (!list.length) { wrap.innerHTML = emptyState('activity', 'لا توجد حركات مخزون', 'ستظهر هنا كل عمليات الشراء والتسوية والبيع والاستهلاك.'); return; }
    const typePill = (t) => {
      const cls = t === 'purchase' || t === 'opening' || t === 'refund_return' ? 'green' : t === 'sale' ? 'blue' : t === 'service_consumption' ? 'gold' : t === 'adjustment' ? 'amber' : t === 'purchase_return' ? 'red' : 'neutral';
      return `<span class="pill pill-${cls} no-dot">${esc(MOVE_TYPES[t] || t)}</span>`;
    };
    wrap.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>التاريخ</th><th>المنتج</th><th>نوع الحركة</th><th>الكمية</th><th>تكلفة الوحدة</th><th>المرجع</th><th>بواسطة</th><th>ملاحظات</th></tr></thead>
      <tbody>${list.map((m) => {
        const pos = Number(m.qty) > 0;
        return `<tr>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(m.created_at, false))}<div class="cell-sub">${esc(fmtTime(m.created_at))}</div></td>
          <td class="bold">${esc(m.product_name)}</td>
          <td>${typePill(m.type)}</td>
          <td class="num bold ${pos ? 'green' : 'red'}" style="color:${pos ? 'var(--green)' : 'var(--red)'}">${pos ? '+' : ''}${fmtNum(m.qty)} <span class="small muted">${esc(m.unit || '')}</span></td>
          <td class="num">${m.unit_cost != null ? money(m.unit_cost) : '<span class="muted">—</span>'}</td>
          <td class="num small">${esc(m.reference || '—')}</td>
          <td class="small">${esc(m.user_name || '—')}</td>
          <td class="small muted">${esc(m.notes || '—')}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function openProductModal(p) {
    const isEdit = !!p;
    const mh = openModal({
      title: isEdit ? `تعديل منتج: ${p.name}` : 'منتج جديد', en: 'Inventory', size: 'lg',
      body: `<div class="form-grid">
        <div class="field span-2"><label>اسم المنتج <span class="req">*</span></label><input class="input" id="pf-name" value="${esc(p?.name || '')}" placeholder="مثال: سيروم فيتامين سي"></div>
        <div class="field"><label>النوع <span class="req">*</span></label><select class="select" id="pf-kind">
          <option value="retail" ${(!p || p.kind === 'retail') ? 'selected' : ''}>منتج للبيع (يُباع في نقطة البيع)</option>
          <option value="consumable" ${p?.kind === 'consumable' ? 'selected' : ''}>مستهلك خدمة (يُخصم تلقائياً مع الخدمات)</option>
        </select></div>
        <div class="field"><label>التصنيف</label><input class="input" id="pf-cat" value="${esc(p?.category || '')}" placeholder="مثال: العناية بالبشرة" list="pf-cats"><datalist id="pf-cats">${categories().map((c) => `<option value="${esc(c)}">`).join('')}</datalist></div>
        <div class="field"><label>كود المنتج (SKU)</label><input class="input ltr" id="pf-sku" value="${esc(p?.sku || '')}" placeholder="يُولّد تلقائياً إذا تُرك فارغاً"></div>
        <div class="field"><label>الباركود</label><input class="input ltr" id="pf-barcode" value="${esc(p?.barcode || '')}" placeholder="اختياري"></div>
        <div class="field"><label>الوحدة</label><input class="input" id="pf-unit" value="${esc(p?.unit || '')}" placeholder="قطعة / عبوة / أنبوبة / مل"></div>
        <div class="field"><label>سعر التكلفة (ج.م)</label><div class="input-suffix"><input class="input" id="pf-cost" type="number" min="0" step="0.01" value="${p?.cost_price ?? 0}"><span>ج.م</span></div></div>
        <div class="field" id="pf-sale-field"><label>سعر البيع للعميلات (ج.م) <span class="req">*</span></label><div class="input-suffix"><input class="input" id="pf-sale" type="number" min="0" step="0.01" value="${p?.sale_price ?? ''}" placeholder="0.00"><span>ج.م</span></div></div>
        <div class="field" id="pf-open-field"><label>الرصيد الافتتاحي</label><input class="input" id="pf-open" type="number" min="0" step="0.5" value="0"><div class="hint">سيُسجّل كحركة «رصيد افتتاحي» في سجل المخزون.</div></div>
        <div class="field"><label>حد إعادة الطلب</label><input class="input" id="pf-reorder" type="number" min="0" step="1" value="${p?.reorder_level ?? 5}"><div class="hint">عند الوصول لهذا الرصيد يظهر تنبيه «تحت الحد».</div></div>
        <div class="field"><label>تاريخ الصلاحية</label><input class="input" id="pf-expiry" type="date" value="${esc(p?.expiry_date || '')}"></div>
        <div class="field"><label class="check" style="margin-top:22px"><input type="checkbox" id="pf-active" ${!p || p.is_active ? 'checked' : ''}> <span>المنتج نشط ومتاح للاستخدام/البيع</span></label></div>
        <div class="form-error span-2 hidden" id="pf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="pf-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إضافة المنتج'}</button>`
    });
    const m = mh.el;
    const errEl = qs('#pf-err', m);
    const kindSel = qs('#pf-kind', m);
    const syncKind = () => {
      const k = kindSel.value;
      qs('#pf-sale-field', m).style.display = k === 'retail' ? '' : 'none';
      if (!isEdit) qs('#pf-open-field', m).style.display = '';
      const unit = qs('#pf-unit', m);
      if (!unit.value) unit.placeholder = k === 'retail' ? 'قطعة' : 'عبوة';
    };
    kindSel.addEventListener('change', syncKind); syncKind();
    m.querySelector('.modal-foot [data-close]').addEventListener('click', () => mh.close());
    qs('#pf-save', m).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const body = {
        name: qs('#pf-name', m).value.trim(), kind: kindSel.value, sku: qs('#pf-sku', m).value.trim(), barcode: qs('#pf-barcode', m).value.trim(),
        category: qs('#pf-cat', m).value.trim(), unit: qs('#pf-unit', m).value.trim(), cost_price: Number(qs('#pf-cost', m).value || 0),
        sale_price: Number(qs('#pf-sale', m).value || 0), reorder_level: Number(qs('#pf-reorder', m).value || 0),
        expiry_date: qs('#pf-expiry', m).value || null, is_active: qs('#pf-active', m).checked
      };
      if (body.name.length < 2) { errEl.textContent = 'اكتبي اسم المنتج.'; errEl.classList.remove('hidden'); return; }
      if (body.kind === 'retail' && !(body.sale_price > 0)) { errEl.textContent = 'اكتبي سعر بيع أكبر من صفر للمنتجات المعروضة للبيع.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true);
      try {
        if (isEdit) await api.patch(`/api/inventory/products/${p.id}`, body);
        else {
          body.opening_qty = Number(qs('#pf-open', m).value || 0);
          await api.post('/api/inventory/products', body);
        }
        toast(isEdit ? 'تم تحديث المنتج' : 'تمت إضافة المنتج للمخزون', 'success');
        mh.close();
        await load();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  function openMoveModal(p) {
    if (!p) return;
    const mh = openModal({
      title: `حركة مخزون: ${p.name}`, subtitle: `الرصيد الحالي: ${fmtNum(p.stock_qty)} ${p.unit || ''} · التكلفة: ${money(p.cost_price)}`, en: 'Stock Movement',
      body: `<div class="form-grid">
        <div class="field span-2"><label>نوع الحركة <span class="req">*</span></label><select class="select" id="mf-type">
          <option value="purchase">شراء / توريد مخزون (+)</option>
          <option value="adjustment">تسوية جرد (+ أو −)</option>
        </select></div>
        <div class="field"><label>الكمية <span class="req">*</span></label><input class="input" id="mf-qty" type="number" step="0.5" placeholder="${p.kind === 'retail' ? 'مثال: 12' : 'مثال: 5'}"><div class="hint" id="mf-qty-hint">أدخلي كمية موجبة للإضافة، أو سالبة للخصم (في التسوية).</div></div>
        <div class="field" id="mf-cost-field"><label>تكلفة الوحدة (ج.م)</label><div class="input-suffix"><input class="input" id="mf-cost" type="number" min="0" step="0.01" value="${p.cost_price ?? 0}"><span>ج.م</span></div><div class="hint">تُحدّث سعر تكلفة المنتج تلقائياً.</div></div>
        <div class="field" id="mf-exp-field"><label>تاريخ الصلاحية الجديد</label><input class="input" id="mf-exp" type="date"><div class="hint">اتركيه فارغاً للإبقاء على التاريخ الحالي.</div></div>
        <div class="field span-2"><label>ملاحظات / سبب التسوية <span class="req" id="mf-notes-req" style="display:none">*</span></label><input class="input" id="mf-notes" placeholder="مثال: فاتورة توريد رقم 1520 — المورد شركة النور"></div>
        <div class="notice span-2" id="mf-preview">${icon('info', 16)}<div>سيصبح الرصيد الجديد: <b class="num">${fmtNum(p.stock_qty)}</b> ${esc(p.unit || '')}</div></div>
        <div class="form-error span-2 hidden" id="mf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="mf-save">${icon('check', 16)} تسجيل الحركة</button>`
    });
    const m = mh.el;
    const errEl = qs('#mf-err', m), typeSel = qs('#mf-type', m), qtyIn = qs('#mf-qty', m);
    const sync = () => {
      const isPur = typeSel.value === 'purchase';
      qs('#mf-cost-field', m).style.display = isPur ? '' : 'none';
      qs('#mf-exp-field', m).style.display = isPur ? '' : 'none';
      qs('#mf-notes-req', m).style.display = isPur ? 'none' : '';
      qs('#mf-qty-hint', m).textContent = isPur ? 'كمية موجبة تُضاف إلى الرصيد.' : 'موجبة لإضافة رصيد، سالبة لخصم رصيد (مثال: -2 تالف).';
      const q = Number(qtyIn.value || 0);
      const nv = Number(p.stock_qty || 0) + q;
      qs('#mf-preview', m).innerHTML = `${icon('info', 16)}<div>سيصبح الرصيد الجديد: <b class="num">${fmtNum(nv)}</b> ${esc(p.unit || '')}${nv < 0 ? ' — <b class="red">غير ممكن: الرصيد لا يكفي</b>' : ''}</div>`;
    };
    typeSel.addEventListener('change', sync); qtyIn.addEventListener('input', sync); sync();
    m.querySelector('.modal-foot [data-close]').addEventListener('click', () => mh.close());
    qs('#mf-save', m).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const type = typeSel.value, qty = Number(qtyIn.value || 0);
      const body = { product_id: p.id, type, qty, notes: qs('#mf-notes', m).value.trim() };
      if (!qty) { errEl.textContent = 'أدخلي كمية صحيحة (غير صفر).'; errEl.classList.remove('hidden'); return; }
      if (type === 'adjustment' && !body.notes) { errEl.textContent = 'اكتبي سبب التسوية.'; errEl.classList.remove('hidden'); return; }
      if (type === 'purchase') { body.unit_cost = Number(qs('#mf-cost', m).value || 0); if (qs('#mf-exp', m).value) body.expiry_date = qs('#mf-exp', m).value; }
      setLoading(ev.currentTarget, true);
      try {
        const res = await api.post('/api/inventory/movements', body);
        toast(`تم تسجيل الحركة — الرصيد الجديد ${fmtNum(res.stock_qty)} ${p.unit || ''}`, 'success');
        mh.close();
        await load();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  function exportCsv() {
    if (!products) return;
    const rows = [['SKU', 'الاسم', 'النوع', 'التصنيف', 'الوحدة', 'الرصيد', 'حد إعادة الطلب', 'سعر التكلفة', 'سعر البيع', 'تاريخ الصلاحية', 'الحالة']];
    for (const p of products) rows.push([p.sku, p.name, p.kind === 'retail' ? 'للبيع' : 'مستهلك', p.category || '', p.unit || '', p.stock_qty, p.reorder_level, p.cost_price, p.sale_price, p.expiry_date || '', !p.is_active ? 'موقوف' : p.out ? 'نافد' : p.low ? 'تحت الحد' : 'متوفر']);
    downloadCSV(`royal-beauty-inventory-${todayStr()}.csv`, rows);
  }

  await load();
}
