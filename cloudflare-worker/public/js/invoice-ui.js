// Invoice modal, printable invoice paper, collect payment & refund flows (shared across pages)
import { api } from './api.js';
import { store, can } from './store.js';
import { openModal, confirmDialog, toast, toastError, qs, setLoading, loadingBlock, errorBlock } from './ui.js';
import { icon } from './icons.js';
import { esc, money, fmtDateTime, fmtDate, METHODS, INV_STATUS, PAY_TYPES } from './format.js';

function statusPill(status) {
  const s = INV_STATUS[status] || { label: status, pill: 'neutral' };
  return `<span class="pill pill-${s.pill}">${esc(s.label)}</span>`;
}

export function invoicePaper(d, opts = {}) {
  const info = store.info || {};
  const items = d.items || [];
  const payments = d.payments || [];
  const refunds = d.refunds || [];
  const remaining = Math.round((Number(d.total) - Number(d.paid_total) - Number(d.refunded_total || 0)) * 100) / 100;
  const itemRows = items.map((it, idx) => `
    <tr>
      <td class="c">${idx + 1}</td>
      <td>
        <div class="p-item-name">${esc(it.name)}${it.refunded_qty > 0 ? ` <span class="p-tag">مرتجع ${esc(it.refunded_qty)}</span>` : ''}</div>
        ${it.employee_name ? `<div class="p-item-sub">${esc(it.employee_name)}</div>` : ''}
      </td>
      <td class="c num">${Number(it.qty) === 1 ? '1' : esc(it.qty)}</td>
      <td class="l num">${money(it.unit_price)}</td>
      <td class="l num">${Number(it.discount_amount) ? '−' + money(it.discount_amount) : '—'}</td>
      <td class="l num bold">${money(it.net_total)}</td>
    </tr>`).join('');
  const payRows = payments.map((p) => `<div class="pr-line"><span>${esc(PAY_TYPES[p.type] || p.type)} · ${esc(METHODS[p.method] || p.method)} <span class="pr-meta">${esc(p.receipt_no || '')} · ${esc(fmtDateTime(p.created_at))}</span></span><span class="num ${p.amount < 0 ? 'red' : ''}">${p.amount < 0 ? '' : '+'}${money(p.amount)}</span></div>`).join('');
  const refundRows = refunds.map((r) => {
    const pending = r.status === 'pending', rejected = r.status === 'rejected';
    const label = pending ? 'طلب استرداد — قيد الاعتماد' : rejected ? 'طلب استرداد — مرفوض' : `إشعار دائن ${r.number}`;
    const amount = r.status === 'approved' ? `−${money(r.amount)}` : '—';
    return `<div class="pr-line"><span>${esc(label)} <span class="pr-meta">${esc(r.reason)} · ${esc(fmtDate(r.created_at))}${r.approved_by_name ? ` · اعتماد ${esc(r.approved_by_name)}` : ''}${r.rejection_reason ? ` · ${esc(r.rejection_reason)}` : ''}</span></span><span class="num ${r.status === 'approved' ? 'red' : ''}">${amount}</span></div>`;
  }).join('');
  return `
  <div class="inv-paper ${opts.print ? 'print' : ''}">
    <div class="ip-head">
      <div class="ip-brand">
        <div class="ip-logo">RB</div>
        <div>
          <div class="ip-name">ROYAL BEAUTY</div>
          <div class="ip-center">${esc(info.center_name_ar || info.center_name || 'مركز رويال بيوتي للتجميل')}</div>
          <div class="ip-meta">${esc(info.center_phone || '')}${info.center_address ? ' · ' + esc(info.center_address) : ''}</div>
        </div>
      </div>
      <div class="ip-doc">
        <div class="ip-doc-title">فاتورة مبيعات</div>
        <div class="ip-no num">${esc(d.number)}</div>
        <div class="ip-meta">${esc(fmtDateTime(d.created_at))}</div>
        <div class="ip-status">${statusPill(d.status)}</div>
      </div>
    </div>
    <div class="ip-client">
      <div><span class="ip-lbl">العميلة</span><b>${esc(d.customer_name || 'عميلة نقدية')}</b>${d.customer_phone ? ` <span class="num muted">${esc(d.customer_phone)}</span>` : ''}</div>
      <div>${d.customer_code ? `<span class="ip-lbl">كود</span><span class="num">${esc(d.customer_code)}</span>` : ''}${d.appointment ? ` · <span class="ip-lbl">حجز</span> <span class="num">${esc(d.appointment.code)}</span>` : ''}</div>
    </div>
    <table class="ip-table">
      <thead><tr><th class="c" style="width:34px">#</th><th>البند</th><th class="c">الكمية</th><th class="l">السعر</th><th class="l">الخصم</th><th class="l">الإجمالي</th></tr></thead>
      <tbody>${itemRows}</tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        ${d.discount_total > 0 ? `<div class="ip-note"><b>خصم:</b> ${money(d.discount_total)}${d.discount_reason ? ` — ${esc(d.discount_reason)}` : ''}</div>` : ''}
        ${d.approval_note ? `<div class="ip-note">${esc(d.approval_note)}</div>` : ''}
        ${d.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(d.notes)}</div>` : ''}
        ${refunds.some((r) => r.status === 'approved') ? `<div class="ip-note"><b>الإشعارات المدينة:</b></div>${refunds.filter((r) => r.status === 'approved').map((r) => `<div class="ip-note">${esc(r.number)} — ${money(r.amount)} (${esc(r.reason)})</div>`).join('')}` : ''}
      </div>
      <div class="ip-totals">
        <div class="ip-trow"><span>الإجمالي قبل الخصم</span><span class="num">${money(d.subtotal)}</span></div>
        ${d.discount_total > 0 ? `<div class="ip-trow"><span>الخصومات</span><span class="num">−${money(d.discount_total)}</span></div>` : ''}
        ${d.tax_total > 0 ? `<div class="ip-trow"><span>ضريبة القيمة المضافة</span><span class="num">${money(d.tax_total)}</span></div>` : ''}
        <div class="ip-trow grand"><span>الإجمالي المستحق</span><span class="num">${money(d.total)}</span></div>
        <div class="ip-trow"><span>المحصّل</span><span class="num green">${money(d.paid_total)}</span></div>
        ${d.refunded_total > 0 ? `<div class="ip-trow"><span>المسترد</span><span class="num red">${money(d.refunded_total)}</span></div>` : ''}
        ${remaining > 0.005 ? `<div class="ip-trow due"><span>المتبقي</span><span class="num red">${money(remaining)}</span></div>` : ''}
      </div>
    </div>
    <div class="ip-payments">
      <div class="ip-pay-title">سجل المدفوعات</div>
      ${payRows || '<div class="ip-note muted">لا توجد مدفوعات</div>'}
      ${refundRows}
    </div>
    <div class="ip-sign">
      <span>الكاشير: ${esc(d.created_by_name || '')}</span>
      <span>توقيع العميلة: ............................</span>
    </div>
    <div class="ip-thanks">شكرًا لثقتكم في ROYAL BEAUTY — نتمنى لكم تجربة ملكية</div>
  </div>`;
}

export function printInvoice(d) {
  const root = qs('#print-root');
  root.innerHTML = invoicePaper(d, { print: true });
  document.body.classList.add('printing');
  const cleanup = () => { document.body.classList.remove('printing'); root.innerHTML = ''; };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(() => { try { window.print(); } catch { /* ignore */ } setTimeout(cleanup, 800); }, 60);
}

async function openCollectModal(invoiceId, remaining, onDone) {
  const m = openModal({
    title: 'تحصيل دفعة', en: 'Collect Payment', subtitle: `المتبقي على الفاتورة: ${money(remaining)}`, size: 'sm',
    body: `
      <div class="form-grid" style="grid-template-columns:1fr">
        <div class="field"><label>المبلغ <span class="req">*</span></label><input class="input" id="cp-amount" type="number" min="0.01" step="0.01" max="${remaining}" value="${remaining}"></div>
        <div class="field"><label>طريقة الدفع</label><select class="select" id="cp-method">${Object.entries(METHODS).map(([k, v]) => `<option value="${k}" ${k === 'cash' ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
        <div class="field"><label>المرجع (اختياري)</label><input class="input" id="cp-ref" placeholder="رقم عملية / ملاحظة"></div>
      </div>
      <div class="notice info mt-12">${icon('info', 16)}<div>سيتم تسجيل الدفعة في الخزنة المفتوحة حاليًا وتحديث حالة الفاتورة تلقائيًا.</div></div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="cp-save">${icon('check', 16)} تسجيل التحصيل</button>`
  });
  qs('[data-close]', m.el).addEventListener('click', m.close);
  const btn = qs('#cp-save', m.el);
  btn.addEventListener('click', async () => {
    const amount = Number(qs('#cp-amount', m.el).value);
    if (!(amount > 0)) { toast('أدخلي مبلغًا صحيحًا', 'error'); return; }
    setLoading(btn, true, 'جارٍ التحصيل…');
    try {
      const res = await api.post(`/api/invoices/${invoiceId}/payments`, { amount, method: qs('#cp-method', m.el).value, reference: qs('#cp-ref', m.el).value });
      toast('تم تسجيل الدفعة بنجاح', 'success');
      m.close();
      onDone?.(res);
    } catch (e) { setLoading(btn, false); toastError(e); }
  });
}

function openRefundModal(d, parentHandle, onDone) {
  const lines = (d.items || []).filter((it) => it.item_type !== 'package' && (Number(it.qty) - Number(it.refunded_qty)) > 0.0001);
  const body = `
    ${lines.length ? `<div class="refund-lines">${lines.map((it) => {
      const left = Math.round((Number(it.qty) - Number(it.refunded_qty)) * 1000) / 1000;
      const unit = Number(it.qty) > 0 ? Number(it.net_total) / Number(it.qty) : 0;
      const isRedemption = !!it.redemption_item_id;
      return `<div class="refund-line" data-item="${it.id}" data-unit="${unit}" data-max="${left}">
        <label class="check"><input type="checkbox" class="rf-check" ${it.item_type === 'package' ? 'disabled' : ''}></label>
        <div class="grow"><div class="bold">${esc(it.name)}${isRedemption ? ' <span class="pill pill-gold no-dot">جلسة باقة</span>' : ''}</div>
          <div class="small muted">${it.employee_name ? esc(it.employee_name) + ' · ' : ''}المتبقي للاسترداد: ${left}${!isRedemption ? ` · قيمة الوحدة ${money(unit)}` : ' · استرداد الجلسة يعيدها للباقة'}</div></div>
        <input class="input input-sm rf-qty" type="number" min="0.01" max="${left}" step="1" value="${left}" style="width:72px" ${isRedemption ? 'disabled' : ''}>
        <span class="rf-amt num bold" style="min-width:84px;text-align:left">${money(0)}</span>
      </div>`;
    }).join('')}</div>` : `<div class="notice">${icon('info', 16)}<div>لا توجد بنود قابلة للاسترداد في هذه الفاتورة (الباقات غير قابلة للاسترداد من الكاشير).</div></div>`}
    <div class="form-grid mt-16">
      <div class="field span-2"><label>سبب الاسترداد <span class="req">*</span></label><input class="input" id="rf-reason" placeholder="مثال: إلغاء الخدمة / خطأ في التحصيل"></div>
      <div class="field"><label>طريقة رد المبلغ</label><select class="select" id="rf-method">${Object.entries(METHODS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
      <div class="field"><label>إجمالي الاسترداد</label><div class="rf-total num" id="rf-total" style="font-size:20px;font-weight:600;padding-top:6px">${money(0)}</div></div>
    </div>
    <div class="notice mt-12">${icon('warning', 16)}<div>الاسترداد يُنشئ إشعارًا دائنًا ولا يمكن التراجع عنه. الباقات غير قابلة للاسترداد، والمنتجات المرتجعة تُعاد إلى المخزون تلقائيًا.</div></div>`;
  const m = openModal({
    title: 'استرداد / إشعار دائن', en: 'Credit Note', subtitle: `فاتورة ${d.number} — المحصّل ${money(d.paid_total)}`, size: 'wide', body,
    footer: `<button class="btn btn-ghost" data-close>رجوع</button><button class="btn btn-danger" id="rf-save" ${lines.length ? '' : 'disabled'}>${icon('refresh', 16)} تنفيذ الاسترداد</button>`
  });
  qs('[data-close]', m.el).addEventListener('click', m.close);
  const recalc = () => {
    let total = 0;
    m.el.querySelectorAll('.refund-line').forEach((row) => {
      const cb = qs('.rf-check', row), qtyEl = qs('.rf-qty', row), amtEl = qs('.rf-amt', row);
      const max = Number(row.dataset.max), unit = Number(row.dataset.unit);
      const checked = cb.checked;
      qtyEl.disabled = !checked || qtyEl.dataset.lock === '1';
      let qty = Number(qtyEl.value || 0);
      if (qty > max) { qty = max; qtyEl.value = max; }
      const amt = checked ? Math.round(unit * qty * 100) / 100 : 0;
      amtEl.textContent = money(amt);
      amtEl.classList.toggle('red', amt > 0);
      if (checked) total += amt;
    });
    qs('#rf-total', m.el).textContent = money(Math.round(total * 100) / 100);
  };
  m.el.querySelectorAll('.refund-line').forEach((row) => {
    const qtyEl = qs('.rf-qty', row);
    if (qtyEl.disabled) qtyEl.dataset.lock = '1';
    qs('.rf-check', row).addEventListener('change', () => { if (!qs('.rf-check', row).checked) { qtyEl.dataset.lock = qtyEl.dataset.wasLock || qtyEl.dataset.lock || ''; } recalc(); });
    qtyEl.addEventListener('input', recalc);
  });
  recalc();
  const btn = qs('#rf-save', m.el);
  btn.addEventListener('click', async () => {
    const reason = qs('#rf-reason', m.el).value.trim();
    if (!reason) { toast('اكتبي سبب الاسترداد', 'error'); qs('#rf-reason', m.el).focus(); return; }
    const items = [];
    m.el.querySelectorAll('.refund-line').forEach((row) => {
      if (!qs('.rf-check', row).checked) return;
      const qty = Number(qs('.rf-qty', row).value || 0);
      if (qty > 0) items.push({ item_id: Number(row.dataset.item), qty });
    });
    if (!items.length) { toast('اختاري بندًا واحدًا على الأقل للاسترداد', 'error'); return; }
    const hasZero = [...m.el.querySelectorAll('.refund-line')].some((row) => qs('.rf-check', row).checked && Number(row.dataset.unit) === 0);
    const ok = await confirmDialog({
      title: 'إرسال طلب استرداد', danger: true, confirmText: 'إرسال للاعتماد',
      message: hasZero ? 'سيُرسل طلب عكس جلسة الباقة للاعتماد. لن تُعاد الجلسة أو يُصدر الإشعار قبل اعتماد مستخدم آخر.' : 'سيُرسل طلب الاسترداد للمحاسبة/الإدارة. لن يُرد المبلغ ولن يتغير المخزون أو العمولة حتى يعتمد مستخدم آخر.'
    });
    if (!ok) return;
    setLoading(btn, true, 'جارٍ التنفيذ…');
    try {
      const res = await api.post(`/api/invoices/${d.id}/refunds`, { reason, method: qs('#rf-method', m.el).value, items });
      toast(`تم إرسال طلب الاسترداد ${res.refund.number} بقيمة ${money(res.refund.amount)} لاعتماد المحاسبة/الإدارة`, 'success', 4500);
      m.close();
      onDone?.(res);
    } catch (e) { setLoading(btn, false); toastError(e); }
  });
}

/**
 * Opens the invoice detail modal with print / collect / refund actions.
 * opts.onChanged(result) fires after payment or refund.
 */
export async function openInvoiceModal(invoiceId, opts = {}) {
  let handle = null;
  let currentId = invoiceId;
  const load = async () => {
    let d;
    try { d = await api.get(`/api/invoices/${currentId}`); }
    catch (e) {
      handle = openModal({ title: 'الفاتورة', size: 'wide', body: errorBlock(e.message) });
      return;
    }
    render(d);
  };
  const render = (d) => {
    const remaining = Math.round((Number(d.total) - Number(d.paid_total) - Number(d.refunded_total || 0)) * 100) / 100;
    const hasRedemption = (d.items || []).some((it) => it.redemption_item_id);
    const hasPendingRefund = (d.refunds || []).some((r) => r.status === 'pending');
    const canCollect = d.status !== 'refunded' && remaining > 0.005 && can('pos.use') && !hasPendingRefund;
    const canRefund = can('pos.refund') && !hasPendingRefund && (Number(d.paid_total) > 0.005 || hasRedemption);
    const footer = `
      <button class="btn btn-ghost" data-close>${icon('x', 16)} إغلاق</button>
      <div class="grow"></div>
      <button class="btn btn-ghost" data-print>${icon('print', 16)} طباعة</button>
      ${canCollect ? `<button class="btn btn-soft" data-collect>${icon('wallet', 16)} تحصيل دفعة</button>` : ''}
      ${canRefund ? `<button class="btn btn-danger" data-refund>${icon('refresh', 16)} استرداد</button>` : ''}`;
    if (!handle) {
      handle = openModal({ title: `فاتورة ${d.number}`, en: 'Invoice', subtitle: `${d.customer_name || 'عميلة نقدية'} · ${fmtDateTime(d.created_at)}`, size: 'wide', body: invoicePaper(d), footer, onClose: opts.onClose });
    } else {
      handle.setTitle(`فاتورة ${d.number}`);
      handle.body.innerHTML = invoicePaper(d);
      handle.foot.innerHTML = footer;
      handle.foot.hidden = false;
    }
    const bind = () => {
      qs('[data-close]', handle.el)?.addEventListener('click', handle.close);
      qs('[data-print]', handle.el)?.addEventListener('click', () => printInvoice(d));
      qs('[data-collect]', handle.el)?.addEventListener('click', () => openCollectModal(d.id, remaining, async (res) => { opts.onChanged?.(res); await load(); }));
      qs('[data-refund]', handle.el)?.addEventListener('click', () => openRefundModal(d, handle, async (res) => { opts.onChanged?.(res); await load(); }));
    };
    bind();
  };
  // show a loading modal immediately, then fill
  handle = openModal({ title: 'الفاتورة', size: 'wide', body: loadingBlock('جارٍ تحميل الفاتورة…') });
  handle.body.innerHTML = loadingBlock('جارٍ تحميل الفاتورة…');
  try {
    const d = await api.get(`/api/invoices/${currentId}`);
    render(d);
  } catch (e) {
    handle.body.innerHTML = errorBlock(e.message);
  }
}
