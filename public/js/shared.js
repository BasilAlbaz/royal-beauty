// Shared UI flows: appointment drawer, cancel dialog, customer form, customer picker
import { api } from './api.js';
import { store, can } from './store.js';
import { openModal, openDrawer, confirmDialog, toast, toastError, qs, setLoading, loadingBlock, errorBlock, copyText } from './ui.js';
import { icon } from './icons.js';
import {
  esc, money, fmtDateTime, fmtTime, timeRange, dateFullAr, avatarHtml, APP_STATUS, PAY_TYPES, METHODS, SOURCES, waLink, debounce, initials
} from './format.js';
import { openInvoiceModal } from './invoice-ui.js';

export function statusPill(status) {
  const s = APP_STATUS[status] || { label: status, pill: 'neutral' };
  return `<span class="pill pill-${s.pill}">${esc(s.label)}</span>`;
}
export function invStatusPill(status) {
  const map = { paid: ['مدفوعة', 'green'], partially_paid: ['مدفوعة جزئيًا', 'amber'], unpaid: ['غير مدفوعة', 'red'], partially_refunded: ['مستردة جزئيًا', 'purple'], refunded: ['مستردة', 'neutral'] };
  const [label, cls] = map[status] || [status, 'neutral'];
  return `<span class="pill pill-${cls}">${esc(label)}</span>`;
}

export function reminderText(a, info) {
  const first = String(a.customer_name || '').split(' ')[0];
  const svcs = (a.items || []).map((i) => i.service_name).join('، ');
  return `مساء الخير ${first} 🌸\nنذكّركِ بموعدك في ${info?.center_name || 'ROYAL BEAUTY'} يوم ${dateFullAr(String(a.start_at).slice(0, 10))} الساعة ${fmtTime(a.start_at)}.\n${svcs ? 'الخدمات: ' + svcs + '\n' : ''}نتشرف بزيارتك 💛`;
}

/* ======================= Appointment Drawer ======================= */
export function openAppointmentDrawer(id, opts = {}) {
  const handle = openDrawer({ title: 'تفاصيل الحجز', body: loadingBlock(), footer: '' });
  let d = null;

  const renderBody = () => {
    const st = APP_STATUS[d.status] || { label: d.status, pill: 'neutral' };
    const itemRows = d.items.map((it) => `
      <div class="appt-item">
        <span class="ai-time num">${fmtTime(it.start_at)}<small>${fmtTime(it.end_at)}</small></span>
        <span class="ai-bar" style="background:${it.employee_color || '#C6A15B'}"></span>
        <div class="grow"><div class="bold">${esc(it.service_name)}</div><div class="small muted">${esc(it.category_name)} · ${it.duration_min} دقيقة</div></div>
        <div class="ai-emp">${avatarHtml(it.employee_name, it.employee_color, 'sm')}<span class="small">${esc(it.employee_name)}</span></div>
        ${d.price_hidden ? '' : `<div class="num bold" style="min-width:74px;text-align:left">${money(it.price)}</div>`}
      </div>`).join('');
    const histRows = (d.history || []).map((h) => `
      <div class="hist-row"><span class="hist-dot"></span><div><div>${esc(h.details || h.action)}</div><div class="tiny muted">${esc(h.user_name || 'النظام')} · ${esc(fmtDateTime(h.created_at))}</div></div></div>`).join('');
    const pays = (d.payments || []).filter((p) => p.type !== 'payment' || true);
    handle.body.innerHTML = `
      <div class="flex-between mb-12" style="align-items:center">
        <div class="flex gap-8">${statusPill(d.status)}<span class="chip">${esc(SOURCES[d.source] || d.source || '')}</span>${d.price_hidden ? '' : `<span class="chip num">${money(d.items.reduce((s, i) => s + Number(i.price || 0), 0))}</span>`}</div>
        <span class="small muted">${esc(d.code)}</span>
      </div>
      <div class="appt-when">
        <div class="aw-icon">${icon('calendar', 18)}</div>
        <div><div class="bold">${esc(dateFullAr(String(d.start_at).slice(0, 10)))}</div><div class="small muted num">${timeRange(d.start_at, d.end_at)}</div></div>
      </div>
      ${d.customer.medical_alerts ? `<div class="notice danger mt-12">${icon('warning', 16)}<div><b>تنبيه طبي:</b> ${esc(d.customer.medical_alerts)}</div></div>` : ''}
      <div class="sec-title">الخدمات المطلوبة</div>
      <div class="appt-items">${itemRows}</div>
      <div class="sec-title">العميلة</div>
      <div class="mini-customer">
        ${avatarHtml(d.customer.full_name, null)}
        <div class="grow"><div class="bold">${esc(d.customer.full_name)}</div><div class="small muted num ltr" style="display:inline-block">${esc(d.customer.phone)}</div></div>
        <a class="btn btn-success btn-sm" target="_blank" rel="noopener" href="${waLink(d.customer.phone, reminderText(d, store.info))}">${icon('whatsapp', 15)} تذكير</a>
        ${can('customers.view') ? `<a class="btn btn-ghost btn-sm" href="#/customers/${d.customer.id}" data-profile>${icon('user', 15)} الملف</a>` : ''}
      </div>
      ${d.customer.tags ? `<div class="flex flex-wrap gap-6 mt-8">${String(d.customer.tags).split(',').map((t) => t.trim()).filter(Boolean).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}</div>` : ''}
      ${d.invoice ? `<div class="sec-title">الفاتورة</div>
        <div class="linked-invoice"><div class="grow"><div class="bold num">${esc(d.invoice.number)}</div><div class="small muted">${esc(fmtDateTime(d.invoice.created_at))}</div></div><span class="num bold">${money(d.invoice.total)}</span><button class="btn btn-ghost btn-sm" data-open-inv="${d.invoice.id}">${icon('receipt', 15)} عرض الفاتورة</button></div>` : ''}
      ${(d.deposit_total > 0 || pays.length) ? `<div class="sec-title">المدفوعات</div><div class="pay-list">${pays.map((p) => `<div class="pay-row"><span>${esc(PAY_TYPES[p.type] || p.type)} · ${esc(METHODS[p.method] || p.method)} <span class="tiny muted">${esc(p.receipt_no || '')} · ${esc(fmtDateTime(p.created_at))}</span></span><span class="num ${p.amount < 0 ? 'red' : ''}">${money(p.amount)}</span></div>`).join('') || '<div class="small muted">لا توجد مدفوعات</div>'}</div>` : ''}
      ${d.notes ? `<div class="sec-title">ملاحظات</div><div class="note-box">${esc(d.notes)}</div>` : ''}
      <div class="sec-title">سجل الحجز</div>
      <div class="hist-list">${histRows || '<div class="small muted">لا يوجد سجل</div>'}</div>`;
  };

  const renderFooter = () => {
    const btns = [];
    const manage = can('appointments.manage');
    const st = d.status;
    if (d.price_hidden) {
      // specialist: only allowed to start own arrived appointment
      if (st === 'arrived') btns.push(`<button class="btn btn-primary" data-act="start">${icon('check', 16)} بدء الخدمة</button>`);
    } else {
      if (st === 'pending' && manage) btns.push(`<button class="btn btn-primary" data-act="confirm">${icon('check', 16)} تأكيد الحجز</button>`);
      if (st === 'confirmed' && manage) btns.push(`<button class="btn btn-primary" data-act="arrived">${icon('user-plus', 16)} تسجيل الحضور</button>`);
      if (st === 'arrived' && manage) btns.push(`<button class="btn btn-dark" data-act="start">${icon('activity', 16)} بدء الخدمة</button>`);
      if (['arrived', 'in_progress'].includes(st) && can('pos.use')) btns.push(`<button class="btn btn-primary" data-act="invoice">${icon('card', 16)} إصدار فاتورة</button>`);
      if (['pending', 'confirmed'].includes(st) && manage) btns.push(`<button class="btn btn-ghost" data-act="reschedule">${icon('calendar', 16)} إعادة جدولة</button>`);
      if (['pending', 'confirmed', 'arrived'].includes(st) && manage) btns.push(`<button class="btn btn-danger" data-act="cancel">${icon('x', 16)} إلغاء الحجز</button>`);
    }
    if (d.invoice && d.price_hidden === undefined && !btns.length) btns.push(`<button class="btn btn-ghost" data-open-inv="${d.invoice.id}">${icon('receipt', 16)} عرض الفاتورة</button>`);
    handle.foot.innerHTML = btns.join('') || `<button class="btn btn-ghost" data-close>إغلاق</button>`;
    handle.foot.hidden = false;
    handle.foot.dataset.ready = '1';
  };

  const transition = async (status, btn) => {
    setLoading(btn, true, 'جارٍ التحديث…');
    try {
      await api.post(`/api/appointments/${id}/status`, { status });
      toast('تم تحديث حالة الحجز', 'success', 2000);
      await load();
      opts.onChanged?.();
    } catch (e) { setLoading(btn, false); toastError(e); }
  };

  const load = async () => {
    try {
      d = await api.get(`/api/appointments/${id}`);
      handle.setTitle(`${esc(d.customer.full_name)}`);
      renderBody();
      renderFooter();
    } catch (e) {
      handle.body.innerHTML = errorBlock(e.message);
      handle.foot.innerHTML = `<button class="btn btn-ghost" data-close>إغلاق</button>`;
    }
  };

  handle.el.addEventListener('click', async (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) { handle.close(); return; }
    const invBtn = e.target.closest('[data-open-inv]');
    if (invBtn) { openInvoiceModal(Number(invBtn.dataset.openInv), { onChanged: () => load() }); return; }
    if (e.target.closest('[data-profile]')) { return; } // anchor navigates
    const actBtn = e.target.closest('[data-act]');
    if (!actBtn || !d) return;
    const act = actBtn.dataset.act;
    if (act === 'confirm') return transition('confirmed', actBtn);
    if (act === 'arrived') return transition('arrived', actBtn);
    if (act === 'start') return transition('in_progress', actBtn);
    if (act === 'invoice') { handle.close(); location.hash = `#/pos?appointment=${id}`; return; }
    if (act === 'reschedule') { handle.close(); location.hash = `#/appointments/new?reschedule=${id}`; return; }
    if (act === 'cancel') { openCancelModal(d, async () => { await load(); opts.onChanged?.(); }); return; }
  });
  load();
  return handle;
}

function openCancelModal(d, onDone) {
  const dep = Number(d.deposit_total || 0);
  const canRefund = can('pos.refund');
  const isConfirmed = d.status === 'confirmed';
  const body = `
    <div class="field"><label>نوع الإجراء</label>
      <div class="flex gap-16 flex-wrap">
        <label class="check"><input type="radio" name="cx-kind" value="cancelled" checked> إلغاء الحجز</label>
        ${isConfirmed ? `<label class="check"><input type="radio" name="cx-kind" value="no_show"> تسجيل عدم حضور (No-show)</label>` : ''}
      </div>
    </div>
    <div class="field mt-12"><label>السبب <span class="req">*</span></label><textarea class="textarea" id="cx-reason" placeholder="مثال: طلبت العميلة التأجيل لموعد آخر"></textarea></div>
    ${dep > 0 ? `<div class="notice mt-12">${icon('info', 16)}<div class="grow">
        <div><b>يوجد عربون غير مستخدم بمبلغ ${money(dep)}</b> على هذا الحجز — اختاري مصيره:</div>
        <div class="flex gap-16 flex-wrap mt-8">
          ${canRefund ? `<label class="check"><input type="radio" name="cx-dep" value="refund" checked> استرداد للعميلة نقدًا</label>` : ''}
          <label class="check"><input type="radio" name="cx-dep" value="forfeit" ${canRefund ? '' : 'checked'}> مصادرة لصالح المركز</label>
        </div>
        ${canRefund ? '' : `<div class="tiny muted mt-4">استرداد العربون يتطلب صلاحية الاسترداد (المديرة/المحاسبة).</div>`}
      </div></div>` : ''}
    <div class="form-error hidden mt-12" id="cx-err"></div>`;
  const m = openModal({
    title: 'إلغاء الحجز', en: 'Cancel Booking', subtitle: `${d.customer.full_name} · ${dateFullAr(String(d.start_at).slice(0, 10))} · ${fmtTime(d.start_at)}`, size: '',
    body, footer: `<button class="btn btn-ghost" data-close>تراجع</button><button class="btn btn-danger" id="cx-submit">${icon('x', 16)} تأكيد الإلغاء</button>`
  });
  qs('[data-close]', m.el).addEventListener('click', m.close);
  const btn = qs('#cx-submit', m.el);
  btn.addEventListener('click', async () => {
    const reason = qs('#cx-reason', m.el).value.trim();
    if (!reason) { toast('اكتبي سبب الإلغاء', 'error'); qs('#cx-reason', m.el).focus(); return; }
    const payload = { final_status: qs('input[name=cx-kind]:checked', m.el)?.value || 'cancelled', reason };
    if (dep > 0) payload.deposit_action = qs('input[name=cx-dep]:checked', m.el)?.value || 'forfeit';
    setLoading(btn, true, 'جارٍ الإلغاء…');
    try {
      await api.post(`/api/appointments/${d.id}/cancel`, payload);
      toast(payload.final_status === 'no_show' ? 'تم تسجيل عدم الحضور' : 'تم إلغاء الحجز', 'success');
      m.close();
      onDone?.();
    } catch (e) { setLoading(btn, false); toastError(e); }
  });
}

/* ======================= Customer form modal ======================= */
export async function openCustomerForm(existing = null, opts = {}) {
  let employees = [];
  try { employees = await api.get('/api/employees'); } catch { employees = []; }
  const c = existing || {};
  const empOpts = employees.filter((e) => e.is_active || e.id === c.preferred_employee_id).map((e) => ({ value: e.id, label: `${e.full_name}${e.title ? ' — ' + e.title : ''}` }));
  const srcOpts = Object.entries(SOURCES).map(([k, v]) => ({ value: k, label: v }));
  const body = `
    <form id="cust-form" novalidate>
      <div class="form-grid">
        <div class="field span-2"><label>الاسم بالكامل <span class="req">*</span></label><input class="input" name="full_name" value="${esc(c.full_name || '')}" placeholder="مثال: عميلة تجريبية" autofocus></div>
        <div class="field"><label>رقم الموبايل <span class="req">*</span></label><input class="input ltr" name="phone" value="${esc(c.phone || '')}" placeholder="01xxxxxxxxx" inputmode="tel" dir="ltr"></div>
        <div class="field"><label>البريد الإلكتروني</label><input class="input ltr" name="email" type="email" value="${esc(c.email || '')}" placeholder="name@example.com" dir="ltr"></div>
        <div class="field"><label>تاريخ الميلاد</label><input class="input" name="birth_date" type="date" value="${esc(c.birth_date || '')}"></div>
        <div class="field"><label>الأخصائية المفضلة</label><select class="select" name="preferred_employee_id"><option value="">— بدون تفضيل —</option>${empOpts.map((o) => `<option value="${o.value}" ${String(o.value) === String(c.preferred_employee_id || '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
        <div class="field"><label>مصدر التعريف</label><select class="select" name="source"><option value="">— اختاري —</option>${srcOpts.map((o) => `<option value="${o.value}" ${o.value === (c.source || '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select></div>
        <div class="field"><label>التصنيفات (مفصولة بفاصلة)</label><input class="input" name="tags" value="${esc(c.tags || '')}" placeholder="VIP, عروس, حساسية" list="tags-dl"><datalist id="tags-dl"><option value="VIP"><option value="جديدة"><option value="عروس"><option value="حساسية"><option value="تفضّل الصباح"></datalist></div>
        <div class="field span-2"><label>العنوان</label><input class="input" name="address" value="${esc(c.address || '')}" placeholder="المدينة، الشارع"></div>
        <div class="field span-2"><label>التفضيلات (الشعر، الألوان، المنتجات المفضلة…)</label><input class="input" name="preferences" value="${esc(c.preferences || '')}" placeholder="مثال: تفضّل ألوان الشعر الهادئة"></div>
        <div class="field span-2"><label>تنبيهات طبية / حساسية <span class="tiny muted">(تظهر لفريق العمل قبل الخدمة)</span></label><input class="input" name="medical_alerts" value="${esc(c.medical_alerts || '')}" placeholder="مثال: حساسية من الأمونيا / حمل"></div>
        <div class="field span-2"><label>ملاحظات داخلية</label><textarea class="textarea" name="notes" placeholder="ملاحظات تخص العميلة">${esc(c.notes || '')}</textarea></div>
        <div class="field span-2"><label>التواصل والموافقات</label>
          <div class="flex gap-16 flex-wrap">
            <label class="check"><input type="checkbox" name="consent_whatsapp" ${c.consent_whatsapp === 0 ? '' : 'checked'}> توافق على رسائل واتساب (تأكيد وتذكير المواعيد)</label>
            <label class="check"><input type="checkbox" name="consent_marketing" ${c.consent_marketing === 0 ? '' : 'checked'}> توافق على الرسائل التسويقية والعروض</label>
          </div>
        </div>
      </div>
      <div class="form-error hidden mt-16" id="cust-form-err"></div>
    </form>`;
  const m = openModal({
    title: existing ? 'تعديل بيانات العميلة' : 'إضافة عميلة جديدة', en: existing ? 'Edit Client' : 'New Client', size: 'wide', body,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="cust-save">${icon('check', 16)} ${existing ? 'حفظ التعديلات' : 'إضافة العميلة'}</button>`
  });
  qs('[data-close]', m.el).addEventListener('click', m.close);
  const btn = qs('#cust-save', m.el);
  const errEl = qs('#cust-form-err', m.el);
  btn.addEventListener('click', async () => {
    const f = qs('#cust-form', m.el);
    const fd = new FormData(f);
    const payload = {
      full_name: fd.get('full_name'), phone: fd.get('phone'), email: fd.get('email'), birth_date: fd.get('birth_date') || null,
      preferred_employee_id: fd.get('preferred_employee_id') || null, source: fd.get('source'), tags: fd.get('tags'), address: fd.get('address'),
      preferences: fd.get('preferences'), medical_alerts: fd.get('medical_alerts'), notes: fd.get('notes'),
      consent_whatsapp: f.querySelector('[name=consent_whatsapp]').checked, consent_marketing: f.querySelector('[name=consent_marketing]').checked
    };
    if (!String(payload.full_name || '').trim()) { toast('اكتبي اسم العميلة', 'error'); return; }
    errEl.classList.add('hidden');
    setLoading(btn, true);
    try {
      const saved = existing ? await api.patch(`/api/customers/${existing.id}`, payload) : await api.post('/api/customers', payload);
      toast(existing ? 'تم حفظ تعديلات العميلة' : 'تمت إضافة العميلة بنجاح', 'success');
      m.close();
      opts.onSaved?.(saved);
    } catch (e) {
      setLoading(btn, false);
      if (e.code === 'duplicate_phone' && e.details?.customer_id) {
        errEl.innerHTML = `${esc(e.message)} <button type="button" class="btn-link" id="cust-goto-dup">فتح ملف العميلة</button>`;
        errEl.classList.remove('hidden');
        qs('#cust-goto-dup', errEl).addEventListener('click', () => { m.close(); location.hash = `#/customers/${e.details.customer_id}`; });
      } else {
        errEl.textContent = e.message || 'تعذّر الحفظ';
        errEl.classList.remove('hidden');
      }
    }
  });
  return m;
}

/* ======================= Customer picker modal ======================= */
export function chooseCustomerModal({ onSelect, allowNone = false }) {
  let rows = [];
  const m = openModal({
    title: 'اختيار العميلة', en: 'Select Client', size: '',
    body: `<div class="input-group mb-12">${icon('search', 17)}<input class="input" id="cc-search" placeholder="ابحثي بالاسم أو رقم الموبايل أو الكود…" autofocus></div><div id="cc-list">${loadingBlock()}</div>`,
    footer: `${allowNone ? `<button class="btn btn-ghost" id="cc-none">${icon('user', 15)} عميلة نقدية (بدون تسجيل)</button>` : ''}<div class="grow"></div><button class="btn btn-soft" id="cc-new">${icon('user-plus', 15)} عميلة جديدة</button>`
  });
  const listEl = qs('#cc-list', m.el);
  const load = async (search = '') => {
    try {
      rows = await api.get('/api/customers', { search, limit: 20 });
      if (!rows.length) { listEl.innerHTML = `<div class="empty small">لا توجد نتائج مطابقة</div>`; return; }
      listEl.innerHTML = rows.map((c) => `
        <button type="button" class="pick-row" data-id="${c.id}">
          ${avatarHtml(c.full_name, null, 'sm')}
          <span class="grow"><b>${esc(c.full_name)}</b><span class="small muted num ltr" style="display:block">${esc(c.phone)}</span></span>
          <span class="small muted">${esc(c.code || '')}</span>
          ${c.tags ? `<span class="chip">${esc(String(c.tags).split(',')[0])}</span>` : ''}
        </button>`).join('');
    } catch (e) { listEl.innerHTML = errorBlock(e.message); }
  };
  const search = debounce((v) => load(v), 220);
  qs('#cc-search', m.el).addEventListener('input', (e) => search(e.target.value.trim()));
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('.pick-row');
    if (!row) return;
    const c = rows.find((r) => r.id === Number(row.dataset.id));
    m.close();
    if (c) onSelect(c);
  });
  qs('#cc-none', m.el)?.addEventListener('click', () => { m.close(); onSelect(null); });
  qs('#cc-new', m.el).addEventListener('click', () => {
    openCustomerForm(null, { onSaved: (c) => { m.close(); onSelect(c); } });
  });
  load('');
  return m;
}

/* ======================= Generic invoice opener re-export ======================= */
export { openInvoiceModal };

/** Small helper to open customer profile */
export function customerLink(c) {
  return `<a class="cell-main" href="#/customers/${c.id}">${esc(c.full_name || c.customer_name)}</a>`;
}
