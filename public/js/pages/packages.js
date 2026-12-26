// Packages — definitions & sold packages
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading, debounce } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtDate, fmtNum, todayStr, addDaysStr, downloadCSV } from '../format.js';

const PKG_STATUS = { active: ['نشطة', 'green'], exhausted: ['مستهلكة بالكامل', 'neutral'], expired: ['منتهية الصلاحية', 'amber'] };

export async function render(el, ctx) {
  let pkgs = null, sold = null, services = [], error = null;
  let tab = ['defs', 'sold'].includes(ctx.query.tab) ? ctx.query.tab : 'defs';
  const st = { status: 'all', search: '' };
  const canManage = can('packages.manage');

  el.innerHTML = `${pageHead('الباقات', 'باقات الجلسات المسبقة الدفع: تعريف الباقات وأسعارها وصلاحيتها، ومتابعة الباقات المبيعة ورصيد جلسات كل عميلة.', `
      <button class="btn btn-ghost" id="pk-export">${icon('download', 16)} تصدير الباقات المبيعة</button>
      ${canManage ? `<button class="btn btn-primary" id="pk-new">${icon('plus', 16)} باقة جديدة</button>` : ''}`, 'Royal Packages')}
    <div class="card">
      <div class="tabs" id="pk-tabs">
        <button class="tab ${tab === 'defs' ? 'active' : ''}" data-tab="defs">${icon('package', 15)} تعريفات الباقات</button>
        <button class="tab ${tab === 'sold' ? 'active' : ''}" data-tab="sold">${icon('users', 15)} الباقات المبيعة</button>
      </div>
      <div class="card-body" id="pk-body">${loadingBlock()}</div>
    </div>`;

  qsa('#pk-tabs .tab').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; qsa('#pk-tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); paintTab(); }));
  qs('#pk-new')?.addEventListener('click', () => openPkgModal(null));
  qs('#pk-export').addEventListener('click', exportCsv);

  async function load() {
    error = null;
    qs('#pk-body').innerHTML = loadingBlock();
    try {
      const tasks = [api.get('/api/packages')];
      tasks.push(can('packages.view') ? api.get('/api/packages/sold') : Promise.resolve([]));
      tasks.push(api.get('/api/services').catch(() => ({ services: [] })));
      const [p, s, sv] = await Promise.all(tasks);
      pkgs = p; sold = s; services = sv.services || [];
    } catch (e) { error = e; }
    paintTab();
  }

  function paintTab() {
    const body = qs('#pk-body');
    if (error) { body.innerHTML = errorBlock(error.message, 'pk-retry'); qs('#pk-retry')?.addEventListener('click', load); return; }
    if (!pkgs) { body.innerHTML = loadingBlock(); return; }
    if (tab === 'defs') paintDefs(); else paintSold();
  }

  /* -------- Definitions -------- */
  function paintDefs() {
    const body = qs('#pk-body');
    if (!pkgs.length) {
      body.innerHTML = emptyState('package', 'لا توجد باقات معرّفة', 'أنشئي باقات جلسات مسبقة الدفع (مثل باقة العروس أو باقة الليزر) لتُباع من نقطة البيع.',
        canManage ? `<button class="btn btn-primary btn-sm" id="pk-empty-new">${icon('plus', 15)} باقة جديدة</button>` : '');
      qs('#pk-empty-new')?.addEventListener('click', () => openPkgModal(null));
      return;
    }
    body.innerHTML = `<div class="pkg-grid">${pkgs.map((p) => {
      const saving = p.list_value - p.price;
      const pct = p.list_value > 0 ? Math.round((saving / p.list_value) * 100) : 0;
      return `<div class="pkg-admin-card ${p.is_active ? '' : 'inactive'}" data-id="${p.id}">
        <div class="pac-top">
          <div><b>${esc(p.name)}</b>${p.description ? `<div class="small muted mt-4">${esc(p.description)}</div>` : ''}</div>
          <div class="pac-price"><span class="price num">${money(p.price)}</span>${saving > 0 ? `<span class="list num">${money(p.list_value)}</span>` : ''}</div>
        </div>
        <div class="sac-chips">
          ${saving > 0 ? `<span class="pill pill-green no-dot">توفير ${money(saving)} (${pct}%)</span>` : ''}
          <span class="chip">${icon('clock', 12)} صالحة ${p.validity_days} يوم</span>
          <span class="chip">${icon('sparkles', 12)} ${p.total_sessions} جلسة</span>
          <span class="pill pill-${p.is_active ? 'green' : 'neutral'} no-dot">${p.is_active ? 'متاحة للبيع' : 'موقوفة'}</span>
        </div>
        <div class="pac-items">
          ${p.items.map((it) => `<span class="pac-item">${esc(it.service_name)} <b class="num">× ${it.sessions}</b></span>`).join('')}
        </div>
        <div class="ec-foot">
          <span class="small muted">${icon('users', 13)} بيعت ${p.sold_count} مرة${p.sold_count ? ` · قيمة ${money(p.sold_count * p.price)}` : ''}</span>
          ${canManage ? `<button class="btn btn-ghost btn-sm" data-edit="${p.id}">${icon('edit', 14)} تعديل</button>` : ''}
        </div>
      </div>`;
    }).join('')}</div>`;
    body.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openPkgModal(pkgs.find((p) => p.id === Number(b.dataset.edit)))));
  }

  function openPkgModal(pkg) {
    const isEdit = !!pkg;
    const items = (pkg?.items || []).map((it) => ({ service_id: it.service_id, sessions: it.sessions }));
    const svcOpts = (sid) => services.filter((s) => s.is_active || s.id === sid).map((s) => `<option value="${s.id}" ${s.id === sid ? 'selected' : ''}>${esc(s.name)} — ${money(s.price)}</option>`).join('');
    const mh = openModal({
      title: isEdit ? `تعديل باقة: ${pkg.name}` : 'باقة جديدة', en: 'Package', size: 'lg',
      subtitle: 'الباقات المبيعة سابقاً تحتفظ بأسعارها وبياناتها كما هي؛ التعديل يسري على البيع الجديد فقط.',
      body: `<div class="form-grid">
        <div class="field span-2"><label>اسم الباقة <span class="req">*</span></label><input class="input" id="kf-name" value="${esc(pkg?.name || '')}" placeholder="مثال: باقة العروس الملكية"></div>
        <div class="field span-2"><label>الوصف</label><input class="input" id="kf-desc" value="${esc(pkg?.description || '')}" placeholder="وصف مختصر يظهر في نقطة البيع"></div>
        <div class="field"><label>سعر البيع (ج.م) <span class="req">*</span></label><div class="input-suffix"><input class="input" id="kf-price" type="number" min="1" step="1" value="${pkg?.price ?? ''}" placeholder="0"><span>ج.م</span></div><div class="hint" id="kf-listhint"></div></div>
        <div class="field"><label>مدة الصلاحية (أيام) <span class="req">*</span></label><input class="input" id="kf-valid" type="number" min="1" step="1" value="${pkg?.validity_days ?? 90}"></div>
        <div class="field span-2"><label class="check"><input type="checkbox" id="kf-active" ${!pkg || pkg.is_active ? 'checked' : ''}> <span>الباقة متاحة للبيع في نقطة البيع</span></label></div>
        <div class="field span-2"><label>جلسات الباقة <span class="req">*</span></label>
          <div id="kf-items"></div>
          <button type="button" class="btn btn-ghost btn-sm mt-8" id="kf-add-item">${icon('plus', 14)} إضافة خدمة للباقة</button>
          <div class="hint">مجموع قيمة الجلسات منفردة: <b id="kf-listval" class="num">0 ج.م</b> — عند البيع تُخصم جلسة واحدة فقط لكل جلسة تُستهلك من رصيد الباقة (BR-08).</div>
        </div>
        <div class="form-error span-2 hidden" id="kf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="kf-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إنشاء الباقة'}</button>`
    });
    const m = mh.el, errEl = qs('#kf-err', m);
    const wrap = qs('#kf-items', m);
    function paintItems() {
      if (!items.length) { wrap.innerHTML = '<div class="small muted" style="padding:8px 0">لم تُضف خدمات بعد.</div>'; syncHint(); return; }
      wrap.innerHTML = items.map((it, i) => `<div class="pkg-item-row" data-i="${i}">
        <select class="select" data-f="service_id">${svcOpts(Number(it.service_id))}</select>
        <input class="input" data-f="sessions" type="number" min="1" step="1" value="${it.sessions}" title="عدد الجلسات">
        <button type="button" class="icon-btn" data-remove="${i}" title="حذف">${icon('trash', 15)}</button>
      </div>`).join('') + '<div class="tiny muted">الخانة الصغيرة = عدد الجلسات</div>';
      wrap.querySelectorAll('.pkg-item-row').forEach((row) => {
        row.querySelector('[data-f="service_id"]').addEventListener('change', (e) => { items[Number(row.dataset.i)].service_id = Number(e.target.value); syncHint(); });
        row.querySelector('[data-f="sessions"]').addEventListener('input', (e) => { items[Number(row.dataset.i)].sessions = Number(e.target.value); syncHint(); });
      });
      wrap.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => { items.splice(Number(b.dataset.remove), 1); paintItems(); }));
      syncHint();
    }
    function syncHint() {
      let listVal = 0, totalSess = 0;
      for (const it of items) {
        const s = services.find((x) => x.id === Number(it.service_id));
        if (s) listVal += Number(s.price) * Number(it.sessions || 0);
        totalSess += Number(it.sessions || 0);
      }
      const price = Number(qs('#kf-price', m).value || 0);
      qs('#kf-listval', m).textContent = money(listVal);
      const hint = qs('#kf-listhint', m);
      if (price > 0 && listVal > 0) {
        const diff = listVal - price;
        hint.textContent = diff > 0 ? `قيمة الجلسات ${money(listVal)} — العميلة توفّر ${money(diff)} (${Math.round((diff / listVal) * 100)}%) · ${totalSess} جلسة` : `قيمة الجلسات ${money(listVal)} · ${totalSess} جلسة`;
      } else hint.textContent = `${totalSess} جلسة إجمالاً`;
    }
    qs('#kf-price', m).addEventListener('input', syncHint);
    qs('#kf-add-item', m).addEventListener('click', () => {
      const used = new Set(items.map((it) => Number(it.service_id)));
      const next = services.find((s) => s.is_active && !used.has(s.id)) || services.find((s) => !used.has(s.id));
      if (!next) { toast('كل الخدمات مضافة بالفعل أو لا توجد خدمات متاحة', 'error'); return; }
      items.push({ service_id: next.id, sessions: 1 }); paintItems();
    });
    paintItems();
    m.querySelector('.modal-foot [data-close]').addEventListener('click', () => mh.close());
    qs('#kf-save', m).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const body = {
        name: qs('#kf-name', m).value.trim(), description: qs('#kf-desc', m).value.trim(),
        price: Number(qs('#kf-price', m).value), validity_days: Number(qs('#kf-valid', m).value),
        is_active: qs('#kf-active', m).checked,
        items: items.map((it) => ({ service_id: Number(it.service_id), sessions: Math.round(Number(it.sessions) || 0) }))
      };
      if (body.name.length < 2) { errEl.textContent = 'اكتبي اسم الباقة.'; errEl.classList.remove('hidden'); return; }
      if (!(body.price > 0)) { errEl.textContent = 'اكتبي سعر بيع أكبر من صفر.'; errEl.classList.remove('hidden'); return; }
      if (!body.items.length) { errEl.textContent = 'أضيفي خدمة واحدة على الأقل للباقة.'; errEl.classList.remove('hidden'); return; }
      if (body.items.some((it) => !(it.sessions >= 1))) { errEl.textContent = 'عدد الجلسات لازم يكون 1 على الأقل.'; errEl.classList.remove('hidden'); return; }
      if (new Set(body.items.map((it) => it.service_id)).size !== body.items.length) { errEl.textContent = 'لا يمكن تكرار نفس الخدمة داخل الباقة — اجمعي الجلسات في سطر واحد.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true);
      try {
        if (isEdit) await api.patch(`/api/packages/${pkg.id}`, body); else await api.post('/api/packages', body);
        toast(isEdit ? 'تم تحديث الباقة' : 'تم إنشاء الباقة بنجاح', 'success');
        mh.close();
        await load();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  /* -------- Sold -------- */
  function paintSold() {
    const body = qs('#pk-body');
    if (!sold) sold = [];
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="ps-search" placeholder="ابحثي باسم العميلة أو الباقة…" value="${esc(st.search)}"></div>
        <div class="segmented gold" id="ps-status">
          <button data-s="all" class="${st.status === 'all' ? 'active' : ''}">الكل (${sold.length})</button>
          <button data-s="active" class="${st.status === 'active' ? 'active' : ''}">نشطة (${sold.filter((x) => x.effective_status === 'active').length})</button>
          <button data-s="exhausted" class="${st.status === 'exhausted' ? 'active' : ''}">مستهلكة (${sold.filter((x) => x.effective_status === 'exhausted').length})</button>
          <button data-s="expired" class="${st.status === 'expired' ? 'active' : ''}">منتهية (${sold.filter((x) => x.effective_status === 'expired').length})</button>
        </div>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="ps-count"></span>
      </div>
      <div id="ps-table"></div>`;
    const applySearch = debounce((value) => { if (!qs('#ps-search')) return; st.search = value.trim(); paintSoldRows(); }, 200);
    qs('#ps-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
    qsa('#ps-status button').forEach((b) => b.addEventListener('click', () => { st.status = b.dataset.s; qsa('#ps-status button').forEach((x) => x.classList.toggle('active', x === b)); paintSoldRows(); }));
    paintSoldRows();
  }

  function paintSoldRows() {
    const wrap = qs('#ps-table'); if (!wrap) return;
    let list = sold.slice();
    if (st.status !== 'all') list = list.filter((x) => x.effective_status === st.status);
    if (st.search) { const q = st.search.toLowerCase(); list = list.filter((x) => String(x.customer_name || '').toLowerCase().includes(q) || String(x.name || '').toLowerCase().includes(q)); }
    qs('#ps-count').textContent = `${list.length} باقة`;
    if (!list.length) { wrap.innerHTML = emptyState('package', 'لا توجد باقات مبيعة', 'عند بيع باقة من نقطة البيع ستظهر هنا مع رصيد جلسات العميلة.'); return; }
    wrap.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>العميلة</th><th>الباقة</th><th>تاريخ الشراء</th><th>تنتهي في</th><th>المدفوع</th><th>الجلسات المستخدمة</th><th>الحالة</th><th>الفاتورة</th></tr></thead>
      <tbody>${list.map((x) => {
        const [lbl, cls] = PKG_STATUS[x.effective_status] || [x.effective_status, 'neutral'];
        const soon = x.effective_status === 'active' && x.expires_at && x.expires_at <= addDaysStr(todayStr(), 14);
        return `<tr>
          <td><a href="#/customers/${x.customer_id}" class="bold">${esc(x.customer_name || '—')}</a><div class="cell-sub num ltr">${esc(x.customer_phone || '')}</div></td>
          <td><b>${esc(x.name)}</b><div class="cell-sub">${(x.items || []).map((it) => `${esc(it.service_name)}: <span class="num">${it.used_sessions}/${it.total_sessions}</span>`).join(' · ')}</div></td>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(String(x.purchased_at || '').slice(0, 10)))}</td>
          <td class="num" style="white-space:nowrap">${x.expires_at ? `<span class="${x.effective_status === 'expired' ? 'red bold' : (soon ? 'bold' : '')}">${esc(fmtDate(x.expires_at))}</span>${soon ? '<div class="cell-sub">قريبة الانتهاء</div>' : ''}` : '—'}</td>
          <td class="num bold">${money(x.paid_amount)}</td>
          <td>
            ${(x.items || []).map((it) => {
              const pct = it.total_sessions ? Math.round((it.used_sessions / it.total_sessions) * 100) : 0;
              return `<div style="display:flex;align-items:center;gap:6px;margin-bottom:3px"><span class="small" style="min-width:90px">${esc(it.service_name)}</span><div class="progress" style="flex:1;max-width:90px"><span style="width:${pct}%"></span></div><span class="small muted num">${it.used_sessions}/${it.total_sessions}</span></div>`;
            }).join('')}
          </td>
          <td><span class="pill pill-${cls} no-dot">${lbl}</span><div class="cell-sub num">متبقي ${x.remaining} من ${x.total_sessions}</div></td>
          <td class="num small">${esc(x.invoice_number || '—')}</td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
  }

  function exportCsv() {
    if (!sold) { toast('افتحي تبويب «الباقات المبيعة» أولاً', 'error'); return; }
    const rows = [['العميلة', 'الموبايل', 'الباقة', 'تاريخ الشراء', 'تنتهي في', 'المدفوع', 'إجمالي الجلسات', 'المتبقي', 'الحالة', 'الفاتورة', 'تفاصيل الجلسات']];
    for (const x of sold) rows.push([x.customer_name || '', x.customer_phone || '', x.name, String(x.purchased_at || '').slice(0, 10), x.expires_at || '', x.paid_amount, x.total_sessions, x.remaining, (PKG_STATUS[x.effective_status] || [x.effective_status])[0], x.invoice_number || '', (x.items || []).map((it) => `${it.service_name} ${it.used_sessions}/${it.total_sessions}`).join(' | ')]);
    downloadCSV(`royal-beauty-sold-packages-${todayStr()}.csv`, rows);
  }

  await load();
}
