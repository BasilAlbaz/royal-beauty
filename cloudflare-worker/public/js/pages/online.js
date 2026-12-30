// Royal Online — online booking inbox, confirmations and settings
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, emptyState, toast, toastError, openModal, setLoading, confirmDialog, copyText } from '../ui.js';
import { icon } from '../icons.js';
import { esc, fmtDateTime, fmtTime, timeRange, money, todayStr, to12h } from '../format.js';
import { openAppointmentDrawer, statusPill } from '../shared.js';

const STATUS_FILTERS = [
  ['pending', 'بانتظار التأكيد'], ['confirmed', 'المؤكدة'], ['closed', 'المغلقة'], ['all', 'الكل']
];

function holdLeft(serverNow, expiresAt) {
  if (!expiresAt) return null;
  const end = Date.parse(String(expiresAt).replace(' ', 'T'));
  const now = Date.parse(String(serverNow).replace(' ', 'T'));
  if (!Number.isFinite(end) || !Number.isFinite(now)) return null;
  return Math.max(0, end - now);
}
function leftLabel(ms) {
  if (ms == null) return '';
  if (ms <= 0) return 'انتهت المهلة';
  const m = Math.ceil(ms / 60000);
  if (m >= 60) { const h = Math.floor(m / 60), r = m % 60; return r ? `${h} س و${r} د` : `${h} س`; }
  return `${m} د`;
}
function parseBookingDate(dt) { return dt ? String(dt).slice(0, 10) : ''; }

export async function render(el, ctx) {
  const tab = ctx?.query?.tab === 'settings' ? 'settings' : 'orders';
  const state = {
    tab, status: 'pending', search: '', from: '', to: '', data: null, settings: null, busy: false,
    serverNow: null, timer: null, auto: null, detached: false
  };

  el.innerHTML = `
    ${pageHead('الحجز الإلكتروني', 'إدارة الطلبات الواردة من صفحة الحجز العامة وإعدادات التوفر.', '', 'Royal Online')}
    <div class="onl-tabs" id="onl-tabs">
      <button type="button" data-tab="orders" class="${tab === 'orders' ? 'active' : ''}">${icon('calendar', 16)} الطلبات الواردة</button>
      <button type="button" data-tab="settings" class="${tab === 'settings' ? 'active' : ''}">${icon('sliders', 16)} الإعدادات العامة</button>
    </div>
    <div id="onl-body"></div>`;

  qs('#onl-tabs', el).addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    state.tab = b.dataset.tab;
    qs('#onl-tabs', el).querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    const u = new URL(location.href); u.hash = `#/online?tab=${state.tab}`; history.replaceState(null, '', u.hash);
    state.tab === 'orders' ? renderOrders() : renderSettings();
  });

  async function renderOrders() {
    const body = qs('#onl-body', el); body.innerHTML = loadingBlock('جارٍ تحميل الطلبات والإحصاءات…');
    try {
      const [overview, list] = await Promise.all([
        api.get('/api/online/overview'),
        api.get('/api/online/bookings', { status: state.status, search: state.search, from: state.from, to: state.to })
      ]);
      state.serverNow = overview.server_now || list.server_now;
      state.data = { overview, list };
      drawOrders(body);
    } catch (e) { body.innerHTML = errorBlock(e.message || 'تعذّر تحميل الحجوزات الإلكترونية', 'onl-retry'); qs('#onl-retry', body)?.addEventListener('click', renderOrders); }
  }

  function drawOrders(body) {
    const o = state.data.overview, l = state.data.list;
    body.innerHTML = `
      <div class="onl-kpis">
        ${kpi('clock', 'بانتظار التأكيد', o.pending, 'amber')}
        ${kpi('calendar', 'مؤكد قادم', o.upcoming_confirmed, 'blue')}
        ${kpi('check-circle', 'إجمالي المؤكد', o.confirmed_total, 'green')}
        ${kpi('bar-chart', 'معدل التأكيد', `${Number(o.confirmation_rate || 0).toFixed(1)}%`, 'gold')}
        ${kpi('plus', 'طلبات اليوم', o.new_today, 'purple')}
        ${kpi('x', 'ملغية / منتهية', Number(o.cancelled || 0) + Number(o.expired || 0), 'neutral')}
      </div>
      <div class="card onl-shell">
        <div class="onl-toolbar">
          <div class="onl-segments" id="onl-status">${STATUS_FILTERS.map(([k, label]) => `<button type="button" data-status="${k}" class="${state.status === k ? 'active' : ''}">${label}</button>`).join('')}</div>
          <div class="grow"></div>
          <div class="input-group onl-search">${icon('search', 15)}<input class="input input-sm" id="onl-search" placeholder="بحث بالكود أو الاسم أو الهاتف" value="${esc(state.search)}"></div>
        </div>
        <div class="onl-filters">
          <div class="field"><label>من تاريخ</label><input class="input input-sm" id="onl-from" type="date" value="${esc(state.from)}"></div>
          <div class="field"><label>إلى تاريخ</label><input class="input input-sm" id="onl-to" type="date" value="${esc(state.to)}"></div>
          <button type="button" class="btn btn-ghost btn-sm" id="onl-clear">إعادة التعيين</button>
          <button type="button" class="btn btn-primary btn-sm" id="onl-reload">${icon('refresh', 14)} تحديث</button>
        </div>
        <div id="onl-list" class="onl-list">${drawList(l.bookings || [])}</div>
      </div>`;

    qs('#onl-status', body).addEventListener('click', (e) => {
      const b = e.target.closest('[data-status]'); if (!b) return;
      state.status = b.dataset.status;
      qs('#onl-status', body).querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      renderOrders();
    });
    qs('#onl-reload', body)?.addEventListener('click', renderOrders);
    qs('#onl-clear', body)?.addEventListener('click', () => { state.status = 'pending'; state.search = ''; state.from = ''; state.to = ''; renderOrders(); });
    qs('#onl-search', body)?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { state.search = e.target.value.trim(); renderOrders(); } });
    qs('#onl-search', body)?.addEventListener('change', (e) => { state.search = e.target.value.trim(); });
    qs('#onl-from', body)?.addEventListener('change', (e) => { state.from = e.target.value; renderOrders(); });
    qs('#onl-to', body)?.addEventListener('change', (e) => { state.to = e.target.value; renderOrders(); });

    body.querySelectorAll('[data-booking]').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-act]')) return;
        openAppointmentDrawer(Number(card.dataset.booking), { onChanged: renderOrders });
      });
    });
    body.querySelectorAll('[data-act="confirm"]').forEach((b) => b.addEventListener('click', () => confirmBooking(Number(b.dataset.id), renderOrders)));
    body.querySelectorAll('[data-act="reject"]').forEach((b) => b.addEventListener('click', () => rejectBooking(Number(b.dataset.id), renderOrders)));
    body.querySelectorAll('[data-act="reschedule"]').forEach((b) => b.addEventListener('click', () => {
      location.hash = `#/appointments/new?reschedule=${encodeURIComponent(b.dataset.id)}`;
    }));
    body.querySelectorAll('[data-act="view"]').forEach((b) => b.addEventListener('click', () => openAppointmentDrawer(Number(b.dataset.id), { onChanged: renderOrders })));
    startHoldClock(body);
  }

  function drawList(bookings) {
    if (!bookings.length) return emptyState('calendar', 'لا توجد طلبات مطابقة', 'جرّبي تغيير الفلتر أو نطاق التاريخ.');
    return bookings.map((b) => {
      const left = b.status === 'pending' ? holdLeft(state.serverNow, b.hold_expires_at) : null;
      const urgent = left != null && left <= 5 * 60000;
      const svcs = (b.items || []).map((it) => it.service_name).join('، ');
      const emps = [...new Set((b.items || []).map((it) => it.employee_name).filter(Boolean))].join('، ');
      return `<article class="onl-card" data-booking="${b.id}">
        <div class="onl-card-accent ${esc(b.status)}"></div>
        <div class="onl-card-main">
          <div class="onl-card-top">
            <div class="onl-code"><span>${esc(b.code)}</span>${statusPill(b.status)}</div>
            <div class="onl-card-actions">
              ${b.status === 'pending' && can('online.manage') && can('appointments.manage') ? `<button type="button" class="btn btn-primary btn-sm" data-act="confirm" data-id="${b.id}">${icon('check', 14)} تأكيد</button><button type="button" class="btn btn-danger btn-sm" data-act="reject" data-id="${b.id}">${icon('x', 14)} رفض</button>` : ''}
              ${['pending', 'confirmed'].includes(b.status) ? `<button type="button" class="btn btn-ghost btn-sm" data-act="reschedule" data-id="${b.id}">${icon('calendar', 14)} تعديل</button>` : ''}
              <button type="button" class="btn btn-ghost btn-sm" data-act="view" data-id="${b.id}">${icon('eye', 14)} عرض</button>
            </div>
          </div>
          <div class="onl-card-grid">
            <div><span class="onl-label">العميلة</span><b>${esc(b.customer_name || '—')}</b><span class="onl-sub num ltr">${esc(b.customer_phone || '')}</span></div>
            <div><span class="onl-label">الموعد</span><b>${esc(fmtDateTime(b.start_at))}</b><span class="onl-sub num">${esc(timeRange(b.start_at, b.end_at))}</span></div>
            <div><span class="onl-label">الخدمات / الأخصائية</span><b>${esc(svcs || '—')}</b><span class="onl-sub">${esc(emps || '—')}</span></div>
            <div><span class="onl-label">القيمة</span><b class="num">${money(b.total_price || 0)}</b><span class="onl-sub">${b.deposit_total > 0 ? `عربون مسدد ${money(b.deposit_total)}` : 'دفع في المركز'}</span></div>
          </div>
          ${left != null ? `<div class="onl-hold ${urgent ? 'urgent' : ''}" data-hold-left="${Math.max(0, left)}"><span>${icon('clock', 13)}</span><span data-hold-label>متبقي للتأكيد: ${leftLabel(left)}</span></div>` : ''}
        </div>
      </article>`;
    }).join('');
  }

  function kpi(ic, label, value, cls) {
    return `<div class="onl-kpi ${cls}"><span class="onl-kpi-icon">${icon(ic, 18)}</span><div><span>${esc(label)}</span><b>${esc(value)}</b></div></div>`;
  }

  function startHoldClock(body) {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (document.hidden || state.detached || state.tab !== 'orders') return;
      state.serverNow = new Date(new Date(state.serverNow).getTime() + 1000).toISOString().replace('T', ' ').replace(/\.000Z$/, '');
      body.querySelectorAll('[data-hold-left]').forEach((el) => {
        let ms = Number(el.dataset.holdLeft) - 1000; ms = Math.max(0, ms); el.dataset.holdLeft = String(ms);
        const lab = el.querySelector('[data-hold-label]'); if (lab) lab.textContent = ms ? `متبقي للتأكيد: ${leftLabel(ms)}` : 'انتهت المهلة — جارٍ تحديث الحالة';
        el.classList.toggle('urgent', ms <= 5 * 60000);
      });
    }, 1000);
  }

  async function renderSettings() {
    const body = qs('#onl-body', el); body.innerHTML = loadingBlock('جارٍ تحميل إعدادات الحجز الإلكتروني…');
    try { state.settings = await api.get('/api/online/settings'); drawSettings(body); }
    catch (e) { body.innerHTML = errorBlock(e.message || 'تعذّر تحميل الإعدادات', 'onl-retry'); qs('#onl-retry', body)?.addEventListener('click', renderSettings); }
  }

  function drawSettings(body) {
    const s = state.settings;
    const writable = can('online.settings');
    const publicUrl = `${location.origin}${s.public_path || '/book'}`;
    body.innerHTML = `<div class="onl-settings-grid">
      <div class="card onl-settings-main">
        <div class="onl-settings-head"><div><h3>إعدادات الحجز العام</h3><p class="small muted">تحكم في ظهور الصفحة، مهلة الحجز، وإشعار العربية للعملاء.</p></div><span class="pill ${s.online_enabled ? 'pill-green' : 'pill-neutral'}">${s.online_enabled ? 'مفعّل' : 'متوقف'}</span></div>
        <div class="onl-setting-list">
          <div class="onl-setting-row"><div><b>تشغيل الحجز الإلكتروني</b><small>السماح للعملاء بإرسال طلبات الحجز من الصفحة العامة.</small></div><label class="switch"><input type="checkbox" id="onl-enabled" ${s.online_enabled ? 'checked' : ''} ${writable ? '' : 'disabled'}><span></span></label></div>
          <div class="onl-settings-form">
            <div class="field"><label for="onl-hold">مهلة الحجز المؤقت (دقيقة)</label><input class="input" id="onl-hold" type="number" min="5" max="1440" value="${esc(s.online_hold_minutes)}" ${writable ? '' : 'disabled'}></div>
            <div class="field"><label for="onl-notice">أقل إشعار للحجز (دقيقة)</label><input class="input" id="onl-notice" type="number" min="0" max="10080" value="${esc(s.online_min_notice_minutes)}" ${writable ? '' : 'disabled'}></div>
            <div class="field"><label for="onl-advance">أقصى حجز مقدمًا (يوم)</label><input class="input" id="onl-advance" type="number" min="1" max="365" value="${esc(s.online_max_advance_days)}" ${writable ? '' : 'disabled'}></div>
            <div class="field"><label for="onl-cutoff">مهلة إلغاء/تعديل العميل (ساعة)</label><input class="input" id="onl-cutoff" type="number" min="0" max="720" value="${esc(s.online_cancel_cutoff_hours)}" ${writable ? '' : 'disabled'}></div>
            <div class="field"><label for="onl-maxservices">أقصى عدد خدمات للطلب</label><input class="input" id="onl-maxservices" type="number" min="1" max="20" value="${esc(s.online_max_services)}" ${writable ? '' : 'disabled'}></div>
            <div class="field"><label>نسبة العربون الظاهرة للعميلة</label><input class="input" type="text" value="${esc(s.deposit_percent || 0)}% — عرض فقط، يُسدد في المركز" disabled></div>
            <div class="field span-2"><label for="onl-policy">سياسة الحجز والإلغاء</label><textarea class="textarea" id="onl-policy" rows="5" ${writable ? '' : 'disabled'}>${esc(s.online_booking_policy || '')}</textarea></div>
          </div>
        </div>
        ${writable ? `<div class="onl-settings-actions"><button type="button" class="btn btn-primary" id="onl-save">${icon('save', 15)} حفظ الإعدادات</button></div>` : `<div class="notice mt-12">${icon('lock', 15)}<div>لا تملك صلاحية تعديل إعدادات الحجز الإلكتروني.</div></div>`}
      </div>
      <div class="card onl-public-card">
        <div class="onl-public-icon">${icon('globe', 24)}</div><h3>رابط الحجز العام</h3><p class="small muted">شارك الصفحة مع العميلات أو افتحيها للمعاينة.</p>
        <div class="onl-public-link"><span class="ltr">${esc(publicUrl)}</span></div>
        <div class="onl-public-actions"><button type="button" class="btn btn-primary" id="onl-copy">${icon('copy', 15)} نسخ الرابط</button><a class="btn btn-ghost" href="/book" target="_blank" rel="noopener">${icon('external-link', 15)} فتح الصفحة</a></div>
      </div>
    </div>`;

    qs('#onl-copy', body)?.addEventListener('click', () => copyText(publicUrl));
    qs('#onl-save', body)?.addEventListener('click', async () => {
      const btn = qs('#onl-save', body); setLoading(btn, true, 'جارٍ الحفظ…');
      const payload = {
        online_enabled: qs('#onl-enabled', body)?.checked ? 1 : 0,
        online_hold_minutes: Number(qs('#onl-hold', body)?.value || 0),
        online_min_notice_minutes: Number(qs('#onl-notice', body)?.value || 0),
        online_max_advance_days: Number(qs('#onl-advance', body)?.value || 0),
        online_cancel_cutoff_hours: Number(qs('#onl-cutoff', body)?.value || 0),
        online_max_services: Number(qs('#onl-maxservices', body)?.value || 0),
        online_booking_policy: qs('#onl-policy', body)?.value || ''
      };
      try { state.settings = await api.patch('/api/online/settings', payload); setLoading(btn, false); toast('تم حفظ إعدادات الحجز الإلكتروني', 'success'); drawSettings(body); }
      catch (e) { setLoading(btn, false); toastError(e); }
    });
  }

  async function confirmBooking(id, reload) {
    const ok = await confirmDialog({ title: 'تأكيد الحجز الإلكتروني', en: 'Confirm Online Booking', confirmText: 'تأكيد الحجز', message: 'سيتم تأكيد الموعد وإزالة الحجز المؤقت، ويمكن للعميلة رؤية الحجز كمؤكد. هل تريدين المتابعة؟' });
    if (!ok) return;
    try { await api.post(`/api/online/bookings/${id}/confirm`, {}); toast('تم تأكيد الحجز الإلكتروني', 'success'); reload(); }
    catch (e) { toastError(e); }
  }

  async function rejectBooking(id, reload) {
    openModal({ title: 'رفض طلب الحجز', en: 'Reject Online Booking', size: 'sm', body: `<div class="field"><label for="onl-reject-reason">سبب الرفض <span class="req">*</span></label><textarea class="textarea" id="onl-reject-reason" rows="4" placeholder="اكتبي سببًا واضحًا للعميلة وفريق الاستقبال…"></textarea></div><div class="field-error hidden" id="onl-reject-err"></div>`, footer: `<button class="btn btn-ghost" data-act="cancel">تراجع</button><button class="btn btn-danger" data-act="reject">رفض الطلب</button>`, onMount: (m) => {
      qs('[data-act=cancel]', m.el).addEventListener('click', m.close);
      qs('[data-act=reject]', m.el).addEventListener('click', async () => {
        const reason = qs('#onl-reject-reason', m.el).value.trim();
        if (reason.length < 2) { const e = qs('#onl-reject-err', m.el); e.textContent = 'يرجى كتابة سبب الرفض قبل المتابعة'; e.classList.remove('hidden'); qs('#onl-reject-reason', m.el).focus(); return; }
        const btn = qs('[data-act=reject]', m.el); setLoading(btn, true, 'جارٍ الرفض…');
        try { await api.post(`/api/online/bookings/${id}/reject`, { reason }); m.close(); toast('تم رفض الطلب وإبلاغ سبب الرفض في سجل الحجز', 'success'); reload(); }
        catch (e) { setLoading(btn, false); toastError(e); }
      });
    } });
  }

  state.auto = setInterval(() => {
    if (!document.hidden && state.tab === 'orders' && el.isConnected) renderOrders();
  }, 45000);
  el._cleanupOnline = () => { clearInterval(state.auto); clearInterval(state.timer); state.detached = true; };
  if (tab === 'orders') await renderOrders(); else await renderSettings();
}
