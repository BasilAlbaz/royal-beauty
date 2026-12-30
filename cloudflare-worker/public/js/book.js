// ROYAL BEAUTY — Public online booking page (/book) · standalone (no auth)
import { icon } from './icons.js';

const pad2 = (n) => String(n).padStart(2, '0');
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const WEEKDAYS_AR = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
const WEEKDAYS_SHORT = ['سبت', 'أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة'];
const STATUS_LABELS = { pending: 'بانتظار التأكيد', confirmed: 'مؤكد', arrived: 'وصلت', in_progress: 'جاري التنفيذ', completed: 'مكتمل', cancelled: 'ملغي', no_show: 'لم تحضر' };

const root = document.getElementById('pub-root');
const qs = (sel, r = root) => r.querySelector(sel);
const qsa = (sel, r = root) => Array.from(r.querySelectorAll(sel));

/* ----------------------------- State ----------------------------- */
const S = {
  info: null, catalogue: null, svcMap: {}, svcList: [], catalogueError: '',
  mode: 'book', step: 1, selected: [], cat: 'all', dates: [], date: '', preferredEmp: '',
  slots: null, slotsLoading: false, slotsError: '', slotsClosed: false, slotsSeq: 0, slot: null, autoNextDone: false,
  token: '', form: { full_name: '', phone: '', email: '', notes: '', website: '' }, consent: false,
  formErrors: {}, formError: '', submitting: false,
  booking: null, lastPhone: '', holdDeadline: null, holdRefreshBusy: false, lastExpiredTry: '',
  manage: {
    lookupCode: '', lookupPhone: '', lookupBusy: false, error: '',
    booking: null, code: '', phone: '', panel: null, busy: false, actionError: '', rescheduleError: '',
    dates: [], date: '', slots: null, slotsLoading: false, slotsClosed: false, slotsError: '', slotsSeq: 0, slot: null,
    cancelReason: '', holdDeadline: null, holdRefreshBusy: false
  }
};

/* ----------------------------- Tiny helpers ----------------------------- */
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function moneyNum(n) {
  const v = Math.round(Number(n || 0) * 100) / 100;
  const dec = Math.abs(v % 1) > 0.001 ? 2 : 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: 2 });
}
function money(n) { return `${moneyNum(n)} ج.م`; }
function to12h(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  const ap = h >= 12 ? 'م' : 'ص';
  return `${h % 12 || 12}:${pad2(m || 0)} ${ap}`;
}
function fmtDuration(min) {
  const m = Math.round(Number(min || 0));
  if (m < 60) return `${m} دقيقة`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} ساعة و${r} دقيقة` : `${h} ساعة`;
}
function parseYMD(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); }
function ymd(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function addDaysStr(s, n) { const d = parseYMD(s); d.setDate(d.getDate() + n); return ymd(d); }
function weekdayOf(s) { return (parseYMD(s).getDay() + 1) % 7; }
function parseDT(dt) {
  const m = String(dt || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0));
}
function dateLabel(dateStr) {
  const d = parseYMD(dateStr);
  return `${WEEKDAYS_AR[weekdayOf(dateStr)]} ${d.getDate()} ${MONTHS_AR[d.getMonth()]}`;
}
function dateLabelYear(dateStr) {
  const d = parseYMD(dateStr);
  return `${dateLabel(dateStr)} ${d.getFullYear()}`;
}
function timeOf(dt) { return to12h(String(dt || '').slice(11, 16)); }
function timeRangeAr(a, b) { return `${timeOf(a)} – ${timeOf(b)}`; }
function normPhone(raw) {
  let s = String(raw || '').replace(/[\s\-()]/g, '');
  if (s.startsWith('+20')) s = '0' + s.slice(3);
  else if (s.startsWith('0020')) s = '0' + s.slice(4);
  else if (s.startsWith('20') && s.length === 12) s = '0' + s.slice(2);
  return s;
}
function validPhone(p) { return /^01[0125][0-9]{8}$/.test(normPhone(p)); }
function hoursAr(h) { return h === 1 ? 'ساعة' : h === 2 ? 'ساعتان' : `${h} ساعات`; }
function fmtLeft(ms) {
  if (ms <= 0) return '0 دقيقة';
  if (ms >= 3600000) {
    const h = Math.floor(ms / 3600000), m = Math.ceil((ms % 3600000) / 60000);
    if (m >= 60) return hoursAr(h + 1);
    return m ? `${hoursAr(h)} و${m} دقيقة` : hoursAr(h);
  }
  if (ms >= 60000) return `${Math.ceil(ms / 60000)} دقيقة`;
  return `${Math.max(1, Math.ceil(ms / 1000))} ثانية`;
}
function holdPhrase(kind, leftMs) {
  if (leftMs > 0) {
    return kind === 'confirm'
      ? `الموعد محجوز مؤقتًا — متبقي ${fmtLeft(leftMs)} لتأكيد الطلب`
      : `بانتظار تأكيد الاستقبال — متبقي ${fmtLeft(leftMs)}`;
  }
  return kind === 'confirm'
    ? 'انتهت مهلة الحجز المؤقت — جارٍ تحديث حالة الطلب…'
    : 'انتهت مهلة التأكيد — جارٍ تحديث الحالة…';
}
function computeHoldDeadline(b) {
  if (!b || b.status !== 'pending' || !b.hold_expires_at || !b.server_now) return null;
  const a = parseDT(b.hold_expires_at), n = parseDT(b.server_now);
  if (!a || !n) return null;
  return Date.now() + Math.max(0, a.getTime() - n.getTime());
}

/* ----------------------------- API ----------------------------- */
class PubError extends Error {
  constructor(message, status, code) { super(message); this.status = status; this.code = code || ''; }
}
async function pubRequest(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new PubError('تعذّر الاتصال بالخادم — تحققي من اتصالك بالإنترنت ثم حاولي مرة أخرى', 0, 'network_error');
  }
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = null; }
  if (!res.ok) throw new PubError(data?.error || `حدث خطأ غير متوقع (${res.status})`, res.status, data?.code);
  return data;
}
function toast(msg, type = 'info', ms = 3600) {
  const box = document.getElementById('pub-toast');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `pub-toast ${type}`;
  el.innerHTML = `${icon(type === 'error' ? 'alert' : type === 'success' ? 'check-circle' : 'info', 16)}<span>${esc(msg)}</span>`;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(6px)'; el.style.transition = '.2s'; setTimeout(() => el.remove(), 220); }, ms);
}
async function copyToClip(text, okMsg = 'تم النسخ') {
  try { await navigator.clipboard.writeText(text); toast(okMsg, 'success', 1800); return; }
  catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    toast(okMsg, 'success', 1800);
  } catch { toast('تعذّر النسخ — انسخي الكود يدويًا', 'error'); }
}

/* ----------------------------- Catalogue helpers ----------------------------- */
function svcById(id) { return S.svcMap[Number(id)] || null; }
function firstSvc() { return S.selected.length ? svcById(S.selected[0]) : null; }
function selectedSvcs() { return S.selected.map((id) => svcById(id)).filter(Boolean); }
function totalSelected() { return selectedSvcs().reduce((s, x) => s + Number(x.price || 0), 0); }
function durationSelected() { return selectedSvcs().reduce((s, x) => s + Number(x.duration_min || 0), 0); }
function slotsList() { return Array.isArray(S.slots) ? S.slots : []; }
function selectedSlotObj() { return slotsList().find((sl) => sl.start_at === S.slot) || null; }
function specNameById(id) { const s = (firstSvc()?.specialists || []).find((e) => String(e.id) === String(id)); return s ? s.full_name : ''; }
function workingDaysLabel(days) {
  const arr = Array.from(new Set((days || []).map(Number))).sort((a, b) => a - b);
  if (!arr.length) return '—';
  const runs = []; let st = 0;
  for (let i = 1; i <= arr.length; i++) {
    if (i === arr.length || arr[i] !== arr[i - 1] + 1) { runs.push(arr.slice(st, i)); st = i; }
  }
  return runs.map((r) => r.length >= 3 ? `${WEEKDAYS_AR[r[0]]} – ${WEEKDAYS_AR[r[r.length - 1]]}` : r.map((d) => WEEKDAYS_AR[d]).join(' و')).join('، ');
}
function statusPill(status, label) {
  return `<span class="pub-status-pill pub-status-${esc(status)}">${esc(label || STATUS_LABELS[status] || status)}</span>`;
}
function holdBoxHtml(kind, attrPrefix) {
  return `<div class="pub-hold"><span data-hold-text="${kind}">${esc(holdPhrase(kind, 60000))}</span></div>`;
}

/* ----------------------------- Shell / hero ----------------------------- */
function shellHtml() {
  return `
    <div class="pub">
      <header class="pub-top">
        <div class="pub-wrap pub-top-in">
          <a class="pub-brand" href="/book" data-nav="book" aria-label="ROYAL BEAUTY — حجز موعد">
            <span class="pub-logo">RB</span>
            <span class="pub-brand-text"><span class="pub-brand-name">ROYAL BEAUTY</span><span class="pub-brand-sub">${esc(S.info.center_name || 'مركز تجميل')}</span></span>
          </a>
          <nav class="pub-nav" aria-label="تنقل الصفحة">
            <button type="button" class="pub-nav-link" data-nav="book">حجز موعد</button>
            <button type="button" class="pub-nav-link" data-nav="manage">إدارة حجري</button>
          </nav>
          ${S.info.center_phone ? `<a class="pub-call" href="tel:${esc(S.info.center_phone)}">${icon('phone', 15)}<span>اتصلي بنا</span></a>` : ''}
        </div>
      </header>
      <div id="pub-hero"></div>
      <main class="pub-wrap pub-main" id="pub-main"></main>
      <footer class="pub-foot">
        <div class="pub-wrap pub-foot-in">
          <span class="pub-foot-brand"><span class="pub-logo" style="width:26px;height:26px;font-size:11px;border-width:1px">RB</span><b>ROYAL BEAUTY</b><span>· ${esc(S.info.center_name || '')}</span></span>
          <div class="pub-foot-links">
            <button type="button" data-nav="book">حجز موعد</button>
            <button type="button" data-nav="manage">إدارة حجري</button>
            ${S.info.center_phone ? `<a href="tel:${esc(S.info.center_phone)}" class="num">${esc(S.info.center_phone)}</a>` : ''}
          </div>
          <span>© ${new Date().getFullYear()} ROYAL BEAUTY — جميع الحقوق محفوظة</span>
        </div>
      </footer>
    </div>`;
}
function heroHtml() {
  const i = S.info;
  const dep = Number(i.deposit_percent || 0);
  return `
    <section class="pub-hero">
      <div class="pub-wrap pub-hero-in">
        <div class="pub-hero-copy">
          <div class="pub-eyebrow">${icon('sparkles', 14)} حجز إلكتروني · مواعيد حقيقية</div>
          <h1>احجزي موعدك <em>الملكي</em> بكل سهولة</h1>
          <p>اختاري الخدمات والوقت الذي يناسبك — المواعيد المعروضة أمامك هي الأوقات المتاحة فعليًا في المركز، وسيتواصل معك فريق الاستقبال لتأكيد طلبك.</p>
          <div class="pub-hero-badges">
            <span class="pub-hero-badge">${icon('check-circle', 15)} توفر فعلي للغرف والأجهزة</span>
            <span class="pub-hero-badge">${icon('card', 15)} بدون دفع إلكتروني</span>
            <span class="pub-hero-badge">${icon('phone', 15)} تأكيد هاتفي سريع</span>
          </div>
        </div>
        <div class="pub-hero-card">
          <div class="pub-hero-card-title"><b>${esc(i.center_name || 'ROYAL BEAUTY')}</b><span>Visit Us</span></div>
          <div class="pub-hero-row"><span class="pub-hero-row-ic">${icon('clock', 15)}</span><div><small>ساعات العمل</small><b class="num">${esc(to12h(i.open_time))} – ${esc(to12h(i.close_time))}</b></div></div>
          <div class="pub-hero-row"><span class="pub-hero-row-ic">${icon('calendar', 15)}</span><div><small>أيام العمل</small><b>${esc(workingDaysLabel(i.working_days))}</b></div></div>
          ${i.center_address ? `<div class="pub-hero-row"><span class="pub-hero-row-ic">${icon('map-pin', 15)}</span><div><small>العنوان</small><b>${esc(i.center_address)}</b></div></div>` : ''}
          <div class="pub-hero-row"><span class="pub-hero-row-ic">${icon('wallet', 15)}</span><div><small>العربون</small><b>${dep > 0 ? `${dep}% من قيمة الخدمات — يُسدد في المركز` : 'يُسدد بالكامل في المركز'}</b></div></div>
        </div>
      </div>
    </section>`;
}
function updateNav() {
  qsa('.pub-nav-link').forEach((b) => b.classList.toggle('active', b.dataset.nav === S.mode));
}

/* ----------------------------- Stepper ----------------------------- */
const STEP_LABELS = [['الخدمات', 'اختيار الخدمة'], ['الموعد', 'التاريخ والوقت'], ['بياناتك', 'معلومات التواصل'], ['التأكيد', 'تأكيد الطلب']];
function stepperHtml(active) {
  let html = '<div class="pub-stepper" aria-label="خطوات الحجز">';
  for (let i = 1; i <= 4; i++) {
    const [label, sub] = STEP_LABELS[i - 1];
    const done = i < active, cur = i === active;
    html += `<div class="pub-step-item ${cur ? 'active' : ''} ${done ? 'done' : ''}">
        <span class="pub-step-dot">${done ? icon('check', 14) : i}</span>
        <span class="pub-step-label"><b>${label}</b><small>${sub}</small></span>
      </div>`;
    if (i < 4) html += `<span class="pub-step-line ${i < active ? 'done' : ''}"></span>`;
  }
  return html + '</div>';
}

/* ----------------------------- Summary sidebar ----------------------------- */
function summaryHtml() {
  const svcs = selectedSvcs();
  const total = totalSelected();
  const depPct = Number(S.info.deposit_percent || 0);
  const depVal = total * depPct / 100;
  const slot = selectedSlotObj();
  const empName = slot ? (slot.items?.[0]?.employee_name || 'الأولى المتاحة') : (specNameById(S.preferredEmp) || 'الأولى المتاحة');
  const items = svcs.length
    ? svcs.map((s, idx) => `<div class="pub-sum-item"><span class="pub-sum-num">${idx + 1}</span>
        <div class="pub-sum-item-main"><b>${esc(s.name)}</b><small>${esc(s.category_name || '')} · ${s.duration_min} دقيقة</small></div>
        <span class="pub-sum-item-price">${money(s.price)}</span>
        ${S.step === 1 ? `<button type="button" class="pub-sum-remove" data-action="remove-svc" data-id="${s.id}" title="إزالة الخدمة" aria-label="إزالة ${esc(s.name)}">${icon('x', 12)}</button>` : ''}
      </div>`).join('')
    : '<div class="pub-sum-empty">لم تختاري خدمات بعد — اختاري خدمة أو أكثر من القائمة لبدء الحجز.</div>';
  return `<div class="pub-sum">
    <div class="pub-sum-head"><div><b>ملخص الحجز</b><small>Your Appointment</small></div>${svcs.length ? `<span class="chip num" style="background:rgba(198,161,91,.14);color:var(--gold-light);border-color:rgba(198,161,91,.25)">${svcs.length} ${svcs.length === 1 ? 'خدمة' : 'خدمات'}</span>` : ''}</div>
    <div class="pub-sum-body">
      <div class="pub-sum-list">${items}</div>
      <div class="pub-sum-facts">
        <div class="pub-sum-fact"><span>${icon('calendar', 13)} التاريخ</span><b>${S.date ? esc(dateLabel(S.date)) : '—'}</b></div>
        <div class="pub-sum-fact"><span>${icon('clock', 13)} الوقت</span><b class="num">${S.slot ? esc(timeOf(S.slot)) : '—'}</b></div>
        <div class="pub-sum-fact"><span>${icon('user', 13)} الأخصائية</span><b>${esc(empName)}</b></div>
        <div class="pub-sum-fact"><span>${icon('clock', 13)} المدة التقديرية</span><b>${svcs.length ? fmtDuration(durationSelected()) : '—'}</b></div>
      </div>
      <div class="pub-sum-total"><span>الإجمالي</span><b>${moneyNum(total)}<small>ج.م</small></b></div>
      <div class="pub-sum-deposit">${icon('info', 13)}<span>${depPct > 0 && total > 0 ? `العربون المتوقع ${depPct}% (${money(depVal)}) — يُسدد في المركز، لا يوجد دفع إلكتروني.` : 'الدفع في المركز — لا يوجد دفع إلكتروني الآن.'}</span></div>
    </div>
    <div class="pub-sum-foot">
      <span>${icon('check-circle', 12)} تأكيد هاتفي من فريق الاستقبال</span>
      <span>${icon('lock', 12)} بياناتك محفوظة وتُستخدم لإدارة الموعد فقط</span>
    </div>
  </div>`;
}

/* ----------------------------- Step 1 · Services ----------------------------- */
function step1Html() {
  const max = Number(S.info.max_services || 3);
  const cats = S.catalogue?.categories || [];
  const activeCat = S.cat === 'all' ? null : cats.find((c) => c.id === S.cat);
  const svcs = activeCat ? activeCat.services : cats.flatMap((c) => c.services);
  const full = S.selected.length >= max;
  const cards = svcs.map((s) => {
    const on = S.selected.includes(s.id);
    return `<button type="button" class="pub-svc ${on ? 'selected' : ''} ${full && !on ? 'full' : ''}" data-action="toggle-svc" data-id="${s.id}" aria-pressed="${on}">
      <span class="pub-svc-check">${icon('check', 13, 2.4)}</span>
      <span class="pub-svc-top"><span class="pub-svc-ic">${icon('sparkles', 17)}</span><span class="pub-svc-name">${esc(s.name)}</span></span>
      ${s.description ? `<span class="pub-svc-desc">${esc(s.description)}</span>` : '<span class="pub-svc-desc"></span>'}
      <span class="pub-svc-meta"><span>${icon('clock', 13)} ${s.duration_min} دقيقة</span><b class="num">${money(s.price)}</b></span>
    </button>`;
  }).join('');
  return `<section class="pub-panel">
    <div class="pub-panel-head">
      <div class="pub-panel-kicker">Step One · Royal Selection</div>
      <h2>اختاري الخدمات التي ترغبين بها</h2>
      <p>يمكنك اختيار أكثر من خدمة وسنجد لكِ موعدًا متتاليًا لها دون تعارض. الحد الأقصى ${max} خدمات في الطلب الواحد.</p>
    </div>
    <div class="pub-cats" role="tablist" aria-label="تصنيفات الخدمات">
      <button type="button" class="pub-cat ${S.cat === 'all' ? 'active' : ''}" data-action="pick-cat" data-cat="all">كل الخدمات</button>
      ${cats.map((c) => `<button type="button" class="pub-cat ${S.cat === c.id ? 'active' : ''}" data-action="pick-cat" data-cat="${c.id}">${esc(c.name)}</button>`).join('')}
    </div>
    <div class="pub-pick-hint"><span>اختاري حتى <b>${max}</b> خدمات · المختار الآن <b>${S.selected.length}</b></span><span>${full ? 'وصلتِ للحد الأقصى — أزيلي خدمة لاختيار أخرى' : 'اضغطي على الخدمة لإضافتها'}</span></div>
    <div class="pub-svc-grid">${cards || '<div class="pub-slot-state">لا توجد خدمات في هذا التصنيف حاليًا.</div>'}</div>
    <div class="pub-actions">
      <span class="pub-spacer"></span>
      <button type="button" class="pub-btn pub-btn-gold" data-action="step-next" data-to="2" ${S.selected.length ? '' : 'disabled'}>${icon('calendar', 16)} التالي: اختيار الموعد ${icon('chevron-left', 16)}</button>
    </div>
  </section>`;
}

/* ----------------------------- Dates & slots ----------------------------- */
function buildDates() {
  const info = S.info, n = Math.max(1, Math.min(Number(info.max_advance_days || 30), 90));
  const wd = info.working_days || [];
  return Array.from({ length: n }, (_, i) => {
    const date = addDaysStr(info.today, i);
    const d = parseYMD(date);
    return { date, wd: weekdayOf(date), day: d.getDate(), month: MONTHS_AR[d.getMonth()], closed: !wd.includes(weekdayOf(date)), isToday: date === info.today };
  });
}
function firstOpenDate(dates, minDate) { return dates.find((d) => !d.closed && d.date >= minDate)?.date || ''; }
function dateStripHtml(dates, selected, action) {
  return `<div class="pub-dates" role="group" aria-label="اختيار التاريخ">${dates.map((d) => `
    <button type="button" class="pub-date ${selected === d.date ? 'active' : ''}" data-action="${action}" data-date="${d.date}" ${d.closed ? 'disabled' : ''} aria-pressed="${selected === d.date}" title="${esc(d.closed ? 'المركز مغلق في هذا اليوم' : dateLabel(d.date))}">
      <span>${WEEKDAYS_SHORT[d.wd]}</span><b>${d.day}</b><small>${d.isToday ? 'اليوم' : esc(d.month)}</small>
    </button>`).join('')}</div>`;
}
function slotsGroupsHtml(slots, action, selected) {
  const groups = [{ label: 'صباحًا', from: 0, to: 11 }, { label: 'بعد الظهر', from: 12, to: 16 }, { label: 'مساءً', from: 17, to: 23 }];
  let out = '';
  for (const g of groups) {
    const arr = slots.filter((sl) => { const h = Number(String(sl.start_at).slice(11, 13)); return h >= g.from && h <= g.to; });
    if (!arr.length) continue;
    out += `<div class="pub-slot-group"><div class="pub-slot-group-title">${g.label}<span>${arr.length} موعد</span></div><div class="pub-slots-grid">${arr.map((sl) => {
      const hhmm = String(sl.start_at).slice(11, 16);
      const emp = sl.items?.[0]?.employee_name || '';
      const extra = (sl.items?.length || 0) > 1 ? ` +${sl.items.length - 1}` : '';
      const on = selected === sl.start_at;
      return `<button type="button" class="pub-slot ${on ? 'selected' : ''}" data-action="${action}" data-start="${esc(sl.start_at)}" aria-pressed="${on}"><b class="num">${esc(to12h(hhmm))}</b><small title="${esc(emp)}">${esc(emp)}${extra}</small></button>`;
    }).join('')}</div></div>`;
  }
  return out;
}
function slotsBoxMainHtml() {
  if (S.slotsLoading) return '<div class="pub-slot-state"><span class="spinner"></span><span>جارٍ عرض المواعيد المتاحة…</span></div>';
  if (S.slotsError) return `<div class="pub-slot-state error">${icon('alert', 18)}<span>${esc(S.slotsError)}</span><button type="button" class="pub-btn pub-btn-ghost pub-btn-sm" data-action="retry-slots">${icon('refresh', 14)} إعادة المحاولة</button></div>`;
  if (!S.date) return `<div class="pub-slot-state empty">${icon('calendar', 22)}<b>لا توجد أيام عمل متاحة للحجز خلال الفترة القادمة</b><span>يرجى التواصل مع المركز هاتفيًا.</span></div>`;
  if (S.slotsClosed) return `<div class="pub-slot-state empty">${icon('lock', 22)}<b>المركز مغلق في هذا اليوم</b><span>اختاري يومًا آخر من الشريط أعلاه.</span></div>`;
  const list = slotsList();
  if (!list.length) return `<div class="pub-slot-state empty">${icon('clock', 22)}<b>لا توجد مواعيد متاحة في هذا اليوم</b><span>قد تكون المواعيد ممتلئة أو مضى وقتها — جرّبي يومًا آخر.</span></div>`;
  return slotsGroupsHtml(list, 'pick-slot', S.slot);
}
function slotsCountText() {
  if (S.slotsLoading) return 'جارٍ التحميل…';
  if (S.slotsError) return '';
  if (S.slotsClosed) return 'مغلق';
  const n = slotsList().length;
  return n ? `${n} موعد متاح` : 'لا توجد مواعيد';
}
function step2Html() {
  const specs = firstSvc()?.specialists || [];
  const empOptions = specs.length
    ? `<option value="">بدون تفضيل — أول أخصائية متاحة</option>` + specs.map((e) => `<option value="${e.id}" ${String(S.preferredEmp) === String(e.id) ? 'selected' : ''}>${esc(e.full_name)}</option>`).join('')
    : `<option value="">لا توجد أخصائية مؤهلة لهذه الخدمة حاليًا</option>`;
  return `<section class="pub-panel">
    <div class="pub-panel-head">
      <div class="pub-panel-kicker">Step Two · Date &amp; Time</div>
      <h2>متى يناسبك الموعد؟</h2>
      <p>اختاري اليوم ثم الوقت المتاح فعليًا. المواعيد تتضمن مدة الخدمة والفاصل بين الجلسات لحجز مريح دون تداخل.</p>
    </div>
    <div class="pub-subhead"><h3>${icon('calendar', 15)} اختاري التاريخ</h3><span>الحجز متاح حتى ${Number(S.info.max_advance_days || 30)} يومًا مقدمًا</span></div>
    ${dateStripHtml(S.dates, S.date, 'pick-date')}
    <div class="pub-subhead"><h3>${icon('user', 15)} الأخصائية <span class="muted" style="font-weight:400">(اختياري)</span></h3><span>للخدمة الأولى في الطلب — والباقي ننسقه لكِ تلقائيًا</span></div>
    <div class="pub-field"><select id="pub-emp" class="pub-input pub-select" aria-label="اختيار الأخصائية المفضلة" ${specs.length ? '' : 'disabled'}>${empOptions}</select></div>
    <div class="pub-subhead"><h3>${icon('clock', 15)} المواعيد المتاحة ${S.date && !S.slotsClosed ? `<span class="muted" style="font-weight:400">· ${esc(dateLabel(S.date))}</span>` : ''}</h3><span id="pub-slots-count">${esc(slotsCountText())}</span></div>
    <div class="pub-slots" id="pub-slots" aria-live="polite">${slotsBoxMainHtml()}</div>
    <div class="pub-slot-hint">${icon('info', 14)}<span>المواعيد المعروضة تعتمد على التوفر الفعلي للغرف والأجهزة والأخصائيات. مدة الموعد التقديرية: ${fmtDuration(S.slots?.total_duration || durationSelected() || 0)}.</span></div>
    <div class="pub-actions">
      <button type="button" class="pub-btn pub-btn-ghost" data-action="step-back" data-to="1">${icon('chevron-right', 16)} السابق: الخدمات</button>
      <span class="pub-spacer"></span>
      <button type="button" class="pub-btn pub-btn-gold" id="pub-to-step3" data-action="step-next" data-to="3" ${S.slot ? '' : 'disabled'}>${icon('user', 16)} التالي: بياناتك ${icon('chevron-left', 16)}</button>
    </div>
  </section>`;
}
function fieldError(key) { return S.formErrors[key] ? `<div class="pub-field-err">${esc(S.formErrors[key])}</div>` : ''; }
function depositNoteHtml(total) {
  const pct = Number(S.info.deposit_percent || 0);
  return `<div class="pub-deposit-note">${icon('wallet', 16)}<div>${pct > 0
    ? `<b>العربون المتوقع: ${pct}% (${money(total * pct / 100)})</b> — يُسدد في المركز عند الحضور (نقدي أو بطاقة). لا يُطلب منك أي دفع إلكتروني الآن.`
    : `<b>الدفع بالكامل في المركز</b> — لا يُطلب منك أي دفع إلكتروني الآن.`}</div></div>`;
}
function policyHtml() {
  if (!S.info.policy) return '';
  return `<details class="pub-policy"><summary>سياسة الحجز والإلغاء</summary><div class="pub-policy-body">${esc(S.info.policy)}</div></details>`;
}
function step3Html() {
  const f = S.form, dis = S.submitting ? 'disabled' : '';
  const total = totalSelected();
  return `<section class="pub-panel">
    <div class="pub-panel-head">
      <div class="pub-panel-kicker">Step Three · Your Details</div>
      <h2>بياناتك لتأكيد الموعد</h2>
      <p>اتركي بياناتك وسيتواصل معك فريق الاستقبال هاتفيًا لتأكيد الموعد. لن نشارك بياناتك مع أي طرف آخر.</p>
    </div>
    <form id="pub-details-form" novalidate autocomplete="on">
      <div class="pub-form-grid">
        <div class="pub-field span-2"><label for="pub-fullname">الاسم بالكامل <span class="req">*</span></label>
          <input class="pub-input ${S.formErrors.full_name ? 'invalid' : ''}" id="pub-fullname" name="name" type="text" autocomplete="name" maxlength="100" placeholder="مثال: سارة أحمد محمد" value="${esc(f.full_name)}" ${dis}>
          ${fieldError('full_name')}
        </div>
        <div class="pub-field"><label for="pub-phone">رقم الهاتف <span class="req">*</span></label>
          <input class="pub-input ${S.formErrors.phone ? 'invalid' : ''}" id="pub-phone" name="tel" type="tel" inputmode="tel" dir="ltr" style="text-align:right" autocomplete="tel" maxlength="18" placeholder="01012345678" value="${esc(f.phone)}" ${dis}>
          ${fieldError('phone')}
        </div>
        <div class="pub-field"><label for="pub-email">البريد الإلكتروني <span class="muted" style="font-weight:400">(اختياري)</span></label>
          <input class="pub-input ${S.formErrors.email ? 'invalid' : ''}" id="pub-email" name="email" type="email" dir="ltr" style="text-align:right" autocomplete="email" maxlength="120" placeholder="name@example.com" value="${esc(f.email)}" ${dis}>
          ${fieldError('email')}
        </div>
        <div class="pub-field span-2"><label for="pub-notes">ملاحظات إضافية <span class="muted" style="font-weight:400">(اختياري)</span></label>
          <textarea class="pub-textarea" id="pub-notes" maxlength="500" placeholder="أي تفاصيل تساعدنا في تجهيز موعدك — مثل حساسية معينة أو طلب خاص…" ${dis}>${esc(f.notes)}</textarea>
        </div>
        <div class="pub-field span-2">
          <label class="pub-consent ${S.formErrors.consent ? 'invalid' : ''}"><input type="checkbox" id="pub-consent" ${S.consent ? 'checked' : ''} ${dis}><span>أوافق على تواصل فريق المركز معي هاتفيًا أو عبر الرسائل لتأكيد الموعد وترتيب تفاصيله. <span class="req">*</span></span></label>
          ${fieldError('consent')}
        </div>
        <div class="pub-hp" aria-hidden="true"><label for="pub-website">Website</label><input id="pub-website" name="website" type="text" tabindex="-1" autocomplete="off" value="${esc(f.website)}"></div>
      </div>
      ${depositNoteHtml(total)}
      ${policyHtml()}
      ${S.formError ? `<div class="pub-form-error" id="pub-form-error" role="alert">${icon('alert', 16)}<span>${esc(S.formError)}</span></div>` : ''}
      <div class="pub-actions">
        <button type="button" class="pub-btn pub-btn-ghost" data-action="step-back" data-to="2" ${dis}>${icon('chevron-right', 16)} السابق: الموعد</button>
        <span class="pub-spacer"></span>
        <button type="submit" class="pub-btn pub-btn-gold" ${S.submitting ? 'disabled' : ''}>${S.submitting ? '<span class="spinner dark"></span> جارٍ إرسال الطلب…' : `${icon('check-circle', 16)} تأكيد طلب الحجز`}</button>
      </div>
    </form>
  </section>`;
}

/* ----------------------------- Book view ----------------------------- */
function bookHtml() {
  if (!S.catalogue) {
    if (S.catalogueError) {
      return `<div class="pub-state"><div class="pub-state-ic red">${icon('alert', 28)}</div><h2>تعذّر تحميل الخدمات</h2><p>${esc(S.catalogueError)}</p><div class="pub-state-actions"><button type="button" class="pub-btn pub-btn-dark" data-action="retry-catalogue">${icon('refresh', 16)} إعادة المحاولة</button></div></div>`;
    }
    return `<section class="pub-panel" style="margin-top:0"><div class="loading-block" style="padding:34px 0"><span class="spinner"></span><span>جارٍ تحميل الخدمات والمواعيد…</span></div></section>`;
  }
  const active = S.booking ? 4 : Math.min(Math.max(S.step, 1), 3);
  return `<div class="pub-layout">
    <aside class="pub-summary" id="pub-summary">${summaryHtml()}</aside>
    <div class="pub-content">
      ${stepperHtml(active)}
      ${active === 1 ? step1Html() : active === 2 ? step2Html() : step3Html()}
    </div>
  </div>`;
}
function disabledHtml() {
  const i = S.info;
  return `<div class="pub-state">
    <div class="pub-state-ic">${icon('lock', 28)}</div>
    <h2>الحجز الإلكتروني متوقف حاليًا</h2>
    <p>نعتذر عن عدم إمكانية الحجز أونلاين في الوقت الحالي. يسعد فريق الاستقبال بحجز موعدك هاتفيًا خلال ساعات العمل.</p>
    <div class="pub-state-actions">
      ${i.center_phone ? `<a class="pub-btn pub-btn-gold" href="tel:${esc(i.center_phone)}">${icon('phone', 16)} اتصلي بنا: <span class="num">${esc(i.center_phone)}</span></a>` : ''}
      <button type="button" class="pub-btn pub-btn-ghost" data-action="goto-manage">${icon('search', 16)} إدارة حجز قائم</button>
    </div>
    <div class="pub-state-note">ساعات العمل: <span class="num">${esc(to12h(i.open_time))} – ${esc(to12h(i.close_time))}</span> · أيام العمل: ${esc(workingDaysLabel(i.working_days))}</div>
  </div>`;
}

/* ----------------------------- Confirmation ----------------------------- */
function confirmSummaryHtml() {
  const b = S.booking;
  if (!b) return '';
  const depPct = Number(S.info.deposit_percent || 0);
  const depVal = Number(b.total_price || 0) * depPct / 100;
  return `<div class="pub-sum">
    <div class="pub-sum-head"><div><b>تفاصيل الطلب</b><small>Your Booking</small></div>${statusPill(b.status, b.status_label)}</div>
    <div class="pub-sum-body">
      <div class="pub-sum-code"><div><small>كود الحجز</small><b>${esc(b.code)}</b></div><button type="button" class="pub-sum-remove" data-action="copy-code" data-code="${esc(b.code)}" title="نسخ الكود" aria-label="نسخ كود الحجز">${icon('copy', 13)}</button></div>
      <div class="pub-sum-list">${b.items.map((it, idx) => `<div class="pub-sum-item"><span class="pub-sum-num">${idx + 1}</span>
        <div class="pub-sum-item-main"><b>${esc(it.service_name)}</b><small>${esc(timeOf(it.start_at))} · ${esc(it.employee_name)}</small></div>
        <span class="pub-sum-item-price">${money(it.price)}</span></div>`).join('')}</div>
      <div class="pub-sum-facts">
        <div class="pub-sum-fact"><span>${icon('calendar', 13)} التاريخ</span><b>${esc(dateLabel(String(b.start_at).slice(0, 10)))}</b></div>
        <div class="pub-sum-fact"><span>${icon('clock', 13)} الوقت</span><b class="num">${esc(timeRangeAr(b.start_at, b.end_at))}</b></div>
      </div>
      <div class="pub-sum-total"><span>الإجمالي</span><b>${moneyNum(b.total_price)}<small>ج.م</small></b></div>
      <div class="pub-sum-deposit">${icon('info', 13)}<span>${depPct > 0 ? `العربون ${depPct}% (${money(depVal)}) يُسدد في المركز عند الحضور — لا يوجد دفع إلكتروني.` : 'الدفع بالكامل في المركز — لا يوجد دفع إلكتروني.'}</span></div>
    </div>
    <div class="pub-sum-foot"><span>${icon('check-circle', 12)} تأكيد هاتفي من فريق الاستقبال</span><span>${icon('lock', 12)} بياناتك محفوظة وتُستخدم لإدارة الموعد فقط</span></div>
  </div>`;
}
function confirmHtml() {
  const b = S.booking, i = S.info;
  const first = String(b.customer_name || '').trim().split(/\s+/)[0] || '';
  const depPct = Number(i.deposit_percent || 0), depVal = Number(b.total_price || 0) * depPct / 100;
  const left = S.holdDeadline ? S.holdDeadline - Date.now() : 0;
  const specs = [...new Set((b.items || []).map((it) => it.employee_name).filter(Boolean))].join('، ');
  const pending = b.status === 'pending';
  const holdLine = pending
    ? `<div class="pub-hold ${left <= 5 * 60000 ? 'is-urgent' : ''}" style="margin-top:12px">${icon('clock', 15)}<span data-hold-text="confirm">${esc(holdPhrase('confirm', left))}</span></div>`
    : '';
  const noteText = pending
    ? 'طلبك الآن بانتظار تأكيد فريق الاستقبال — لن يُعتبر الموعد مؤكدًا إلا بعد تواصلنا معك.'
    : b.status_note || '';
  return `<div class="pub-layout">
    <aside class="pub-summary" id="pub-summary">${confirmSummaryHtml()}</aside>
    <div class="pub-content">
      ${stepperHtml(4)}
      <section class="pub-panel">
        <div class="pub-confirm-hero">
          <div class="pub-confirm-mark">${icon('check', 34, 2.2)}</div>
          <div class="pub-panel-kicker">Request Received · Thank You</div>
          <h2>شكرًا لكِ${first ? ` يا ${esc(first)}` : ''} — تم استلام طلب حجزك</h2>
          <p>${esc(noteText)}</p>
        </div>
        <div class="pub-code-box">
          <div class="pub-code-box-l"><small>كود الحجز الخاص بك</small><b>${esc(b.code)}</b><span>احتفظي بالكود ورقم الهاتف لإدارة الحجز أو تعديله</span></div>
          <div class="pub-mb-status">${statusPill(b.status, b.status_label)}<button type="button" class="pub-btn pub-btn-dark pub-btn-sm" data-action="copy-code" data-code="${esc(b.code)}">${icon('copy', 14)} نسخ الكود</button></div>
        </div>
        ${holdLine}
        <div class="pub-confirm-next">
          <div class="pub-confirm-next-item"><b>${icon('phone', 14)} انتظري اتصالنا</b><span>سيراجع فريق الاستقبال طلبك ويتواصل معك على رقمك لتأكيد الموعد.</span></div>
          <div class="pub-confirm-next-item"><b>${icon('calendar', 14)} احتفظي بالكود</b><span>يمكنك عرض حالة الطلب أو إعادة الجدولة أو الإلغاء من «إدارة حجري».</span></div>
          <div class="pub-confirm-next-item"><b>${icon('wallet', 14)} عند الحضور</b><span>${depPct > 0 ? `العربون المتوقع ${money(depVal)} (${depPct}%) يُسدد في المركز، والباقي بعد الخدمة.` : 'يُسدد إجمالي الخدمات في المركز — لا يوجد دفع إلكتروني.'}</span></div>
        </div>
        <div class="pub-confirm-details">
          <div class="pub-cd-head"><b>${icon('receipt', 16)} تفاصيل الموعد</b>${statusPill(b.status, b.status_label)}</div>
          <div class="pub-cd-body">
            <div class="pub-cd-row"><span>التاريخ</span><b>${esc(dateLabelYear(String(b.start_at).slice(0, 10)))}</b></div>
            <div class="pub-cd-row"><span>الوقت</span><b class="num">${esc(timeRangeAr(b.start_at, b.end_at))}</b></div>
            ${specs ? `<div class="pub-cd-row"><span>الأخصائية</span><b>${esc(specs)}</b></div>` : ''}
            <div class="pub-cd-row"><span>الخدمات</span><b>${(b.items || []).length} ${(b.items || []).length === 1 ? 'خدمة' : 'خدمات'}</b></div>
            <div class="pub-cd-items" style="margin-top:8px">${(b.items || []).map((it) => `<div class="pub-cd-item"><span class="pub-cd-item-ic">${icon('sparkles', 15)}</span>
              <div class="pub-cd-item-main"><b>${esc(it.service_name)}</b><small>${esc(timeRangeAr(it.start_at, it.end_at))} · ${esc(it.employee_name)}</small></div>
              <span class="pub-cd-item-price num">${money(it.price)}</span></div>`).join('')}</div>
            <div class="pub-cd-row" style="margin-top:9px"><span>الإجمالي</span><b class="num">${money(b.total_price)}</b></div>
          </div>
        </div>
        ${(b.has_deposit || depPct > 0) ? depositNoteHtml(Number(b.total_price || 0)) : ''}
        ${policyHtml()}
        <div class="pub-actions">
          ${i.center_phone ? `<a class="pub-btn pub-btn-ghost" href="tel:${esc(i.center_phone)}">${icon('phone', 16)} اتصلي بالمركز</a>` : ''}
          <span class="pub-spacer"></span>
          <button type="button" class="pub-btn pub-btn-ghost" data-action="new-booking">${icon('plus', 16)} حجز موعد آخر</button>
          <button type="button" class="pub-btn pub-btn-dark" data-action="manage-from-confirm">${icon('search', 16)} إدارة الحجز</button>
        </div>
      </section>
    </div>
  </div>`;
}

/* ----------------------------- Manage booking view ----------------------------- */
function manageLookupHtml() {
  const M = S.manage;
  return `<section class="pub-panel" style="margin-top:0">
    <div class="pub-panel-head">
      <div class="pub-panel-kicker">Find Your Booking</div>
      <h2>ابحثي عن حجزك</h2>
      <p>أدخلي كود الحجز ورقم الهاتف الذي استخدمته عند الحجز لعرض التفاصيل وإعادة الجدولة أو الإلغاء.</p>
    </div>
    <form id="pub-lookup-form" novalidate>
      <div class="pub-lookup-grid">
        <div class="pub-field"><label for="pub-lk-code">كود الحجز <span class="req">*</span></label>
          <input class="pub-input ltr" id="pub-lk-code" dir="ltr" style="text-align:left;text-transform:uppercase" placeholder="BK-261231-A1B2" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false" value="${esc(M.lookupCode)}">
        </div>
        <div class="pub-field"><label for="pub-lk-phone">رقم الهاتف <span class="req">*</span></label>
          <input class="pub-input" id="pub-lk-phone" type="tel" inputmode="tel" dir="ltr" style="text-align:right" placeholder="01012345678" maxlength="18" autocomplete="tel" value="${esc(M.lookupPhone)}">
        </div>
        <button type="submit" class="pub-btn pub-btn-gold" ${M.lookupBusy ? 'disabled' : ''}>${M.lookupBusy ? '<span class="spinner dark"></span> جارٍ البحث…' : `${icon('search', 16)} عرض الحجز`}</button>
      </div>
      ${M.error ? `<div class="pub-form-error" role="alert">${icon('alert', 16)}<span>${esc(M.error)}</span></div>` : ''}
    </form>
    <div class="pub-lookup-note">${icon('info', 15)}<span>كود الحجز يظهر بعد إتمام الطلب ويبدأ بـ <b class="ltr">BK-</b>. إذا لم تكوني تعرفين الكود، تواصلي مع المركز${S.info.center_phone ? ` على <a href="tel:${esc(S.info.center_phone)}" class="gold bold">${esc(S.info.center_phone)}</a>` : ''}.</span></div>
  </section>`;
}
function manageSlotsBoxHtml() {
  const M = S.manage;
  if (M.slotsLoading) return '<div class="pub-slot-state"><span class="spinner"></span><span>جارٍ عرض المواعيد المتاحة…</span></div>';
  if (M.slotsError) return `<div class="pub-slot-state error">${icon('alert', 18)}<span>${esc(M.slotsError)}</span><button type="button" class="pub-btn pub-btn-ghost pub-btn-sm" data-action="m-retry-slots">${icon('refresh', 14)} إعادة المحاولة</button></div>`;
  if (!M.date) return `<div class="pub-slot-state empty">${icon('calendar', 22)}<b>لا توجد أيام عمل متاحة</b><span>يرجى التواصل مع المركز.</span></div>`;
  if (M.slotsClosed) return `<div class="pub-slot-state empty">${icon('lock', 22)}<b>المركز مغلق في هذا اليوم</b><span>اختاري يومًا آخر من الشريط أعلاه.</span></div>`;
  const list = Array.isArray(M.slots) ? M.slots : [];
  if (!list.length) return `<div class="pub-slot-state empty">${icon('clock', 22)}<b>لا توجد مواعيد متاحة في هذا اليوم</b><span>جرّبي يومًا آخر — قد تكون المواعيد ممتلئة.</span></div>`;
  return slotsGroupsHtml(list, 'm-pick-slot', M.slot);
}
function cancelPanelHtml() {
  const M = S.manage;
  return `<div class="pub-subpanel">
    <div class="pub-subpanel-head"><span class="pub-subpanel-ic red">${icon('x', 16)}</span><div><h3>إلغاء الحجز</h3><p>سيتم إلغاء الموعد وتحريره فورًا. يمكنك ذكر سبب الإلغاء (اختياري) لمساعدة فريق الاستقبال.</p></div></div>
    <div class="pub-field"><label for="pub-cancel-reason">سبب الإلغاء <span class="muted" style="font-weight:400">(اختياري)</span></label>
      <textarea class="pub-textarea" id="pub-cancel-reason" maxlength="200" placeholder="مثال: ظرف طارئ — سأحجز في موعد آخر…" ${M.busy ? 'disabled' : ''}>${esc(M.cancelReason)}</textarea></div>
    ${M.actionError ? `<div class="pub-form-error" role="alert">${icon('alert', 16)}<span>${esc(M.actionError)}</span></div>` : ''}
    <div class="pub-subpanel-actions">
      <button type="button" class="pub-btn pub-btn-ghost pub-btn-sm" data-action="m-panel-close" ${M.busy ? 'disabled' : ''}>تراجع</button>
      <button type="button" class="pub-btn pub-btn-danger pub-btn-sm" data-action="m-cancel-confirm" ${M.busy ? 'disabled' : ''}>${M.busy ? '<span class="spinner"></span> جارٍ الإلغاء…' : `${icon('x', 15)} تأكيد إلغاء الحجز`}</button>
    </div>
  </div>`;
}
function reschedulePanelHtml() {
  const M = S.manage;
  const names = [...new Set((M.booking?.items || []).map((it) => it.service_name))].join('، ');
  return `<div class="pub-subpanel">
    <div class="pub-subpanel-head"><span class="pub-subpanel-ic">${icon('calendar', 16)}</span><div><h3>إعادة جدولة الموعد</h3><p>اختاري موعدًا جديدًا متاحًا لنفس الخدمات: ${esc(names)}. بعد التأكيد سيُحرَّر موعدك القديم تلقائيًا.</p></div></div>
    ${dateStripHtml(M.dates, M.date, 'm-pick-date')}
    <div class="pub-subhead" style="margin:8px 0 7px"><h3>${icon('clock', 15)} المواعيد المتاحة ${M.date ? `<span class="muted" style="font-weight:400">· ${esc(dateLabel(M.date))}</span>` : ''}</h3></div>
    <div id="pub-m-slots" aria-live="polite">${manageSlotsBoxHtml()}</div>
    ${M.rescheduleError ? `<div class="pub-form-error" role="alert">${icon('alert', 16)}<span>${esc(M.rescheduleError)}</span></div>` : ''}
    <div class="pub-subpanel-actions">
      <button type="button" class="pub-btn pub-btn-ghost pub-btn-sm" data-action="m-panel-close" ${M.busy ? 'disabled' : ''}>تراجع</button>
      <button type="button" class="pub-btn pub-btn-dark pub-btn-sm" id="pub-m-resched-go" data-action="m-reschedule-confirm" ${M.busy || !M.slot ? 'disabled' : ''}>${M.busy ? '<span class="spinner"></span> جارٍ التعديل…' : `${icon('check', 15)} <span id="pub-m-resched-label">${M.slot ? `تأكيد الموعد الجديد · ${esc(timeOf(M.slot))}` : 'اختاري موعدًا جديدًا'}</span>`}</button>
    </div>
  </div>`;
}
function manageBookingHtml() {
  const M = S.manage, b = M.booking, i = S.info;
  const active = b.status === 'pending' || b.status === 'confirmed';
  const depPct = Number(b.deposit_percent ?? i.deposit_percent ?? 0);
  const depPctCur = Number(depPct || 0), depVal = Number(b.total_price || 0) * depPctCur / 100;
  const holdLeft = M.holdDeadline ? M.holdDeadline - Date.now() : 0;
  const specs = [...new Set((b.items || []).map((it) => it.employee_name).filter(Boolean))].join('، ');
  const noteIcon = b.status === 'pending' ? 'clock' : b.status === 'confirmed' ? 'check-circle' : b.status === 'completed' ? 'check-circle' : 'info';
  const errText = M.panel ? '' : (M.actionError || M.rescheduleError || '');
  let windowNote = '';
  if (active) {
    if (!b.window_open) {
      windowNote = `<div class="pub-mb-window">${icon('info', 15)}<span>لا يمكن الإلغاء أو إعادة الجدولة قبل أقل من ${b.cancel_cutoff_hours} ساعة من الموعد — يرجى التواصل مع المركز${i.center_phone ? ` على <b class="num">${esc(i.center_phone)}</b>` : ''}.</span></div>`;
    } else if (b.has_deposit && !b.can_cancel) {
      windowNote = `<div class="pub-mb-window">${icon('info', 15)}<span>لهذا الحجز عربون مسدد${b.deposit_total > 0 ? ` (${money(b.deposit_total)})` : ''} — يمكنك إعادة الجدولة، أما الإلغاء فيتم بالتواصل مع المركز${i.center_phone ? ` على <b class="num">${esc(i.center_phone)}</b>` : ''}.</span></div>`;
    }
  }
  return `<div class="pub-mbooking">
    <div class="pub-mb-head">
      <div><small>كود الحجز</small><div class="pub-mb-code"><b>${esc(b.code)}</b><button type="button" class="pub-sum-remove" style="border-color:var(--line-2);background:#fff;color:var(--muted)" data-action="copy-code" data-code="${esc(b.code)}" title="نسخ الكود" aria-label="نسخ كود الحجز">${icon('copy', 13)}</button></div><h2>${esc(b.customer_name || '')}</h2></div>
      <div class="pub-mb-status">${statusPill(b.status, b.status_label)}</div>
    </div>
    <div class="pub-mb-body">
      ${b.status_note ? `<div class="pub-mb-note ${esc(b.status)}">${icon(noteIcon, 16)}<div>${esc(b.status_note)}${b.status === 'pending' && M.holdDeadline ? `<div class="pub-hold ${holdLeft <= 5 * 60000 ? 'is-urgent' : ''}" style="margin-top:7px"><span data-hold-text="manage">${esc(holdPhrase('manage', holdLeft))}</span></div>` : ''}</div></div>` : ''}
      <div class="pub-mb-rows">
        <div class="pub-mb-cell"><small>${icon('calendar', 13)} التاريخ</small><b>${esc(dateLabelYear(String(b.start_at).slice(0, 10)))}</b></div>
        <div class="pub-mb-cell"><small>${icon('clock', 13)} الوقت</small><b class="num">${esc(timeRangeAr(b.start_at, b.end_at))}</b></div>
        <div class="pub-mb-cell"><small>${icon('user', 13)} الأخصائية</small><b>${esc(specs || '—')}</b></div>
        <div class="pub-mb-cell"><small>${icon('receipt', 13)} الإجمالي</small><b class="num">${money(b.total_price)}</b>${depPctCur > 0 ? `<span class="pub-mb-sub">العربون المتوقع ${depPctCur}% = ${money(depVal)} (يُسدد في المركز)</span>` : ''}</div>
      </div>
      <div class="pub-cd-items">${(b.items || []).map((it) => `<div class="pub-cd-item"><span class="pub-cd-item-ic">${icon('sparkles', 15)}</span>
        <div class="pub-cd-item-main"><b>${esc(it.service_name)}</b><small>${esc(timeRangeAr(it.start_at, it.end_at))} · ${esc(it.employee_name)}</small></div>
        <span class="pub-cd-item-price num">${money(it.price)}</span></div>`).join('')}</div>
      ${b.has_deposit ? `<div class="pub-mb-window" style="background:var(--green-soft);border-color:#C4E1D2;color:#1F5C42">${icon('check-circle', 15)}<span>عربون مسدد على هذا الحجز بمبلغ <b class="num">${money(b.deposit_total)}</b>.</span></div>` : ''}
      ${windowNote}
      ${errText ? `<div class="pub-form-error" role="alert">${icon('alert', 16)}<span>${esc(errText)}</span></div>` : ''}
      ${(active && (b.can_reschedule || b.can_cancel)) ? `<div class="pub-mb-actions">
        ${b.can_reschedule ? `<button type="button" class="pub-btn pub-btn-dark pub-btn-sm" data-action="m-reschedule">${icon('calendar', 15)} إعادة جدولة الموعد</button>` : ''}
        ${b.can_cancel ? `<button type="button" class="pub-btn pub-btn-danger pub-btn-sm" data-action="m-cancel">${icon('x', 15)} إلغاء الحجز</button>` : ''}
        <span class="grow"></span>
        <button type="button" class="pub-btn pub-btn-ghost pub-btn-sm" data-action="m-new-booking">${icon('plus', 15)} حجز موعد جديد</button>
      </div>` : ''}
      ${M.panel === 'reschedule' ? reschedulePanelHtml() : M.panel === 'cancel' ? cancelPanelHtml() : ''}
    </div>
  </div>
  <div class="pub-mb-under">
    <button type="button" class="pub-mb-back" data-action="m-back-to-lookup">${icon('search', 14)} البحث بحجز آخر</button>
    <button type="button" class="pub-mb-back" data-action="m-new-booking" style="color:var(--gold-deep)">${icon('calendar-plus', 14)} حجز موعد جديد</button>
  </div>`;
}
function manageHtml() {
  const M = S.manage;
  const heroOnManage = S.mode === 'manage';
  return `<div class="pub-manage-wrap">
    <div class="pub-manage-head">
      <div class="pub-eyebrow">${icon('search', 14)} إدارة الحجوزات الإلكترونية</div>
      <h1>إدارة حجزك</h1>
      <p>${M.booking ? 'استعرضي تفاصيل موعدك، وأعيدي جدولته أو ألغيه ضمن المهلة المسموحة.' : 'أدخلي كود الحجز ورقم الهاتف لعرض موعدك وإدارته بسهولة.'}</p>
    </div>
    ${M.booking ? manageBookingHtml() : manageLookupHtml()}
  </div>`;
}

/* ----------------------------- Core rendering ----------------------------- */
function renderMain() {
  if (!S.info) return;
  updateNav();
  const heroEl = qs('#pub-hero'), mainEl = qs('#pub-main');
  if (!heroEl || !mainEl) return;
  if (S.mode === 'manage') {
    heroEl.innerHTML = '';
    mainEl.className = 'pub-wrap pub-main no-hero';
    mainEl.innerHTML = manageHtml();
  } else {
    heroEl.innerHTML = heroHtml();
    mainEl.className = 'pub-wrap pub-main';
    if (S.booking) mainEl.innerHTML = confirmHtml();
    else if (!S.info.enabled) mainEl.innerHTML = disabledHtml();
    else mainEl.innerHTML = bookHtml();
  }
  if (S.mode === 'book' && S.step === 2 && !S.booking) {
    const act = qs('.pub-date.active', mainEl);
    if (act) { try { act.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch { /* ignore */ } }
  }
}
function renderFatal(message) {
  root.innerHTML = `<main class="pub-wrap" style="padding:48px 0"><div class="pub-state">
    <div class="pub-state-ic red">${icon('alert', 28)}</div>
    <h2>تعذّر تحميل صفحة الحجز</h2>
    <p>${esc(message || 'حدث خطأ غير متوقع — تحققي من اتصالك بالإنترنت ثم حاولي مرة أخرى.')}</p>
    <div class="pub-state-actions"><button type="button" class="pub-btn pub-btn-dark" id="pub-retry-init">${icon('refresh', 16)} إعادة المحاولة</button></div>
  </div></main>`;
}
function refreshSummary() { const el = qs('#pub-summary'); if (el) el.innerHTML = summaryHtml(); }
function updateSlotsUI() {
  const box = qs('#pub-slots'); if (box) box.innerHTML = slotsBoxMainHtml();
  const cnt = qs('#pub-slots-count'); if (cnt) cnt.textContent = slotsCountText();
}
function updateManageSlotsUI() {
  const box = qs('#pub-m-slots'); if (box) box.innerHTML = manageSlotsBoxHtml();
  syncManageRescheduleBtn();
}
function syncSlotSelection() {
  qsa('.pub-slot[data-action="pick-slot"]').forEach((b) => {
    const on = b.dataset.start === S.slot;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', String(on));
  });
  const btn = qs('#pub-to-step3'); if (btn) btn.disabled = !S.slot;
  refreshSummary();
}
function syncManageRescheduleBtn() {
  const btn = qs('#pub-m-resched-go'); if (!btn) return;
  const M = S.manage;
  btn.disabled = M.busy || !M.slot;
  const lbl = qs('#pub-m-resched-label');
  if (lbl) lbl.textContent = M.slot ? `تأكيد الموعد الجديد · ${timeOf(M.slot)}` : 'اختاري موعدًا جديدًا';
}
function syncManageSlotSelection() {
  const M = S.manage;
  qsa('.pub-slot[data-action="m-pick-slot"]').forEach((b) => {
    const on = b.dataset.start === M.slot;
    b.classList.toggle('selected', on);
    b.setAttribute('aria-pressed', String(on));
  });
  syncManageRescheduleBtn();
}

/* ----------------------------- Data loading ----------------------------- */
async function refreshToken() {
  try { const r = await pubRequest('GET', '/api/public/booking/token'); S.token = r.token || ''; } catch { /* retried on submit */ }
  return S.token;
}
async function enterBook() {
  if (!S.info) return;
  if (S.booking || !S.info.enabled) { renderMain(); return; }
  if (S.catalogue) { renderMain(); return; }
  S.catalogueError = ''; renderMain();
  try {
    const [cat, tok] = await Promise.all([
      pubRequest('GET', '/api/public/booking/services'),
      pubRequest('GET', '/api/public/booking/token')
    ]);
    S.catalogue = cat; S.token = tok?.token || '';
    S.svcMap = {}; S.svcList = [];
    for (const c of cat.categories || []) for (const s of c.services || []) {
      S.svcMap[s.id] = { ...s, category_name: c.name }; S.svcList.push(S.svcMap[s.id]);
    }
  } catch (e) {
    S.catalogueError = e.message || 'تعذّر تحميل الخدمات';
  }
  renderMain();
}
function initDates() {
  if (!S.dates.length) S.dates = buildDates();
  if (!S.date || !S.dates.some((d) => d.date === S.date && !d.closed)) S.date = firstOpenDate(S.dates, S.info.today);
}
async function loadSlots() {
  const seq = ++S.slotsSeq;
  S.slotsLoading = true; S.slotsError = ''; S.slotsClosed = false; S.slots = null;
  if (!S.date || !S.selected.length) { S.slotsLoading = false; S.slots = []; updateSlotsUI(); return; }
  updateSlotsUI();
  try {
    const q = `items=${S.selected.join(',')}&date=${encodeURIComponent(S.date)}${S.preferredEmp ? `&employee_id=${encodeURIComponent(S.preferredEmp)}` : ''}`;
    const res = await pubRequest('GET', `/api/public/booking/slots?${q}`);
    if (seq !== S.slotsSeq) return;
    S.slotsLoading = false; S.slots = res.slots || []; S.slotsClosed = !!res.closed;
    if (S.date === S.info.today && !S.slotsClosed && !S.slots.length && !S.autoNextDone) {
      const next = firstOpenDate(S.dates, addDaysStr(S.date, 1));
      if (next) {
        S.autoNextDone = true; S.date = next; S.slot = null; S.slots = null; S.slotsLoading = true;
        renderMain(); return loadSlots();
      }
    }
    updateSlotsUI();
  } catch (e) {
    if (seq !== S.slotsSeq) return;
    S.slotsLoading = false; S.slotsError = e.message || 'تعذّر تحميل المواعيد المتاحة'; S.slots = null;
    updateSlotsUI();
  }
}
function initManageDates() {
  const M = S.manage;
  M.dates = buildDates();
  const b = M.booking;
  let pref = '';
  if (b) {
    const orig = String(b.start_at).slice(0, 10);
    if (M.dates.some((d) => d.date === orig && !d.closed)) pref = orig;
  }
  M.date = pref || firstOpenDate(M.dates, S.info.today);
  M.slot = null; M.slots = null; M.slotsError = '';
}
async function loadManageSlots() {
  const M = S.manage, seq = ++M.slotsSeq;
  M.slotsLoading = true; M.slotsError = ''; M.slotsClosed = false; M.slots = null; M.slot = null;
  if (!M.date || !M.booking) { M.slotsLoading = false; M.slotsError = 'لا توجد أيام عمل متاحة حاليًا'; updateManageSlotsUI(); return; }
  updateManageSlotsUI();
  try {
    const ids = (M.booking.items || []).map((it) => it.service_id).filter(Boolean).join(',');
    const res = await pubRequest('GET', `/api/public/booking/slots?items=${ids}&date=${encodeURIComponent(M.date)}`);
    if (seq !== M.slotsSeq) return;
    M.slotsLoading = false; M.slots = res.slots || []; M.slotsClosed = !!res.closed;
    updateManageSlotsUI();
  } catch (e) {
    if (seq !== M.slotsSeq) return;
    M.slotsLoading = false; M.slotsError = e.message || 'تعذّر تحميل المواعيد المتاحة'; M.slots = null;
    updateManageSlotsUI();
  }
}

/* ----------------------------- Booking actions ----------------------------- */
function resetSlotState() {
  S.slot = null; S.slots = null; S.slotsError = ''; S.slotsLoading = false; S.slotSeq++; S.autoNextDone = false;
  const first = firstSvc(); const specs = first?.specialists || [];
  if (!first || !specs.some((e) => String(e.id) === String(S.preferredEmp))) S.preferredEmp = '';
}
async function submitBooking() {
  if (S.submitting) return;
  const f = S.form, errs = {};
  const fullName = String(f.full_name || '').trim().replace(/\s+/g, ' ');
  if (fullName.length < 2) errs.full_name = 'اكتبي الاسم بالكامل (حرفان على الأقل)';
  if (fullName.length > 100) errs.full_name = 'الاسم طويل جدًا (100 حرف كحد أقصى)';
  const phoneN = normPhone(f.phone);
  if (!/^01[0125][0-9]{8}$/.test(phoneN)) errs.phone = 'اكتبي رقم مصري صحيح مكوّنًا من 11 رقمًا (مثال: 01012345678)';
  const email = String(f.email || '').trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errs.email = 'البريد الإلكتروني غير صحيح';
  const notes = String(f.notes || '').trim();
  if (notes.length > 500) errs.notes = 'الملاحظات طويلة جدًا (500 حرف كحد أقصى)';
  if (!S.consent) errs.consent = 'يرجى الموافقة على التواصل معك لتأكيد الموعد';
  S.formErrors = errs;
  if (Object.keys(errs).length) {
    S.formError = ''; renderMain();
    const firstBad = qs('.pub-input.invalid, .pub-textarea.invalid, .pub-consent.invalid input');
    if (firstBad) { try { firstBad.focus({ preventScroll: false }); } catch { /* ignore */ } }
    return;
  }
  if (!S.selected.length) { S.step = 1; renderMain(); return; }
  if (!S.slot) { S.step = 2; renderMain(); loadSlots(); return; }
  if (!S.token) await refreshToken();
  S.submitting = true; S.formError = ''; renderMain();
  try {
    const res = await pubRequest('POST', '/api/public/booking', {
      items: S.selected, start_at: S.slot, full_name: fullName, phone: String(f.phone || '').trim(), email, notes,
      consent: true, website: f.website || '', form_token: S.token,
      preferred_employee_id: S.preferredEmp ? Number(S.preferredEmp) : null
    });
    S.submitting = false; S.formError = ''; S.formErrors = {};
    S.booking = res.booking; S.lastPhone = phoneN; S.holdDeadline = computeHoldDeadline(res.booking);
    S.lastExpiredTry = ''; S.holdRefreshBusy = false; S.step = 4;
    renderMain();
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
    refreshToken();
    toast('تم استلام طلب حجزك بنجاح', 'success', 4200);
  } catch (e) {
    S.submitting = false;
    const code = e.code || '';
    if (code === 'booking_disabled') {
      S.info.enabled = false; S.booking = null; renderMain(); toast(e.message || 'الحجز الإلكتروني متوقف حاليًا', 'error', 5000); return;
    }
    if (['slot_conflict', 'outside_hours', 'too_soon', 'closed_day'].includes(code)) {
      S.formError = ''; toast(e.message || 'الموعد المختار لم يعد متاحًا — يرجى اختيار موعد آخر', 'error', 5000);
      S.step = 2; S.slot = null; S.slots = null; S.slotsError = ''; S.autoNextDone = true; S.slotsLoading = true;
      renderMain(); loadSlots(); return;
    }
    S.formError = e.message || 'تعذّر إرسال الطلب — حاولي مرة أخرى';
    if (code === 'form_invalid' || code === 'form_too_fast') refreshToken();
    renderMain();
  }
}
function resetBookingFlow(fetchNew = true) {
  S.booking = null; S.step = 1; S.selected = []; S.cat = 'all'; S.slot = null; S.slots = null; S.slotsError = '';
  S.slotsClosed = false; S.slotsLoading = false; S.slotSeq++; S.autoNextDone = false; S.preferredEmp = '';
  S.date = ''; S.dates = []; S.holdDeadline = null; S.lastExpiredTry = ''; S.holdRefreshBusy = false;
  S.form = { full_name: S.form.full_name || '', phone: S.form.phone || '', email: S.form.email || '', notes: '', website: '' };
  S.consent = false; S.submitting = false; S.formError = ''; S.formErrors = {};
  S.mode = 'book';
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
  if (fetchNew) refreshToken();
  renderMain();
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
  if (!S.catalogue) enterBook();
}
function switchMode(mode, opts = {}) {
  if (mode !== 'book' && mode !== 'manage') return;
  if (S.mode === mode) {
    if (mode === 'book' && !S.catalogue) enterBook();
    return;
  }
  S.mode = mode;
  try { history.replaceState(null, '', mode === 'manage' ? '#manage' : location.pathname + location.search); } catch { /* ignore */ }
  renderMain();
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
  if (mode === 'book' && !S.catalogue) enterBook();
}
async function manageFromConfirm() {
  const b = S.booking; if (!b) return;
  S.manage.lookupCode = b.code; S.manage.lookupPhone = S.lastPhone || S.form.phone || '';
  S.mode = 'manage';
  try { history.replaceState(null, '', '#manage'); } catch { /* ignore */ }
  renderMain();
  try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); }
  await doLookup();
}

/* ----------------------------- Manage actions ----------------------------- */
async function doLookup() {
  const M = S.manage;
  if (M.lookupBusy) return;
  const code = String(M.lookupCode || '').trim().toUpperCase();
  const phoneRaw = String(M.lookupPhone || '').trim();
  if (!code || !phoneRaw) {
    M.error = 'أدخلي كود الحجز ورقم الهاتف ثم اضغطي «عرض الحجز»'; renderMain(); return;
  }
  M.lookupBusy = true; M.error = ''; renderMain();
  try {
    const res = await pubRequest('POST', '/api/public/booking/lookup', { code, phone: phoneRaw });
    M.lookupBusy = false; M.error = '';
    M.booking = res.booking; M.code = res.booking.code; M.phone = phoneRaw;
    M.lookupCode = res.booking.code; M.panel = null; M.slot = null; M.actionError = ''; M.rescheduleError = '';
    M.holdDeadline = computeHoldDeadline(res.booking); M.holdRefreshBusy = false; S.lastExpiredTry = '';
    renderMain();
  } catch (e) {
    M.lookupBusy = false; M.error = e.message || 'تعذّر العثور على الحجز'; renderMain();
  }
}
async function refreshManageBooking(keepError = false) {
  const M = S.manage;
  try {
    const res = await pubRequest('POST', '/api/public/booking/lookup', { code: M.code, phone: M.phone });
    M.booking = res.booking; M.holdDeadline = computeHoldDeadline(res.booking);
    if (!keepError) { M.actionError = ''; M.rescheduleError = ''; }
  } catch { /* keep previous state */ }
  M.panel = null; M.slot = null; M.slots = null; M.busy = false;
  renderMain();
}
async function cancelManage() {
  const M = S.manage; if (M.busy || !M.booking) return;
  M.busy = true; M.actionError = ''; renderMain();
  try {
    const res = await pubRequest('POST', '/api/public/booking/cancel', { code: M.code, phone: M.phone, reason: String(M.cancelReason || '').trim() });
    M.busy = false; M.booking = res.booking; M.panel = null; M.cancelReason = ''; M.holdDeadline = null; M.actionError = ''; M.rescheduleError = '';
    renderMain(); toast('تم إلغاء حجزك بنجاح — نتمنى رؤيتك قريبًا', 'success', 4500);
  } catch (e) {
    M.busy = false; M.actionError = e.message || 'تعذّر إلغاء الحجز';
    if (['hold_expired', 'invalid_status', 'cancel_window_closed', 'contact_center'].includes(e.code)) { await refreshManageBooking(true); return; }
    renderMain();
  }
}
async function rescheduleManage() {
  const M = S.manage; if (M.busy || !M.booking || !M.slot) return;
  M.busy = true; M.rescheduleError = ''; renderMain();
  try {
    const res = await pubRequest('POST', '/api/public/booking/reschedule', { code: M.code, phone: M.phone, start_at: M.slot });
    M.busy = false; M.booking = res.booking; M.panel = null; M.slot = null; M.slots = null; M.rescheduleError = '';
    M.holdDeadline = computeHoldDeadline(res.booking);
    renderMain(); toast('تم تعديل موعدك بنجاح', 'success', 4500);
  } catch (e) {
    M.busy = false; const code = e.code || ''; M.rescheduleError = e.message || 'تعذّر تعديل الموعد';
    if (['hold_expired', 'invalid_status', 'cancel_window_closed'].includes(code)) { await refreshManageBooking(true); return; }
    if (['slot_conflict', 'outside_hours', 'too_soon', 'closed_day'].includes(code)) { M.slot = null; M.slots = null; M.slotsLoading = true; renderMain(); loadManageSlots(); return; }
    renderMain();
  }
}

/* ----------------------------- Timers ----------------------------- */
async function refreshExpiredMain() {
  if (!S.booking || !S.lastPhone) return;
  S.holdRefreshBusy = true; const code = S.booking.code;
  try {
    const res = await pubRequest('POST', '/api/public/booking/lookup', { code, phone: S.lastPhone });
    if (S.booking && S.booking.code === code) { S.booking = res.booking; S.holdDeadline = computeHoldDeadline(res.booking); renderMain(); }
  } catch { /* leave note as is */ }
  finally { S.holdRefreshBusy = false; }
}
async function refreshExpiredManage() {
  const M = S.manage; if (!M.booking || !M.code) return;
  M.holdRefreshBusy = true; const code = M.code;
  try {
    const res = await pubRequest('POST', '/api/public/booking/lookup', { code, phone: M.phone });
    if (M.booking && M.booking.code === code) {
      M.booking = res.booking; M.holdDeadline = computeHoldDeadline(res.booking);
      M.panel = null; M.slot = null; M.rescheduleError = ''; M.actionError = '';
      if (S.mode === 'manage') renderMain();
    }
  } catch { /* leave note as is */ }
  finally { M.holdRefreshBusy = false; }
}
function tickTimers() {
  const now = Date.now();
  if (S.booking && S.booking.status === 'pending' && S.holdDeadline) {
    const key = 'c:' + S.booking.code, left = S.holdDeadline - now;
    const failed = S.lastExpiredTry === key && left <= 0 && !S.holdRefreshBusy;
    const text = failed ? 'انتهت مهلة التأكيد — حدّثي الصفحة أو تواصلي مع المركز' : holdPhrase('confirm', left);
    qsa('[data-hold-text="confirm"]').forEach((el) => {
      el.textContent = text;
      const box = el.closest('.pub-hold'); if (box) box.classList.toggle('is-urgent', left <= 5 * 60000);
    });
    if (left <= 0 && !S.holdRefreshBusy && S.lastExpiredTry !== key) { S.lastExpiredTry = key; refreshExpiredMain(); }
  }
  const M = S.manage;
  if (S.mode === 'manage' && M.booking && M.booking.status === 'pending' && M.holdDeadline) {
    const key = 'm:' + M.booking.code, left = M.holdDeadline - now;
    const failed = S.lastExpiredTry === key && left <= 0 && !M.holdRefreshBusy;
    const text = failed ? 'انتهت مهلة التأكيد — حدّثي الصفحة أو تواصلي مع المركز' : holdPhrase('manage', left);
    qsa('[data-hold-text="manage"]').forEach((el) => {
      el.textContent = text;
      const box = el.closest('.pub-hold'); if (box) box.classList.toggle('is-urgent', left <= 5 * 60000);
    });
    if (left <= 0 && !M.holdRefreshBusy && S.lastExpiredTry !== key) { S.lastExpiredTry = key; refreshExpiredManage(); }
  }
}
function scrollMainTop() { try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch { window.scrollTo(0, 0); } }

/* ----------------------------- Event handlers ----------------------------- */
function onClick(e) {
  if (e.target.closest('#pub-retry-init')) { location.reload(); return; }
  const navEl = e.target.closest('[data-nav]');
  if (navEl) {
    e.preventDefault();
    const mode = navEl.dataset.nav;
    if (mode === 'manage') { if (S.mode !== 'manage') switchMode('manage'); }
    else if (S.mode !== 'book') switchMode('book');
    else if (S.booking) { /* already on book view */ }
    return;
  }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const act = el.dataset.action;
  const M = S.manage;

  switch (act) {
    case 'retry-catalogue': enterBook(); return;
    case 'retry-slots': S.slotsLoading = true; S.slotsError = ''; updateSlotsUI(); loadSlots(); return;
    case 'm-retry-slots': M.slotsLoading = true; M.slotsError = ''; updateManageSlotsUI(); loadManageSlots(); return;
    case 'copy-code': copyToClip(el.dataset.code || '', 'تم نسخ كود الحجز'); return;
    case 'toggle-svc': {
      if (S.step !== 1) return;
      const id = Number(el.dataset.id), max = Number(S.info.max_services || 3);
      const i = S.selected.indexOf(id);
      if (i >= 0) S.selected.splice(i, 1);
      else if (S.selected.length >= max) { toast(`يمكنك اختيار ${max} خدمات كحد أقصى في الطلب الواحد — أزيلي خدمة أولًا`, 'error', 3600); return; }
      else {
        S.selected.push(id);
        const f = firstSvc(), specs = f?.specialists || [];
        if (S.preferredEmp && !specs.some((x) => String(x.id) === String(S.preferredEmp))) S.preferredEmp = '';
      }
      resetSlotState(); renderMain(); return;
    }
    case 'remove-svc': {
      if (S.step !== 1) return;
      S.selected = S.selected.filter((x) => x !== Number(el.dataset.id));
      resetSlotState(); renderMain(); return;
    }
    case 'pick-cat': {
      const c = el.dataset.cat;
      S.cat = c === 'all' ? 'all' : Number(c); renderMain(); return;
    }
    case 'step-next': {
      const to = Number(el.dataset.to);
      if (to === 2) {
        if (!S.selected.length) return;
        S.step = 2; initDates();
        S.slot = null; S.slots = null; S.slotsError = ''; S.slotsClosed = false; S.autoNextDone = false; S.slotsLoading = true;
        renderMain(); loadSlots(); scrollMainTop();
      } else if (to === 3) {
        if (!S.slot) return;
        S.step = 3; S.formError = ''; S.formErrors = {};
        renderMain();
        // On mobile the dark summary stacks above the form; bring the details panel into view.
        requestAnimationFrame(() => {
          try { qs('.pub-content .pub-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start', inline: 'nearest' }); }
          catch { scrollMainTop(); }
        });
      }
      return;
    }
    case 'step-back': {
      const to = Number(el.dataset.to);
      S.step = to; S.formError = ''; S.formErrors = {};
      if (to === 1 && S.selected.length === 0) S.selected = [];
      if (to === 2 && !S.slots && !S.slotsLoading && S.date) {
        S.slotsLoading = true; renderMain(); loadSlots();
      } else renderMain();
      scrollMainTop(); return;
    }
    case 'pick-date': {
      const date = el.dataset.date; if (!date) return;
      if (date === S.date && S.slots && !S.slotsError) return;
      S.date = date; S.slot = null; S.slots = null; S.slotsError = ''; S.slotsClosed = false; S.autoNextDone = true; S.slotsLoading = true;
      renderMain(); loadSlots(); return;
    }
    case 'pick-slot': {
      const start = el.dataset.start; if (!start) return;
      S.slot = S.slot === start ? null : start;
      syncSlotSelection(); return;
    }
    case 'new-booking': resetBookingFlow(true); return;
    case 'manage-from-confirm': manageFromConfirm(); return;
    case 'goto-manage': switchMode('manage'); return;
    case 'm-reschedule': {
      if (M.busy || !M.booking || !M.booking.can_reschedule) return;
      M.panel = 'reschedule'; M.actionError = ''; M.rescheduleError = ''; M.slot = null;
      initManageDates(); M.slotsLoading = true;
      renderMain(); loadManageSlots(); scrollMainTop(); return;
    }
    case 'm-cancel': {
      if (M.busy || !M.booking || !M.booking.can_cancel) return;
      M.panel = 'cancel'; M.actionError = ''; M.rescheduleError = ''; M.cancelReason = '';
      renderMain();
      setTimeout(() => { try { qs('#pub-cancel-reason')?.focus(); } catch { /* ignore */ } }, 60);
      return;
    }
    case 'm-panel-close': {
      if (M.busy) return;
      M.panel = null; M.actionError = ''; M.rescheduleError = ''; M.slot = null;
      renderMain(); return;
    }
    case 'm-pick-date': {
      const date = el.dataset.date; if (!date || M.busy) return;
      if (date === M.date && M.slots && !M.slotsError) return;
      M.date = date; M.slot = null; M.slots = null; M.slotsError = ''; M.slotsClosed = false; M.slotsLoading = true; M.rescheduleError = '';
      renderMain(); loadManageSlots(); return;
    }
    case 'm-pick-slot': {
      const start = el.dataset.start; if (!start || M.busy) return;
      M.slot = M.slot === start ? null : start;
      syncManageSlotSelection(); return;
    }
    case 'm-reschedule-confirm': rescheduleManage(); return;
    case 'm-cancel-confirm': cancelManage(); return;
    case 'm-back-to-lookup': {
      if (M.busy) return;
      M.booking = null; M.panel = null; M.slot = null; M.error = ''; M.actionError = ''; M.rescheduleError = '';
      renderMain(); scrollMainTop(); return;
    }
    case 'm-new-booking': resetBookingFlow(true); return;
  }
}

function onTextInput(e) {
  const t = e.target; if (!t || !t.id) return;
  const v = t.value;
  switch (t.id) {
    case 'pub-fullname': S.form.full_name = v; break;
    case 'pub-phone': S.form.phone = v; break;
    case 'pub-email': S.form.email = v; break;
    case 'pub-notes': S.form.notes = v; break;
    case 'pub-website': S.form.website = v; break;
    case 'pub-lk-code': S.manage.lookupCode = String(v || '').toUpperCase(); break;
    case 'pub-lk-phone': S.manage.lookupPhone = v; break;
    case 'pub-cancel-reason': S.manage.cancelReason = v; break;
    default: break;
  }
}
function onChange(e) {
  const t = e.target; if (!t || !t.id) return;
  if (t.id === 'pub-emp') {
    S.preferredEmp = t.value || '';
    S.slot = null; S.slots = null; S.slotsError = ''; S.slotsClosed = false; S.autoNextDone = true; S.slotsLoading = true;
    const btn = qs('#pub-to-step3'); if (btn) btn.disabled = true;
    refreshSummary(); updateSlotsUI(); loadSlots();
  } else if (t.id === 'pub-consent') {
    S.consent = !!t.checked;
    if (S.consent) {
      delete S.formErrors.consent;
      const lab = t.closest('.pub-consent');
      if (lab) { lab.classList.remove('invalid'); lab.parentElement?.querySelector('.pub-field-err')?.remove(); }
    }
  }
}
function onSubmit(e) {
  const form = e.target;
  if (!form || !form.id) return;
  if (form.id === 'pub-lookup-form') { e.preventDefault(); doLookup(); }
  else if (form.id === 'pub-details-form') { e.preventDefault(); submitBooking(); }
}
function onHashChange() {
  if (!S.info) return;
  const want = location.hash.replace(/^#/, '').toLowerCase().startsWith('manage') ? 'manage' : 'book';
  if (want === S.mode) return;
  S.mode = want; renderMain(); scrollMainTop();
  if (want === 'book' && !S.catalogue) enterBook();
}
async function init() {
  if (location.protocol === 'file:') {
    location.replace('http://localhost:4000/book');
    return;
  }
  root.addEventListener('click', onClick);
  root.addEventListener('input', onTextInput);
  root.addEventListener('change', onChange);
  root.addEventListener('submit', onSubmit);
  window.addEventListener('hashchange', onHashChange);
  setInterval(tickTimers, 1000);
  try {
    S.info = await pubRequest('GET', '/api/public/booking/info');
  } catch (e) {
    renderFatal(e.message); return;
  }
  S.mode = location.hash.replace(/^#/, '').toLowerCase().startsWith('manage') ? 'manage' : 'book';
  root.innerHTML = shellHtml();
  if (S.mode === 'manage') renderMain();
  else await enterBook();
}
init();
