// Royal Procurement — suppliers, purchase orders, goods receipt, purchase invoices, payments & reports
import { api } from '../api.js';
import { can, store } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, openDrawer, toast, toastError, setLoading, confirmDialog, debounce } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, moneyK, fmtNum, fmtDate, fmtDateTime, todayStr, addDaysStr, MONTHS_AR, METHODS, downloadCSV, avatarHtml } from '../format.js';

/* ======================= labels & small helpers ======================= */
const PO_STATUS = {
  draft: ['مسودة', 'neutral'], ordered: ['مُرسل للمورد', 'blue'], partially_received: ['استلام جزئي', 'amber'],
  received: ['مستلم بالكامل', 'green'], cancelled: ['ملغي', 'red']
};
const INV_STATUS = {
  unpaid: ['غير مسددة', 'red'], partially_paid: ['مسددة جزئيًا', 'amber'], paid: ['مسددة', 'green'],
  returned: ['مرتجعة بالكامل', 'purple'], voided: ['ملغاة', 'neutral']
};
const PAY_METHODS = ['cash', 'transfer', 'card', 'wallet'];
const METHOD_PILL = { cash: 'green', transfer: 'blue', card: 'purple', wallet: 'gold' };
const AGING_ROWS = [
  ['current', 'مستحق خلال المهلة', 'green'],
  ['d1_30', 'متأخر 1 – 30 يوم', 'amber'],
  ['d31_60', 'متأخر 31 – 60 يوم', 'red'],
  ['d61_plus', 'متأخر أكثر من 60 يوم', 'dark']
];
const close2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const qty = (n) => fmtNum(n);

function pillOf(map, key) {
  const [label, cls] = map[key] || [key || '—', 'neutral'];
  return `<span class="pill pill-${cls}">${esc(label)}</span>`;
}
const poStatusPill = (s) => pillOf(PO_STATUS, s);
const invStatusPill = (s) => pillOf(INV_STATUS, s);
const methodPill = (m) => `<span class="pill pill-${METHOD_PILL[m] || 'neutral'} no-dot">${esc(METHODS[m] || m)}</span>`;

function monthsShort() { return MONTHS_AR; }
function monthKeyLabel(key) {
  const [y, m] = String(key).split('-').map(Number);
  return { name: MONTHS_AR[(m || 1) - 1], year: String(y).slice(2) };
}

let productCache = null;
let supplierCache = null;
async function getProducts(force = false) {
  if (!productCache || force) productCache = await api.get('/api/inventory/products');
  return productCache;
}
async function getSuppliers(force = false) {
  if (!supplierCache || force) supplierCache = await api.get('/api/suppliers');
  return supplierCache;
}

/* ======================= printing ======================= */
function printHtml(html) {
  const root = qs('#print-root');
  root.innerHTML = html;
  document.body.classList.add('printing');
  const cleanup = () => { document.body.classList.remove('printing'); root.innerHTML = ''; };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(() => { try { window.print(); } catch { /* ignore */ } setTimeout(cleanup, 800); }, 60);
}
function paperHead(docTitle, no, metaHtml, statusHtml = '') {
  const info = store.info || {};
  return `<div class="ip-head">
    <div class="ip-brand">
      <div class="ip-logo">RB</div>
      <div>
        <div class="ip-name">ROYAL BEAUTY</div>
        <div class="ip-center">${esc(info.center_name_ar || info.center_name || 'مركز رويال بيوتي للتجميل')}</div>
        <div class="ip-meta">${esc(info.center_phone || '')}${info.center_address ? ' · ' + esc(info.center_address) : ''}</div>
      </div>
    </div>
    <div class="ip-doc">
      <div class="ip-doc-title">${esc(docTitle)}</div>
      <div class="ip-no">${esc(no)}</div>
      <div class="ip-meta">${metaHtml || ''}</div>
      ${statusHtml ? `<div class="ip-status">${statusHtml}</div>` : ''}
    </div>
  </div>`;
}

function purchaseOrderPaper(d) {
  const o = d.order, items = d.items || [];
  const rows = items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(it.product_name)}<div class="p-item-sub">${esc(it.sku || '')}${it.expiry_date ? ' · صلاحية ' + esc(fmtDate(it.expiry_date)) : ''}</div></td>
    <td class="l num">${qty(it.qty)} ${esc(it.unit || '')}</td>
    <td class="l num">${money(it.unit_cost, false)}</td>
    <td class="l num bold">${money(it.line_total, false)}</td>
  </tr>`).join('');
  return `<div class="inv-paper payslip-paper proc-paper">
    ${paperHead('أمر شراء', o.number, `تاريخ الأمر: ${esc(fmtDate(o.order_date))}${o.expected_date ? ' · التسليم المتوقع: ' + esc(fmtDate(o.expected_date)) : ''}`, poStatusPill(o.status))}
    <div class="ip-client">
      <div><span class="ip-lbl">المورد</span><b>${esc(o.supplier_name)}</b>${o.supplier_code ? ` <span class="num muted">${esc(o.supplier_code)}</span>` : ''}${o.supplier_contact ? ` · ${esc(o.supplier_contact)}` : ''}${o.supplier_phone ? ` · <span class="num">${esc(o.supplier_phone)}</span>` : ''}</div>
      <div><span class="ip-lbl">أُنشئ بواسطة</span> ${esc(o.created_by_name || '—')}</div>
    </div>
    <table class="ip-table">
      <thead><tr><th class="c" style="width:34px">#</th><th>الصنف</th><th class="l" style="width:110px">الكمية</th><th class="l" style="width:110px">تكلفة الوحدة</th><th class="l" style="width:120px">الإجمالي (ج.م)</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="5" class="c muted">لا توجد أصناف</td></tr>`}</tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        ${o.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(o.notes)}</div>` : ''}
        ${o.cancel_reason ? `<div class="ip-note"><b>سبب الإلغاء:</b> ${esc(o.cancel_reason)}</div>` : ''}
        <div class="ip-note">${esc(infoTerms(o.payment_terms))}</div>
      </div>
      <div class="ip-totals">
        <div class="ip-trow grand"><span>إجمالي أمر الشراء</span><span class="num">${money(o.subtotal)}</span></div>
      </div>
    </div>
    <div class="ip-sign">
      <span>أعدّه: ${esc(o.created_by_name || '—')}</span>
      <span>اعتماد الإرسال: ${esc(o.ordered_by_name || '—')}</span>
      <span>توقيع المورد: ............................</span>
    </div>
    <div class="ip-thanks">ROYAL BEAUTY — أمر شراء ${esc(o.number)}</div>
  </div>`;
}
function infoTerms(terms) {
  const n = Number(terms || 0);
  return n > 0 ? `مهلة السداد: ${n} يوم من تاريخ الفاتورة.` : 'مهلة السداد: فوري عند الاستلام.';
}

function purchaseInvoicePaper(d) {
  const inv = d.invoice, items = d.items || [];
  const rows = items.map((it, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td>${esc(it.product_name)}<div class="p-item-sub">${esc(it.sku || '')}${it.expiry_date ? ' · صلاحية ' + esc(fmtDate(it.expiry_date)) : ''}${Number(it.returned_qty) > 0 ? ` · مرتجع ${qty(it.returned_qty)}` : ''}</div></td>
    <td class="l num">${qty(it.qty)} ${esc(it.unit || '')}</td>
    <td class="l num">${money(it.unit_cost, false)}</td>
    <td class="l num bold">${money(it.line_total, false)}</td>
  </tr>`).join('');
  return `<div class="inv-paper payslip-paper proc-paper">
    ${paperHead('فاتورة مشتريات', inv.number, `تاريخ الفاتورة: ${esc(fmtDate(inv.invoice_date))} · الاستحقاق: ${esc(fmtDate(inv.due_date))}${inv.supplier_invoice_no ? ' · مرجع المورد: ' + esc(inv.supplier_invoice_no) : ''}${inv.order_number ? ' · أمر الشراء: ' + esc(inv.order_number) : ''}`, invStatusPill(inv.status))}
    <div class="ip-client">
      <div><span class="ip-lbl">المورد</span><b>${esc(inv.supplier_name)}</b>${inv.supplier_code ? ` <span class="num muted">${esc(inv.supplier_code)}</span>` : ''}${inv.supplier_phone ? ` · <span class="num">${esc(inv.supplier_phone)}</span>` : ''}${inv.supplier_tax_number ? ` · ملف ضريبي ${esc(inv.supplier_tax_number)}` : ''}</div>
      <div><span class="ip-lbl">أعدّت</span> ${esc(inv.created_by_name || '—')}</div>
    </div>
    <table class="ip-table">
      <thead><tr><th class="c" style="width:34px">#</th><th>الصنف</th><th class="l" style="width:110px">الكمية</th><th class="l" style="width:110px">تكلفة الوحدة</th><th class="l" style="width:120px">الإجمالي (ج.م)</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="5" class="c muted">لا توجد أصناف</td></tr>`}</tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        ${inv.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(inv.notes)}</div>` : ''}
        ${inv.void_reason ? `<div class="ip-note"><b>ملغاة:</b> ${esc(inv.void_reason)}</div>` : ''}
        <div class="ip-note">${esc(infoTerms(inv.payment_terms))}</div>
      </div>
      <div class="ip-totals">
        <div class="ip-trow"><span>إجمالي البنود</span><span class="num">${money(inv.subtotal)}</span></div>
        ${Number(inv.discount) > 0 ? `<div class="ip-trow"><span>الخصم</span><span class="num">− ${money(inv.discount)}</span></div>` : ''}
        ${Number(inv.tax) > 0 ? `<div class="ip-trow"><span>الضريبة</span><span class="num">${money(inv.tax)}</span></div>` : ''}
        <div class="ip-trow grand"><span>إجمالي الفاتورة</span><span class="num">${money(inv.total)}</span></div>
        <div class="ip-trow"><span>المدفوع</span><span class="num">${money(inv.paid_total)}</span></div>
        ${Number(inv.returned_total) > 0 ? `<div class="ip-trow"><span>المرتجع</span><span class="num">${money(inv.returned_total)}</span></div>` : ''}
        <div class="ip-trow"><span>${Number(inv.balance) < 0 ? 'رصيد دائن للمورد' : 'المتبقي'}</span><span class="num bold">${money(Math.abs(Number(inv.balance) || 0))}</span></div>
      </div>
    </div>
    <div class="ip-sign">
      <span>أعدّت: ${esc(inv.created_by_name || '—')}</span>
      <span>اعتماد: ${esc(inv.voided_by_name || inv.created_by_name || '—')}</span>
      <span>توقيع المورد: ............................</span>
    </div>
    <div class="ip-thanks">ROYAL BEAUTY — فاتورة مشتريات ${esc(inv.number)}</div>
  </div>`;
}

function statementPaper(d) {
  const s = d.supplier, st = d.statement || [], t = d.totals || {};
  const rows = st.map((e) => `<tr>
    <td class="num" style="white-space:nowrap">${esc(fmtDate(e.date))}</td>
    <td>${esc(e.desc)}<div class="p-item-sub">${esc(e.ref || '')}</div></td>
    <td class="l num">${Number(e.credit) ? money(e.credit, false) : '—'}</td>
    <td class="l num">${Number(e.debit) ? money(e.debit, false) : '—'}</td>
    <td class="l num bold">${money(e.balance, false)}</td>
  </tr>`).join('');
  return `<div class="inv-paper payslip-paper proc-paper">
    ${paperHead('كشف حساب مورد', s.code, `صدر بتاريخ: ${esc(fmtDate(todayStr()))}${s.category ? ' · ' + esc(s.category) : ''}`, s.is_active ? '<span class="pill pill-green no-dot">نشط</span>' : '<span class="pill pill-neutral no-dot">موقوف</span>')}
    <div class="ip-client">
      <div><span class="ip-lbl">المورد</span><b>${esc(s.name)}</b>${s.contact_name ? ` · ${esc(s.contact_name)}` : ''}${s.phone ? ` · <span class="num">${esc(s.phone)}</span>` : ''}</div>
      <div>${s.email ? `<span class="num">${esc(s.email)}</span>` : ''}</div>
    </div>
    <table class="ip-table">
      <thead><tr><th style="width:100px">التاريخ</th><th>البيان</th><th class="l" style="width:100px">علينا (+)</th><th class="l" style="width:100px">سددنا (−)</th><th class="l" style="width:100px">الرصيد</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="5" class="c muted">لا توجد حركات</td></tr>`}</tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        ${s.address ? `<div class="ip-note"><b>العنوان:</b> ${esc(s.address)}</div>` : ''}
        ${s.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(s.notes)}</div>` : ''}
        <div class="ip-note">الرصيد الموجب يعني مستحق للمورد، والرصيد السالب يعني دفعات مقدمة / رصيد دائن لنا لدى المورد.</div>
      </div>
      <div class="ip-totals">
        <div class="ip-trow"><span>رصيد افتتاحي</span><span class="num">${money(t.opening_balance || 0)}</span></div>
        <div class="ip-trow"><span>إجمالي المشتريات</span><span class="num">${money(t.invoiced || 0)}</span></div>
        <div class="ip-trow"><span>المرتجعات</span><span class="num">− ${money(t.returned || 0)}</span></div>
        <div class="ip-trow"><span>المدفوعات</span><span class="num">− ${money(t.paid || 0)}</span></div>
        <div class="ip-trow grand"><span>${d.balance < 0 ? 'رصيد دائن لنا' : 'المستحق للمورد'}</span><span class="num">${money(Math.abs(d.balance))}</span></div>
      </div>
    </div>
    <div class="ip-sign">
      <span>أعدّته: ${esc(store.user?.full_name || '—')}</span>
      <span>المديرة: ............................</span>
    </div>
    <div class="ip-thanks">ROYAL BEAUTY — كشف حساب ${esc(s.name)}</div>
  </div>`;
}

/* ======================= page shell ======================= */
let canManageProcurement = false;
let canPayProcurement = false;
export async function render(el, ctx) {
  const canSupView = can('suppliers.view');
  const canSupManage = can('suppliers.manage');
  const canView = can('procurement.view');
  const canManage = can('procurement.manage');
  const canPay = can('procurement.pay');
  canManageProcurement = canManage;
  canPayProcurement = canPay;
  const anyView = canSupView || canView;

  const tabs = [];
  tabs.push(['overview', 'نظرة عامة', 'grid']);
  if (canSupView) tabs.push(['suppliers', 'الموردون', 'users']);
  if (canView) tabs.push(['orders', 'أوامر الشراء', 'clipboard']);
  if (canView) tabs.push(['invoices', 'فواتير المشتريات', 'receipt']);
  if (canView) tabs.push(['payments', 'المدفوعات', 'wallet']);
  if (canView) tabs.push(['reports', 'تقارير المشتريات', 'bar-chart']);
  let tab = tabs.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : tabs[0][0];

  const st = {
    sup: { search: '', status: 'all', category: 'all' },
    ord: { search: '', status: 'all', supplier: 'all' },
    inv: { search: '', status: 'all', supplier: 'all' },
    pay: { supplier: 'all', method: 'all', from: '', to: '' },
    rep: { from: addDaysStr(todayStr(), -29), to: todayStr() }
  };

  el.innerHTML = `
    ${pageHead('الموردون والمشتريات', 'إدارة الموردين وأوامر الشراء واستلام البضائع وفواتير المشتريات وسندات السداد والمرتجعات وكشوف الحسابات — مرتبطة بالمخزون والخزنة والمالية.', '', 'Royal Procurement')}
    <div class="card">
      <div class="tabs" id="proc-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}">${icon(ic, 15)} ${l}</button>`).join('')}</div>
      <div class="card-body" id="proc-body">${loadingBlock()}</div>
    </div>`;

  qsa('#proc-tabs .tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  if (!anyView) { qs('#proc-body').innerHTML = errorBlock('ليس لديكِ صلاحية للوصول إلى شاشة المشتريات.'); return; }

  function switchTab(name) {
    if (!tabs.some((t) => t[0] === name)) return;
    tab = name;
    qsa('#proc-tabs .tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === tab));
    paintTab();
  }
  function paintTab() {
    const body = qs('#proc-body');
    if (!body) return;
    window.scrollTo({ top: 0 });
    if (tab === 'overview') loadOverview();
    else if (tab === 'suppliers') loadSuppliersTab();
    else if (tab === 'orders') loadOrdersTab();
    else if (tab === 'invoices') loadInvoicesTab();
    else if (tab === 'payments') loadPaymentsTab();
    else if (tab === 'reports') loadReportsTab();
  }
  function failTab(e, retryId) {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = errorBlock(e?.message || 'حدث خطأ', retryId);
    qs('#' + retryId)?.addEventListener('click', paintTab);
  }

  /* ================= OVERVIEW ================= */
  async function loadOverview() {
    const body = qs('#proc-body');
    if (!body) return;
    if (tab !== 'overview') return;
    body.innerHTML = loadingBlock();
    let ov;
    try { ov = await api.get('/api/procurement/overview'); } catch (e) { if (tab === 'overview') failTab(e, 'proc-ov-retry'); return; }
    if (tab !== 'overview' || !qs('#proc-body')) return;
    paintOverview(ov);
  }

  function paintOverview(ov) {
    const body = qs('#proc-body');
    const kpi = (ic, cls, label, value, sub) => `<div class="proc-kpi ${cls}">
      <span class="pk-ic">${icon(ic, 19)}</span>
      <div class="pk-main"><div class="pk-lbl">${esc(label)}</div><div class="pk-val num">${value}</div><div class="pk-sub">${sub}</div></div>
    </div>`;
    const payCount = ov.suppliers.filter((s) => s.balance > 0.005).length;
    const openInv = [];
    const seenInv = new Set();
    for (const i of [...(ov.overdue_invoices || []), ...(ov.upcoming || [])]) { if (!seenInv.has(i.id)) { seenInv.add(i.id); openInv.push(i); } }
    const openInvRows = openInv.slice(0, 6).map((i) => `<tr class="proc-click" data-ov-inv="${i.id}">
      <td class="proc-stack-main"><div class="cell-main num ltr">${esc(i.number)}</div><div class="cell-sub">${esc(i.supplier_name)}</div></td>
      <td class="num" data-label="الاستحقاق"><span class="proc-nowrap">${esc(fmtDate(i.due_date))}</span></td>
      <td data-label="الحالة">${i.overdue ? `<span class="pill pill-red no-dot">متأخرة ${esc(i.days_overdue)} يوم</span>` : `<span class="pill pill-blue no-dot">مستحقة</span>`}</td>
      <td class="num bold ${i.overdue ? 'red-txt' : ''}" data-label="المتبقي">${money(i.balance)}</td>
      <td class="actions"><button class="btn btn-ghost btn-sm" type="button" data-ov-inv="${i.id}">عرض</button></td>
    </tr>`).join('');
    const openOrdRows = (ov.open_orders || []).slice(0, 6).map((o) => `<tr class="proc-click" data-ov-po="${o.id}">
      <td class="proc-stack-main"><div class="cell-main num ltr">${esc(o.number)}</div><div class="cell-sub">${esc(o.supplier_name || '')}</div></td>
      <td class="num" data-label="التسليم"><span class="proc-nowrap ${o.expected_date && o.expected_date < ov.today ? 'red-txt bold' : ''}">${o.expected_date ? esc(fmtDate(o.expected_date)) : '<span class="muted">—</span>'}</span></td>
      <td data-label="الاستلام" style="min-width:78px"><div class="proc-progress"><span style="width:${Number(o.received_pct) || 0}%"></span></div><div class="cell-sub num">${esc(o.received_pct || 0)}%</div></td>
      <td class="num" data-label="الإجمالي">${money(o.subtotal)}</td>
      <td data-label="الحالة">${poStatusPill(o.status)}</td>
      <td class="actions"><button class="btn btn-ghost btn-sm" type="button" data-ov-po="${o.id}">عرض</button></td>
    </tr>`).join('');
    const lowRows = (ov.low_stock || []).map((p) => {
      const pct = Number(p.reorder_level) > 0 ? Math.min(100, Math.round((Number(p.stock_qty) / Number(p.reorder_level)) * 100)) : 0;
      return `<div class="proc-low-row">
        <div class="grow"><b>${esc(p.name)}</b><div class="cell-sub"><span class="ltr num">${esc(p.sku || '')}</span> · ${p.kind === 'retail' ? 'للبيع' : 'مستهلك خدمة'}</div>
          <div class="proc-progress ${Number(p.stock_qty) <= 0 ? 'out' : 'low'}"><span style="width:${pct}%"></span></div></div>
        <div class="proc-low-nums"><b class="num ${Number(p.stock_qty) <= 0 ? 'red-txt' : ''}">${qty(p.stock_qty)}</b><span class="small muted">${esc(p.unit || '')}</span><div class="cell-sub">حد الطلب ${qty(p.reorder_level)}</div></div>
      </div>`;
    }).join('');
    const recentRows = (ov.recent_invoices || []).slice(0, 6).map((i) => `<tr class="proc-click" data-ov-inv="${i.id}">
      <td class="proc-stack-main"><div class="cell-main num ltr">${esc(i.number)}</div><div class="cell-sub">${esc(i.supplier_name)}</div></td>
      <td class="num" data-label="التاريخ"><span class="proc-nowrap">${esc(fmtDate(i.invoice_date))}</span></td>
      <td class="num bold" data-label="الإجمالي">${money(i.total)}</td>
      <td data-label="الحالة">${invStatusPill(i.status)}</td>
    </tr>`).join('');

    body.innerHTML = `
      <div class="proc-kpis">
        ${kpi('wallet', '', 'إجمالي المستحق للموردين', money(ov.payable_total), `${payCount} مورد عليهم مستحقات${ov.credit_total > 0.005 ? ` · أرصدة دائنة لنا ${money(ov.credit_total)}` : ''}`)}
        ${kpi('alert', ov.overdue_count ? 'danger' : 'ok', 'مستحقات متأخرة', money(ov.overdue_total), ov.overdue_count ? `${ov.overdue_count} فاتورة تجاوزت تاريخ الاستحقاق` : 'لا توجد فواتير متأخرة — ممتاز')}
        ${kpi('cart', 'gold', 'مشتريات الشهر', money(ov.purchases_month), `${ov.purchases_month_count} فاتورة مشتريات هذا الشهر`)}
        ${kpi('dollar', 'green', 'مدفوعات الشهر', money(ov.payments_month), `${ov.payments_month_count} سند سداد للموردين هذا الشهر`)}
      </div>
      <div class="proc-quick">
        <div class="proc-q"><span class="pq-ic">${icon('clipboard', 16)}</span><div><b class="num">${esc(ov.open_orders_count)}</b><span>أمر شراء مفتوح${ov.draft_orders_count ? ` · منها ${esc(ov.draft_orders_count)} مسودة` : ''}</span></div></div>
        <div class="proc-q"><span class="pq-ic amber">${icon('box', 16)}</span><div><b class="num">${esc(ov.low_stock_count)}</b><span>صنف تحت حد إعادة الطلب</span></div></div>
        <div class="proc-q"><span class="pq-ic green">${icon('users', 16)}</span><div><b class="num">${esc(ov.active_suppliers)}</b><span>مورد نشط من إجمالي ${esc(ov.suppliers_count)}</span></div></div>
        <div class="proc-q-actions">
          ${canSupManage ? `<button class="btn btn-ghost btn-sm" id="ov-new-sup">${icon('user-plus', 15)} مورد جديد</button>` : ''}
          ${canManage ? `<button class="btn btn-primary btn-sm" id="ov-new-po">${icon('plus', 15)} أمر شراء جديد</button>` : ''}
          ${canManage ? `<button class="btn btn-dark btn-sm" id="ov-new-inv">${icon('receipt', 15)} فاتورة مشتريات</button>` : ''}
        </div>
      </div>
      <div class="proc-ov-grid">
        <section class="proc-card">
          <div class="proc-card-head">
            <div><h3>${icon('clock', 16)} فواتير مستحقة ومتأخرة</h3><div class="sub">أقرب الاستحقاقات أولًا — المتأخرة تظهر باللون الأحمر</div></div>
            <button class="btn btn-ghost btn-sm" type="button" data-goto-tab="invoices">كل الفواتير ${icon('arrow-left', 14)}</button>
          </div>
          ${openInvRows.length ? `<div class="table-wrap"><table class="table proc-table proc-stack"><thead><tr><th>الفاتورة / المورد</th><th>الاستحقاق</th><th>الحالة</th><th>المتبقي</th><th></th></tr></thead><tbody>${openInvRows}</tbody></table></div>` : emptyState('check-circle', 'لا توجد فواتير مستحقة', 'كل فواتير المشتريات مسددة بالكامل.')}
        </section>
        <section class="proc-card">
          <div class="proc-card-head">
            <div><h3>${icon('clipboard', 16)} أوامر الشراء المفتوحة</h3><div class="sub">المسودات والأوامر المُرسلة وغير المستلمة بالكامل</div></div>
            <button class="btn btn-ghost btn-sm" type="button" data-goto-tab="orders">كل الأوامر ${icon('arrow-left', 14)}</button>
          </div>
          ${openOrdRows.length ? `<div class="table-wrap"><table class="table proc-table proc-stack"><thead><tr><th>الأمر / المورد</th><th>التسليم</th><th>الاستلام</th><th>الإجمالي</th><th>الحالة</th><th></th></tr></thead><tbody>${openOrdRows}</tbody></table></div>` : emptyState('clipboard', 'لا توجد أوامر شراء مفتوحة', 'كل أوامر الشراء مكتملة أو ملغاة.')}
        </section>
        <section class="proc-card">
          <div class="proc-card-head">
            <div><h3>${icon('box', 16)} أصناف تحت حد إعادة الطلب</h3><div class="sub">ابدئي بشرائها من الموردين لتجنب نفاد المخزون</div></div>
            ${can('inventory.view') ? `<a class="btn btn-ghost btn-sm" href="#/inventory">المخزون ${icon('arrow-left', 14)}</a>` : ''}
          </div>
          ${lowRows.length ? `<div class="proc-low-list">${lowRows}</div>` : emptyState('check-circle', 'المخزون بحالة جيدة', 'لا توجد أصناف تحت حد إعادة الطلب حاليًا.')}
        </section>
        <section class="proc-card">
          <div class="proc-card-head">
            <div><h3>${icon('receipt', 16)} أحدث فواتير المشتريات</h3><div class="sub">آخر الفواتير المسجلة على الموردين</div></div>
            <button class="btn btn-ghost btn-sm" type="button" data-goto-tab="invoices">عرض الكل ${icon('arrow-left', 14)}</button>
          </div>
          ${recentRows.length ? `<div class="table-wrap"><table class="table proc-table proc-stack"><thead><tr><th>الفاتورة / المورد</th><th>التاريخ</th><th>الإجمالي</th><th>الحالة</th></tr></thead><tbody>${recentRows}</tbody></table></div>` : emptyState('receipt', 'لا توجد فواتير مشتريات بعد', 'سجّلي أول فاتورة مشتريات أو استلمي أمر شراء.')}
        </section>
      </div>`;

    body.querySelectorAll('[data-goto-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.gotoTab)));
    body.querySelectorAll('[data-ov-inv]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openInvoiceDrawer(Number(b.dataset.ovInv), { onChanged: () => loadOverview() }); }));
    body.querySelectorAll('[data-ov-po]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); openPODrawer(Number(b.dataset.ovPo), { onChanged: () => loadOverview() }); }));
    qs('#ov-new-sup', body)?.addEventListener('click', () => openSupplierModal(null, { onDone: () => loadOverview() }));
    qs('#ov-new-po', body)?.addEventListener('click', () => openOrderModal(null, { onDone: () => loadOverview() }));
    qs('#ov-new-inv', body)?.addEventListener('click', () => openInvoiceModal({ onDone: () => loadOverview() }));
  }

  /* ================= SUPPLIERS ================= */
  let supRows = null;

  async function loadSuppliersTab() {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try { supRows = await getSuppliers(true); } catch (e) { if (tab === 'suppliers') failTab(e, 'proc-sup-retry'); return; }
    if (tab !== 'suppliers' || !qs('#proc-body')) return;
    paintSuppliersTab();
  }

  function paintSuppliersTab() {
    const body = qs('#proc-body');
    const cats = [...new Set(supRows.map((s) => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ar'));
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="ps-search" placeholder="ابحثي بالاسم أو الكود أو الهاتف أو جهة الاتصال…" value="${esc(st.sup.search)}"></div>
        <select class="select" id="ps-status" style="width:auto;min-width:135px" aria-label="حالة المورد">
          <option value="all">كل الموردين</option>
          <option value="active" ${st.sup.status === 'active' ? 'selected' : ''}>نشط</option>
          <option value="inactive" ${st.sup.status === 'inactive' ? 'selected' : ''}>موقوف</option>
          <option value="due" ${st.sup.status === 'due' ? 'selected' : ''}>عليه مستحقات</option>
        </select>
        <select class="select" id="ps-cat" style="width:auto;min-width:135px" aria-label="التصنيف">
          <option value="all">كل التصنيفات</option>
          ${cats.map((c) => `<option value="${esc(c)}" ${st.sup.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="ps-count"></span>
        <button class="btn btn-ghost btn-sm" id="ps-export" type="button">${icon('download', 15)} تصدير CSV</button>
        ${canSupManage ? `<button class="btn btn-primary btn-sm" id="ps-new" type="button">${icon('plus', 15)} مورد جديد</button>` : ''}
      </div>
      <div id="ps-table"></div>`;
    const applySearch = debounce((v) => { if (qs('#ps-search')) { st.sup.search = v.trim(); paintSupRows(); } }, 180);
    qs('#ps-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
    qs('#ps-status').addEventListener('change', (e) => { st.sup.status = e.target.value; paintSupRows(); });
    qs('#ps-cat').addEventListener('change', (e) => { st.sup.category = e.target.value; paintSupRows(); });
    qs('#ps-export').addEventListener('click', exportSuppliersCsv);
    qs('#ps-new')?.addEventListener('click', () => openSupplierModal(null, { onDone: () => loadSuppliersTab() }));
    paintSupRows();
  }

  function paintSupRows() {
    const wrap = qs('#ps-table');
    if (!wrap) return;
    const s = st.sup;
    let list = supRows.slice();
    if (s.status === 'active') list = list.filter((x) => x.is_active);
    else if (s.status === 'inactive') list = list.filter((x) => !x.is_active);
    else if (s.status === 'due') list = list.filter((x) => Number(x.balance) > 0.005);
    if (s.category !== 'all') list = list.filter((x) => x.category === s.category);
    if (s.search) {
      const q = s.search.toLowerCase();
      list = list.filter((x) => [x.name, x.code, x.phone, x.contact_name, x.category, x.email].some((v) => String(v || '').toLowerCase().includes(q)));
    }
    qs('#ps-count').textContent = `${list.length} مورد`;
    if (!list.length) {
      wrap.innerHTML = emptyState('users', 'لا يوجد موردون مطابقون', supRows.length ? 'جرّبي تغيير عوامل التصفية أو البحث.' : 'ابدئي بإضافة أول مورد للمركز.',
        canSupManage ? `<button class="btn btn-primary btn-sm" id="ps-empty-new" type="button">${icon('plus', 15)} مورد جديد</button>` : '');
      qs('#ps-empty-new')?.addEventListener('click', () => openSupplierModal(null, { onDone: () => loadSuppliersTab() }));
      return;
    }
    wrap.innerHTML = `<div class="table-wrap"><table class="table proc-table table-reflow-auto cols-2">
      <thead><tr><th>المورد</th><th>التصنيف</th><th>التواصل</th><th>مهلة السداد</th><th>آخر شراء</th><th>المستحق الحالي</th><th>متأخر</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${list.map((x) => {
        const bal = Number(x.balance) || 0;
        const overdue = Number(x.overdue_amount) || 0;
        const balHtml = bal > 0.005 ? `<b class="num red-txt">${money(bal)}</b>` : bal < -0.005 ? `<b class="num green-txt">${money(-bal)}</b><div class="cell-sub">رصيد دائن لنا</div>` : '<span class="muted num">0</span>';
        return `<tr data-sup-row="${x.id}" class="${x.is_active ? '' : 'proc-inactive'}">
          <td><button class="proc-sup-cell proc-link-btn" type="button" data-stmt="${x.id}">${avatarHtml(x.name)}<span><b class="cell-main">${esc(x.name)}</b><span class="cell-sub"><span class="num ltr">${esc(x.code)}</span>${x.opening_balance > 0 ? ` · رصيد افتتاحي ${money(x.opening_balance)}` : ''}</span></span></button></td>
          <td>${x.category ? `<span class="proc-tag">${esc(x.category)}</span>` : '<span class="muted">—</span>'}</td>
          <td><div class="small">${x.phone ? `<span class="num ltr">${esc(x.phone)}</span>` : '<span class="muted">لا يوجد هاتف</span>'}</div>${x.contact_name ? `<div class="cell-sub">${esc(x.contact_name)}</div>` : ''}</td>
          <td class="small">${Number(x.payment_terms) > 0 ? `${esc(x.payment_terms)} يوم` : '<span class="muted">فوري</span>'}</td>
          <td class="small num" style="white-space:nowrap">${x.last_purchase_date ? esc(fmtDate(x.last_purchase_date)) : '<span class="muted">—</span>'}<div class="cell-sub">${x.invoice_count ? `${esc(x.invoice_count)} فاتورة` : 'لا فواتير'}</div></td>
          <td>${balHtml}</td>
          <td>${overdue > 0.005 ? `<b class="num red-txt">${money(overdue)}</b>` : '<span class="muted">—</span>'}</td>
          <td>${x.is_active ? '<span class="pill pill-green no-dot">نشط</span>' : '<span class="pill pill-neutral no-dot">موقوف</span>'}</td>
          <td><div class="actions">
            <button class="btn btn-ghost btn-sm" type="button" data-stmt="${x.id}">${icon('eye', 14)} كشف الحساب</button>
            ${canSupManage ? `<button class="btn btn-ghost btn-sm" type="button" data-sup-edit="${x.id}">${icon('edit', 14)} تعديل</button>` : ''}
          </div></td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    wrap.querySelectorAll('[data-stmt]').forEach((b) => b.addEventListener('click', () => openSupplierStatement(Number(b.dataset.stmt), { onChanged: () => loadSuppliersTab() })));
    wrap.querySelectorAll('[data-sup-edit]').forEach((b) => b.addEventListener('click', () => {
      const sup = supRows.find((x) => x.id === Number(b.dataset.supEdit));
      if (sup) openSupplierModal(sup, { onDone: () => loadSuppliersTab() });
    }));
  }

  function exportSuppliersCsv() {
    if (!supRows) return;
    const rows = [['الكود', 'الاسم', 'جهة الاتصال', 'الهاتف', 'البريد الإلكتروني', 'التصنيف', 'مهلة السداد (يوم)', 'الرقم الضريبي', 'العنوان', 'الرصيد الافتتاحي', 'المستحق الحالي', 'متأخر', 'عدد الفواتير', 'آخر شراء', 'الحالة', 'ملاحظات']];
    for (const x of supRows) rows.push([x.code, x.name, x.contact_name || '', x.phone || '', x.email || '', x.category || '', x.payment_terms, x.tax_number || '', x.address || '', x.opening_balance, x.balance, x.overdue_amount, x.invoice_count, x.last_purchase_date || '', x.is_active ? 'نشط' : 'موقوف', x.notes || '']);
    downloadCSV(`royal-beauty-suppliers-${todayStr()}.csv`, rows);
  }

  /* ================= PURCHASE ORDERS ================= */
  let ordRows = null, ordSuppliers = [];

  async function loadOrdersTab() {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      ordRows = await api.get('/api/procurement/orders');
      ordSuppliers = await getSuppliers(true).catch(() => supplierCache || []);
    } catch (e) { if (tab === 'orders') failTab(e, 'proc-ord-retry'); return; }
    if (tab !== 'orders' || !qs('#proc-body')) return;
    paintOrdersTab();
  }

  function paintOrdersTab() {
    const body = qs('#proc-body');
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="po-search" placeholder="ابحثي برقم الأمر أو اسم المورد أو الملاحظات…" value="${esc(st.ord.search)}"></div>
        <select class="select" id="po-status" style="width:auto;min-width:150px" aria-label="حالة أمر الشراء">
          <option value="all">كل الحالات</option>
          <option value="open" ${st.ord.status === 'open' ? 'selected' : ''}>المفتوحة</option>
          ${Object.entries(PO_STATUS).map(([k, v]) => `<option value="${k}" ${st.ord.status === k ? 'selected' : ''}>${esc(v[0])}</option>`).join('')}
        </select>
        <select class="select" id="po-supplier" style="width:auto;min-width:170px;max-width:240px" aria-label="المورد">
          <option value="all">كل الموردين</option>
          ${ordSuppliers.map((s) => `<option value="${s.id}" ${String(st.ord.supplier) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="po-count"></span>
        <button class="btn btn-ghost btn-sm" id="po-export" type="button">${icon('download', 15)} تصدير CSV</button>
        ${canManage ? `<button class="btn btn-primary btn-sm" id="po-new" type="button">${icon('plus', 15)} أمر شراء جديد</button>` : ''}
      </div>
      <div id="po-table"></div>`;
    const applySearch = debounce((v) => { if (qs('#po-search')) { st.ord.search = v.trim(); paintOrdRows(); } }, 180);
    qs('#po-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
    qs('#po-status').addEventListener('change', (e) => { st.ord.status = e.target.value; paintOrdRows(); });
    qs('#po-supplier').addEventListener('change', (e) => { st.ord.supplier = e.target.value; paintOrdRows(); });
    qs('#po-export').addEventListener('click', exportOrdersCsv);
    qs('#po-new')?.addEventListener('click', () => openOrderModal(null, { onDone: () => loadOrdersTab() }));
    paintOrdRows();
  }

  function paintOrdRows() {
    const wrap = qs('#po-table');
    if (!wrap) return;
    const f = st.ord, today = todayStr();
    let list = (ordRows || []).slice();
    if (f.status === 'open') list = list.filter((o) => ['draft', 'ordered', 'partially_received'].includes(o.status));
    else if (f.status !== 'all') list = list.filter((o) => o.status === f.status);
    if (f.supplier !== 'all') list = list.filter((o) => o.supplier_id === Number(f.supplier));
    if (f.search) {
      const q = f.search.toLowerCase();
      list = list.filter((o) => [o.number, o.supplier_name, o.notes].some((v) => String(v || '').toLowerCase().includes(q)));
    }
    qs('#po-count').textContent = `${list.length} أمر شراء`;
    if (!list.length) {
      wrap.innerHTML = emptyState('clipboard', 'لا توجد أوامر شراء مطابقة', (ordRows || []).length ? 'جرّبي تغيير عوامل التصفية.' : 'ابدئي بإنشاء أمر شراء للمورد ثم أرسليه واستلمي الأصناف عند وصولها.',
        canManage ? `<button class="btn btn-primary btn-sm" id="po-empty-new" type="button">${icon('plus', 15)} أمر شراء جديد</button>` : '');
      qs('#po-empty-new')?.addEventListener('click', () => openOrderModal(null, { onDone: () => loadOrdersTab() }));
      return;
    }
    wrap.innerHTML = `<div class="table-wrap"><table class="table proc-table table-reflow-auto cols-2">
      <thead><tr><th>رقم الأمر</th><th>المورد</th><th>تاريخ الأمر</th><th>التسليم المتوقع</th><th>الحالة</th><th>الاستلام</th><th>الإجمالي</th><th>الفواتير</th><th></th></tr></thead>
      <tbody>${list.map((o) => {
        const open = ['draft', 'ordered', 'partially_received'].includes(o.status);
        const late = open && o.expected_date && o.expected_date < today;
        return `<tr class="proc-click" data-po-row="${o.id}">
          <td><button class="proc-link-btn num ltr" type="button" data-po-open="${o.id}">${esc(o.number)}</button>${o.notes ? `<div class="cell-sub proc-ellipsis">${esc(o.notes)}</div>` : ''}</td>
          <td><div class="cell-main">${esc(o.supplier_name)}</div><div class="cell-sub num ltr">${esc(o.supplier_code || '')}</div></td>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(o.order_date))}</td>
          <td class="num" style="white-space:nowrap">${o.expected_date ? `<span class="${late ? 'red-txt bold' : ''}">${esc(fmtDate(o.expected_date))}</span>${late ? '<div class="cell-sub red-txt">متأخر عن الموعد</div>' : ''}` : '<span class="muted">—</span>'}</td>
          <td>${poStatusPill(o.status)}</td>
          <td style="min-width:104px"><div class="proc-progress"><span style="width:${Number(o.received_pct) || 0}%"></span></div><div class="cell-sub num">${esc(o.received_pct || 0)}% · ${qty(o.item_count)} صنف</div></td>
          <td class="num bold">${money(o.subtotal)}</td>
          <td class="num">${Number(o.invoice_count) ? `<span class="pill pill-blue no-dot">${esc(o.invoice_count)} فاتورة</span>` : '<span class="muted">—</span>'}</td>
          <td><div class="actions"><button class="btn btn-ghost btn-sm" type="button" data-po-open="${o.id}">${icon('eye', 14)} عرض</button></div></td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    wrap.querySelectorAll('[data-po-open]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      openPODrawer(Number(b.dataset.poOpen), { onChanged: () => loadOrdersTab() });
    }));
  }

  function exportOrdersCsv() {
    if (!ordRows) return;
    const rows = [['رقم الأمر', 'المورد', 'تاريخ الأمر', 'التسليم المتوقع', 'الحالة', 'إجمالي الأمر', 'قيمة المستلم', 'نسبة الاستلام', 'عدد الفواتير', 'ملاحظات']];
    for (const o of ordRows) rows.push([o.number, o.supplier_name, o.order_date, o.expected_date || '', (PO_STATUS[o.status] || [o.status])[0], o.subtotal, o.received_value, `${o.received_pct}%`, o.invoice_count, o.notes || '']);
    downloadCSV(`royal-beauty-purchase-orders-${todayStr()}.csv`, rows);
  }

  /* ================= PURCHASE INVOICES ================= */
  let invRows = [], invSuppliers = [], invSeq = 0;
  const INV_FILTERS = [
    ['all', 'كل الحالات'], ['overdue', 'المتأخرة'], ['open', 'غير مسددة (كلها)'], ['unpaid', 'غير مسددة'], ['partially_paid', 'مسددة جزئيًا'],
    ['paid', 'مسددة'], ['returned', 'مرتجعة بالكامل'], ['voided', 'ملغاة']
  ];

  async function fetchInvoices() {
    const f = st.inv;
    const params = { status: f.status === 'all' ? '' : f.status, supplier_id: f.supplier === 'all' ? '' : f.supplier, search: f.search || '' };
    invRows = await api.get('/api/procurement/invoices', params);
  }

  async function loadInvoicesTab() {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    const seq = ++invSeq;
    try {
      const [rows, sups] = await Promise.all([fetchInvoices(), getSuppliers(true)]);
      invSuppliers = sups;
      if (seq !== invSeq) return;
    } catch (e) { if (tab === 'invoices') failTab(e, 'proc-inv-retry'); return; }
    if (tab !== 'invoices' || !qs('#proc-body')) return;
    paintInvoicesTab();
  }

  function paintInvoicesTab() {
    const body = qs('#proc-body');
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="pi-search" placeholder="ابحثي برقم الفاتورة أو مرجع المورد أو اسم المورد…" value="${esc(st.inv.search)}"></div>
        <select class="select" id="pi-status" style="width:auto;min-width:160px" aria-label="حالة الفاتورة">
          ${INV_FILTERS.map(([k, l]) => `<option value="${k}" ${st.inv.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <select class="select" id="pi-supplier" style="width:auto;min-width:170px;max-width:240px" aria-label="المورد">
          <option value="all">كل الموردين</option>
          ${invSuppliers.map((s) => `<option value="${s.id}" ${String(st.inv.supplier) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="pi-count"></span>
        <button class="btn btn-ghost btn-sm" id="pi-export" type="button">${icon('download', 15)} تصدير CSV</button>
        ${canManage ? `<button class="btn btn-primary btn-sm" id="pi-new" type="button">${icon('plus', 15)} فاتورة مشتريات</button>` : ''}
      </div>
      <div id="pi-summary"></div>
      <div id="pi-table"></div>`;
    const reload = async () => {
      const wrap = qs('#pi-table');
      if (wrap) wrap.innerHTML = loadingBlock();
      const seq = ++invSeq;
      try { await fetchInvoices(); } catch (e) { if (seq === invSeq) { failTab(e, 'proc-inv-retry'); } return; }
      if (seq !== invSeq || tab !== 'invoices') return;
      paintInvRows();
    };
    const applySearch = debounce((v) => { if (!qs('#pi-search')) return; st.inv.search = v.trim(); reload(); }, 260);
    qs('#pi-search').addEventListener('input', (e) => { st.inv.search = e.currentTarget.value.trim(); applySearch(e.currentTarget.value); });
    qs('#pi-status').addEventListener('change', (e) => { st.inv.status = e.target.value; reload(); });
    qs('#pi-supplier').addEventListener('change', (e) => { st.inv.supplier = e.target.value; reload(); });
    qs('#pi-export').addEventListener('click', exportInvoicesCsv);
    qs('#pi-new')?.addEventListener('click', () => openInvoiceModal({ onDone: () => loadInvoicesTab() }));
    paintInvRows();
  }

  function paintInvRows() {
    const wrap = qs('#pi-table'), sumEl = qs('#pi-summary');
    if (!wrap) return;
    const list = invRows || [];
    const totals = list.reduce((a, i) => {
      if (i.status === 'voided') return a;
      a.total += Number(i.total) || 0; a.paid += Number(i.paid_total) || 0; a.ret += Number(i.returned_total) || 0;
      if (i.balance > 0.005) a.balance += Number(i.balance);
      if (i.overdue) a.overdue += Number(i.balance);
      return a;
    }, { total: 0, paid: 0, ret: 0, balance: 0, overdue: 0 });
    if (sumEl) sumEl.innerHTML = list.length ? `<div class="proc-sum">
      <div class="proc-sum-item"><span>عدد الفواتير</span><b class="num">${esc(list.length)}</b></div>
      <div class="proc-sum-item"><span>إجمالي الفواتير</span><b class="num">${money(totals.total)}</b></div>
      <div class="proc-sum-item"><span>المدفوع</span><b class="num green-txt">${money(totals.paid)}</b></div>
      <div class="proc-sum-item"><span>المرتجعات</span><b class="num">${money(totals.ret)}</b></div>
      <div class="proc-sum-item"><span>المتبقي</span><b class="num ${totals.balance > 0.005 ? 'red-txt' : ''}">${money(totals.balance)}</b></div>
      <div class="proc-sum-item danger"><span>منه متأخر</span><b class="num">${money(totals.overdue)}</b></div>
    </div>` : '';
    qs('#pi-count').textContent = `${list.length} فاتورة`;
    if (!list.length) {
      wrap.innerHTML = emptyState('receipt', 'لا توجد فواتير مشتريات مطابقة', st.inv.search || st.inv.status !== 'all' || st.inv.supplier !== 'all' ? 'جرّبي تغيير عوامل التصفية.' : 'ابدئي بتسجيل فاتورة مشتريات مباشرة أو استلام أمر شراء من الموردين.',
        canManage ? `<button class="btn btn-primary btn-sm" id="pi-empty-new" type="button">${icon('plus', 15)} فاتورة مشتريات</button>` : '');
      qs('#pi-empty-new')?.addEventListener('click', () => openInvoiceModal({ onDone: () => loadInvoicesTab() }));
      return;
    }
    wrap.innerHTML = `<div class="table-wrap"><table class="table proc-table table-reflow-auto cols-2">
      <thead><tr><th>الفاتورة</th><th>المورد</th><th>تاريخ الفاتورة / الاستحقاق</th><th>الإجمالي</th><th>المدفوع</th><th>المرتجعات</th><th>المتبقي</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${list.map((i) => {
        const voided = i.status === 'voided';
        const statusHtml = `<div class="proc-status-cell">${invStatusPill(i.status)}${i.overdue ? `<span class="pill pill-red no-dot">متأخرة ${esc(i.days_overdue)} يوم</span>` : ''}</div>`;
        return `<tr class="proc-click ${voided ? 'proc-inactive' : ''}" data-inv-row="${i.id}">
          <td><div class="cell-main num ltr">${esc(i.number)}</div><div class="cell-sub">${i.order_number ? `أمر شراء <span class="num ltr">${esc(i.order_number)}</span>` : 'فاتورة مباشرة'}${i.supplier_invoice_no ? ` · مرجع المورد ${esc(i.supplier_invoice_no)}` : ''}</div></td>
          <td><div class="cell-main">${esc(i.supplier_name)}</div><div class="cell-sub">${i.payments_count ? `${esc(i.payments_count)} سند سداد` : 'بدون سداد'} · ${esc(i.item_count)} صنف</div></td>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(i.invoice_date))}<div class="cell-sub ${i.overdue ? 'red-txt bold' : ''}">الاستحقاق ${esc(fmtDate(i.due_date))}</div></td>
          <td class="num bold">${money(i.total)}</td>
          <td class="num">${Number(i.paid_total) > 0 ? money(i.paid_total) : '<span class="muted">—</span>'}</td>
          <td class="num">${Number(i.returned_total) > 0 ? `<span class="purple-txt">${money(i.returned_total)}</span>` : '<span class="muted">—</span>'}</td>
          <td class="num bold ${!voided && i.balance > 0.005 ? 'red-txt' : ''}">${voided ? '<span class="muted">—</span>' : money(Math.abs(i.balance))}${!voided && i.balance < -0.005 ? '<div class="cell-sub green-txt">دائن لنا</div>' : ''}</td>
          <td>${statusHtml}</td>
          <td><div class="actions"><button class="btn btn-ghost btn-sm" type="button" data-inv-open="${i.id}">${icon('eye', 14)} عرض</button></div></td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
    wrap.querySelectorAll('[data-inv-open], [data-inv-row]').forEach((el) => el.addEventListener('click', (e) => {
      const id = Number(el.dataset.invOpen || el.dataset.invRow);
      if (!id) return;
      if (el.hasAttribute('data-inv-row') && e.target.closest('button, a')) return;
      openInvoiceDrawer(id, { onChanged: () => loadInvoicesTab() });
    }));
  }

  function exportInvoicesCsv() {
    const rows = [['رقم الفاتورة', 'مرجع المورد', 'أمر الشراء', 'المورد', 'تاريخ الفاتورة', 'تاريخ الاستحقاق', 'عدد الأصناف', 'إجمالي البنود', 'الخصم', 'الضريبة', 'الإجمالي', 'المدفوع', 'المرتجع', 'المتبقي', 'الحالة', 'متأخرة (أيام)', 'ملاحظات']];
    for (const i of invRows || []) rows.push([i.number, i.supplier_invoice_no || '', i.order_number || '', i.supplier_name, i.invoice_date, i.due_date, i.item_count, i.subtotal, i.discount, i.tax, i.total, i.paid_total, i.returned_total, i.balance,
      (INV_STATUS[i.status] || [i.status])[0], i.overdue ? i.days_overdue : '', i.notes || '']);
    downloadCSV(`royal-beauty-purchase-invoices-${todayStr()}.csv`, rows);
    toast('تم تجهيز ملف فواتير المشتريات', 'success', 1800);
  }

  /* ================= SUPPLIER PAYMENTS ================= */
  let payRows = [], paySuppliers = [], paySeq = 0;

  async function fetchPayments() {
    const f = st.pay;
    payRows = await api.get('/api/procurement/payments', {
      supplier_id: f.supplier === 'all' ? '' : f.supplier, method: f.method === 'all' ? '' : f.method, from: f.from || '', to: f.to || ''
    });
  }

  async function loadPaymentsTab() {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    const seq = ++paySeq;
    try {
      const [, sups] = await Promise.all([fetchPayments(), getSuppliers(true)]);
      paySuppliers = sups;
      if (seq !== paySeq) return;
    } catch (e) { if (tab === 'payments') failTab(e, 'proc-pay-retry'); return; }
    if (tab !== 'payments' || !qs('#proc-body')) return;
    paintPaymentsTab();
  }

  function paintPaymentsTab() {
    const body = qs('#proc-body');
    const f = st.pay;
    body.innerHTML = `
      <div class="toolbar">
        <select class="select" id="pp-supplier" style="width:auto;min-width:180px;max-width:250px" aria-label="المورد">
          <option value="all">كل الموردين</option>
          ${paySuppliers.map((s) => `<option value="${s.id}" ${String(f.supplier) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
        </select>
        <select class="select" id="pp-method" style="width:auto;min-width:150px" aria-label="طريقة السداد">
          <option value="all">كل طرق السداد</option>
          ${PAY_METHODS.map((m) => `<option value="${m}" ${f.method === m ? 'selected' : ''}>${esc(METHODS[m])}</option>`).join('')}
        </select>
        <input type="date" class="input" id="pp-from" value="${esc(f.from)}" style="width:150px;height:40px" max="${todayStr()}" aria-label="من تاريخ">
        <span class="small muted">إلى</span>
        <input type="date" class="input" id="pp-to" value="${esc(f.to)}" style="width:150px;height:40px" max="${todayStr()}" aria-label="إلى تاريخ">
        <button class="btn btn-ghost btn-sm" id="pp-clear" type="button" title="مسح عوامل التصفية">${icon('x', 14)} مسح</button>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="pp-count"></span>
        <button class="btn btn-ghost btn-sm" id="pp-export" type="button">${icon('download', 15)} تصدير CSV</button>
        ${canPay ? `<button class="btn btn-primary btn-sm" id="pp-new" type="button">${icon('plus', 15)} سداد جديد</button>` : ''}
      </div>
      <div id="pp-summary"></div>
      <div id="pp-table"></div>`;
    const reload = async () => {
      const wrap = qs('#pp-table');
      if (wrap) wrap.innerHTML = loadingBlock();
      const seq = ++paySeq;
      try { await fetchPayments(); } catch (e) { if (seq === paySeq) failTab(e, 'proc-pay-retry'); return; }
      if (seq !== paySeq || tab !== 'payments') return;
      paintPayRows();
    };
    qs('#pp-supplier').addEventListener('change', (e) => { f.supplier = e.target.value; reload(); });
    qs('#pp-method').addEventListener('change', (e) => { f.method = e.target.value; reload(); });
    const dateChanged = () => {
      const from = qs('#pp-from').value, to = qs('#pp-to').value;
      if (from && to && from > to) { toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error'); return; }
      f.from = from; f.to = to; reload();
    };
    qs('#pp-from').addEventListener('change', dateChanged);
    qs('#pp-to').addEventListener('change', dateChanged);
    qs('#pp-clear').addEventListener('click', () => { st.pay = { supplier: 'all', method: 'all', from: '', to: '' }; loadPaymentsTab(); });
    qs('#pp-export').addEventListener('click', exportPaymentsCsv);
    qs('#pp-new')?.addEventListener('click', () => openPayModal({ onDone: () => loadPaymentsTab() }));
    paintPayRows();
  }

  function paintPayRows() {
    const wrap = qs('#pp-table'), sumEl = qs('#pp-summary');
    if (!wrap) return;
    const list = payRows || [];
    const filtered = list.filter((p) => {
      if (st.pay.supplier !== 'all' && p.supplier_id !== Number(st.pay.supplier)) return false;
      if (st.pay.method !== 'all' && p.method !== st.pay.method) return false;
      if (st.pay.from && p.payment_date < st.pay.from) return false;
      if (st.pay.to && p.payment_date > st.pay.to) return false;
      return true;
    });
    const total = filtered.reduce((s, p) => s + Number(p.amount || 0), 0);
    const byMethod = {};
    for (const p of filtered) byMethod[p.method] = (byMethod[p.method] || 0) + Number(p.amount || 0);
    if (sumEl) sumEl.innerHTML = filtered.length ? `<div class="proc-sum">
      <div class="proc-sum-item"><span>عدد السندات</span><b class="num">${esc(filtered.length)}</b></div>
      <div class="proc-sum-item"><span>إجمالي المدفوعات</span><b class="num green-txt">${money(total)}</b></div>
      ${PAY_METHODS.filter((m) => byMethod[m]).map((m) => `<div class="proc-sum-item"><span>${esc(METHODS[m])}</span><b class="num">${money(byMethod[m])}</b></div>`).join('')}
    </div>` : '';
    qs('#pp-count').textContent = `${filtered.length} سند سداد`;
    if (!filtered.length) {
      wrap.innerHTML = emptyState('wallet', 'لا توجد سندات سداد مطابقة', list.length ? 'جرّبي تغيير عوامل التصفية.' : 'سجّلي أول سداد لمورد — نقدي من الخزنة أو تحويل بنكي.',
        canPay ? `<button class="btn btn-primary btn-sm" id="pp-empty-new" type="button">${icon('plus', 15)} سداد جديد</button>` : '');
      qs('#pp-empty-new')?.addEventListener('click', () => openPayModal({ onDone: () => loadPaymentsTab() }));
      return;
    }
    wrap.innerHTML = `<div class="table-wrap"><table class="table proc-table table-reflow-auto cols-2">
      <thead><tr><th>رقم السند</th><th>المورد</th><th>على الفاتورة</th><th>تاريخ السداد</th><th>الطريقة</th><th>المرجع</th><th>المبلغ</th><th>بواسطة</th></tr></thead>
      <tbody>${filtered.map((p) => `<tr>
        <td><div class="cell-main num ltr">${esc(p.number)}</div>${p.notes ? `<div class="cell-sub proc-ellipsis" title="${esc(p.notes)}">${esc(p.notes)}</div>` : ''}</td>
        <td><div class="cell-main">${esc(p.supplier_name)}</div><div class="cell-sub num ltr">${esc(p.supplier_code || '')}</div></td>
        <td>${p.invoice_id ? `<button class="proc-link-btn num ltr" type="button" data-pay-inv="${p.invoice_id}">${esc(p.invoice_number || '')}</button>` : '<span class="pill pill-neutral no-dot">سداد على الحساب</span>'}</td>
        <td class="num" style="white-space:nowrap">${esc(fmtDate(p.payment_date))}</td>
        <td>${methodPill(p.method)}</td>
        <td class="small num ltr">${p.reference ? esc(p.reference) : '<span class="muted">—</span>'}</td>
        <td class="num bold green-txt" style="white-space:nowrap">${money(p.amount)}</td>
        <td class="small">${esc(p.created_by_name || '—')}</td>
      </tr>`).join('')}</tbody></table></div>`;
    wrap.querySelectorAll('[data-pay-inv]').forEach((b) => b.addEventListener('click', () => openInvoiceDrawer(Number(b.dataset.payInv), { onChanged: () => loadPaymentsTab() })));
  }

  function exportPaymentsCsv() {
    const rows = [['رقم السند', 'المورد', 'كود المورد', 'رقم الفاتورة', 'تاريخ السداد', 'طريقة السداد', 'المرجع', 'المبلغ', 'ملاحظات', 'بواسطة']];
    for (const p of payRows || []) rows.push([p.number, p.supplier_name, p.supplier_code || '', p.invoice_number || 'سداد على الحساب', p.payment_date, METHODS[p.method] || p.method, p.reference || '', p.amount, p.notes || '', p.created_by_name || '']);
    downloadCSV(`royal-beauty-supplier-payments-${todayStr()}.csv`, rows);
    toast('تم تجهيز ملف مدفوعات الموردين', 'success', 1800);
  }

  /* ================= REPORTS ================= */
  let repData = null, repSeq = 0;
  const REP_PRESETS = [
    ['month', 'هذا الشهر'], ['30d', 'آخر 30 يومًا'], ['90d', 'آخر 90 يومًا'], ['year', 'هذا العام']
  ];
  function repPresetRange(key) {
    const t = todayStr();
    if (key === 'month') return [t.slice(0, 8) + '01', t];
    if (key === '90d') return [addDaysStr(t, -89), t];
    if (key === 'year') return [`${t.slice(0, 4)}-01-01`, t];
    return [addDaysStr(t, -29), t];
  }

  async function loadReportsTab() {
    const body = qs('#proc-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    const seq = ++repSeq;
    try { repData = await api.get('/api/procurement/report', { from: st.rep.from, to: st.rep.to }); } catch (e) { if (tab === 'reports') failTab(e, 'proc-rep-retry'); return; }
    if (seq !== repSeq || tab !== 'reports' || !qs('#proc-body')) return;
    paintReportsTab();
  }

  function paintReportsTab() {
    const body = qs('#proc-body');
    const d = repData, t = d.totals, aging = d.aging || {};
    const activePreset = REP_PRESETS.find(([k]) => { const r = repPresetRange(k); return r[0] === st.rep.from && r[1] === st.rep.to; });
    const agingTotal = AGING_ROWS.reduce((s, [k]) => s + Number(aging[k]?.amount || 0), 0);
    const maxTrend = Math.max(1, ...d.trend.flatMap((m) => [Number(m.purchases), Number(m.returns), Number(m.payments)]));
    const trendHtml = d.trend.map((m) => {
      const lb = monthKeyLabel(m.month);
      const bar = (val, cls) => `<span class="pt-bar ${cls}" style="height:${Math.max(val > 0 ? 3 : 0, Math.round((Number(val) / maxTrend) * 100))}%" title="${esc(lb.name)} ${esc(lb.year)}: ${money(val)}"></span>`;
      return `<div class="pt-col">
        <div class="pt-bars">${bar(m.purchases, 'buy')}${bar(m.returns, 'ret')}${bar(m.payments, 'pay')}</div>
        <div class="pt-lbl">${esc(lb.name)}<span class="num">${esc(lb.year)}</span></div>
        <div class="pt-vals"><span class="num">${moneyK(m.purchases)}</span></div>
      </div>`;
    }).join('');
    const agingHtml = AGING_ROWS.map(([k, label, cls]) => {
      const a = aging[k] || { amount: 0, count: 0 };
      const pct = agingTotal > 0 ? Math.round((Number(a.amount) / agingTotal) * 100) : 0;
      return `<div class="pa-row">
        <div class="pa-top"><span><span class="pill pill-${cls} no-dot">${esc(label)}</span> <span class="small muted">${esc(a.count)} فاتورة</span></span><b class="num">${money(a.amount)}</b></div>
        <div class="pa-track"><span class="pa-fill ${cls}" style="width:${pct}%"></span></div>
      </div>`;
    }).join('');
    const bySupRows = d.by_supplier.map((s) => `<tr>
      <td class="proc-stack-main"><div><div class="cell-main">${esc(s.name)}</div><div class="cell-sub num ltr">${esc(s.code || '')}</div></div></td>
      <td class="num" data-label="الفواتير">${esc(s.invoices)}</td>
      <td class="num bold proc-nowrap" data-label="المشتريات">${money(s.purchases)}</td>
      <td class="num proc-nowrap" data-label="المرتجعات">${s.returns > 0 ? money(s.returns) : '<span class="muted">—</span>'}</td>
      <td class="num green-txt proc-nowrap" data-label="المدفوعات">${money(s.payments)}</td>
      <td class="num bold proc-nowrap ${s.balance > 0.005 ? 'red-txt' : (s.balance < -0.005 ? 'green-txt' : '')}" data-label="الرصيد الحالي">${money(Math.abs(s.balance))}${s.balance < -0.005 ? ' <span class="small">(دائن)</span>' : ''}</td>
    </tr>`).join('');
    const topProducts = d.top_products || [];
    const maxProd = Math.max(1, ...topProducts.map((p) => Number(p.amount) || 0));

    body.innerHTML = `
      <div class="toolbar">
        <div class="segmented gold" id="pr-presets">${REP_PRESETS.map(([k, l]) => `<button type="button" data-preset="${k}" class="${activePreset && activePreset[0] === k ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>
        <input type="date" class="input" id="pr-from" value="${esc(st.rep.from)}" style="width:150px;height:36px" max="${todayStr()}" aria-label="من تاريخ">
        <span class="muted small">إلى</span>
        <input type="date" class="input" id="pr-to" value="${esc(st.rep.to)}" style="width:150px;height:36px" max="${todayStr()}" aria-label="إلى تاريخ">
        <button class="btn btn-ghost btn-sm" id="pr-apply" type="button">${icon('check', 14)} تطبيق</button>
        <div class="toolbar-spacer"></div>
        <button class="btn btn-ghost btn-sm" id="pr-export" type="button">${icon('download', 15)} تصدير CSV</button>
      </div>

      <div class="proc-kpis">
        <div class="proc-kpi gold"><span class="pk-ic">${icon('cart', 19)}</span><div class="pk-main"><div class="pk-lbl">المشتريات خلال الفترة</div><div class="pk-val num">${money(t.purchases)}</div><div class="pk-sub">${esc(t.invoices_count)} فاتورة · بنود ${money(t.subtotal)} · خصم ${money(t.discounts)} · ضريبة ${money(t.tax)}</div></div></div>
        <div class="proc-kpi"><span class="pk-ic">${icon('refresh', 19)}</span><div class="pk-main"><div class="pk-lbl">مرتجعات المشتريات</div><div class="pk-val num">${money(t.returns)}</div><div class="pk-sub">${esc(t.returns_count)} مرتجع خلال الفترة</div></div></div>
        <div class="proc-kpi ok"><span class="pk-ic">${icon('wallet', 19)}</span><div class="pk-main"><div class="pk-lbl">المدفوعات للموردين</div><div class="pk-val num">${money(t.payments_total)}</div><div class="pk-sub">${esc(t.payments_count)} سند سداد خلال الفترة</div></div></div>
        <div class="proc-kpi danger"><span class="pk-ic">${icon('receipt', 19)}</span><div class="pk-main"><div class="pk-lbl">إجمالي المستحق للموردين</div><div class="pk-val num">${money(t.payables_total)}</div><div class="pk-sub">الرصيد القائم حاليًا لكل الموردين</div></div></div>
      </div>

      <div class="proc-rep-grid">
        <section class="proc-card">
          <div class="proc-card-head"><div><h3>${icon('bar-chart', 16)} اتجاه المشتريات والمدفوعات — 6 أشهر</h3><div class="sub">آخر 6 أشهر تنتهي بشهر نهاية الفترة (${esc(fmtDate(st.rep.to))})</div></div>
            <div class="pt-legend"><span><i class="buy"></i>مشتريات</span><span><i class="ret"></i>مرتجعات</span><span><i class="pay"></i>مدفوعات</span></div></div>
          <div class="proc-trend">${trendHtml}</div>
        </section>
        <section class="proc-card">
          <div class="proc-card-head"><div><h3>${icon('clock', 16)} أعمار الديون للموردين</h3><div class="sub">إجمالي المستحق ${money(agingTotal)} موزّع على فترات التأخر (حتى اليوم)</div></div></div>
          <div class="proc-aging">${agingHtml}</div>
          <div class="small muted" style="margin-top:10px">${agingTotal > 0 ? 'ابدئي بالسداد للموردين في الشريحة الحمراء لتقليل المخاطر.' : 'لا توجد مستحقات قائمة للموردين حاليًا.'}</div>
        </section>
      </div>

      <div class="proc-rep-grid2">
        <section class="proc-card">
          <div class="proc-card-head"><div><h3>${icon('users', 16)} المشتريات حسب المورد</h3><div class="sub">${d.by_supplier.length} مورد عليه حركات أو رصيد قائم</div></div></div>
          ${d.by_supplier.length ? `<div class="table-wrap"><table class="table proc-table proc-stack proc-by-sup">
            <thead><tr><th>المورد</th><th>الفواتير</th><th>المشتريات</th><th>المرتجعات</th><th>المدفوعات</th><th>الرصيد الحالي</th></tr></thead>
            <tbody>${bySupRows}</tbody></table></div>` : emptyState('users', 'لا توجد حركات في الفترة', 'جرّبي توسيع الفترة الزمنية.')}
        </section>
        <section class="proc-card">
          <div class="proc-card-head"><div><h3>${icon('box', 16)} أكثر الأصناف شراءً</h3><div class="sub">حسب قيمة المشتريات خلال الفترة</div></div></div>
          ${topProducts.length ? `<div class="proc-top-list">${topProducts.map((p) => `<div class="proc-top-row">
            <div class="proc-top-head"><b>${esc(p.name)}</b><span class="num">${money(p.amount)}</span></div>
            <div class="proc-top-track"><span style="width:${Math.max(3, Math.round((Number(p.amount) / maxProd) * 100))}%"></span></div>
            <div class="cell-sub"><span class="ltr num">${esc(p.sku || '')}</span> · الكمية المشتراة ${qty(p.qty)} ${esc(p.unit || '')}</div>
          </div>`).join('')}</div>` : emptyState('box', 'لا توجد مشتريات في الفترة', 'جرّبي توسيع الفترة الزمنية.')}
        </section>
      </div>`;

    body.querySelectorAll('#pr-presets button').forEach((b) => b.addEventListener('click', () => {
      const r = repPresetRange(b.dataset.preset); st.rep.from = r[0]; st.rep.to = r[1]; loadReportsTab();
    }));
    qs('#pr-apply', body).addEventListener('click', () => {
      const f = qs('#pr-from', body).value, t2 = qs('#pr-to', body).value;
      if (!f || !t2) { toast('اختاري الفترة من وإلى', 'error'); return; }
      if (f > t2) { toast('تاريخ البداية لازم يكون قبل تاريخ النهاية', 'error'); return; }
      if (t2 > todayStr()) { toast('لا يمكن اختيار فترة تنتهي في المستقبل', 'error'); return; }
      st.rep.from = f; st.rep.to = t2; loadReportsTab();
    });
    qs('#pr-export', body).addEventListener('click', exportReportCsv);
  }

  function exportReportCsv() {
    if (!repData) return;
    const d = repData, t = d.totals;
    const rows = [
      ['تقرير المشتريات — ROYAL BEAUTY'], ['الفترة', `${st.rep.from} إلى ${st.rep.to}`], [],
      ['المؤشر', 'القيمة'], ['إجمالي المشتريات', t.purchases], ['عدد الفواتير', t.invoices_count], ['إجمالي البنود', t.subtotal], ['الخصومات', t.discounts], ['الضريبة', t.tax],
      ['مرتجعات المشتريات', t.returns], ['عدد المرتجعات', t.returns_count], ['مدفوعات الموردين', t.payments_total], ['عدد سندات السداد', t.payments_count], ['إجمالي المستحق للموردين حاليًا', t.payables_total], [],
      ['المشتريات حسب المورد'], ['الكود', 'المورد', 'عدد الفواتير', 'المشتريات', 'المرتجعات', 'المدفوعات', 'الرصيد الحالي']
    ];
    for (const s of d.by_supplier) rows.push([s.code || '', s.name, s.invoices, s.purchases, s.returns, s.payments, s.balance]);
    rows.push([], ['أكثر الأصناف شراءً'], ['الكود', 'الصنف', 'الكمية', 'القيمة']);
    for (const p of d.top_products) rows.push([p.sku || '', p.name, p.qty, p.amount]);
    rows.push([], ['الاتجاه الشهري (6 أشهر)'], ['الشهر', 'المشتريات', 'المرتجعات', 'المدفوعات']);
    for (const m of d.trend) rows.push([m.month, m.purchases, m.returns, m.payments]);
    rows.push([], ['أعمار الديون (حتى اليوم)'], ['الفئة', 'عدد الفواتير', 'المبلغ']);
    for (const [k, label] of AGING_ROWS) rows.push([label, d.aging[k]?.count || 0, d.aging[k]?.amount || 0]);
    downloadCSV(`royal-beauty-procurement-report-${st.rep.from}_${st.rep.to}.csv`, rows);
    toast('تم تجهيز ملف التقرير', 'success', 1800);
  }

  // Start loading only after every tab's state (sequences, filters, caches) is initialized,
  // otherwise direct links like #/procurement?tab=invoices hit a temporal-dead-zone error.
  await paintTab();
}

/* ================= MODALS & DRAWERS ================= */
function formErr(el, msg) { if (el) { el.textContent = msg || 'حدث خطأ'; el.classList.remove('hidden'); } }
function moneyInput(id, value = '', attrs = '') {
  return `<div class="input-suffix"><input class="input num" id="${id}" type="number" min="0" step="0.01" value="${esc(value)}" ${attrs}><span>ج.م</span></div>`;
}
function optionHtml(rows, valueKey, labelKey, selected = '') {
  return rows.map((r) => `<option value="${esc(r[valueKey])}" ${String(r[valueKey]) === String(selected) ? 'selected' : ''}>${esc(r[labelKey])}</option>`).join('');
}

async function openSupplierModal(supplier, { onDone } = {}) {
  if (!can('suppliers.manage')) return;
  const isEdit = !!supplier;
  const m = openModal({
    title: isEdit ? 'تعديل بيانات المورد' : 'إضافة مورد جديد', en: 'Supplier', size: 'lg',
    body: `<div class="form-grid">
      <div class="field span-2"><label>اسم المورد <span class="req">*</span></label><input class="input" id="sf-name" maxlength="120" value="${esc(supplier?.name || '')}" placeholder="اسم الشركة / المؤسسة"></div>
      <div class="field"><label>جهة الاتصال</label><input class="input" id="sf-contact" value="${esc(supplier?.contact_name || '')}" placeholder="اسم مسؤول المبيعات"></div>
      <div class="field"><label>الهاتف</label><input class="input ltr" id="sf-phone" inputmode="tel" value="${esc(supplier?.phone || '')}" placeholder="01xxxxxxxxx"></div>
      <div class="field"><label>البريد الإلكتروني</label><input class="input ltr" id="sf-email" type="email" value="${esc(supplier?.email || '')}" placeholder="sales@example.com"></div>
      <div class="field"><label>التصنيف</label><input class="input" id="sf-cat" value="${esc(supplier?.category || '')}" placeholder="مستحضرات تجميل / مستلزمات تشغيل"></div>
      <div class="field"><label>مهلة السداد (يوم)</label><input class="input" id="sf-terms" type="number" min="0" max="180" step="1" value="${esc(supplier?.payment_terms ?? 0)}"><div class="hint">0 = السداد عند الاستلام</div></div>
      <div class="field"><label>الرقم / الملف الضريبي</label><input class="input ltr" id="sf-tax" value="${esc(supplier?.tax_number || '')}"></div>
      <div class="field span-2"><label>العنوان</label><input class="input" id="sf-address" value="${esc(supplier?.address || '')}"></div>
      <div class="field"><label>الرصيد الافتتاحي المستحق (ج.م)</label>${moneyInput('sf-opening', supplier?.opening_balance ?? 0, isEdit ? (Number(supplier?.invoice_count) || 0) ? 'disabled' : '' : '')}<div class="hint">بعد تسجيل أي حركة لا يمكن تعديل الرصيد الافتتاحي.</div></div>
      <div class="field"><label class="check" style="margin-top:24px"><input type="checkbox" id="sf-active" ${!supplier || supplier.is_active ? 'checked' : ''}><span>المورد نشط ويمكن تسجيل مشتريات جديدة</span></label></div>
      <div class="field span-2"><label>ملاحظات</label><textarea class="textarea" id="sf-notes" rows="3" maxlength="1000">${esc(supplier?.notes || '')}</textarea></div>
      <div class="form-error span-2 hidden" id="sf-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="sf-save" type="button">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إضافة المورد'}</button>`
  });
  const root = m.el;
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#sf-save', root).addEventListener('click', async (ev) => {
    const err = qs('#sf-err', root); err.classList.add('hidden');
    const body = {
      name: qs('#sf-name', root).value.trim(), contact_name: qs('#sf-contact', root).value.trim(),
      phone: qs('#sf-phone', root).value.trim(), email: qs('#sf-email', root).value.trim(), category: qs('#sf-cat', root).value.trim(),
      payment_terms: Number(qs('#sf-terms', root).value), tax_number: qs('#sf-tax', root).value.trim(), address: qs('#sf-address', root).value.trim(),
      opening_balance: Number(qs('#sf-opening', root).value || 0), is_active: qs('#sf-active', root).checked, notes: qs('#sf-notes', root).value.trim()
    };
    setLoading(ev.currentTarget, true);
    try {
      if (isEdit) await api.patch(`/api/suppliers/${supplier.id}`, body); else await api.post('/api/suppliers', body);
      supplierCache = null; toast(isEdit ? 'تم تحديث بيانات المورد' : 'تمت إضافة المورد', 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

async function openSupplierStatement(id, { onChanged } = {}) {
  let d;
  try { d = await api.get(`/api/suppliers/${id}`); } catch (e) { toastError(e); return; }
  const s = d.supplier, rows = d.statement || [];
  const bodyHtml = `<div class="proc-statement-kpis">
      <div><span>الرصيد الافتتاحي</span><b class="num">${money(d.totals.opening_balance)}</b></div>
      <div><span>إجمالي المشتريات</span><b class="num">${money(d.totals.invoiced)}</b></div>
      <div><span>المرتجعات</span><b class="num">${money(d.totals.returned)}</b></div>
      <div><span>المدفوعات</span><b class="num">${money(d.totals.paid)}</b></div>
      <div class="grand ${d.balance > 0.005 ? 'due' : d.balance < -0.005 ? 'credit' : ''}"><span>${d.balance < -0.005 ? 'رصيد دائن لنا' : 'المستحق للمورد'}</span><b class="num">${money(Math.abs(d.balance))}</b></div>
    </div>
    <div class="proc-card-head"><div><h3>${icon('list', 16)} كشف الحركة</h3><div class="sub">${esc(rows.length)} حركة · الرصيد الموجب مستحق للمورد</div></div></div>
    ${rows.length ? `<div class="table-wrap"><table class="table proc-table"><thead><tr><th>التاريخ</th><th>البيان</th><th>علينا (+)</th><th>سددنا (−)</th><th>الرصيد</th></tr></thead><tbody>${rows.map((e) => `<tr>
      <td class="num" style="white-space:nowrap">${esc(fmtDate(e.date))}</td><td>${esc(e.desc)}<div class="cell-sub num ltr">${esc(e.ref || '')}</div></td>
      <td class="num">${Number(e.credit) ? money(e.credit) : '—'}</td><td class="num green-txt">${Number(e.debit) ? money(e.debit) : '—'}</td>
      <td class="num bold ${e.balance > 0.005 ? 'red-txt' : e.balance < -0.005 ? 'green-txt' : ''}">${money(Math.abs(e.balance))}${e.balance < -0.005 ? '<div class="cell-sub">دائن لنا</div>' : ''}</td>
    </tr>`).join('')}</tbody></table></div>` : emptyState('list', 'لا توجد حركات', 'يظهر الرصيد الافتتاحي والمشتريات والسداد والمرتجعات هنا.')}
    <div class="proc-card-head" style="margin-top:18px"><div><h3>${icon('receipt', 16)} فواتير المورد</h3></div></div>
    ${d.invoices.length ? `<div class="proc-mini-list">${d.invoices.slice(0, 8).map((i) => `<button class="proc-mini-row" type="button" data-st-inv="${i.id}"><span><b class="num ltr">${esc(i.number)}</b><small>${esc(fmtDate(i.invoice_date))} · ${esc(i.item_count)} صنف</small></span><span>${invStatusPill(i.status)}</span><b class="num">${money(i.balance)}</b>${icon('chevron-left', 15)}</button>`).join('')}</div>` : '<div class="small muted">لا توجد فواتير مسجلة.</div>'}`;
  const dr = openDrawer({ title: `كشف حساب — ${s.name}`, subtitle: `${s.code} · ${s.phone || 'بدون هاتف'} · مهلة السداد ${s.payment_terms} يوم`, wide: true, body: bodyHtml,
    footer: `<button class="btn btn-ghost" id="st-print">${icon('print', 15)} طباعة الكشف</button>${canPayProcurement && d.balance > 0.005 ? `<button class="btn btn-primary" id="st-pay">${icon('wallet', 15)} سداد على الحساب</button>` : ''}` });
  qsa('[data-st-inv]', dr.el).forEach((b) => b.addEventListener('click', () => openInvoiceDrawer(Number(b.dataset.stInv), { onChanged })));
  qs('#st-print', dr.el).addEventListener('click', () => printHtml(statementPaper({ ...d, balance: d.balance })));
  qs('#st-pay', dr.el)?.addEventListener('click', () => openPayModal({ supplierId: s.id, onDone: () => { dr.close(); onChanged?.(); openSupplierStatement(id, { onChanged }); } }));
}

function productOptions(products, selected = '') {
  return `<option value="">اختاري الصنف…</option>${products.map((p) => `<option value="${p.id}" ${String(p.id) === String(selected) ? 'selected' : ''}>${esc(p.name)} · ${esc(p.sku || 'بدون كود')} · تكلفة ${money(p.cost_price)}</option>`).join('')}`;
}

async function openOrderModal(order, { onDone } = {}) {
  if (!canManageProcurement) return;
  let products, suppliers;
  try { [products, suppliers] = await Promise.all([getProducts(true), getSuppliers(true)]); } catch (e) { toastError(e); return; }
  const isEdit = !!order;
  const existing = isEdit ? await api.get(`/api/procurement/orders/${order.id}`).catch((e) => { toastError(e); return null; }) : null;
  if (isEdit && !existing) return;
  const activeSuppliers = suppliers.filter((s) => s.is_active || (existing && s.id === existing.order.supplier_id));
  const initialLines = existing?.items?.length ? existing.items : [{ product_id: '', qty: 1, unit_cost: '', expiry_date: '' }];
  const m = openModal({ title: isEdit ? `تعديل أمر شراء ${existing.order.number}` : 'إنشاء أمر شراء', en: 'Purchase Order', size: 'xl',
    body: `<div class="form-grid">
      <div class="field"><label>المورد <span class="req">*</span></label><select class="select" id="of-supplier"><option value="">اختاري المورد…</option>${optionHtml(activeSuppliers, 'id', 'name', existing?.order.supplier_id || '')}</select></div>
      <div class="field"><label>تاريخ الأمر</label><input class="input" id="of-date" type="date" max="${todayStr()}" value="${esc(existing?.order.order_date || todayStr())}"></div>
      <div class="field"><label>التسليم المتوقع</label><input class="input" id="of-expected" type="date" value="${esc(existing?.order.expected_date || '')}"></div>
      <div class="field span-2"><label>ملاحظات</label><input class="input" id="of-notes" maxlength="500" value="${esc(existing?.order.notes || '')}" placeholder="اختياري"></div>
    </div>
    <div class="proc-lines-head"><div><h3>بنود أمر الشراء</h3><div class="small muted">التكلفة والكمية المتوقعة — تُحدّث تكلفة المخزون وقت الاستلام</div></div><button type="button" class="btn btn-ghost btn-sm" id="of-add">${icon('plus', 14)} إضافة صنف</button></div>
    <div class="proc-line-list" id="of-lines">${initialLines.map((it, i) => orderLineHtml(products, it, i)).join('')}</div>
    <div class="proc-order-total"><span>إجمالي تقديري</span><b class="num" id="of-total">—</b></div>
    <div class="form-error hidden mt-12" id="of-err"></div>`,
    footer: `<button class="btn btn-ghost" data-close type="button">إلغاء</button><button class="btn btn-primary" id="of-save" type="button">${icon('check', 16)} ${isEdit ? 'حفظ المسودة' : 'إنشاء المسودة'}</button>`
  });
  const root = m.el, lines = qs('#of-lines', root);
  const bindLines = () => {
    qsa('[data-line-remove]', lines).forEach((b) => b.onclick = () => { if (lines.children.length > 1) { b.closest('.proc-line').remove(); recalc(); } });
    qsa('.proc-line select, .proc-line input', lines).forEach((x) => x.oninput = recalc);
    qsa('[data-product]', lines).forEach((select) => select.onchange = () => {
      const product = products.find((p) => p.id === Number(select.value));
      const cost = qs('[data-cost]', select.closest('.proc-line'));
      if (product && cost) cost.value = Number(product.cost_price || 0);
      recalc();
    });
  };
  const recalc = () => {
    let sum = 0;
    qsa('.proc-line', lines).forEach((row) => { const q = Number(qs('[data-qty]', row).value) || 0, c = Number(qs('[data-cost]', row).value) || 0; sum += q * c; });
    qs('#of-total', root).textContent = money(sum);
  };
  qs('#of-add', root).addEventListener('click', () => { lines.insertAdjacentHTML('beforeend', orderLineHtml(products, {}, lines.children.length)); bindLines(); recalc(); });
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close); bindLines(); recalc();
  qs('#of-save', root).addEventListener('click', async (ev) => {
    const err = qs('#of-err', root); err.classList.add('hidden');
    const items = qsa('.proc-line', lines).map((row) => ({ product_id: Number(qs('[data-product]', row).value), qty: Number(qs('[data-qty]', row).value), unit_cost: Number(qs('[data-cost]', row).value), expiry_date: qs('[data-expiry]', row).value || null }));
    if (items.some((x) => !x.product_id || !(x.qty > 0) || !(x.unit_cost > 0))) { formErr(err, 'اختاري صنفًا وأدخلي كمية وتكلفة أكبر من صفر لكل بند.'); return; }
    setLoading(ev.currentTarget, true);
    try {
      const body = { supplier_id: Number(qs('#of-supplier', root).value), order_date: qs('#of-date', root).value, expected_date: qs('#of-expected', root).value || null, notes: qs('#of-notes', root).value.trim(), items };
      if (isEdit) await api.patch(`/api/procurement/orders/${order.id}`, body); else await api.post('/api/procurement/orders', body);
      supplierCache = null; toast(isEdit ? 'تم تحديث مسودة أمر الشراء' : 'تم إنشاء أمر الشراء كمسودة', 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}
function orderLineHtml(products, it = {}, index = 0) {
  return `<div class="proc-line">
    <div class="proc-line-product"><label>الصنف</label><select class="select" data-product>${productOptions(products, it.product_id)}</select></div>
    <div><label>الكمية</label><input class="input num" data-qty type="number" min="0.01" step="0.01" value="${esc(it.qty ?? 1)}"></div>
    <div><label>تكلفة الوحدة</label><input class="input num" data-cost type="number" min="0.01" step="0.01" value="${esc(it.unit_cost ?? '')}"></div>
    <div><label>الصلاحية (اختياري)</label><input class="input" data-expiry type="date" value="${esc(it.expiry_date || '')}"></div>
    <button class="btn btn-icon btn-ghost proc-remove" type="button" data-line-remove title="حذف البند" aria-label="حذف البند">${icon('trash', 15)}</button>
  </div>`;
}

async function openPODrawer(id, { onChanged } = {}) {
  let d;
  try { d = await api.get(`/api/procurement/orders/${id}`); } catch (e) { toastError(e); return; }
  const o = d.order, items = d.items || [], open = ['draft', 'ordered', 'partially_received'].includes(o.status);
  const lines = items.map((it) => `<tr>
    <td><b>${esc(it.product_name)}</b><div class="cell-sub num ltr">${esc(it.sku || '')} · المخزون ${qty(it.stock_qty)} ${esc(it.unit || '')}</div></td>
    <td class="num">${qty(it.qty)}</td><td class="num">${qty(it.received_qty)}</td><td class="num bold">${qty(it.remaining)}</td>
    <td class="num">${money(it.unit_cost)}</td><td class="num">${money(it.line_total)}</td>
  </tr>`).join('');
  const bodyHtml = `<div class="proc-detail-banner ${o.status}"><div>${poStatusPill(o.status)} <b class="num ltr">${esc(o.number)}</b></div><span>المورد: <b>${esc(o.supplier_name)}</b></span><span>التاريخ: ${esc(fmtDate(o.order_date))}</span><span>${o.expected_date ? `التسليم المتوقع: ${esc(fmtDate(o.expected_date))}` : 'بدون موعد تسليم'}</span></div>
    <div class="proc-detail-kpis"><div><span>الإجمالي</span><b class="num">${money(o.subtotal)}</b></div><div><span>قيمة المستلم</span><b class="num">${money(o.received_value)}</b></div><div><span>نسبة الاستلام</span><b class="num">${esc(o.received_pct)}%</b></div><div><span>عدد الفواتير</span><b class="num">${esc(d.invoices.length)}</b></div></div>
    <div class="proc-card-head"><div><h3>${icon('box', 16)} أصناف الأمر</h3></div><span class="small muted">${esc(items.length)} بند</span></div>
    <div class="table-wrap"><table class="table proc-table"><thead><tr><th>الصنف</th><th>مطلوب</th><th>مستلم</th><th>متبقي</th><th>التكلفة</th><th>الإجمالي</th></tr></thead><tbody>${lines}</tbody></table></div>
    ${o.notes ? `<div class="notice info mt-12">${icon('info', 15)}<div>${esc(o.notes)}</div></div>` : ''}
    ${o.cancel_reason ? `<div class="notice danger mt-12">${icon('alert', 15)}<div>سبب الإلغاء: ${esc(o.cancel_reason)}</div></div>` : ''}
    <div class="proc-card-head" style="margin-top:18px"><div><h3>${icon('receipt', 16)} فواتير الاستلام</h3></div></div>
    ${d.invoices.length ? `<div class="proc-mini-list">${d.invoices.map((i) => `<button class="proc-mini-row" type="button" data-po-inv="${i.id}"><span><b class="num ltr">${esc(i.number)}</b><small>${esc(fmtDate(i.invoice_date))} · استحقاق ${esc(fmtDate(i.due_date))}</small></span>${invStatusPill(i.status)}<b class="num">${money(i.total)}</b>${icon('chevron-left', 15)}</button>`).join('')}</div>` : '<div class="small muted">لم يتم تسجيل أي استلام حتى الآن.</div>'}`;
  const foot = [];
  if (o.status === 'draft' && canManageProcurement) foot.push(`<button class="btn btn-ghost" id="po-edit">${icon('edit', 15)} تعديل المسودة</button>`, `<button class="btn btn-ghost" id="po-send">${icon('check', 15)} إرسال للمورد</button>`);
  if (['ordered', 'partially_received'].includes(o.status) && canManageProcurement) foot.push(`<button class="btn btn-ghost proc-danger-btn" id="po-cancel">${icon('x', 15)} إلغاء الأمر</button>`, `<button class="btn btn-primary" id="po-receive">${icon('box', 15)} تسجيل استلام</button>`);
  foot.push(`<button class="btn btn-ghost" id="po-print">${icon('print', 15)} طباعة</button>`);
  const dr = openDrawer({ title: o.number, subtitle: `أمر شراء · ${o.supplier_name}`, wide: true, body: bodyHtml, footer: foot.join('') });
  qsa('[data-po-inv]', dr.el).forEach((b) => b.addEventListener('click', () => openInvoiceDrawer(Number(b.dataset.poInv), { onChanged })));
  qs('#po-edit', dr.el)?.addEventListener('click', () => { dr.close(); openOrderModal(o, { onDone: () => onChanged?.() }); });
  qs('#po-print', dr.el).addEventListener('click', () => printHtml(purchaseOrderPaper(d)));
  qs('#po-send', dr.el)?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'إرسال أمر الشراء', confirmText: 'إرسال للمورد', message: `سيتم قفل المسودة ${o.number} وتحويلها إلى أمر مُرسل. هل تريدين المتابعة؟` });
    if (!ok) return;
    try { await api.post(`/api/procurement/orders/${id}/send`, {}); toast('تم إرسال أمر الشراء', 'success'); dr.close(); onChanged?.(); }
    catch (e) { toastError(e); }
  });
  qs('#po-cancel', dr.el)?.addEventListener('click', () => openReasonModal('إلغاء أمر الشراء', 'سبب الإلغاء', async (reason) => {
    await api.post(`/api/procurement/orders/${id}/cancel`, { reason }); toast('تم إلغاء أمر الشراء', 'success'); dr.close(); onChanged?.();
  }));
  qs('#po-receive', dr.el)?.addEventListener('click', () => openReceiveModal(d, { onDone: () => { dr.close(); onChanged?.(); } }));
}

function openReasonModal(title, label, onSave, { placeholder = 'اكتبي سببًا واضحًا…' } = {}) {
  const m = openModal({ title, en: 'Reason Required', size: 'sm', body: `<div class="field"><label>${esc(label)} <span class="req">*</span></label><textarea class="textarea" id="reason-text" rows="3" maxlength="300" placeholder="${esc(placeholder)}"></textarea><div class="form-error hidden mt-12" id="reason-err"></div></div>`, footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-danger" id="reason-save">تأكيد</button>` });
  qs('.modal-foot [data-close]', m.el).addEventListener('click', m.close);
  qs('#reason-save', m.el).addEventListener('click', async (ev) => {
    const err = qs('#reason-err', m.el), reason = qs('#reason-text', m.el).value.trim(); err.classList.add('hidden');
    if (reason.length < 2) { formErr(err, 'اكتبي سببًا من حرفين على الأقل.'); return; }
    setLoading(ev.currentTarget, true);
    try { await onSave(reason); m.close(); } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

function openReceiveModal(d, { onDone } = {}) {
  if (!canManageProcurement) return;
  const o = d.order, remaining = d.items.filter((i) => i.remaining > 0.005);
  let products = productCache || [];
  const m = openModal({ title: `استلام بضاعة — ${o.number}`, subtitle: `كل استلام ينشئ فاتورة مشتريات ويضيف الكميات للمخزون. يمكن الاستلام على دفعات.`, en: 'Goods Receipt', size: 'xl',
    body: `<div class="notice info">${icon('info', 16)}<div>أدخلي الكميات المستلمة الآن فقط. اتركي الصنف غير المستلم بصفر. التكاليف والتواريخ يمكن تعديلها عند الاستلام.</div></div>
    <div class="proc-receive-list">${remaining.map((it) => `<div class="proc-receive-row" data-oi="${it.id}">
      <div class="grow"><b>${esc(it.product_name)}</b><div class="cell-sub">المتبقي ${qty(it.remaining)} ${esc(it.unit || '')} · تكلفة الأمر ${money(it.unit_cost)}</div></div>
      <div><label>المستلم</label><input class="input num" data-rqty type="number" min="0" max="${esc(it.remaining)}" step="0.01" value="${esc(it.remaining)}"></div>
      <div><label>تكلفة الوحدة</label><input class="input num" data-rcost type="number" min="0.01" step="0.01" value="${esc(it.unit_cost)}"></div>
      <div><label>الصلاحية</label><input class="input" data-rexp type="date" value="${esc(it.expiry_date || '')}"></div>
    </div>`).join('')}</div>
    <div class="form-grid mt-16">
      <div class="field"><label>رقم فاتورة المورد</label><input class="input ltr" id="rf-sup-no" maxlength="60" placeholder="اختياري — يمنع التكرار لنفس المورد"></div>
      <div class="field"><label>تاريخ الفاتورة</label><input class="input" type="date" id="rf-date" value="${todayStr()}" max="${todayStr()}"></div>
      <div class="field"><label>تاريخ الاستحقاق</label><input class="input" type="date" id="rf-due" value="${addDaysStr(todayStr(), Number(o.payment_terms || 0))}"></div>
      <div class="field"><label>الخصم (ج.م)</label>${moneyInput('rf-discount', 0)}</div>
      <div class="field"><label>الضريبة (ج.م)</label>${moneyInput('rf-tax', 0)}</div>
      <div class="field span-2"><label>ملاحظات الفاتورة</label><input class="input" id="rf-notes" maxlength="500"></div>
      <div class="form-error span-2 hidden" id="rf-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="rf-save">${icon('check', 16)} تسجيل الاستلام والفاتورة</button>`
  });
  qs('.modal-foot [data-close]', m.el).addEventListener('click', m.close);
  qs('#rf-date', m.el).addEventListener('change', () => { qs('#rf-due', m.el).value = addDaysStr(qs('#rf-date', m.el).value || todayStr(), Number(o.payment_terms || 0)); });
  qs('#rf-save', m.el).addEventListener('click', async (ev) => {
    const err = qs('#rf-err', m.el); err.classList.add('hidden');
    const items = qsa('.proc-receive-row', m.el).map((r) => ({ order_item_id: Number(r.dataset.oi), qty: Number(qs('[data-rqty]', r).value || 0), unit_cost: Number(qs('[data-rcost]', r).value), expiry_date: qs('[data-rexp]', r).value || null }));
    if (!items.some((x) => x.qty > 0)) { formErr(err, 'أدخلي كمية مستلمة لصنف واحد على الأقل.'); return; }
    setLoading(ev.currentTarget, true, 'جارٍ تسجيل الاستلام…');
    try {
      const res = await api.post(`/api/procurement/orders/${o.id}/receive`, { items, supplier_invoice_no: qs('#rf-sup-no', m.el).value.trim(), invoice_date: qs('#rf-date', m.el).value, due_date: qs('#rf-due', m.el).value, discount: Number(qs('#rf-discount', m.el).value || 0), tax: Number(qs('#rf-tax', m.el).value || 0), notes: qs('#rf-notes', m.el).value.trim() });
      toast(`تم تسجيل الاستلام وإنشاء الفاتورة ${res.number}`, 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

async function openInvoiceModal({ onDone } = {}) {
  if (!canManageProcurement) return;
  let suppliers, products;
  try { [suppliers, products] = await Promise.all([getSuppliers(true), getProducts(true)]); } catch (e) { toastError(e); return; }
  const active = suppliers.filter((s) => s.is_active);
  if (!active.length || !products.length) { toast('أضيفي موردًا نشطًا وصنفًا للمخزون أولًا', 'error'); return; }
  const m = openModal({ title: 'فاتورة مشتريات مباشرة', subtitle: 'استخدميها للمشتريات التي لم يسبق لها أمر شراء. سيُحدّث المخزون والتكلفة.', en: 'Direct Purchase Invoice', size: 'xl',
    body: `<div class="form-grid">
      <div class="field"><label>المورد <span class="req">*</span></label><select class="select" id="df-supplier"><option value="">اختاري المورد…</option>${optionHtml(active, 'id', 'name')}</select></div>
      <div class="field"><label>رقم فاتورة المورد</label><input class="input ltr" id="df-ref" maxlength="60" placeholder="اختياري"></div>
      <div class="field"><label>تاريخ الفاتورة</label><input class="input" id="df-date" type="date" value="${todayStr()}" max="${todayStr()}"></div>
      <div class="field"><label>تاريخ الاستحقاق</label><input class="input" id="df-due" type="date" value="${todayStr()}"></div>
      <div class="field span-2"><label>ملاحظات</label><input class="input" id="df-notes" maxlength="500"></div>
    </div>
    <div class="proc-lines-head"><div><h3>الأصناف المستلمة</h3><div class="small muted">ستُضاف الكميات مباشرةً إلى رصيد المخزون</div></div><button type="button" class="btn btn-ghost btn-sm" id="df-add">${icon('plus', 14)} إضافة صنف</button></div>
    <div class="proc-line-list" id="df-lines">${orderLineHtml(products, {}, 0)}</div>
    <div class="form-grid mt-12"><div class="field"><label>الخصم (ج.م)</label>${moneyInput('df-discount', 0)}</div><div class="field"><label>الضريبة (ج.م)</label>${moneyInput('df-tax', 0)}</div><div class="field span-2"><div class="proc-order-total"><span>الإجمالي قبل الخصم والضريبة</span><b class="num" id="df-total">—</b></div></div><div class="form-error span-2 hidden" id="df-err"></div></div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="df-save">${icon('check', 16)} تسجيل الفاتورة وإضافة للمخزون</button>`
  });
  const root = m.el, lines = qs('#df-lines', root);
  const recalc = () => { let total = 0; qsa('.proc-line', lines).forEach((r) => total += (Number(qs('[data-qty]', r).value) || 0) * (Number(qs('[data-cost]', r).value) || 0)); qs('#df-total', root).textContent = money(total); };
  const bind = () => {
    qsa('[data-line-remove]', lines).forEach((b) => b.onclick = () => { if (lines.children.length > 1) { b.closest('.proc-line').remove(); recalc(); } });
    qsa('.proc-line input, .proc-line select', lines).forEach((x) => x.oninput = recalc);
    qsa('[data-product]', lines).forEach((select) => select.onchange = () => {
      const product = products.find((p) => p.id === Number(select.value));
      const cost = qs('[data-cost]', select.closest('.proc-line'));
      if (product && cost) cost.value = Number(product.cost_price || 0);
      recalc();
    });
  };
  const syncDue = () => { const s = active.find((x) => x.id === Number(qs('#df-supplier', root).value)); const date = qs('#df-date', root).value || todayStr(); qs('#df-due', root).value = addDaysStr(date, Number(s?.payment_terms || 0)); };
  qs('#df-supplier', root).addEventListener('change', syncDue); qs('#df-date', root).addEventListener('change', syncDue);
  qs('#df-add', root).addEventListener('click', () => { lines.insertAdjacentHTML('beforeend', orderLineHtml(products, {}, lines.children.length)); bind(); recalc(); });
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close); bind(); recalc();
  qs('#df-save', root).addEventListener('click', async (ev) => {
    const err = qs('#df-err', root); err.classList.add('hidden');
    const items = qsa('.proc-line', lines).map((r) => ({ product_id: Number(qs('[data-product]', r).value), qty: Number(qs('[data-qty]', r).value), unit_cost: Number(qs('[data-cost]', r).value), expiry_date: qs('[data-expiry]', r).value || null }));
    if (!items.every((x) => x.product_id && x.qty > 0 && x.unit_cost > 0)) { formErr(err, 'راجعي اختيار الصنف والكمية والتكلفة في كل بند.'); return; }
    setLoading(ev.currentTarget, true, 'جارٍ تسجيل الفاتورة…');
    try {
      const res = await api.post('/api/procurement/invoices', { supplier_id: Number(qs('#df-supplier', root).value), supplier_invoice_no: qs('#df-ref', root).value.trim(), invoice_date: qs('#df-date', root).value, due_date: qs('#df-due', root).value, discount: Number(qs('#df-discount', root).value || 0), tax: Number(qs('#df-tax', root).value || 0), notes: qs('#df-notes', root).value.trim(), items });
      supplierCache = null; productCache = null; toast(`تم تسجيل الفاتورة ${res.number} وتحديث المخزون`, 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

async function openInvoiceDrawer(id, { onChanged } = {}) {
  let d;
  try { d = await api.get(`/api/procurement/invoices/${id}`); } catch (e) { toastError(e); return; }
  const inv = d.invoice, items = d.items || [], payments = d.payments || [], returns = d.returns || [];
  const bodyHtml = `<div class="proc-detail-banner ${inv.status}"><div>${invStatusPill(inv.status)} <b class="num ltr">${esc(inv.number)}</b>${inv.overdue ? `<span class="pill pill-red no-dot">متأخرة ${esc(inv.days_overdue)} يوم</span>` : ''}</div><span>المورد: <b>${esc(inv.supplier_name)}</b></span><span>التاريخ: ${esc(fmtDate(inv.invoice_date))}</span><span>الاستحقاق: ${esc(fmtDate(inv.due_date))}</span></div>
    <div class="proc-detail-kpis"><div><span>إجمالي البنود</span><b class="num">${money(inv.subtotal)}</b></div><div><span>الخصم / الضريبة</span><b class="num">− ${money(inv.discount)} / + ${money(inv.tax)}</b></div><div><span>إجمالي الفاتورة</span><b class="num">${money(inv.total)}</b></div><div><span>المدفوع</span><b class="num green-txt">${money(inv.paid_total)}</b></div><div><span>المرتجعات</span><b class="num">${money(inv.returned_total)}</b></div><div class="${inv.balance > 0.005 ? 'due' : ''}"><span>المتبقي</span><b class="num">${money(Math.abs(inv.balance))}${inv.balance < -0.005 ? ' دائن' : ''}</b></div></div>
    <div class="proc-card-head"><div><h3>${icon('box', 16)} بنود الفاتورة</h3></div><span class="small muted">${esc(items.length)} صنف</span></div>
    <div class="table-wrap"><table class="table proc-table"><thead><tr><th>الصنف</th><th>الكمية</th><th>مرتجع</th><th>تكلفة الوحدة</th><th>الإجمالي</th><th>المتاح للمرتجع</th></tr></thead><tbody>${items.map((it) => `<tr>
      <td><b>${esc(it.product_name)}</b><div class="cell-sub num ltr">${esc(it.sku || '')} · المخزون الحالي ${qty(it.stock_qty)} ${esc(it.unit || '')}</div></td><td class="num">${qty(it.qty)}</td><td class="num">${qty(it.returned_qty)}</td><td class="num">${money(it.unit_cost)}</td><td class="num bold">${money(it.line_total)}</td><td class="num">${qty(it.returnable)} ${esc(it.unit || '')}</td>
    </tr>`).join('')}</tbody></table></div>
    ${inv.notes ? `<div class="notice info mt-12">${icon('info', 15)}<div>${esc(inv.notes)}</div></div>` : ''}
    ${inv.void_reason ? `<div class="notice danger mt-12">${icon('alert', 15)}<div>سبب الإلغاء: ${esc(inv.void_reason)}</div></div>` : ''}
    <div class="proc-card-head" style="margin-top:18px"><div><h3>${icon('wallet', 16)} سندات السداد</h3></div></div>
    ${payments.length ? `<div class="proc-mini-list">${payments.map((p) => `<div class="proc-mini-row static"><span><b class="num ltr">${esc(p.number)}</b><small>${esc(fmtDate(p.payment_date))} · ${esc(METHODS[p.method] || p.method)}${p.reference ? ' · ' + esc(p.reference) : ''}</small></span>${methodPill(p.method)}<b class="num green-txt">${money(p.amount)}</b></div>`).join('')}</div>` : '<div class="small muted">لا توجد سندات سداد مرتبطة بهذه الفاتورة.</div>'}
    <div class="proc-card-head" style="margin-top:18px"><div><h3>${icon('refresh', 16)} المرتجعات</h3></div></div>
    ${returns.length ? `<div class="proc-mini-list">${returns.map((r) => `<div class="proc-mini-row static"><span><b class="num ltr">${esc(r.number)}</b><small>${esc(fmtDate(r.return_date))} · ${esc(r.reason)}</small></span><span class="pill pill-purple no-dot">مرتجع</span><b class="num">${money(r.total)}</b></div>`).join('')}</div>` : '<div class="small muted">لا توجد مرتجعات لهذه الفاتورة.</div>'}`;
  const actions = [];
  if (canPayProcurement && ['unpaid', 'partially_paid'].includes(inv.status) && inv.balance > 0.005) actions.push(`<button class="btn btn-primary" id="iv-pay">${icon('wallet', 15)} تسجيل سداد</button>`);
  if (canManageProcurement && inv.status !== 'voided' && items.some((x) => x.returnable > 0.005)) actions.push(`<button class="btn btn-ghost" id="iv-return">${icon('refresh', 15)} مرتجع مشتريات</button>`);
  if (canManageProcurement && inv.status !== 'voided' && Number(inv.paid_total) <= 0.005 && Number(inv.returned_total) <= 0.005) actions.push(`<button class="btn btn-ghost proc-danger-btn" id="iv-void">${icon('trash', 15)} إلغاء الفاتورة</button>`);
  actions.push(`<button class="btn btn-ghost" id="iv-print">${icon('print', 15)} طباعة</button>`);
  const dr = openDrawer({ title: inv.number, subtitle: `فاتورة مشتريات · ${inv.supplier_name}`, wide: true, body: bodyHtml, footer: actions.join('') });
  qs('#iv-print', dr.el).addEventListener('click', () => printHtml(purchaseInvoicePaper(d)));
  qs('#iv-pay', dr.el)?.addEventListener('click', () => openPayModal({ supplierId: inv.supplier_id, invoiceId: inv.id, onDone: () => { dr.close(); onChanged?.(); openInvoiceDrawer(id, { onChanged }); } }));
  qs('#iv-return', dr.el)?.addEventListener('click', () => openReturnModal(d, { onDone: () => { dr.close(); onChanged?.(); openInvoiceDrawer(id, { onChanged }); } }));
  qs('#iv-void', dr.el)?.addEventListener('click', () => openReasonModal('إلغاء فاتورة مشتريات', 'سبب الإلغاء', async (reason) => {
    await api.post(`/api/procurement/invoices/${id}/void`, { reason }); productCache = null; toast('تم إلغاء الفاتورة وعكس المخزون', 'success'); dr.close(); onChanged?.();
  }));
}

function openReturnModal(d, { onDone } = {}) {
  if (!canManageProcurement) return;
  const inv = d.invoice, items = d.items.filter((i) => i.returnable > 0.005);
  const m = openModal({ title: `مرتجع مشتريات — ${inv.number}`, en: 'Purchase Return', size: 'xl',
    body: `<div class="notice info">${icon('info', 16)}<div>لا يمكن إرجاع كمية أكبر من المتاح أو أكبر من المخزون الحالي. يتم خصم قيمة المرتجع من رصيد المورد.</div></div>
    <div class="proc-return-list">${items.map((it) => `<div class="proc-return-row" data-ii="${it.id}"><div class="grow"><b>${esc(it.product_name)}</b><div class="cell-sub">متاح للإرجاع ${qty(it.returnable)} ${esc(it.unit || '')} · المخزون ${qty(it.stock_qty)} ${esc(it.unit || '')} · تكلفة ${money(it.unit_cost)}</div></div><div><label>الكمية المرتجعة</label><input class="input num" data-rqty type="number" min="0" max="${esc(it.returnable)}" step="0.01" value="0"></div><div class="proc-return-value num" data-rvalue>—</div></div>`).join('')}</div>
    <div class="form-grid mt-16"><div class="field"><label>تاريخ المرتجع</label><input class="input" id="rr-date" type="date" value="${todayStr()}" max="${todayStr()}"></div><div class="field span-2"><label>سبب المرتجع <span class="req">*</span></label><input class="input" id="rr-reason" maxlength="300" placeholder="تالف / منتهي الصلاحية / اختلاف عن الطلب"></div><div class="form-error span-2 hidden" id="rr-err"></div></div>
    <div class="proc-order-total"><span>قيمة المرتجع التقديرية</span><b class="num" id="rr-total">${money(0)}</b></div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="rr-save">${icon('check', 16)} تسجيل المرتجع</button>`
  });
  const recalc = () => { let total = 0; qsa('.proc-return-row', m.el).forEach((r) => { const it = items.find((x) => x.id === Number(r.dataset.ii)); const val = (Number(qs('[data-rqty]', r).value) || 0) * Number(it.unit_cost); total += val; qs('[data-rvalue]', r).textContent = money(val); }); qs('#rr-total', m.el).textContent = money(total); };
  qsa('[data-rqty]', m.el).forEach((x) => x.addEventListener('input', recalc));
  qs('.modal-foot [data-close]', m.el).addEventListener('click', m.close);
  qs('#rr-save', m.el).addEventListener('click', async (ev) => {
    const err = qs('#rr-err', m.el); err.classList.add('hidden');
    const retItems = qsa('.proc-return-row', m.el).map((r) => ({ invoice_item_id: Number(r.dataset.ii), qty: Number(qs('[data-rqty]', r).value || 0) })).filter((x) => x.qty > 0);
    if (!retItems.length) { formErr(err, 'أدخلي كمية مرتجعة واحدة على الأقل.'); return; }
    if (qs('#rr-reason', m.el).value.trim().length < 2) { formErr(err, 'اكتبي سبب المرتجع.'); return; }
    setLoading(ev.currentTarget, true);
    try { const res = await api.post(`/api/procurement/invoices/${inv.id}/returns`, { items: retItems, return_date: qs('#rr-date', m.el).value, reason: qs('#rr-reason', m.el).value.trim() }); productCache = null; toast(`تم تسجيل المرتجع ${res.number}`, 'success'); m.close(); onDone?.(); }
    catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

async function openPayModal({ supplierId = null, invoiceId = null, onDone } = {}) {
  if (!canPayProcurement) return;
  let suppliers = await getSuppliers(true).catch((e) => { toastError(e); return []; });
  let invoice = null, preSup = Number(supplierId) || 0;
  if (invoiceId) {
    try { const d = await api.get(`/api/procurement/invoices/${invoiceId}`); invoice = d.invoice; preSup = invoice.supplier_id; }
    catch (e) { toastError(e); return; }
  }
  const active = suppliers.filter((s) => s.is_active || s.id === preSup);
  const availableSuppliers = suppliers;
  const m = openModal({ title: invoice ? `سداد فاتورة ${invoice.number}` : 'تسجيل سداد لمورد', en: 'Supplier Payment', size: 'lg',
    body: `<div class="form-grid">
      <div class="field span-2"><label>المورد <span class="req">*</span></label><select class="select" id="pf-supplier" ${invoice ? 'disabled' : ''}><option value="">اختاري المورد…</option>${optionHtml(active, 'id', 'name', preSup || '')}</select></div>
      <div class="field span-2"><label>الفاتورة (اختياري)</label><select class="select" id="pf-invoice" ${invoice ? 'disabled' : ''}><option value="">سداد على الحساب العام للمورد</option>${invoice ? `<option value="${invoice.id}" selected>${esc(invoice.number)} · المتبقي ${money(invoice.balance)}</option>` : ''}</select><div class="hint">اختاري فاتورة لسدادها مباشرة، أو اتركيها فارغة لسداد رصيد المورد على الحساب.</div></div>
      <div class="field"><label>المبلغ (ج.م) <span class="req">*</span></label>${moneyInput('pf-amount', invoice ? Math.max(0, invoice.balance) : '')}</div>
      <div class="field"><label>طريقة السداد</label><select class="select" id="pf-method">${PAY_METHODS.map((x) => `<option value="${x}">${esc(METHODS[x])}</option>`).join('')}</select></div>
      <div class="field"><label>تاريخ السداد</label><input class="input" id="pf-date" type="date" value="${todayStr()}" max="${todayStr()}"></div>
      <div class="field"><label>رقم مرجعي</label><input class="input ltr" id="pf-ref" maxlength="80" placeholder="رقم التحويل / الإيصال"></div>
      <div class="field span-2"><label>ملاحظات</label><input class="input" id="pf-notes" maxlength="300"></div>
      <div class="notice info span-2" id="pf-cash-note">${icon('info', 16)}<div>السداد النقدي يُسجَّل كمصروف من الخزنة ويتطلب خزنة مفتوحة؛ التحويل والبطاقة والمحفظة لا تؤثر على رصيد درج النقدية.</div></div>
      <div class="form-error span-2 hidden" id="pf-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="pf-save">${icon('wallet', 16)} تسجيل السداد</button>`
  });
  const root = m.el;
  const supplierSelect = qs('#pf-supplier', root), invoiceSelect = qs('#pf-invoice', root);
  const loadInvoices = async () => {
    if (invoice) return;
    const sid = Number(supplierSelect.value);
    invoiceSelect.innerHTML = '<option value="">سداد على الحساب العام للمورد</option>';
    if (!sid) return;
    try {
      const rows = await api.get('/api/procurement/invoices', { supplier_id: sid, status: 'open' });
      invoiceSelect.innerHTML = '<option value="">سداد على الحساب العام للمورد</option>' + rows.map((i) => `<option value="${i.id}" data-balance="${i.balance}">${esc(i.number)} · متبقي ${money(i.balance)}${i.overdue ? ' · متأخرة' : ''}</option>`).join('');
    } catch (e) { toastError(e); }
  };
  supplierSelect.addEventListener('change', loadInvoices);
  invoiceSelect.addEventListener('change', () => { const opt = invoiceSelect.selectedOptions[0]; if (opt?.dataset.balance) qs('#pf-amount', root).value = Number(opt.dataset.balance); });
  qs('.modal-foot [data-close]', root).addEventListener('click', m.close);
  qs('#pf-save', root).addEventListener('click', async (ev) => {
    const err = qs('#pf-err', root); err.classList.add('hidden');
    const sid = Number(supplierSelect.value), amount = Number(qs('#pf-amount', root).value), method = qs('#pf-method', root).value;
    if (!sid || !(amount > 0)) { formErr(err, 'اختاري المورد وأدخلي مبلغًا أكبر من صفر.'); return; }
    if (invoice && Math.abs(sid - invoice.supplier_id)) { formErr(err, 'الفاتورة لا تخص هذا المورد.'); return; }
    setLoading(ev.currentTarget, true, 'جارٍ تسجيل السداد…');
    try {
      const res = await api.post('/api/procurement/payments', { supplier_id: sid, invoice_id: invoice ? invoice.id : (invoiceSelect.value || null), amount, method, payment_date: qs('#pf-date', root).value, reference: qs('#pf-ref', root).value.trim(), notes: qs('#pf-notes', root).value.trim() });
      toast(`تم تسجيل سند السداد ${res.number}`, 'success'); m.close(); onDone?.();
    } catch (e) { formErr(err, e.message); setLoading(ev.currentTarget, false); }
  });
}

