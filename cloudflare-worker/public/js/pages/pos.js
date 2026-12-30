// Royal Checkout — POS & invoice issuance
import { api, uid } from '../api.js';
import { store, can } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, toast, toastError, setLoading, openModal, emptyState, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, money, fmtTime, fmtDate, todayStr, avatarHtml, METHODS, APP_STATUS
} from '../format.js';
import { chooseCustomerModal, openInvoiceModal, invStatusPill } from '../shared.js';

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export async function render(el, ctx) {
  let S;
  try {
    const [catalog, employees] = await Promise.all([api.get('/api/pos/catalog'), api.get('/api/employees')]);
    S = {
      catalog, employees: employees.filter((e) => e.is_active),
      customer: null, appointment: null, existingInvoice: null, packageItems: [], registerOpen: true,
      tab: 'services', search: '',
      cart: [], invDiscType: 'percent', invDiscValue: '', discountReason: '',
      payments: [{ method: 'cash', amount: '', reference: '' }],
      allowCredit: false, notes: '', requestId: uid(), submitting: false, approval: null
    };
    // Initial context loads after local helper functions are initialized below.
  } catch (e) {
    el.innerHTML = `<div class="card card-pad">${errorBlock(e.message)}</div>`;
    return;
  }

  let keySeq = 0;
  const employees_all = () => Array.isArray(S?.employees) ? S.employees : [];
  const svcById = (id) => (S?.catalog?.services || []).find((s) => s.id === Number(id)) || null;
  const empById = (id) => employees_all().find((e) => e.id === Number(id)) || null;
  const pkgById = (id) => (S?.catalog?.packages || []).find((p) => p.id === Number(id)) || null;
  const prodById = (id) => (S?.catalog?.products || []).find((p) => p.id === Number(id)) || null;

  await loadInitialContext();

  async function loadInitialContext() {
    const { appointment, customer } = ctx.query;
    if (appointment) {
      applyContext(await api.get('/api/pos/context', { appointment_id: appointment }));
      const ap = S.appointment;
      if (ap) {
        for (const it of ap.items) {
          const s = svcById(it.service_id);
          if (!s) continue;
          S.cart.push(mkServiceLine(it.service_id, { unit_price: s.price, employee_id: it.employee_id, appointment_item_id: it.id }));
        }
      }
    } else if (customer) {
      applyContext(await api.get('/api/pos/context', { customer_id: customer }));
    }
  }
  function applyContext(c) {
    S.customer = c.customer || null;
    S.packageItems = c.package_items || [];
    S.registerOpen = !!c.register?.open;
    if ('appointment' in c) {
      S.appointment = c.appointment && !c.appointment_invoice ? c.appointment : null;
      S.existingInvoice = c.appointment_invoice || null;
    }
  }
  async function refreshContextCustomer() {
    if (!S.customer) return;
    try {
      const c = await api.get('/api/pos/context', { customer_id: S.customer.id });
      S.packageItems = c.package_items || [];
      S.registerOpen = !!c.register?.open;
    } catch { /* ignore */ }
  }

  /* ---------------- shell ---------------- */
  el.innerHTML = `
    ${pageHead('الكاشير وإصدار الفواتير', 'اخدمي العميلة، أضيفي الخدمات والمنتجات والباقات، وحصّلي المبلغ — كل شيء يُسجَّل في الخزنة والمخزون تلقائيًا.',
      `<span id="pos-reg-chip"></span><button class="btn btn-ghost" id="pos-clear">${icon('trash', 15)} تفريغ السلة</button>`, 'Royal Checkout')}
    <div id="pos-banner" class="mb-12"></div>
    <div class="pos-layout">
      <section class="pos-catalog card">
        <div class="pos-context" id="pos-context"></div>
        <div class="pos-tabs-row">
          <div class="segmented gold" id="pos-tabs">
            <button data-tab="services" class="active">${icon('sparkles', 14)} الخدمات</button>
            <button data-tab="packages">${icon('package', 14)} الباقات</button>
            <button data-tab="products">${icon('bag', 14)} المنتجات</button>
          </div>
          <div class="input-group grow pos-search">${icon('search', 15)}<input class="input input-sm" id="pos-search" placeholder="ابحثي بالاسم…" autocomplete="off"></div>
        </div>
        <div id="pos-pkgstrip"></div>
        <div class="pos-grid" id="pos-grid"></div>
      </section>
      <aside class="pos-cart card" id="pos-cart"></aside>
    </div>`;

  qs('#pos-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.tab = b.dataset.tab;
    qs('#pos-tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    renderGrid();
  });
  qs('#pos-search').addEventListener('input', (e) => { S.search = e.target.value; renderGrid(); });
  qs('#pos-clear').addEventListener('click', async () => {
    if (!S.cart.length) return;
    if (await confirmDialog({ title: 'تفريغ السلة', message: 'سيتم حذف كل البنود والمدفوعات من الفاتورة الحالية. هل تريدين المتابعة؟', confirmText: 'تفريغ', danger: true })) resetCart(false);
  });
  qs('#pos-grid').addEventListener('click', onGridClick);
  qs('#pos-pkgstrip').addEventListener('click', onPkgStripClick);
  qs('#pos-context').addEventListener('click', onContextClick);
  qs('#pos-banner').addEventListener('click', (e) => {
    if (e.target.closest('[data-banner-inv]')) openInvoiceModal(S.existingInvoice.id, { onChanged: refreshAll });
  });
  qs('#pos-cart').addEventListener('click', onCartClick);
  qs('#pos-cart').addEventListener('change', onCartChange);
  qs('#pos-cart').addEventListener('input', (e) => {
    if (e.target.id === 'pos-notes') S.notes = e.target.value;
    if (e.target.id === 'pos-disc-reason') S.discountReason = e.target.value;
  });

  /* ---------------- line helpers ---------------- */
  function mkServiceLine(serviceId, extra = {}) {
    const s = svcById(serviceId);
    return {
      key: 'c' + (++keySeq), item_type: 'service', ref_id: serviceId, name: s?.name || extra.name || 'خدمة',
      unit_price: extra.unit_price ?? s?.price ?? 0, qty: 1, employee_id: extra.employee_id || null, discount_amount: 0,
      redemption_item_id: extra.redemption_item_id || null, appointment_item_id: extra.appointment_item_id || null,
      pkg_label: extra.pkg_label || null
    };
  }
  function addProduct(p) {
    const inCart = S.cart.filter((x) => x.item_type === 'product' && x.ref_id === p.id).reduce((s, x) => s + Number(x.qty), 0);
    if (inCart + 1 > Number(p.stock_qty)) { toast(`المخزون غير كافٍ من «${p.name}» — المتاح ${p.stock_qty}`, 'error'); return; }
    const ex = S.cart.find((x) => x.item_type === 'product' && x.ref_id === p.id);
    if (ex) ex.qty += 1;
    else S.cart.push({ key: 'c' + (++keySeq), item_type: 'product', ref_id: p.id, name: p.name, unit_price: Number(p.sale_price), qty: 1, discount_amount: 0, stock: Number(p.stock_qty) });
    renderCart();
  }
  function addPackage(p) {
    if (!S.customer) { toast('بيع الباقات يتطلب اختيار العميلة أولًا', 'error'); chooseCustomer(); return; }
    const ex = S.cart.find((x) => x.item_type === 'package' && x.ref_id === p.id);
    if (ex) ex.qty += 1;
    else S.cart.push({ key: 'c' + (++keySeq), item_type: 'package', ref_id: p.id, name: p.name, unit_price: Number(p.price), qty: 1, discount_amount: 0 });
    renderCart();
  }
  function addRedemption(pi) {
    if (S.cart.some((x) => x.redemption_item_id === pi.id)) { toast('هذه الجلسة مضافة بالفعل في الفاتورة', 'info', 2200); return; }
    S.cart.push(mkServiceLine(pi.service_id, { employee_id: null, redemption_item_id: pi.id, unit_price: 0, pkg_label: `${pi.package_name} (متبقي ${pi.remaining})` }));
    renderCart();
  }

  /* ---------------- renderers ---------------- */
  function renderRegChip() {
    const c = qs('#pos-reg-chip'); if (!c) return;
    c.innerHTML = S.registerOpen ? `<span class="pill pill-green">${icon('wallet', 13)} الخزنة مفتوحة</span>` : `<a class="pill pill-red" href="#/finance" style="cursor:pointer">${icon('lock', 13)} الخزنة مغلقة — افتحيها</a>`;
  }
  function renderBanner() {
    const b = qs('#pos-banner'); if (!b) return;
    const items = [];
    if (S.existingInvoice) items.push(`<div class="notice info">${icon('receipt', 16)}<div class="grow"><b>هذا الحجز صدرت له فاتورة بالفعل:</b> ${esc(S.existingInvoice.number)} ${invStatusPill(S.existingInvoice.status)} — أي عملية جديدة ستكون فاتورة مستقلة.</div><button class="btn btn-ghost btn-sm" data-banner-inv>${icon('receipt', 14)} عرض الفاتورة</button></div>`);
    if (S.appointment) {
      const a = S.appointment;
      items.push(`<div class="pos-linked"><span class="pill pill-gold no-dot">${icon('calendar', 13)} مرتبطة بالحجز ${esc(a.code)}</span><span class="small">${esc(a.customer.full_name)} · ${esc(fmtDate(String(a.start_at).slice(0, 10), false))} · ${esc(fmtTime(a.start_at))}</span>${Number(a.deposit_total) > 0 ? `<span class="chip">عربون مطبق: ${money(a.deposit_total)}</span>` : ''}<button class="btn-link" id="pos-unlink">${icon('x', 12)} فك الارتباط</button></div>`);
    }
    if (!S.registerOpen) items.push(`<div class="notice">${icon('lock', 16)}<div>الخزنة مغلقة حاليًا — لا يمكن تحصيل المدفوعات. يمكنكِ إصدار فاتورة آجلة للعميلة، أو <a href="#/finance" style="text-decoration:underline;font-weight:600">فتح الخزنة من شاشة المالية</a>.</div></div>`);
    b.innerHTML = items.join('');
    qs('#pos-unlink', b)?.addEventListener('click', () => {
      S.appointment = null;
      S.cart = S.cart.filter((x) => !x.appointment_item_id);
      renderAll();
    });
  }
  function renderContext() {
    const w = qs('#pos-context'); if (!w) return;
    if (S.customer) {
      const c = S.customer;
      w.innerHTML = `<div class="pos-cust">
        ${avatarHtml(c.full_name, null)}
        <div class="grow"><div class="flex gap-8 flex-wrap"><b>${esc(c.full_name)}</b>${c.tags ? String(c.tags).split(',').filter(Boolean).slice(0, 2).map((t) => `<span class="chip">${esc(t.trim())}</span>`).join('') : ''}</div>
          <div class="small muted num ltr" style="display:inline-block">${esc(c.phone)}</div>${c.medical_alerts ? `<div class="tiny" style="color:var(--red);margin-top:2px">${icon('warning', 12)} ${esc(c.medical_alerts)}</div>` : ''}</div>
        ${S.packageItems.length ? `<span class="pill pill-gold no-dot">${S.packageItems.length} جلسة باقة متاحة</span>` : ''}
        <button class="btn btn-ghost btn-sm" data-ctx="change">${icon('refresh', 14)} تغيير</button>
        <button class="btn btn-ghost btn-icon btn-sm" data-ctx="clear" title="إزالة العميلة">${icon('x', 15)}</button>
      </div>`;
    } else {
      w.innerHTML = `<div class="pos-cust empty-cust">
        <span class="pos-cust-ic">${icon('user', 20)}</span>
        <div class="grow"><b>لم يتم اختيار عميلة</b><div class="small muted">اختاري عميلة لربط الفاتورة بملفها واحتساب نقاط الولاء، أو تابعي كعميلة نقدية للمنتجات.</div></div>
        <button class="btn btn-soft btn-sm" data-ctx="choose">${icon('user-plus', 15)} اختيار عميلة</button>
      </div>`;
    }
  }
  function renderPkgStrip() {
    const w = qs('#pos-pkgstrip'); if (!w) return;
    if (!S.customer || !S.packageItems.length) { w.innerHTML = ''; return; }
    w.innerHTML = `<div class="pkg-strip">
      <div class="pkg-strip-title">${icon('package', 15)} جلسات الباقات المتاحة — اضغطي لاستبدال جلسة بدل الدفع</div>
      <div class="pkg-chips">${S.packageItems.map((pi) => {
        const used = S.cart.some((x) => x.redemption_item_id === pi.id);
        const expSoon = pi.expires_at <= todayStr().slice(0, 8) + '99' && (new Date(pi.expires_at) - new Date()) / 86400000 <= 14;
        return `<button type="button" class="pkg-chip ${used ? 'used' : ''}" data-pi="${pi.id}" ${used ? 'disabled' : ''}>
          <b>${esc(pi.service_name)}</b><span>${esc(pi.package_name)}</span><small>متبقي ${pi.remaining} · تنتهي ${esc(fmtDate(pi.expires_at, false))}</small>
        </button>`;
      }).join('')}</div></div>`;
  }
  function renderGrid() {
    const g = qs('#pos-grid'); if (!g) return;
    const term = S.search.trim();
    if (S.tab === 'services') {
      const list = S.catalog.services.filter((s) => !term || s.name.includes(term) || (s.description || '').includes(term));
      g.innerHTML = list.length ? list.map((s) => {
        const cnt = S.cart.filter((x) => x.item_type === 'service' && x.ref_id === s.id && !x.redemption_item_id).length;
        const emps = s.employee_ids.map(empById).filter(Boolean);
        return `<button type="button" class="pos-item ${cnt ? 'added' : ''}" data-add-svc="${s.id}">
          <div class="pi-top"><b>${esc(s.name)}</b><span class="num pi-price">${money(s.price)}</span></div>
          <div class="pi-meta"><span>${icon('clock', 12)} ${s.duration_min} د</span><span class="tiny muted">${esc(s.category_name || '')}</span></div>
          <div class="pi-foot"><span class="avatar-stack">${emps.slice(0, 3).map((e) => avatarHtml(e.full_name, e.color, 'sm')).join('')}</span>${cnt ? `<span class="pi-count num">${cnt} في الفاتورة</span>` : `<span class="pi-add">${icon('plus', 12)} إضافة</span>`}</div>
        </button>`;
      }).join('') : emptyState('search', 'لا توجد خدمات مطابقة', '');
    } else if (S.tab === 'packages') {
      const list = S.catalog.packages.filter((p) => !term || p.name.includes(term) || (p.description || '').includes(term));
      g.innerHTML = list.length ? list.map((p) => {
        const saving = p.list_value > p.price ? Math.round((1 - p.price / p.list_value) * 100) : 0;
        return `<button type="button" class="pos-item pkg-card" data-add-pkg="${p.id}">
          <div class="pi-top"><b>${esc(p.name)}</b><span class="num pi-price">${money(p.price)}</span></div>
          <div class="pkg-items">${p.items.map((it) => `<span class="chip">${esc(it.service_name)} × ${it.sessions}</span>`).join('')}</div>
          <div class="pi-meta"><span>صالح ${p.validity_days} يوم</span>${p.list_value > p.price ? `<span class="pill pill-gold no-dot">قيمتها ${money(p.list_value)} · وفّري ${saving}%</span>` : ''}</div>
          <div class="pi-foot"><span class="tiny muted">${esc(p.description || '')}</span><span class="pi-add">${icon('plus', 12)} بيع الباقة</span></div>
        </button>`;
      }).join('') : emptyState('package', 'لا توجد باقات مطابقة', '');
    } else {
      const list = S.catalog.products.filter((p) => !term || p.name.includes(term) || (p.sku || '').toLowerCase().includes(term.toLowerCase()) || (p.category || '').includes(term));
      g.innerHTML = list.length ? list.map((p) => {
        const out = Number(p.stock_qty) <= 0;
        const low = !out && Number(p.stock_qty) <= 10;
        return `<button type="button" class="pos-item ${out ? 'sold-out' : ''}" data-add-prod="${p.id}" ${out ? 'disabled' : ''}>
          <div class="pi-top"><b>${esc(p.name)}</b><span class="num pi-price">${money(p.sale_price)}</span></div>
          <div class="pi-meta"><span>${esc(p.category || 'منتج')}</span><span class="pill pill-${out ? 'red' : low ? 'amber' : 'green'} no-dot">${out ? 'نفدت الكمية' : `متاح ${Number(p.stock_qty)} ${esc(p.unit || '')}`}</span></div>
          <div class="pi-foot"><span class="tiny muted ltr">${esc(p.sku || '')}</span><span class="pi-add">${out ? 'غير متاح' : `${icon('plus', 12)} إضافة`}</span></div>
        </button>`;
      }).join('') : emptyState('search', 'لا توجد منتجات مطابقة', '');
    }
  }

  function computeTotals() {
    const subtotal = round2(S.cart.reduce((s, it) => s + Number(it.qty) * Number(it.unit_price), 0));
    const lineDisc = round2(S.cart.reduce((s, it) => s + Math.min(Number(it.discount_amount || 0), Number(it.qty) * Number(it.unit_price)), 0));
    const base = round2(subtotal - lineDisc);
    let invDisc = 0;
    const val = Number(S.invDiscValue || 0);
    if (val > 0 && base > 0) invDisc = S.invDiscType === 'percent' ? round2(base * Math.min(val, 100) / 100) : round2(Math.min(val, base));
    const discountTotal = round2(lineDisc + invDisc);
    const taxRate = Number(store.info?.tax_rate || 0);
    const tax = round2((base - invDisc) * taxRate / 100);
    const total = round2(base - invDisc + tax);
    const deposit = round2(Number(S.appointment?.deposit_total || 0));
    const paySum = round2(S.payments.reduce((s, p) => s + (Number(p.amount) > 0 ? Number(p.amount) : 0), 0));
    const paidTotal = round2(deposit + paySum);
    const remaining = round2(total - paidTotal);
    const pct = subtotal > 0 ? (discountTotal / subtotal) * 100 : 0;
    const thrPct = Number(store.info?.discount_threshold_percent ?? 10);
    const thrAmt = Number(store.info?.discount_threshold_amount ?? 200);
    const needsApproval = discountTotal > 0.0001 && (pct > thrPct + 1e-9 || discountTotal > thrAmt + 1e-9);
    return { subtotal, lineDisc, invDisc, discountTotal, tax, taxRate, total, deposit, paySum, paidTotal, remaining, pct, needsApproval, thrPct, thrAmt };
  }

  function renderCart() {
    const w = qs('#pos-cart'); if (!w) return;
    const t = computeTotals();
    const itemsHtml = S.cart.length ? S.cart.map((it) => {
      const isSvc = it.item_type === 'service';
      const isRed = !!it.redemption_item_id;
      const gross = round2(Number(it.qty) * Number(it.unit_price));
      const net = round2(gross - Math.min(Number(it.discount_amount || 0), gross));
      const svc = isSvc ? svcById(it.ref_id) : null;
      const emps = svc ? svc.employee_ids.map(empById).filter(Boolean) : [];
      return `<div class="cart-item ${isSvc ? 'is-svc' : it.item_type}" data-key="${it.key}">
        <div class="ci-top">
          <span class="ci-name">${esc(it.name)}${isRed ? ` <span class="pill pill-gold no-dot">جلسة باقة</span>` : it.item_type === 'package' ? ' <span class="pill pill-purple no-dot">باقة</span>' : ''}${it.appointment_item_id ? ' <span class="pill pill-blue no-dot">من الحجز</span>' : ''}</span>
          <button type="button" class="ci-remove" data-act="remove" title="حذف">${icon('x', 15)}</button>
        </div>
        ${isRed ? `<div class="ci-pkg-note">${icon('gift', 13)} ${esc(it.pkg_label || '')} — مغطاة بالباقة</div>` : ''}
        <div class="ci-ctrls">
          <div class="qty-stepper"><button type="button" data-act="dec" ${isRed ? 'disabled' : ''}>−</button><input class="ci-qty" type="number" min="1" step="1" value="${it.qty}" ${isRed ? 'disabled' : ''}><button type="button" data-act="inc" ${isRed ? 'disabled' : ''}>+</button></div>
          <span class="ci-price num">${isRed ? '0' : money(it.unit_price)}</span>
          <div class="ci-disc"><span class="tiny muted">خصم</span><input class="ci-disc-in" type="number" min="0" step="1" placeholder="0" value="${Number(it.discount_amount) ? it.discount_amount : ''}" ${isRed ? 'disabled' : ''}></div>
          <span class="ci-net num">${money(net)}</span>
        </div>
        ${isSvc ? `<div class="ci-emp"><select class="ci-emp-sel" ${isRed ? '' : ''}>
            <option value="">${isRed ? 'اختاري الأخصائية للجلسة…' : 'اختاري الأخصائية…'}</option>
            ${emps.map((e) => `<option value="${e.id}" ${Number(it.employee_id) === e.id ? 'selected' : ''}>${esc(e.full_name)}</option>`).join('')}
          </select></div>` : ''}
      </div>`;
    }).join('') : emptyState('cart', 'السلة فارغة', 'اضغطي على الخدمات أو المنتجات أو الباقات لإضافتها إلى الفاتورة.');

    const creditAllowed = can('pos.credit');
    const payRows = S.payments.map((p, i) => `<div class="pay-row" data-idx="${i}">
        <select class="pay-method select input-sm">${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${k === p.method ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <div class="input-suffix"><input class="pay-amount input input-sm" type="number" min="0" step="0.01" placeholder="المبلغ" value="${p.amount !== '' && p.amount !== null && p.amount !== undefined ? p.amount : ''}"><span>ج.م</span></div>
        <input class="pay-ref input input-sm" placeholder="مرجع (اختياري)" value="${esc(p.reference || '')}">
        ${S.payments.length > 1 ? `<button type="button" class="btn btn-ghost btn-icon btn-sm" data-act="rm-pay" title="حذف">${icon('x', 14)}</button>` : ''}
      </div>`).join('');

    const payRemaining = round2(Math.max(0, t.total - t.deposit - t.paySum));
    w.innerHTML = `
      <div class="cart-head"><div><h3>${icon('receipt', 17)} الفاتورة الحالية</h3><div class="tiny muted">${S.cart.length} بند · ${esc(S.customer ? S.customer.full_name : 'عميلة نقدية')}</div></div></div>
      <div class="cart-items">${itemsHtml}</div>
      <div class="cart-body">
        <div class="cart-row-disc">
          <span class="cart-sec-lbl">خصم على الفاتورة</span>
          <div class="disc-row">
            <select class="select input-sm" id="pos-disc-type"><option value="percent" ${S.invDiscType === 'percent' ? 'selected' : ''}>%</option><option value="amount" ${S.invDiscType === 'amount' ? 'selected' : ''}>ج.م</option></select>
            <input class="input input-sm" id="pos-disc-value" type="number" min="0" step="1" placeholder="0" value="${esc(S.invDiscValue)}">
            <span class="tiny muted">${S.invDiscType === 'percent' ? 'نسبة' : 'مبلغ'}</span>
          </div>
          <input class="input input-sm mt-8" id="pos-disc-reason" placeholder="سبب الخصم (مطلوب عند وجود خصم)" value="${esc(S.discountReason)}">
          ${t.needsApproval ? `<div class="notice mt-8" style="padding:8px 10px;font-size:12px">${icon('lock', 14)}<div>الخصم (${money(t.discountTotal)} · ${t.pct.toFixed(1)}%) يتجاوز حد الموظفة (${t.thrPct}% / ${money(t.thrAmt)}) — سيُطلب اعتماد مدير عند الإصدار.</div></div>` : ''}
        </div>

        <div class="cart-payments">
          <div class="flex-between"><span class="cart-sec-lbl">المدفوعات</span><button type="button" class="btn-link" data-act="add-pay">${icon('plus', 12)} طريقة دفع أخرى</button></div>
          <div class="pay-list-editor">${payRows}</div>
          ${payRemaining > 0.005 && S.cart.length ? `<button type="button" class="btn btn-soft btn-sm btn-block mt-8" data-act="fill-remaining">تحصيل المتبقي ${money(payRemaining)}</button>` : ''}
          ${!S.registerOpen ? `<div class="tiny" style="color:var(--amber);margin-top:6px">${icon('lock', 12)} الخزنة مغلقة — التحصيل غير متاح حاليًا.</div>` : ''}
        </div>

        <div class="cart-totals">
          <div class="ct-row"><span>الإجمالي الفرعي</span><span class="num">${money(t.subtotal)}</span></div>
          ${t.lineDisc > 0 ? `<div class="ct-row"><span>خصم البنود</span><span class="num">−${money(t.lineDisc)}</span></div>` : ''}
          ${t.invDisc > 0 ? `<div class="ct-row"><span>خصم الفاتورة</span><span class="num">−${money(t.invDisc)}</span></div>` : ''}
          ${t.taxRate > 0 ? `<div class="ct-row"><span>ضريبة القيمة المضافة (${t.taxRate}%)</span><span class="num">${money(t.tax)}</span></div>` : ''}
          <div class="ct-row grand"><span>الإجمالي</span><span class="num">${money(t.total)}</span></div>
          ${t.deposit > 0 ? `<div class="ct-row"><span>عربون الحجز المطبق</span><span class="num">−${money(t.deposit)}</span></div>` : ''}
          ${t.paySum > 0 ? `<div class="ct-row"><span>المدفوع الآن</span><span class="num">${money(t.paySum)}</span></div>` : ''}
          <div class="ct-row remain ${t.remaining < -0.005 ? 'over' : t.remaining > 0.005 ? 'due' : 'ok'}"><span>${t.remaining < -0.005 ? 'المبلغ الزائد' : 'المتبقي'}</span><span class="num">${money(Math.abs(t.remaining))}</span></div>
        </div>

        ${creditAllowed ? `<label class="check credit-check"><input type="checkbox" id="pos-credit" ${S.allowCredit ? 'checked' : ''}> <span>بيع آجل — ترك المتبقي كمديونية على العميلة</span></label>` : ''}
        ${S.allowCredit && t.remaining > 0.005 && !S.customer ? `<div class="tiny red mt-4">البيع الآجل يتطلب اختيار العميلة.</div>` : ''}
        <textarea class="textarea input-sm mt-8" id="pos-notes" rows="2" placeholder="ملاحظات الفاتورة (اختياري)">${esc(S.notes)}</textarea>
        <button type="button" class="btn btn-primary btn-lg btn-block mt-12" id="pos-submit" ${S.submitting || !S.cart.length ? 'disabled' : ''}>${icon('check-circle', 18)} ${S.submitting ? 'جارٍ إصدار الفاتورة…' : `إصدار الفاتورة · ${money(t.total)}`}</button>
        ${S.cart.length && t.deposit > t.total + 0.005 ? `<div class="notice danger mt-8" style="padding:8px 10px;font-size:12px">${icon('warning', 14)}<div>العربون المطبق (${money(t.deposit)}) أكبر من إجمالي الفاتورة — عدّلي البنود أو أزيلي الربط بالحجز.</div></div>` : ''}
      </div>`;
  }

  function renderAll() {
    renderRegChip(); renderBanner(); renderContext(); renderPkgStrip(); renderGrid(); renderCart();
  }

  /* ---------------- events ---------------- */
  function onGridClick(e) {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.addSvc) { S.cart.push(mkServiceLine(Number(b.dataset.addSvc))); renderCart(); }
    else if (b.dataset.addPkg) addPackage(pkgById(Number(b.dataset.addPkg)));
    else if (b.dataset.addProd) addProduct(prodById(Number(b.dataset.addProd)));
  }
  function onPkgStripClick(e) {
    const b = e.target.closest('[data-pi]'); if (!b) return;
    const pi = S.packageItems.find((x) => x.id === Number(b.dataset.pi));
    if (pi) addRedemption(pi);
  }
  function onContextClick(e) {
    if (e.target.closest('[data-ctx="choose"]') || e.target.closest('[data-ctx="change"]')) return chooseCustomer();
    if (e.target.closest('[data-ctx="clear"]')) return clearCustomer();
  }
  function chooseCustomer() {
    chooseCustomerModal({
      onSelect: async (c) => {
        if (!c) return;
        S.customer = { id: c.id, code: c.code, full_name: c.full_name, phone: c.phone, tags: c.tags, medical_alerts: c.medical_alerts };
        try {
          const cx = await api.get('/api/pos/context', { customer_id: c.id });
          S.packageItems = cx.package_items || [];
          S.registerOpen = !!cx.register?.open;
        } catch { S.packageItems = []; }
        renderAll();
      }
    });
  }
  function clearCustomer() {
    S.customer = null; S.packageItems = []; S.appointment = null; S.existingInvoice = null;
    S.cart = S.cart.filter((x) => !x.redemption_item_id);
    renderAll();
  }

  function onCartClick(e) {
    const submit = e.target.closest('#pos-submit');
    if (submit) return submitInvoice();
    const actEl = e.target.closest('[data-act]');
    if (actEl) {
      const act = actEl.dataset.act;
      if (act === 'add-pay') { S.payments.push({ method: 'cash', amount: '', reference: '' }); renderCart(); return; }
      if (act === 'fill-remaining') {
        const t = computeTotals();
        const rem = round2(Math.max(0, t.total - t.deposit - t.paySum));
        if (rem > 0) {
          let target = S.payments.find((p) => !(Number(p.amount) > 0));
          if (!target) { target = { method: 'cash', amount: '', reference: '' }; S.payments.push(target); }
          target.amount = rem;
          renderCart();
        }
        return;
      }
      if (act === 'rm-pay') { const i = Number(actEl.closest('.pay-row').dataset.idx); S.payments.splice(i, 1); if (!S.payments.length) S.payments.push({ method: 'cash', amount: '', reference: '' }); renderCart(); return; }
      const row = actEl.closest('.cart-item'); if (!row) return;
      const it = S.cart.find((x) => x.key === row.dataset.key); if (!it) return;
      if (act === 'remove') { S.cart = S.cart.filter((x) => x.key !== it.key); renderCart(); return; }
      if (act === 'inc') { setQty(it, Number(it.qty) + 1); return; }
      if (act === 'dec') { setQty(it, Number(it.qty) - 1); return; }
      return;
    }
    if (e.target.closest('#pos-disc-type') || e.target.id === 'pos-disc-type') return;
  }
  function setQty(it, qty) {
    qty = Math.max(1, Math.round(qty));
    if (it.item_type === 'product') {
      const p = prodById(it.ref_id);
      const max = p ? Number(p.stock_qty) : 999;
      if (qty > max) { toast(`المخزون غير كافٍ من «${it.name}» — المتاح ${max}`, 'error'); return; }
    }
    it.qty = qty;
    if (Number(it.discount_amount) > qty * Number(it.unit_price)) it.discount_amount = 0;
    renderCart();
  }
  function onCartChange(e) {
    const t = e.target;
    if (t.id === 'pos-disc-type') { S.invDiscType = t.value; renderCart(); return; }
    if (t.id === 'pos-disc-value') { S.invDiscValue = t.value; renderCart(); return; }
    if (t.id === 'pos-credit') { S.allowCredit = t.checked; renderCart(); return; }
    if (t.classList.contains('ci-qty')) {
      const row = t.closest('.cart-item'); const it = S.cart.find((x) => x.key === row.dataset.key); if (!it) return;
      setQty(it, Number(t.value) || 1); return;
    }
    if (t.classList.contains('ci-disc-in')) {
      const row = t.closest('.cart-item'); const it = S.cart.find((x) => x.key === row.dataset.key); if (!it) return;
      let d = Math.max(0, Number(t.value) || 0);
      const gross = round2(Number(it.qty) * Number(it.unit_price));
      if (d > gross) { toast('الخصم أكبر من قيمة البند', 'error'); d = gross; }
      it.discount_amount = round2(d); renderCart(); return;
    }
    if (t.classList.contains('ci-emp-sel')) {
      const row = t.closest('.cart-item'); const it = S.cart.find((x) => x.key === row.dataset.key); if (!it) return;
      it.employee_id = t.value ? Number(t.value) : null; renderCart(); return;
    }
    if (t.classList.contains('pay-method') || t.classList.contains('pay-amount') || t.classList.contains('pay-ref')) {
      const row = t.closest('.pay-row'); const p = S.payments[Number(row.dataset.idx)]; if (!p) return;
      if (t.classList.contains('pay-method')) p.method = t.value;
      if (t.classList.contains('pay-amount')) p.amount = t.value === '' ? '' : Math.max(0, Number(t.value) || 0);
      if (t.classList.contains('pay-ref')) p.reference = t.value;
      if (t.classList.contains('pay-method') || t.classList.contains('pay-amount')) renderCart();
      return;
    }
  }

  /* ---------------- submit ---------------- */
  function validate() {
    if (!S.cart.length) { toast('أضيفي بندًا واحدًا على الأقل للفاتورة', 'error'); return false; }
    for (const it of S.cart) {
      if (it.item_type === 'service' && !it.employee_id) { toast(`اختاري الأخصائية لخدمة «${it.name}»`, 'error'); return false; }
    }
    const t = computeTotals();
    if (t.deposit > t.total + 0.005) { toast('العربون المطبق أكبر من إجمالي الفاتورة', 'error'); return false; }
    if (t.discountTotal > 0.0001 && !S.discountReason.trim()) { toast('اكتبي سبب الخصم', 'error'); qs('#pos-disc-reason')?.focus(); return false; }
    if (t.remaining > 0.005 && !S.allowCredit) { toast(`المتبقي ${money(t.remaining)} — كمّلي التحصيل أو فعّلي البيع الآجل`, 'error'); return false; }
    if (t.remaining < -0.005) { toast('المبلغ المدفوع أكبر من إجمالي الفاتورة', 'error'); return false; }
    if (t.allowCredit && !S.customer) return false;
    if (t.paySum > 0 && !S.registerOpen) { toast('الخزنة مغلقة — افتحي الخزنة أولًا من شاشة المالية', 'error'); return false; }
    return true;
  }
  function buildPayload(approval) {
    const items = S.cart.map((it) => {
      const base = { item_type: it.item_type, ref_id: it.ref_id, qty: Number(it.qty), discount_amount: Number(it.discount_amount || 0) };
      if (it.item_type === 'service') { base.employee_id = it.employee_id; if (it.redemption_item_id) base.redemption_item_id = it.redemption_item_id; if (it.appointment_item_id) base.appointment_item_id = it.appointment_item_id; }
      return base;
    });
    const body = {
      customer_id: S.customer?.id || null, items, discount_reason: S.discountReason.trim(), notes: S.notes.trim(),
      invoice_discount: { type: S.invDiscType, value: Number(S.invDiscValue || 0), reason: S.discountReason.trim() },
      payments: S.payments.filter((p) => Number(p.amount) > 0).map((p) => ({ method: p.method, amount: Number(p.amount), reference: (p.reference || '').trim() })),
      allow_credit: S.allowCredit, request_id: S.requestId
    };
    if (S.appointment && !S.existingInvoice) body.appointment_id = S.appointment.id;
    if (approval) body.approval = approval;
    return body;
  }
  async function submitInvoice(approval = null) {
    if (S.submitting) return;
    if (!validate()) return;
    S.submitting = true; renderCart();
    try {
      const res = await api.post('/api/invoices', buildPayload(approval));
      S.submitting = false;
      toast(`تم إصدار الفاتورة ${res.number} بنجاح`, 'success');
      if (res.warnings?.length) res.warnings.forEach((w) => toast(w, 'info', 6000));
      const hadCustomer = S.customer?.id || null;
      const wasAppointment = !!S.appointment;
      if (wasAppointment) { S.appointment = null; S.existingInvoice = null; }
      resetCart(true);
      if (hadCustomer) await refreshContextCustomer();
      renderAll();
      try { history.replaceState(null, '', '#/pos'); } catch { /* ignore */ }
      openInvoiceModal(res.id, { onChanged: () => { refreshContextCustomer().then(renderAll); } });
    } catch (e) {
      S.submitting = false; renderCart();
      if (e.code === 'approval_required') { openApprovalModal(e); return; }
      toastError(e);
    }
  }
  function resetCart(keepCustomer) {
    S.cart = []; S.invDiscValue = ''; S.invDiscType = 'percent'; S.discountReason = '';
    S.payments = [{ method: 'cash', amount: '', reference: '' }]; S.allowCredit = false; S.notes = ''; S.approval = null; S.requestId = uid(); S.submitting = false;
    if (!keepCustomer) { S.customer = null; S.packageItems = []; S.appointment = null; S.existingInvoice = null; }
    renderAll();
  }
  function openApprovalModal(errObj) {
    const d = errObj.details || {};
    const m = openModal({
      title: 'اعتماد المديرة للخصم', en: 'Discount Approval', size: 'sm',
      body: `<div class="notice mb-12">${icon('lock', 16)}<div>قيمة الخصم <b>${money(d.discount_total || computeTotals().discountTotal)}</b>${d.percent ? ` (${d.percent}%)` : ''} تتجاوز الحد المسموح. اطلبي من المديرة أو المالكة إدخال بيانات اعتمادها للموافقة.</div></div>
        <div class="field mb-8"><label>اسم مستخدم المعتمِدة</label><input class="input ltr" id="apv-user" autocomplete="off" placeholder="owner / manager"></div>
        <div class="field"><label>كلمة المرور</label><input class="input ltr" id="apv-pass" type="password" placeholder="••••••••"></div>
        <div class="form-error hidden mt-8" id="apv-err"></div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="apv-ok">${icon('check', 16)} اعتماد وإصدار الفاتورة</button>`
    });
    qs('[data-close]', m.el).addEventListener('click', m.close);
    const btn = qs('#apv-ok', m.el);
    btn.addEventListener('click', async () => {
      const username = qs('#apv-user', m.el).value.trim(), password = qs('#apv-pass', m.el).value;
      if (!username || !password) { qs('#apv-err', m.el).textContent = 'أدخلي بيانات الاعتماد'; qs('#apv-err', m.el).classList.remove('hidden'); return; }
      setLoading(btn, true, 'جارٍ الاعتماد…');
      S.submitting = true;
      try {
        const res = await api.post('/api/invoices', buildPayload({ username, password }));
        S.submitting = false;
        m.close();
        toast(`تم اعتماد الخصم وإصدار الفاتورة ${res.number}`, 'success');
        if (res.warnings?.length) res.warnings.forEach((w) => toast(w, 'info', 6000));
        if (S.appointment) { S.appointment = null; S.existingInvoice = null; }
        resetCart(true);
        await refreshContextCustomer();
        renderAll();
        try { history.replaceState(null, '', '#/pos'); } catch { /* ignore */ }
        openInvoiceModal(res.id, { onChanged: () => { refreshContextCustomer().then(renderAll); } });
      } catch (e) {
        S.submitting = false;
        setLoading(btn, false);
        qs('#apv-err', m.el).textContent = e.message || 'بيانات الاعتماد غير صحيحة'; qs('#apv-err', m.el).classList.remove('hidden');
      }
    });
  }

  renderAll();
}
