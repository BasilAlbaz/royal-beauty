// Royal HR — attendance, leaves, targets, adjustments & payroll
import { api } from '../api.js';
import { can, store } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, openDrawer, toast, toastError, setLoading, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtDate, fmtDateTime, to12h, todayStr, addDaysStr, MONTHS_AR, METHODS, avatarHtml, downloadCSV } from '../format.js';

/* ---------------- labels ---------------- */
const LEAVE_TYPES = { annual: 'سنوية', sick: 'مرضية', unpaid: 'بدون أجر', other: 'أخرى' };
const LEAVE_STATUS = { pending: ['قيد الانتظار', 'amber'], approved: ['معتمدة', 'green'], rejected: ['مرفوضة', 'red'], cancelled: ['ملغاة', 'neutral'] };
const ATT_STATUS = { present: ['حاضر', 'green'], late: ['متأخر', 'amber'], absent: ['غائب', 'red'], leave: ['إجازة', 'blue'] };
const RUN_STATUS = { draft: ['مسودة', 'neutral'], approved: ['معتمد', 'blue'], paid: ['مصروف', 'green'] };
const ADJ_KINDS = { bonus: ['حافز / مكافأة', 'green', '+'], deduction: ['خصم', 'red', '−'], advance: ['سلفة', 'amber', '−'] };
const ADJ_STATUS = { pending: ['قيد التطبيق', 'amber'], applied: ['مُطبَّق', 'green'], cancelled: ['ملغي', 'neutral'] };

/* ---------------- period & format helpers ---------------- */
const p2 = (n) => String(n).padStart(2, '0');
const close2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const curPeriod = () => todayStr().slice(0, 7);
function shiftPeriod(period, delta) {
  let [y, m] = period.split('-').map(Number);
  m += delta;
  while (m < 1) { m += 12; y -= 1; }
  while (m > 12) { m -= 12; y += 1; }
  return `${y}-${p2(m)}`;
}
function periodOptions(back = 11) {
  const out = [];
  let p = curPeriod();
  for (let i = 0; i < back; i++) { out.push(p); p = shiftPeriod(p, -1); }
  return out;
}
function periodLabel(p) {
  if (!p) return '';
  const [y, m] = p.split('-').map(Number);
  return `${MONTHS_AR[m - 1]} ${y}`;
}
function periodRange(p) {
  const [y, m] = p.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return { from: `${p}-01`, to: `${p}-${p2(last)}` };
}
function periodSelect(id, value, opts = {}) {
  const list = opts.options || periodOptions(opts.back || 11);
  return `<select class="select" id="${id}" ${opts.attrs || ''}>${list.map((p) => `<option value="${p}" ${p === value ? 'selected' : ''}>${esc(periodLabel(p))}${p === curPeriod() ? ' — الشهر الحالي' : ''}</option>`).join('')}</select>`;
}
function statusPill(status, map) {
  const [label, cls] = map[status] || [status, 'neutral'];
  return `<span class="pill pill-${cls}">${esc(label)}</span>`;
}
const runStatusPill = (s) => statusPill(s, RUN_STATUS);
const leavePill = (s) => statusPill(s, LEAVE_STATUS);
const adjStatusPill = (s) => statusPill(s, ADJ_STATUS);

/* ---------------- printable papers ---------------- */
function printHtml(html) {
  const root = qs('#print-root');
  root.innerHTML = html;
  document.body.classList.add('printing');
  const cleanup = () => { document.body.classList.remove('printing'); root.innerHTML = ''; };
  window.addEventListener('afterprint', cleanup, { once: true });
  setTimeout(() => { try { window.print(); } catch { /* ignore */ } setTimeout(cleanup, 800); }, 60);
}

function payslipPaper(run, it, emp) {
  const info = store.info || {};
  const name = emp?.full_name || it.employee_name || '';
  const code = emp?.code || it.employee_code || '';
  const title = emp?.title || it.employee_title || '';
  const gross = close2(Number(it.base_salary) + Number(it.commission) + Number(it.bonus));
  const totalDed = close2(Number(it.deduction) + Number(it.advance) + Number(it.absence_deduction));
  return `<div class="inv-paper payslip-paper">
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
        <div class="ip-doc-title">قسيمة راتب</div>
        <div class="ip-no">${esc(periodLabel(run.period))}</div>
        <div class="ip-meta">${esc(fmtDate(run.period_from))} – ${esc(fmtDate(run.period_to))}</div>
        <div class="ip-status">${runStatusPill(run.status)}</div>
      </div>
    </div>
    <div class="ip-client">
      <div><span class="ip-lbl">الموظفة</span><b>${esc(name)}</b>${code ? ` <span class="num muted">${esc(code)}</span>` : ''}${title ? ` · ${esc(title)}` : ''}</div>
      <div>${run.paid_at ? `<span class="ip-lbl">تاريخ الصرف</span> <span class="num">${esc(fmtDate(run.paid_at))}</span>` : `<span class="ip-lbl">الحالة</span> ${esc((RUN_STATUS[run.status] || [run.status])[0])}`}</div>
    </div>
    <table class="ip-table">
      <thead><tr><th>البند</th><th class="l" style="width:150px">المبلغ (ج.م)</th></tr></thead>
      <tbody>
        <tr><td>الراتب الأساسي</td><td class="l num">${money(it.base_salary, false)}</td></tr>
        <tr><td>عمولات الخدمات المنفّذة</td><td class="l num">${money(it.commission, false)}</td></tr>
        <tr><td>الحوافز والمكافآت${Number(it.target_amount) > 0 ? ` <span class="p-item-sub" style="display:inline">(مستهدف: إيراد ${money(it.revenue, false)} من ${money(it.target_amount, false)}${it.target_attainment !== null && it.target_attainment !== undefined ? ' · ' + esc(it.target_attainment) + '%' : ''})</span>` : ''}</td><td class="l num">${money(it.bonus, false)}</td></tr>
        ${Number(it.deduction) > 0 ? `<tr><td>خصومات</td><td class="l num red">− ${money(it.deduction, false)}</td></tr>` : ''}
        ${Number(it.advance) > 0 ? `<tr><td>سلف</td><td class="l num red">− ${money(it.advance, false)}</td></tr>` : ''}
        <tr><td>خصم الغياب (${esc(it.absence_days)} يوم)</td><td class="l num ${Number(it.absence_deduction) > 0 ? 'red' : ''}">${Number(it.absence_deduction) > 0 ? '− ' + money(it.absence_deduction, false) : '0'}</td></tr>
      </tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        ${it.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(it.notes)}</div>` : ''}
        ${run.notes ? `<div class="ip-note"><b>ملاحظات المسير:</b> ${esc(run.notes)}</div>` : ''}
        <div class="ip-note">طريقة الصرف: ${esc(METHODS[run.payment_method] || '—')}</div>
        <div class="ip-note">حافز المستهدف = قيمة المستهدف × نسبة الحافز عند تحقيق الإيراد بالكامل.</div>
      </div>
      <div class="ip-totals">
        <div class="ip-trow"><span>إجمالي المستحقات</span><span class="num">${money(gross)}</span></div>
        <div class="ip-trow"><span>إجمالي الاستقطاعات</span><span class="num ${totalDed > 0 ? 'red' : ''}">${totalDed > 0 ? '− ' : ''}${money(totalDed)}</span></div>
        <div class="ip-trow grand"><span>صافي الراتب</span><span class="num">${money(it.net_pay)}</span></div>
      </div>
    </div>
    <div class="ip-sign">
      <span>أُعدّت بواسطة: ${esc(run.created_by_name || '—')}</span>
      <span>اعتماد: ${esc(run.approved_by_name || '—')}</span>
      <span>توقيع الموظفة: ............................</span>
    </div>
    <div class="ip-thanks">ROYAL BEAUTY — قسيمة راتب ${esc(periodLabel(run.period))}</div>
  </div>`;
}

function printRunSheet(d) {
  const run = d.run, items = d.items || [];
  const info = store.info || {};
  const rows = items.map((it, i) => `<tr>
      <td class="c">${i + 1}</td>
      <td>${esc(it.employee_name)}<div class="p-item-sub">${esc(it.employee_code || '')}${it.employee_title ? ' · ' + esc(it.employee_title) : ''}</div></td>
      <td class="l num">${money(it.base_salary, false)}</td>
      <td class="l num">${money(it.commission, false)}</td>
      <td class="l num">${money(it.bonus, false)}</td>
      <td class="l num">${money(close2(Number(it.deduction) + Number(it.advance)), false)}</td>
      <td class="l num">${money(it.absence_deduction, false)}</td>
      <td class="l num bold">${money(it.net_pay, false)}</td>
    </tr>`).join('');
  const html = `<div class="inv-paper payslip-paper">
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
        <div class="ip-doc-title">مسير رواتب</div>
        <div class="ip-no">${esc(periodLabel(run.period))}</div>
        <div class="ip-meta">${esc(fmtDate(run.period_from))} – ${esc(fmtDate(run.period_to))}</div>
        <div class="ip-status">${runStatusPill(run.status)}</div>
      </div>
    </div>
    <table class="ip-table">
      <thead><tr><th class="c" style="width:30px">#</th><th>الموظفة</th><th class="l">الأساسي</th><th class="l">العمولات</th><th class="l">الحوافز</th><th class="l">خصومات وسلف</th><th class="l">خصم غياب</th><th class="l">الصافي</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="ip-bottom">
      <div class="ip-notes">
        <div class="ip-note">عدد القسائم: ${items.length} · طريقة الصرف: ${esc(METHODS[run.payment_method] || '—')}</div>
        ${run.notes ? `<div class="ip-note"><b>ملاحظات:</b> ${esc(run.notes)}</div>` : ''}
      </div>
      <div class="ip-totals payslip-totals">
        <div class="ip-trow"><span>إجمالي الأساسي</span><span class="num">${money(run.total_base)}</span></div>
        <div class="ip-trow"><span>إجمالي العمولات</span><span class="num">${money(run.total_commission)}</span></div>
        <div class="ip-trow"><span>إجمالي الحوافز</span><span class="num">${money(run.total_bonus)}</span></div>
        <div class="ip-trow"><span>الخصومات والسلف</span><span class="num">− ${money(close2(Number(run.total_deduction) + Number(run.total_advance)))}</span></div>
        <div class="ip-trow"><span>خصم الغياب</span><span class="num">− ${money(run.total_absence_deduction)}</span></div>
        <div class="ip-trow grand"><span>صافي المسير</span><span class="num">${money(run.total_net)}</span></div>
      </div>
    </div>
    <div class="ip-sign">
      <span>أُعدّ بواسطة: ${esc(run.created_by_name || '—')}</span>
      <span>اعتماد: ${esc(run.approved_by_name || '—')}</span>
      <span>صرف: ${esc(run.paid_by_name || '—')}</span>
      <span>توقيع المستلم: ............................</span>
    </div>
    <div class="ip-thanks">ROYAL BEAUTY — مسير رواتب ${esc(periodLabel(run.period))}</div>
  </div>`;
  printHtml(html);
}

function openSlipModal(run, it, emp) {
  const html = payslipPaper(run, it, emp);
  const m = openModal({
    title: 'قسيمة راتب', en: 'Payslip', subtitle: `${emp?.full_name || it.employee_name || ''} — ${periodLabel(run.period)}`, size: 'lg',
    body: html,
    footer: `<button class="btn btn-ghost" data-close>إغلاق</button><button class="btn btn-primary" id="slip-print">${icon('print', 15)} طباعة القسيمة</button>`
  });
  qs('.modal-foot [data-close]', m.el).addEventListener('click', () => m.close());
  qs('#slip-print', m.el).addEventListener('click', () => printHtml(html));
}

/* ---------------- shared: leave request modal ---------------- */
function openLeaveModal({ employees = null, fixedEmployee = null, onSaved } = {}) {
  const isSelf = !employees;
  const today = todayStr();
  const m = openModal({
    title: 'طلب إجازة جديد', en: 'Leave Request',
    body: `<div class="form-grid" style="grid-template-columns:1fr">
      ${isSelf
        ? `<div class="field"><label>الموظفة</label><input class="input" value="${esc(fixedEmployee?.full_name || '')}" disabled></div>`
        : `<div class="field"><label>الموظفة <span class="req">*</span></label><select class="select" id="lf-emp"><option value="">اختاري الموظفة…</option>${employees.map((e) => `<option value="${e.id}">${esc(e.full_name)} — ${esc(e.code || '')}</option>`).join('')}</select></div>`}
      <div class="field"><label>نوع الإجازة</label><select class="select" id="lf-type">${Object.entries(LEAVE_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></div>
      <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
        <div class="field"><label>من تاريخ <span class="req">*</span></label><input class="input" type="date" id="lf-start" value="${addDaysStr(today, 1)}" ${isSelf ? `min="${today}"` : ''}></div>
        <div class="field"><label>إلى تاريخ <span class="req">*</span></label><input class="input" type="date" id="lf-end" value="${addDaysStr(today, 1)}" ${isSelf ? `min="${today}"` : ''}></div>
      </div>
      <div class="field"><label>السبب</label><textarea class="textarea" id="lf-reason" rows="2" placeholder="اذكري سبب الإجازة (اختياري)"></textarea></div>
      <div class="notice info">${icon('info', 16)}<div>تُحتسب أيام الإجازة على أيام عمل الموظفة فقط حسب شيفتاتها. الإجازة «بدون أجر» تُخصم من راتب الشهر عند اعتمادها، ولا يمكن تسجيل حضور في يوم إجازة معتمدة.</div></div>
      <div class="form-error hidden" id="lf-err"></div>
    </div>`,
    footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="lf-save">${icon('check', 16)} إرسال الطلب</button>`
  });
  const modal = m.el, errEl = qs('#lf-err', modal);
  const err = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
  qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
  qs('#lf-save', modal).addEventListener('click', async (ev) => {
    errEl.classList.add('hidden');
    const body = {
      leave_type: qs('#lf-type', modal).value,
      start_date: qs('#lf-start', modal).value,
      end_date: qs('#lf-end', modal).value,
      reason: qs('#lf-reason', modal).value.trim()
    };
    if (!isSelf) body.employee_id = Number(qs('#lf-emp', modal).value || 0);
    if (!isSelf && !body.employee_id) { err('اختاري الموظفة أولًا.'); return; }
    if (!body.start_date || !body.end_date) { err('حددي تاريخ بداية ونهاية الإجازة.'); return; }
    if (body.start_date > body.end_date) { err('تاريخ البداية لازم يكون قبل تاريخ النهاية.'); return; }
    const btn = ev.currentTarget;
    setLoading(btn, true, 'جارٍ الإرسال…');
    try {
      await api.post('/api/hr/leaves', body);
      toast(isSelf ? 'تم إرسال طلب الإجازة للمراجعة' : 'تم تسجيل طلب الإجازة', 'success');
      m.close();
      onSaved?.();
    } catch (e) { err(e.message); setLoading(btn, false); }
  });
}

/* ====================================================================== */
/* ============================ MANAGER VIEW ============================ */
/* ====================================================================== */

const hrCache = { employees: null };
async function ensureEmployees(force = false) {
  if (force || !hrCache.employees) {
    const ov = await api.get('/api/hr/overview');
    hrCache.employees = ov.employees || [];
  }
  return hrCache.employees || [];
}

let clockTimer = null;

export async function render(el, ctx) {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  const isManagerView = can('hr.view') || can('hr.manage') || can('payroll.view') || can('payroll.manage');
  if (!isManagerView) {
    if (!can('hr.self')) {
      el.innerHTML = `<div class="card card-pad">${errorBlock('ليس لديكِ صلاحية للوصول إلى هذه الشاشة.')}</div>`;
      return;
    }
    return renderSelf(el, ctx);
  }
  return renderManager(el, ctx);
}

async function renderManager(el, ctx) {
  const canHrView = can('hr.view');
  const canHrManage = can('hr.manage');
  const canPayView = can('payroll.view');
  const canPayManage = can('payroll.manage');
  const canPayApprove = can('payroll.approve');

  const tabs = [];
  if (canHrView) tabs.push(['attendance', 'الحضور والانصراف', 'clock']);
  if (canHrView || canHrManage) tabs.push(['leaves', 'الإجازات', 'calendar']);
  if (canHrView) tabs.push(['targets', 'المستهدفات والحوافز', 'trending-up']);
  if (canPayView) tabs.push(['adjustments', 'البدلات والخصومات', 'wallet']);
  if (canPayView) tabs.push(['payroll', 'مسير الرواتب', 'dollar']);
  let tab = tabs.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : tabs[0][0];

  const st = {
    attDate: todayStr(), attPeriod: curPeriod(),
    leaveStatus: 'all', leaveEmp: '',
    targetPeriod: curPeriod(),
    adjPeriod: curPeriod(), adjStatus: 'all',
    newRunPeriod: curPeriod()
  };

  el.innerHTML = `
    ${pageHead('الحضور والرواتب', 'الحضور والانصراف اليومي، الإجازات، مستهدفات وحوافز الفريق، البدلات والخصومات، ومسير الرواتب الشهري من المسودة حتى الصرف.', '', 'Royal HR')}
    <div class="card">
      <div class="tabs" id="hr-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}">${icon(ic, 15)} ${l}</button>`).join('')}</div>
      <div class="card-body" id="hr-body">${loadingBlock()}</div>
    </div>`;

  qsa('#hr-tabs .tab').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab;
    qsa('#hr-tabs .tab').forEach((x) => x.classList.toggle('active', x === b));
    paintTab();
  }));
  await paintTab();

  function paintTab() {
    if (tab === 'attendance') loadAttendance();
    else if (tab === 'leaves') loadLeaves();
    else if (tab === 'targets') loadTargets();
    else if (tab === 'adjustments') loadAdjustments();
    else if (tab === 'payroll') loadPayroll();
  }
  function failTab(e, retryId) {
    const body = qs('#hr-body');
    body.innerHTML = errorBlock(e.message, retryId);
    qs('#' + retryId)?.addEventListener('click', paintTab);
  }

  /* ================= ATTENDANCE ================= */
  let attBoard = null, attSummary = null;

  async function loadAttendance() {
    const body = qs('#hr-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      await ensureEmployees(true);
      [attBoard, attSummary] = await Promise.all([
        api.get('/api/hr/attendance/board', { date: st.attDate }),
        api.get('/api/hr/attendance/summary', { period: st.attPeriod })
      ]);
    } catch (e) { failTab(e, 'hr-att-retry'); return; }
    paintAttendance();
  }

  function paintAttendance() {
    const body = qs('#hr-body');
    if (!body) return;
    const b = attBoard, s = attSummary;
    const counts = b.counts || {};
    const isFriday = b.weekday === 6;
    body.innerHTML = `
      <div class="hr-bar">
        <div class="hr-date-nav">
          <button class="btn btn-ghost btn-icon btn-sm" id="att-prev" title="اليوم السابق" aria-label="اليوم السابق">${icon('chevron-right', 16)}</button>
          <input type="date" class="input" id="att-date" value="${esc(b.date)}" max="${esc(b.today)}" aria-label="تاريخ الحضور">
          <button class="btn btn-ghost btn-icon btn-sm" id="att-next" title="اليوم التالي" aria-label="اليوم التالي" ${b.date >= b.today ? 'disabled' : ''}>${icon('chevron-left', 16)}</button>
          ${b.date !== b.today ? `<button class="btn btn-ghost btn-sm" id="att-today">اليوم</button>` : ''}
        </div>
        <div class="hr-counts">
          ${['present', 'late', 'absent', 'leave'].map((k) => `<span class="hr-count ${k}"><i></i>${ATT_STATUS[k][0]} <b class="num">${counts[k] || 0}</b></span>`).join('')}
          ${counts.none ? `<span class="hr-count none"><i></i>لم يُسجّل <b class="num">${counts.none}</b></span>` : ''}
        </div>
        <div class="toolbar-spacer"></div>
        ${canHrManage ? `<button class="btn btn-primary btn-sm" id="att-add">${icon('plus', 15)} تسجيل حضور</button>` : ''}
      </div>
      ${isFriday && !b.rows.some((r) => r.shift) ? `<div class="notice info mb-16">${icon('info', 16)}<div>${esc(fmtDate(b.date))} — لا توجد شيفتات مجدولة في هذا اليوم. يمكنك مع ذلك تسجيل حضور أو غياب يدويًا عند الحاجة.</div></div>` : ''}
      <div class="card hr-inner-card">
        <div class="table-wrap">
          <table class="table hr-table">
            <thead><tr><th>الموظفة</th><th>شيفت اليوم</th><th>الحضور</th><th>الانصراف</th><th>التأخير</th><th>الحالة</th><th>ملاحظات</th>${canHrManage ? '<th></th>' : ''}</tr></thead>
            <tbody>${b.rows.length ? b.rows.map((r) => {
              const rec = r.record, lv = r.leave;
              const stt = rec ? rec.status : (lv ? 'leave' : 'none');
              const statusHtml = rec
                ? statusPill(rec.status, ATT_STATUS)
                : lv ? `<span class="pill pill-blue">إجازة ${esc(LEAVE_TYPES[lv.leave_type] || '')}</span>` : `<span class="pill pill-neutral no-dot">لم تُسجّل</span>`;
              return `<tr data-emp="${r.employee_id}">
                <td><div class="hr-emp-cell">${avatarHtml(r.full_name, r.color)}<div><div class="cell-main">${esc(r.full_name)}</div><div class="cell-sub">${esc(r.title || '')}${r.code ? ` · <span class="num">${esc(r.code)}</span>` : ''}</div></div></div></td>
                <td>${r.shift ? `<span class="num">${esc(to12h(r.shift.start_time))} – ${esc(to12h(r.shift.end_time))}</span>` : '<span class="muted">—</span>'}</td>
                <td class="num">${rec?.check_in ? esc(to12h(rec.check_in)) : '<span class="muted">—</span>'}</td>
                <td class="num">${rec?.check_out ? esc(to12h(rec.check_out)) : '<span class="muted">—</span>'}</td>
                <td>${rec && Number(rec.late_minutes) > 0 ? `<span class="num hr-late-txt">${esc(rec.late_minutes)} د</span>` : '<span class="muted">—</span>'}</td>
                <td>${statusHtml}</td>
                <td class="hr-notes-cell">${esc(rec?.notes || (lv ? `إجازة ${LEAVE_TYPES[lv.leave_type] || ''}: ${fmtDate(lv.start_date)} – ${fmtDate(lv.end_date)}` : '—'))}</td>
                ${canHrManage ? `<td><div class="actions">
                  <button class="btn btn-ghost btn-sm" data-att-edit="${r.employee_id}" title="${rec ? 'تعديل السجل' : 'تسجيل حضور'}">${icon(rec ? 'edit' : 'plus', 14)} ${rec ? 'تعديل' : 'تسجيل'}</button>
                  ${rec ? `<button class="btn btn-ghost btn-icon btn-sm" data-att-del="${rec.id}" title="حذف السجل" aria-label="حذف السجل">${icon('trash', 14)}</button>` : ''}
                </div></td>` : ''}
              </tr>`;
            }).join('') : `<tr><td colspan="${canHrManage ? 8 : 7}">${emptyState('users', 'لا توجد موظفات', 'أضيفي موظفات من شاشة الفريق أولًا.')}</td></tr>`}</tbody>
          </table>
        </div>
      </div>

      <div class="hr-sec-head">
        <div><h3>${icon('calendar', 16)} ملخص حضور الشهر</h3><div class="small muted">خصم اليوم = الراتب الأساسي ÷ ${esc(s.work_days)} يوم عمل · أيام الخصم = أيام الغياب + الإجازات بدون أجر</div></div>
        <div class="hr-sec-tools">
          ${periodSelect('att-sum-period', s.period)}
          <button class="btn btn-ghost btn-sm" id="att-export">${icon('download', 15)} تصدير CSV</button>
        </div>
      </div>
      <div class="card hr-inner-card">
        <div class="table-wrap">
          <table class="table hr-table">
            <thead><tr><th>الموظفة</th><th>الراتب الأساسي</th><th>أيام حضور</th><th>مرات تأخير</th><th>دقائق تأخير</th><th>أيام غياب</th><th>أيام إجازة</th><th>إجازة بدون أجر</th><th>أيام الخصم</th><th>خصم الغياب التقديري</th></tr></thead>
            <tbody>${s.rows.filter((r) => r.is_active || r.present_days || r.late_days || r.absent_days || r.leave_days || r.unpaid_leave_days).map((r) => `<tr>
              <td><div class="hr-emp-cell">${avatarHtml(r.full_name, r.color)}<div><div class="cell-main">${esc(r.full_name)}</div><div class="cell-sub">${esc(r.title || '')} · <span class="num">${esc(r.code || '')}</span></div></div></div></td>
              <td class="num">${money(r.base_salary)}</td>
              <td class="num">${esc(r.present_days)}</td>
              <td class="num">${esc(r.late_days)}</td>
              <td class="num">${Number(r.late_minutes) > 0 ? `<span class="hr-late-txt">${esc(r.late_minutes)} د</span>` : '—'}</td>
              <td class="num">${esc(r.absent_days)}</td>
              <td class="num">${esc(r.leave_days)}</td>
              <td class="num">${esc(r.unpaid_leave_days)}</td>
              <td class="num">${r.deducted_days > 0 ? `<b>${esc(r.deducted_days)}</b>` : '0'}</td>
              <td class="num">${r.absence_deduction_est > 0 ? `<b class="red">${money(r.absence_deduction_est)}</b>` : '—'}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>
      </div>`;

    qs('#att-date', body)?.addEventListener('change', (e) => { if (e.currentTarget.value) { st.attDate = e.currentTarget.value; loadAttendance(); } });
    qs('#att-prev', body)?.addEventListener('click', () => { st.attDate = addDaysStr(b.date, -1); loadAttendance(); });
    qs('#att-next', body)?.addEventListener('click', () => { if (b.date < b.today) { st.attDate = addDaysStr(b.date, 1); loadAttendance(); } });
    qs('#att-today', body)?.addEventListener('click', () => { st.attDate = todayStr(); loadAttendance(); });
    qs('#att-add', body)?.addEventListener('click', () => openAttendanceModal(null));
    qs('#att-sum-period', body)?.addEventListener('change', (e) => { st.attPeriod = e.currentTarget.value; loadAttendance(); });
    qs('#att-export', body)?.addEventListener('click', exportAttendanceCsv);
    qsa('[data-att-edit]', body).forEach((btn) => btn.addEventListener('click', () => {
      const row = b.rows.find((r) => r.employee_id === Number(btn.dataset.attEdit));
      if (row) openAttendanceModal({ ...row, date: b.date });
    }));
    qsa('[data-att-del]', body).forEach((btn) => btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.attDel);
      const ok = await confirmDialog({ title: 'حذف سجل الحضور', message: 'سيتم حذف سجل الحضور والانصراف لهذا اليوم نهائيًا. هل تريدين المتابعة؟', confirmText: 'حذف السجل', danger: true });
      if (!ok) return;
      try {
        await api.del(`/api/hr/attendance/${id}`);
        toast('تم حذف سجل الحضور', 'success');
        loadAttendance();
      } catch (e) { toastError(e); }
    }));
  }

  function openAttendanceModal(row) {
    const rec = row?.record || null;
    const isEdit = !!rec;
    const emps = (hrCache.employees || []).filter((e) => e.is_active || (row && row.employee_id === e.id));
    const defEmployee = row?.employee_id || '';
    const defStatus = rec ? (rec.status === 'late' ? 'present' : rec.status) : 'present';
    const m = openModal({
      title: isEdit ? 'تعديل سجل الحضور' : 'تسجيل حضور وانصراف', en: 'Attendance',
      subtitle: isEdit ? `${row.full_name} — ${fmtDate(rec.work_date)}` : 'يُحسب التأخير تلقائيًا من بداية الشيفت مع فترة السماح المحددة في إعدادات المركز',
      body: `<div class="form-grid" style="grid-template-columns:1fr">
        ${isEdit
          ? `<div class="field"><label>الموظفة</label><input class="input" value="${esc(row.full_name)}${row.code ? ' — ' + esc(row.code) : ''}" disabled></div>`
          : `<div class="field"><label>الموظفة <span class="req">*</span></label><select class="select" id="at-emp"><option value="">اختاري الموظفة…</option>${emps.map((e) => `<option value="${e.id}" ${Number(e.id) === Number(defEmployee) ? 'selected' : ''}>${esc(e.full_name)} — ${esc(e.code || '')}</option>`).join('')}</select></div>`}
        <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>التاريخ <span class="req">*</span></label><input class="input" type="date" id="at-date" value="${isEdit ? esc(rec.work_date) : esc(row?.date || st.attDate)}" max="${todayStr()}" ${isEdit ? 'disabled' : ''}></div>
          <div class="field"><label>الحالة</label><select class="select" id="at-status">
            <option value="present" ${defStatus === 'present' ? 'selected' : ''}>حاضرة</option>
            <option value="absent" ${defStatus === 'absent' ? 'selected' : ''}>غائبة (بدون إذن)</option>
            <option value="leave" ${defStatus === 'leave' ? 'selected' : ''}>إجازة مدفوعة</option>
          </select></div>
        </div>
        <div class="form-grid" id="at-times" style="grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>وقت الحضور</label><input class="input" type="time" id="at-in" value="${esc(rec?.check_in || (row?.shift?.start_time || ''))}"></div>
          <div class="field"><label>وقت الانصراف</label><input class="input" type="time" id="at-out" value="${esc(rec?.check_out || '')}"></div>
        </div>
        <div class="field"><label>ملاحظات</label><input class="input" id="at-notes" value="${esc(rec?.notes || '')}" placeholder="مثال: إذن مسبق / ظرف طارئ"></div>
        <div class="small muted">الحضور بعد نهاية فترة السماح يُسجَّل «متأخر» مع عدد دقائق التأخير. الحالة «إجازة مدفوعة» أو «غائبة» لا تحتاج أوقاتًا.</div>
        <div class="form-error hidden" id="at-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="at-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديل' : 'تسجيل الحضور'}</button>`
    });
    const modal = m.el, errEl = qs('#at-err', modal);
    const err = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
    const syncTimes = () => { qs('#at-times', modal).style.display = qs('#at-status', modal).value === 'present' ? '' : 'none'; };
    qs('#at-status', modal).addEventListener('change', syncTimes);
    syncTimes();
    let inTouched = isEdit ? true : !!row?.shift?.start_time;
    qs('#at-in', modal).addEventListener('input', () => { inTouched = true; });
    qs('#at-emp', modal)?.addEventListener('change', (e) => {
      if (inTouched) return;
      const br = attBoard?.rows.find((r) => r.employee_id === Number(e.currentTarget.value));
      if (br?.shift) qs('#at-in', modal).value = br.shift.start_time;
    });
    qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
    qs('#at-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const status = qs('#at-status', modal).value;
      const employee_id = isEdit ? row.employee_id : Number(qs('#at-emp', modal).value || 0);
      const work_date = isEdit ? rec.work_date : qs('#at-date', modal).value;
      const check_in = qs('#at-in', modal).value;
      const check_out = qs('#at-out', modal).value;
      if (!employee_id) { err('اختاري الموظفة أولًا.'); return; }
      if (!work_date) { err('حددي التاريخ.'); return; }
      if (work_date > todayStr()) { err('لا يمكن تسجيل حضور بتاريخ مستقبلي.'); return; }
      if (status === 'present') {
        if (!check_in) { err('أدخلي وقت الحضور.'); return; }
        if (check_out && check_out <= check_in) { err('وقت الانصراف لازم يكون بعد وقت الحضور.'); return; }
      }
      const btn = ev.currentTarget;
      setLoading(btn, true, 'جارٍ الحفظ…');
      try {
        await api.post('/api/hr/attendance', {
          employee_id, work_date, status,
          check_in: status === 'present' ? check_in : undefined,
          check_out: status === 'present' && check_out ? check_out : undefined,
          notes: qs('#at-notes', modal).value.trim()
        });
        toast(isEdit ? 'تم تحديث سجل الحضور' : 'تم تسجيل الحضور', 'success');
        m.close();
        loadAttendance();
      } catch (e) { err(e.message); setLoading(btn, false); }
    });
  }

  function exportAttendanceCsv() {
    if (!attSummary) return;
    const rows = [['الموظفة', 'الكود', 'الراتب الأساسي', 'أيام الحضور', 'مرات التأخير', 'دقائق التأخير', 'أيام الغياب', 'أيام الإجازة', 'إجازة بدون أجر', 'أيام الخصم', 'خصم الغياب التقديري']];
    for (const r of attSummary.rows) rows.push([r.full_name, r.code || '', r.base_salary, r.present_days, r.late_days, r.late_minutes, r.absent_days, r.leave_days, r.unpaid_leave_days, r.deducted_days, r.absence_deduction_est]);
    downloadCSV(`royal-beauty-attendance-${attSummary.period}.csv`, rows);
    toast('تم تجهيز ملف الحضور', 'success', 1800);
  }

  /* ================= LEAVES ================= */
  let leaveRows = null;

  async function loadLeaves() {
    const body = qs('#hr-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      await ensureEmployees(true);
      const params = {};
      if (st.leaveStatus !== 'all') params.status = st.leaveStatus;
      if (st.leaveEmp) params.employee_id = st.leaveEmp;
      leaveRows = await api.get('/api/hr/leaves', params);
    } catch (e) { failTab(e, 'hr-lv-retry'); return; }
    paintLeaves();
  }

  function paintLeaves() {
    const body = qs('#hr-body');
    if (!body) return;
    const rows = leaveRows || [];
    const emps = hrCache.employees || [];
    body.innerHTML = `
      <div class="toolbar">
        <div class="cal-status-pills" id="lv-status">
          ${[['all', 'الكل'], ['pending', 'قيد الانتظار'], ['approved', 'معتمدة'], ['rejected', 'مرفوضة'], ['cancelled', 'ملغاة']].map(([k, l]) => `<button class="pill-toggle ${st.leaveStatus === k ? 'active' : ''}" data-s="${k}">${l}</button>`).join('')}
        </div>
        <select class="select" id="lv-emp" style="max-width:230px" aria-label="تصفية بالموظفة">
          <option value="">كل الموظفات</option>
          ${emps.map((e) => `<option value="${e.id}" ${String(st.leaveEmp) === String(e.id) ? 'selected' : ''}>${esc(e.full_name)}</option>`).join('')}
        </select>
        <div class="toolbar-spacer"></div>
        ${canHrManage ? `<button class="btn btn-primary btn-sm" id="lv-new">${icon('plus', 15)} طلب إجازة جديد</button>` : ''}
      </div>
      ${rows.length ? `<div class="card hr-inner-card"><div class="table-wrap">
        <table class="table hr-table">
          <thead><tr><th>الموظفة</th><th>النوع</th><th>الفترة</th><th>الأيام</th><th>السبب</th><th>الحالة</th><th>المراجعة</th>${canHrManage ? '<th></th>' : ''}</tr></thead>
          <tbody>${rows.map((l) => {
            const pending = l.status === 'pending';
            const canCancel = canHrManage && (pending || l.status === 'approved');
            return `<tr>
              <td><div class="hr-emp-cell">${avatarHtml(l.employee_name, l.employee_color)}<div><div class="cell-main">${esc(l.employee_name)}</div><div class="cell-sub num">${esc(l.employee_code || '')}</div></div></div></td>
              <td><span class="chip">${esc(LEAVE_TYPES[l.leave_type] || l.leave_type)}</span>${l.leave_type === 'unpaid' ? ' <span class="tiny muted">يُخصم من الراتب</span>' : ''}</td>
              <td><div class="cell-main num">${esc(fmtDate(l.start_date))}</div><div class="cell-sub num">${l.start_date === l.end_date ? 'يوم واحد' : 'إلى ' + esc(fmtDate(l.end_date))}</div></td>
              <td class="num">${esc(l.days)} يوم</td>
              <td class="hr-notes-cell">${esc(l.reason || '—')}</td>
              <td>${leavePill(l.status)}</td>
              <td>${l.reviewed_at ? `<div class="cell-sub">${esc(l.reviewer_name || '')} · ${esc(fmtDate(l.reviewed_at))}</div>${l.review_note ? `<div class="small" style="margin-top:2px">${esc(l.review_note)}</div>` : ''}` : '<span class="muted">—</span>'}</td>
              ${canHrManage ? `<td><div class="actions">
                ${pending ? `<button class="btn btn-ghost btn-sm hr-ok" data-lv-act="approve" data-id="${l.id}" title="اعتماد الطلب">${icon('check', 14)} اعتماد</button>
                  <button class="btn btn-ghost btn-sm hr-bad" data-lv-act="reject" data-id="${l.id}" title="رفض الطلب">${icon('x', 14)} رفض</button>` : ''}
                ${canCancel && !pending ? `<button class="btn btn-ghost btn-icon btn-sm" data-lv-cancel="${l.id}" title="إلغاء الإجازة" aria-label="إلغاء الإجازة">${icon('trash', 14)}</button>` : ''}
                ${pending && canCancel ? `<button class="btn btn-ghost btn-icon btn-sm" data-lv-cancel="${l.id}" title="إلغاء الطلب" aria-label="إلغاء الطلب">${icon('trash', 14)}</button>` : ''}
              </div></td>` : ''}
            </tr>`;
          }).join('')}</tbody>
        </table>
      </div></div>` : emptyState('calendar', 'لا توجد طلبات إجازة', 'لم يتم العثور على طلبات مطابقة. يمكنك تسجيل طلب إجازة جديد لأي موظفة.', canHrManage ? `<button class="btn btn-primary btn-sm" id="lv-empty-new">${icon('plus', 15)} طلب إجازة جديد</button>` : '')}`;

    qsa('#lv-status [data-s]', body).forEach((btn) => btn.addEventListener('click', () => { st.leaveStatus = btn.dataset.s; loadLeaves(); }));
    qs('#lv-emp', body)?.addEventListener('change', (e) => { st.leaveEmp = e.currentTarget.value; loadLeaves(); });
    const openNew = () => openLeaveModal({ employees: (hrCache.employees || []).filter((e) => e.is_active), onSaved: loadLeaves });
    qs('#lv-new', body)?.addEventListener('click', openNew);
    qs('#lv-empty-new', body)?.addEventListener('click', openNew);
    qsa('[data-lv-act]', body).forEach((btn) => btn.addEventListener('click', () => {
      const lv = rows.find((x) => x.id === Number(btn.dataset.id));
      if (lv) openLeaveDecision(lv, btn.dataset.lvAct);
    }));
    qsa('[data-lv-cancel]', body).forEach((btn) => btn.addEventListener('click', async () => {
      const lv = rows.find((x) => x.id === Number(btn.dataset.lvCancel));
      if (!lv) return;
      const ok = await confirmDialog({
        title: 'إلغاء الإجازة', danger: true, confirmText: 'إلغاء الإجازة',
        message: `سيتم إلغاء طلب إجازة ${lv.employee_name} (${LEAVE_TYPES[lv.leave_type] || ''}) من ${fmtDate(lv.start_date)} إلى ${fmtDate(lv.end_date)}${lv.status === 'approved' ? '، وسيُحتسب اليوم كيوم عمل عادي' : ''}. هل تريدين المتابعة؟`
      });
      if (!ok) return;
      try { await api.post(`/api/hr/leaves/${lv.id}/cancel`, {}); toast('تم إلغاء الإجازة', 'success'); loadLeaves(); } catch (e) { toastError(e); }
    }));
  }

  function openLeaveDecision(lv, action) {
    const approve = action === 'approve';
    const m = openModal({
      title: approve ? 'اعتماد طلب الإجازة' : 'رفض طلب الإجازة', en: approve ? 'Approve Leave' : 'Reject Leave', size: 'sm',
      body: `<div class="hr-kv">
          <div><span>الموظفة</span><b>${esc(lv.employee_name)}</b></div>
          <div><span>النوع</span><b>${esc(LEAVE_TYPES[lv.leave_type] || lv.leave_type)}</b></div>
          <div><span>الفترة</span><b class="num">${esc(fmtDate(lv.start_date))}${lv.start_date === lv.end_date ? '' : ' – ' + esc(fmtDate(lv.end_date))}</b></div>
          <div><span>أيام العمل</span><b class="num">${esc(lv.days)} يوم</b></div>
          ${lv.reason ? `<div><span>السبب</span><b>${esc(lv.reason)}</b></div>` : ''}
        </div>
        ${approve && lv.leave_type === 'unpaid' ? `<div class="notice mt-12">${icon('info', 16)}<div>إجازة بدون أجر: ستُخصم أيامها من راتب الشهر الحالي (أو الشهر الذي تقع فيه) عند حساب المسير.</div></div>` : ''}
        <div class="field mt-12"><label>${approve ? 'ملاحظة (اختياري)' : 'سبب الرفض (اختياري)'}</label><textarea class="textarea" id="lvd-note" rows="2" placeholder="${approve ? 'مثال: موافقة، نتمنى لك إجازة سعيدة' : 'مثال: ضغط الحجوزات في هذه الفترة'}"></textarea></div>
        <div class="form-error hidden" id="lvd-err"></div>`,
      footer: `<button class="btn btn-ghost" data-close>تراجع</button><button class="btn ${approve ? 'btn-primary' : 'btn-danger'}" id="lvd-save">${icon(approve ? 'check' : 'x', 16)} ${approve ? 'اعتماد الإجازة' : 'رفض الطلب'}</button>`
    });
    const modal = m.el, errEl = qs('#lvd-err', modal);
    qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
    qs('#lvd-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const btn = ev.currentTarget;
      setLoading(btn, true);
      try {
        await api.post(`/api/hr/leaves/${lv.id}/${action}`, { note: qs('#lvd-note', modal).value.trim() });
        toast(approve ? 'تم اعتماد الإجازة' : 'تم رفض طلب الإجازة', 'success');
        m.close();
        loadLeaves();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(btn, false); }
    });
  }

  /* ================= TARGETS ================= */
  let targetData = null;

  async function loadTargets() {
    const body = qs('#hr-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      await ensureEmployees(true);
      targetData = await api.get('/api/hr/targets', { period: st.targetPeriod });
    } catch (e) { failTab(e, 'hr-tg-retry'); return; }
    paintTargets();
  }

  function paintTargets() {
    const body = qs('#hr-body');
    if (!body) return;
    const d = targetData;
    const rows = (d.rows || []).filter((r) => r.is_active || r.target_id || r.revenue > 0);
    const totalTarget = rows.reduce((s, r) => s + Number(r.target_amount || 0), 0);
    const totalRevenue = rows.reduce((s, r) => s + Number(r.revenue || 0), 0);
    const totalBonus = rows.reduce((s, r) => s + Number(r.expected_bonus || 0), 0);
    body.innerHTML = `
      <div class="toolbar">
        <label class="small muted" for="tg-period">الشهر</label>
        ${periodSelect('tg-period', d.period)}
        <div class="toolbar-spacer"></div>
        <span class="chip">${icon('trending-up', 13)} إيراد الفريق <b class="num">${money(totalRevenue)}</b></span>
        <span class="chip">${icon('gift', 13)} حوافز متوقعة <b class="num">${money(totalBonus)}</b></span>
        <button class="btn btn-ghost btn-sm" id="tg-export">${icon('download', 15)} تصدير CSV</button>
        ${canHrManage ? `<button class="btn btn-primary btn-sm" id="tg-add">${icon('plus', 15)} تحديد مستهدف</button>` : ''}
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>المستهدف الشهري يُقارن بإيراد خدمات الموظفة المنفّذة خلال الشهر (بدون المنتجات والباقات). عند تحقيق الإيراد للمستهدف كاملًا يُضاف <b>حافز = قيمة المستهدف × نسبة الحافز</b> تلقائيًا إلى مسير رواتب الشهر.${totalTarget > 0 ? ` إجمالي المستهدفات: <b class="num">${money(totalTarget)}</b> — نسبة التحقيق العامة <b class="num">${close2(totalRevenue / totalTarget * 100)}%</b>.` : ''}</div></div>
      ${rows.length ? `<div class="hr-targets">${rows.map((r) => {
        const pct = r.attainment === null ? null : Number(r.attainment);
        const done = pct !== null && pct >= 100;
        const w = pct === null ? 0 : Math.max(0, Math.min(100, pct));
        const remain = Math.max(0, Number(r.target_amount || 0) - Number(r.revenue || 0));
        return `<div class="tgt-card ${r.is_active ? '' : 'inactive'} ${done ? 'done' : ''}">
          <div class="tgt-head">
            ${avatarHtml(r.full_name, r.color)}
            <div class="grow"><b>${esc(r.full_name)}</b><div class="small muted">${esc(r.title || '')} · <span class="num">${esc(r.code || '')}</span></div></div>
            ${pct === null ? '<span class="pill pill-neutral no-dot">بدون مستهدف</span>' : `<span class="pill pill-${done ? 'green' : pct >= 70 ? 'amber' : 'neutral'}"><span class="num">${pct}%</span></span>`}
          </div>
          <div class="tgt-nums">
            <div><span>الإيراد المحقق</span><b class="num">${money(r.revenue)}</b></div>
            <div><span>المستهدف</span><b class="num">${r.target_amount > 0 ? money(r.target_amount) : '—'}</b></div>
            <div><span>عمولات الشهر</span><b class="num">${money(r.commission)}</b></div>
            <div><span>الحافز المتوقع${r.bonus_rate > 0 ? ` (${esc(r.bonus_rate)}%)` : ''}</span><b class="num gold-txt">${money(r.expected_bonus)}</b></div>
          </div>
          <div class="progress"><span style="width:${w}%"></span></div>
          <div class="tgt-foot">
            <span class="small muted">${r.target_id ? (done ? 'تم تحقيق المستهدف — الحافز مستحق' : `متبقٍ ${money(remain)} لتحقيق المستهدف`) : 'لم يُحدَّد مستهدف لهذا الشهر'}</span>
            ${canHrManage ? `<button class="btn btn-ghost btn-sm" data-tg-edit="${r.employee_id}">${icon(r.target_id ? 'edit' : 'plus', 14)} ${r.target_id ? 'تعديل' : 'تحديد'}</button>` : ''}
          </div>
        </div>`;
      }).join('')}</div>` : emptyState('users', 'لا توجد موظفات', 'أضيفي موظفات من شاشة الفريق أولًا.')}`;

    qs('#tg-period', body)?.addEventListener('change', (e) => { st.targetPeriod = e.currentTarget.value; loadTargets(); });
    qs('#tg-export', body)?.addEventListener('click', exportTargetsCsv);
    qs('#tg-add', body)?.addEventListener('click', () => openTargetModal(null));
    qsa('[data-tg-edit]', body).forEach((btn) => btn.addEventListener('click', () => openTargetModal(Number(btn.dataset.tgEdit))));
  }

  function exportTargetsCsv() {
    if (!targetData) return;
    const rows = [['الموظفة', 'الكود', 'الشهر', 'المستهدف', 'نسبة الحافز %', 'الإيراد المحقق', 'نسبة التحقيق %', 'العمولات', 'الحافز المتوقع']];
    for (const r of targetData.rows) rows.push([r.full_name, r.code || '', targetData.period, r.target_amount, r.bonus_rate, r.revenue, r.attainment ?? '', r.commission, r.expected_bonus]);
    downloadCSV(`royal-beauty-targets-${targetData.period}.csv`, rows);
    toast('تم تجهيز ملف المستهدفات', 'success', 1800);
  }

  function openTargetModal(employeeId) {
    const rows = targetData?.rows || [];
    const row = employeeId ? rows.find((r) => r.employee_id === employeeId) : null;
    const isNew = !row;
    const emps = rows.filter((r) => r.is_active);
    const m = openModal({
      title: isNew ? 'تحديد مستهدف شهري' : `تعديل مستهدف ${row.full_name}`, en: 'Monthly Target',
      subtitle: 'الحافز يُصرف تلقائيًا في مسير الشهر عند تحقيق الإيراد للمستهدف بالكامل',
      body: `<div class="form-grid" style="grid-template-columns:1fr">
        ${isNew
          ? `<div class="field"><label>الموظفة <span class="req">*</span></label><select class="select" id="tg-emp"><option value="">اختاري الموظفة…</option>${emps.map((e) => `<option value="${e.id}">${esc(e.full_name)} — ${esc(e.code || '')}</option>`).join('')}</select></div>`
          : `<div class="field"><label>الموظفة</label><input class="input" value="${esc(row.full_name)} — ${esc(row.code || '')}" disabled></div>`}
        <div class="field"><label>الشهر <span class="req">*</span></label>${periodSelect('tg-m-period', isNew ? (targetData?.period || curPeriod()) : targetData.period)}</div>
        <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>قيمة المستهدف (إيراد خدمات) <span class="req">*</span></label><div class="input-suffix"><input class="input" type="number" id="tg-amount" min="0" step="100" value="${isNew ? '' : Number(row.target_amount || 0)}" placeholder="مثال: 20000"><span>ج.م</span></div></div>
          <div class="field"><label>نسبة الحافز (%)</label><div class="input-suffix"><input class="input" type="number" id="tg-rate" min="0" max="100" step="0.5" value="${isNew ? 5 : Number(row.bonus_rate || 0)}"><span>%</span></div></div>
        </div>
        <div class="small muted" id="tg-preview"></div>
        <div class="notice info">${icon('info', 16)}<div>أمثلة: مستهدف 20,000 ج.م ونسبة 5% يعني حافز 1,000 ج.م عند تحقيق إيراد 20,000 ج.م أو أكثر. المستهدف 0 يعني إلغاء الحافز مع إبقاء السجل.</div></div>
        <div class="form-error hidden" id="tg-err"></div>
      </div>`,
      footer: `${!isNew && row.target_id ? `<button class="btn btn-ghost hr-bad" id="tg-del" style="margin-inline-end:auto">${icon('trash', 15)} إزالة المستهدف</button>` : ''}<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="tg-save">${icon('check', 16)} حفظ المستهدف</button>`
    });
    const modal = m.el, errEl = qs('#tg-err', modal);
    const err = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
    const preview = () => {
      const a = Number(qs('#tg-amount', modal).value || 0), r = Number(qs('#tg-rate', modal).value || 0);
      qs('#tg-preview', modal).innerHTML = a > 0 && r > 0 ? `الحافز عند تحقيق المستهدف: <b class="num">${money(close2(a * r / 100))}</b>` : '';
    };
    qs('#tg-amount', modal).addEventListener('input', preview);
    qs('#tg-rate', modal).addEventListener('input', preview);
    preview();
    qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
    qs('#tg-del', modal)?.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'إزالة المستهدف', message: `سيتم حذف مستهدف ${row.full_name} لشهر ${periodLabel(targetData.period)}. لن يُصرف حافز مستهدف لهذا الشهر.`, confirmText: 'إزالة المستهدف', danger: true });
      if (!ok) return;
      try {
        await api.del(`/api/hr/targets/${row.target_id}`);
        toast('تمت إزالة المستهدف', 'success');
        m.close();
        loadTargets();
      } catch (e) { err(e.message); }
    });
    qs('#tg-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      if (isNew) {
        const v = Number(qs('#tg-emp', modal).value || 0);
        if (!v) { err('اختاري الموظفة أولًا.'); return; }
      }
      const period = qs('#tg-m-period', modal).value;
      const target_amount = Number(qs('#tg-amount', modal).value);
      const bonus_rate = Number(qs('#tg-rate', modal).value || 0);
      if (!Number.isFinite(target_amount) || target_amount < 0) { err('أدخلي قيمة مستهدف صحيحة (0 أو أكثر).'); return; }
      if (!Number.isFinite(bonus_rate) || bonus_rate < 0 || bonus_rate > 100) { err('نسبة الحافز لازم تكون بين 0 و100.'); return; }
      const btn = ev.currentTarget;
      setLoading(btn, true, 'جارٍ الحفظ…');
      try {
        await api.post('/api/hr/targets', {
          employee_id: isNew ? Number(qs('#tg-emp', modal).value) : row.employee_id,
          period, target_amount, bonus_rate
        });
        toast('تم حفظ المستهدف', 'success');
        m.close();
        st.targetPeriod = period;
        loadTargets();
      } catch (e) { err(e.message); setLoading(btn, false); }
    });
  }

  /* ================= ADJUSTMENTS ================= */
  let adjRows = null;

  async function loadAdjustments() {
    const body = qs('#hr-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      await ensureEmployees(true);
      const params = {};
      if (st.adjPeriod) params.period = st.adjPeriod;
      if (st.adjStatus !== 'all') params.status = st.adjStatus;
      adjRows = await api.get('/api/hr/adjustments', params);
    } catch (e) { failTab(e, 'hr-adj-retry'); return; }
    paintAdjustments();
  }

  function paintAdjustments() {
    const body = qs('#hr-body');
    if (!body) return;
    const rows = adjRows || [];
    const emps = (hrCache.employees || []).filter((e) => e.is_active);
    body.innerHTML = `
      <div class="toolbar">
        <label class="small muted" for="adj-period">الشهر</label>
        <select class="select" id="adj-period" style="max-width:210px">
          <option value="" ${st.adjPeriod === '' ? 'selected' : ''}>كل الشهور</option>
          ${periodOptions(11).map((p) => `<option value="${p}" ${p === st.adjPeriod ? 'selected' : ''}>${esc(periodLabel(p))}${p === curPeriod() ? ' — الشهر الحالي' : ''}</option>`).join('')}
        </select>
        <div class="cal-status-pills" id="adj-status">
          ${[['all', 'الكل'], ['pending', 'قيد التطبيق'], ['applied', 'مُطبَّق']].map(([k, l]) => `<button class="pill-toggle ${st.adjStatus === k ? 'active' : ''}" data-s="${k}">${l}</button>`).join('')}
        </div>
        <div class="toolbar-spacer"></div>
        ${canPayManage ? `<button class="btn btn-primary btn-sm" id="adj-add">${icon('plus', 15)} إضافة بدل / خصم / سلفة</button>` : ''}
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>البدلات والخصومات والسلف تُضاف كـ«قيد التطبيق» وتُدرج تلقائيًا في مسير الشهر. بمجرد اعتماد المسير تُقفل الإضافة أو الحذف، وعند الصرف تتحول إلى «مُطبَّق».</div></div>
      ${rows.length ? `<div class="card hr-inner-card"><div class="table-wrap">
        <table class="table hr-table">
          <thead><tr><th>الموظفة</th><th>النوع</th><th>المبلغ</th><th>السبب</th><th>الشهر</th><th>الحالة</th><th>أُضيف بواسطة</th>${canPayManage ? '<th></th>' : ''}</tr></thead>
          <tbody>${rows.map((a) => {
            const k = ADJ_KINDS[a.kind] || [a.kind, 'neutral', ''];
            return `<tr>
              <td><div class="hr-emp-cell">${avatarHtml(a.employee_name, a.employee_color)}<div><div class="cell-main">${esc(a.employee_name)}</div><div class="cell-sub num">${esc(a.employee_code || '')}</div></div></div></td>
              <td><span class="pill pill-${k[1]} no-dot">${esc(k[0])}</span></td>
              <td class="num"><b class="${a.kind === 'bonus' ? 'green-txt' : 'red-txt'}">${k[2]} ${money(a.amount)}</b></td>
              <td class="hr-notes-cell">${esc(a.reason || '—')}</td>
              <td class="num">${esc(periodLabel(a.period))}</td>
              <td>${adjStatusPill(a.status)}</td>
              <td><div class="cell-sub">${esc(a.created_by_name || '—')} · ${esc(fmtDate(a.created_at))}</div></td>
              ${canPayManage ? `<td><div class="actions">${a.status === 'pending' ? `<button class="btn btn-ghost btn-icon btn-sm" data-adj-del="${a.id}" title="حذف" aria-label="حذف">${icon('trash', 14)}</button>` : ''}</div></td>` : ''}
            </tr>`;
          }).join('')}</tbody>
        </table>
      </div></div>` : emptyState('wallet', 'لا توجد بدلات أو خصومات', 'لم يتم العثور على بدلات أو خصومات أو سلف مطابقة للفلاتر.', canPayManage ? `<button class="btn btn-primary btn-sm" id="adj-empty-add">${icon('plus', 15)} إضافة بدل / خصم / سلفة</button>` : '')}`;

    qs('#adj-period', body)?.addEventListener('change', (e) => { st.adjPeriod = e.currentTarget.value; loadAdjustments(); });
    qsa('#adj-status [data-s]', body).forEach((btn) => btn.addEventListener('click', () => { st.adjStatus = btn.dataset.s; loadAdjustments(); }));
    qs('#adj-add', body)?.addEventListener('click', () => openAdjustmentModal(emps));
    qs('#adj-empty-add', body)?.addEventListener('click', () => openAdjustmentModal(emps));
    qsa('[data-adj-del]', body).forEach((btn) => btn.addEventListener('click', async () => {
      const a = rows.find((x) => x.id === Number(btn.dataset.adjDel));
      if (!a) return;
      const ok = await confirmDialog({ title: 'حذف البدل / الخصم', danger: true, confirmText: 'حذف',
        message: `سيتم حذف ${ADJ_KINDS[a.kind]?.[0] || a.kind} بمبلغ ${money(a.amount)} للموظفة ${a.employee_name} (${periodLabel(a.period)}). هل تريدين المتابعة؟` });
      if (!ok) return;
      try { await api.del(`/api/hr/adjustments/${a.id}`); toast('تم الحذف', 'success'); loadAdjustments(); } catch (e) { toastError(e); loadAdjustments(); }
    }));
  }

  function openAdjustmentModal(emps) {
    const defPeriod = st.adjPeriod || curPeriod();
    const m = openModal({
      title: 'إضافة بدل / خصم / سلفة', en: 'Payroll Adjustment',
      subtitle: 'تُطبَّق تلقائيًا على مسير الشهر المحدد في حال كان مسودة',
      body: `<div class="form-grid" style="grid-template-columns:1fr">
        <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>الموظفة <span class="req">*</span></label><select class="select" id="aj-emp"><option value="">اختاري الموظفة…</option>${emps.map((e) => `<option value="${e.id}">${esc(e.full_name)} — ${esc(e.code || '')}</option>`).join('')}</select></div>
          <div class="field"><label>النوع <span class="req">*</span></label><select class="select" id="aj-kind">
            <option value="bonus">حافز / مكافأة (+ يُضاف للراتب)</option>
            <option value="deduction">خصم (− يُخصم من الراتب)</option>
            <option value="advance">سلفة (− تُخصم من الراتب)</option>
          </select></div>
        </div>
        <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
          <div class="field"><label>الشهر <span class="req">*</span></label>${periodSelect('aj-period', defPeriod)}</div>
          <div class="field"><label>المبلغ <span class="req">*</span></label><div class="input-suffix"><input class="input" type="number" id="aj-amount" min="1" step="10" placeholder="مثال: 500"><span>ج.م</span></div></div>
        </div>
        <div class="field"><label>السبب <span class="req">*</span></label><textarea class="textarea" id="aj-reason" rows="2" placeholder="مثال: مكافأة تحقيق المستهدف / سلفة شخصية / خصم تأخير"></textarea></div>
        <div class="notice info">${icon('info', 16)}<div>لا يمكن إضافة أو حذف بدلات لشهر تم اعتماد مسيره أو صرفه. إذا كان للشهر مسودة فسيُعاد حسابها فورًا.</div></div>
        <div class="form-error hidden" id="aj-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="aj-save">${icon('check', 16)} إضافة</button>`
    });
    const modal = m.el, errEl = qs('#aj-err', modal);
    const err = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
    qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
    qs('#aj-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const employee_id = Number(qs('#aj-emp', modal).value || 0);
      const kind = qs('#aj-kind', modal).value;
      const period = qs('#aj-period', modal).value;
      const amount = Number(qs('#aj-amount', modal).value);
      const reason = qs('#aj-reason', modal).value.trim();
      if (!employee_id) { err('اختاري الموظفة أولًا.'); return; }
      if (!Number.isFinite(amount) || amount <= 0) { err('أدخلي مبلغًا أكبر من صفر.'); return; }
      if (!reason) { err('اكتبي سبب البدل أو الخصم.'); return; }
      const btn = ev.currentTarget;
      setLoading(btn, true, 'جارٍ الإضافة…');
      try {
        await api.post('/api/hr/adjustments', { employee_id, period, kind, amount, reason });
        toast('تمت إضافة البند — سيظهر في مسير الشهر', 'success');
        m.close();
        st.adjPeriod = period;
        loadAdjustments();
      } catch (e) { err(e.message); setLoading(btn, false); }
    });
  }

  /* ================= PAYROLL ================= */
  let runs = null;

  async function loadPayroll() {
    const body = qs('#hr-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      runs = await api.get('/api/hr/payroll');
    } catch (e) { failTab(e, 'hr-pr-retry'); return; }
    paintPayroll();
  }

  function paintPayroll() {
    const body = qs('#hr-body');
    if (!body) return;
    const list = runs || [];
    body.innerHTML = `
      <div class="toolbar">
        <div class="hr-newrun">
          <label class="small muted" for="pr-period">شهر مسير جديد</label>
          ${periodSelect('pr-period', st.newRunPeriod)}
          ${canPayManage ? `<button class="btn btn-primary btn-sm" id="pr-create">${icon('plus', 15)} إنشاء مسير رواتب</button>` : ''}
        </div>
        <div class="toolbar-spacer"></div>
        ${canPayManage ? '' : `<span class="small muted">إعداد المسير متاح للمحاسبة والإدارة</span>`}
        <button class="btn btn-ghost btn-sm" id="pr-export">${icon('download', 15)} تصدير المسيرات CSV</button>
      </div>
      <div class="notice info mb-16">${icon('info', 16)}<div>دورة المسير: <b>مسودة</b> (تتحدث تلقائيًا مع الحضور والمستهدفات والبدلات) ← <b>اعتماد</b> (يقفل تعديلات الشهر) ← <b>صرف</b> (يسجّل مصروف «رواتب وأجور» في الخزنة ويطبّق البدلات). يُنشأ مسير واحد فقط لكل شهر.</div></div>
      ${list.length ? `<div class="hr-runs">${list.map((r) => {
        const totalDed = close2(Number(r.total_deduction) + Number(r.total_advance) + Number(r.total_absence_deduction));
        return `<div class="run-card ${r.status}">
          <div class="run-head">
            <div class="run-period"><div class="rp-month">${esc(periodLabel(r.period))}</div><div class="small muted num">${esc(fmtDate(r.period_from))} – ${esc(fmtDate(r.period_to))}</div></div>
            ${runStatusPill(r.status)}
            <div class="toolbar-spacer"></div>
            <div class="run-net"><span>صافي المسير</span><b class="num">${money(r.total_net)}</b></div>
          </div>
          <div class="run-meta">
            <span class="chip">${icon('users', 12)} ${esc(r.payslip_count)} قسيمة</span>
            <span class="chip">${icon('dollar', 12)} أساسي ${money(r.total_base)}</span>
            <span class="chip">${icon('percent', 12)} عمولات ${money(r.total_commission)}</span>
            <span class="chip">${icon('gift', 12)} حوافز ${money(r.total_bonus)}</span>
            <span class="chip">${icon('minus', 12)} استقطاعات ${money(totalDed)}</span>
          </div>
          <div class="run-foot">
            <span class="small muted">أُنشئ ${esc(fmtDateTime(r.created_at))}${r.created_by_name ? ' · ' + esc(r.created_by_name) : ''}${r.approved_at ? ` · اعتماد ${esc(fmtDate(r.approved_at))}` : ''}${r.status === 'paid' ? ` · صُرف ${esc(fmtDateTime(r.paid_at))} (${esc(METHODS[r.payment_method] || r.payment_method || '')})` : ''}</span>
            <button class="btn btn-ghost btn-sm" data-run-open="${r.id}">${icon('eye', 14)} عرض التفاصيل</button>
          </div>
        </div>`;
      }).join('')}</div>` : emptyState('dollar', 'لا توجد مسيرات رواتب بعد', 'ابدئي بإنشاء مسير الشهر الحالي — سيُحسب تلقائيًا من الرواتب الأساسية والعمولات والحوافز والاستقطاعات.', canPayManage ? `<button class="btn btn-primary btn-sm" id="pr-empty-create">${icon('plus', 15)} إنشاء مسير ${esc(periodLabel(curPeriod()))}</button>` : '')}`;

    qs('#pr-period', body)?.addEventListener('change', (e) => { st.newRunPeriod = e.currentTarget.value; });
    qs('#pr-create', body)?.addEventListener('click', () => createRun(st.newRunPeriod));
    qs('#pr-empty-create', body)?.addEventListener('click', () => createRun(curPeriod()));
    qs('#pr-export', body)?.addEventListener('click', exportRunsCsv);
    qsa('[data-run-open]', body).forEach((btn) => btn.addEventListener('click', () => openRunDrawer(Number(btn.dataset.runOpen))));
  }

  function exportRunsCsv() {
    const rows = [['الشهر', 'من', 'إلى', 'الحالة', 'عدد القسائم', 'إجمالي الأساسي', 'إجمالي العمولات', 'إجمالي الحوافز', 'إجمالي الخصومات', 'إجمالي السلف', 'خصم الغياب', 'صافي المسير', 'أنشئ بواسطة', 'تاريخ الإنشاء', 'تاريخ الاعتماد', 'تاريخ الصرف', 'طريقة الصرف']];
    for (const r of runs || []) rows.push([periodLabel(r.period), r.period_from, r.period_to, RUN_STATUS[r.status]?.[0] || r.status, r.payslip_count, r.total_base, r.total_commission, r.total_bonus, r.total_deduction, r.total_advance, r.total_absence_deduction, r.total_net, r.created_by_name || '', r.created_at || '', r.approved_at || '', r.paid_at || '', METHODS[r.payment_method] || '']);
    downloadCSV(`royal-beauty-payroll-runs-${todayStr()}.csv`, rows);
    toast('تم تجهيز ملف المسيرات', 'success', 1800);
  }

  async function createRun(period) {
    if (!period) return;
    try {
      const d = await api.post('/api/hr/payroll', { period });
      toast(`تم إنشاء مسودة مسير ${periodLabel(period)}`, 'success');
      await loadPayroll();
      openRunDrawer(d.run.id);
    } catch (e) {
      if (e.code === 'payroll_exists' && e.details?.run_id) {
        toast('يوجد مسير رواتب لهذا الشهر بالفعل — تم فتحه', 'info');
        await loadPayroll();
        openRunDrawer(e.details.run_id);
      } else {
        toastError(e);
      }
    }
  }

  async function openRunDrawer(id) {
    let d;
    try { d = await api.get(`/api/hr/payroll/${id}`); } catch (e) { toastError(e); return; }
    const run = d.run, items = d.items || [];
    const stt = RUN_STATUS[run.status] || [run.status, 'neutral'];
    const totalDed = close2(Number(run.total_deduction) + Number(run.total_advance) + Number(run.total_absence_deduction));
    const bannerText = run.status === 'draft'
      ? 'الأرقام تتحدث تلقائيًا مع أي تعديل في الحضور أو المستهدفات أو البدلات. الاعتماد يقفل تعديلات هذا الشهر.'
      : run.status === 'approved'
        ? 'تم قفل البدلات والخصومات والمستهدفات لهذا الشهر. يمكن صرف المسير أو إعادته إلى مسودة قبل الصرف.'
        : `تم تسجيل مصروف «رواتب وأجور» في الخزنة${run.expense_id ? ` (مصروف #${run.expense_id})` : ''} وتطبيق البدلات على المسير.`;

    const bodyHtml = `
      <div class="hr-run-banner ${run.status}">
        ${icon(run.status === 'paid' ? 'check-circle' : run.status === 'approved' ? 'lock' : 'edit', 17)}
        <div><b>${esc(stt[0])}</b> — ${esc(bannerText)}</div>
      </div>
      <div class="hr-tot-grid">
        <div><span>إجمالي الأساسي</span><b class="num">${money(run.total_base)}</b></div>
        <div><span>العمولات</span><b class="num">${money(run.total_commission)}</b></div>
        <div><span>الحوافز</span><b class="num">${money(run.total_bonus)}</b></div>
        <div><span>خصومات ${Number(run.total_deduction) > 0 ? `<small>(خصم ${money(run.total_deduction)})</small>` : ''}</span><b class="num">${money(run.total_deduction)}</b></div>
        <div><span>السلف</span><b class="num">${money(run.total_advance)}</b></div>
        <div><span>خصم الغياب</span><b class="num">${money(run.total_absence_deduction)}</b></div>
        <div class="grand"><span>صافي المسير · ${esc(run.payslip_count)} قسيمة</span><b class="num">${money(run.total_net)}</b></div>
      </div>
      <div class="hr-meta-lines">
        <div><span>أُنشئ بواسطة</span><b>${esc(run.created_by_name || '—')} · ${esc(fmtDateTime(run.created_at))}</b></div>
        ${run.approved_at ? `<div><span>الاعتماد</span><b>${esc(run.approved_by_name || '—')} · ${esc(fmtDateTime(run.approved_at))}</b></div>` : ''}
        ${run.paid_at ? `<div><span>الصرف</span><b>${esc(run.paid_by_name || '—')} · ${esc(fmtDateTime(run.paid_at))} · ${esc(METHODS[run.payment_method] || run.payment_method || '')}</b></div>` : ''}
        ${run.notes ? `<div><span>ملاحظات</span><b>${esc(run.notes)}</b></div>` : ''}
      </div>
      <div class="hr-sec-head" style="margin-top:16px">
        <div><h3>${icon('users', 16)} قسائم الموظفات</h3><div class="small muted">اضغطي على «قسيمة» لطباعة قسيمة الراتب</div></div>
        <div class="hr-sec-tools">
          <button class="btn btn-ghost btn-sm" id="hr-run-csv">${icon('download', 14)} CSV</button>
          <button class="btn btn-ghost btn-sm" id="hr-run-print">${icon('print', 14)} طباعة المسير</button>
        </div>
      </div>
      <div class="card hr-inner-card">
        <div class="table-wrap">
          <table class="table hr-table hr-items">
            <thead><tr><th>الموظفة</th><th>الأساسي</th><th>العمولات</th><th>الحوافز</th><th>خصومات وسلف</th><th>خصم غياب</th><th>الصافي</th><th></th></tr></thead>
            <tbody>${items.length ? items.map((it) => `<tr>
              <td>
                <div class="hr-emp-cell">${avatarHtml(it.employee_name, it.employee_color)}<div><div class="cell-main">${esc(it.employee_name)}</div><div class="cell-sub">${esc(it.employee_code || '')}${Number(it.target_amount) > 0 ? ` · مستهدف: إيراد <span class="num">${money(it.revenue, false)}</span> / <span class="num">${money(it.target_amount, false)}</span>${it.target_attainment !== null ? ` (<span class="num">${esc(it.target_attainment)}%</span>)` : ''}` : ''}</div></div></div>
              </td>
              <td class="num">${money(it.base_salary, false)}</td>
              <td class="num">${money(it.commission, false)}</td>
              <td class="num">${money(it.bonus, false)}</td>
              <td class="num">${Number(it.deduction) + Number(it.advance) > 0 ? `− ${money(close2(Number(it.deduction) + Number(it.advance)), false)}` : '—'}</td>
              <td class="num">${Number(it.absence_deduction) > 0 ? `− ${money(it.absence_deduction, false)}<div class="cell-sub">${esc(it.absence_days)} يوم غياب</div>` : (Number(it.absence_days) > 0 ? `<span class="cell-sub">${esc(it.absence_days)} يوم بدون خصم</span>` : '—')}</td>
              <td class="num"><b>${money(it.net_pay, false)}</b></td>
              <td><button class="btn btn-ghost btn-sm" data-slip-print="${it.employee_id}" title="طباعة قسيمة الراتب">${icon('print', 14)} قسيمة</button></td>
            </tr>`).join('') : `<tr><td colspan="8">${emptyState('users', 'لا توجد قسائم', '')}</td></tr>`}</tbody>
          </table>
        </div>
      </div>`;

    const footBtns = [];
    if (run.status === 'draft') {
      if (canPayManage) {
        footBtns.push(`<button class="btn btn-ghost" data-run-act="refresh">${icon('refresh', 15)} تحديث الحسابات</button>`);
        footBtns.push(`<button class="btn btn-ghost hr-bad" data-run-act="delete">${icon('trash', 15)} حذف المسودة</button>`);
      }
      if (canPayApprove) footBtns.push(`<button class="btn btn-primary" data-run-act="approve">${icon('check-circle', 16)} اعتماد المسير</button>`);
    } else if (run.status === 'approved' && canPayApprove) {
      footBtns.push(`<button class="btn btn-ghost" data-run-act="revert">${icon('refresh', 15)} إعادة إلى مسودة</button>`);
      footBtns.push(`<button class="btn btn-primary" data-run-act="pay">${icon('wallet', 16)} صرف الرواتب</button>`);
    }
    const dr = openDrawer({
      title: `مسير رواتب ${periodLabel(run.period)}`, subtitle: `${fmtDate(run.period_from)} – ${fmtDate(run.period_to)} · ${stt[0]}`,
      wide: true, body: bodyHtml, footer: footBtns.length ? footBtns.join('') : ''
    });
    const root = dr.el;

    qs('#hr-run-csv', root)?.addEventListener('click', () => {
      const rows = [['الموظفة', 'الكود', 'الأساسي', 'العمولات', 'الحوافز', 'خصومات', 'سلف', 'أيام الغياب', 'خصم الغياب', 'المستهدف', 'الإيراد المحقق', 'نسبة التحقيق %', 'الصافي']];
      for (const it of items) rows.push([it.employee_name, it.employee_code || '', it.base_salary, it.commission, it.bonus, it.deduction, it.advance, it.absence_days, it.absence_deduction, it.target_amount, it.revenue, it.target_attainment ?? '', it.net_pay]);
      rows.push([]);
      rows.push(['الإجمالي', '', run.total_base, run.total_commission, run.total_bonus, run.total_deduction, run.total_advance, '', run.total_absence_deduction, '', '', '', run.total_net]);
      downloadCSV(`royal-beauty-payroll-${run.period}.csv`, rows);
      toast('تم تجهيز ملف المسير', 'success', 1800);
    });
    qs('#hr-run-print', root)?.addEventListener('click', () => printRunSheet(d));
    qsa('[data-slip-print]', root).forEach((btn) => btn.addEventListener('click', () => {
      const it = items.find((x) => x.employee_id === Number(btn.dataset.slipPrint));
      if (it) printHtml(payslipPaper(run, it));
    }));

    const reopen = async () => { await loadPayroll(); openRunDrawer(id); };
    qs('[data-run-act="refresh"]', root)?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      setLoading(btn, true, 'جارٍ التحديث…');
      try {
        await api.post(`/api/hr/payroll/${id}/refresh`, {});
        toast('تم تحديث حسابات المسودة', 'success');
        dr.close();
        await reopen();
      } catch (e) { toastError(e); setLoading(btn, false); }
    });
    qs('[data-run-act="approve"]', root)?.addEventListener('click', async () => {
      dr.close();
      const ok = await confirmDialog({
        title: 'اعتماد مسير الرواتب', en: 'Approve Payroll', confirmText: 'اعتماد المسير',
        message: `سيتم اعتماد مسير ${periodLabel(run.period)} بصافي ${money(run.total_net)} لعدد ${run.payslip_count} قسيمة. بعد الاعتماد تُقفل البدلات والخصومات والمستهدفات لهذا الشهر. هل تريدين المتابعة؟`
      });
      if (!ok) { openRunDrawer(id); return; }
      try {
        await api.post(`/api/hr/payroll/${id}/approve`, {});
        toast('تم اعتماد مسير الرواتب', 'success');
        await reopen();
      } catch (e) { toastError(e); await loadPayroll(); openRunDrawer(id); }
    });
    qs('[data-run-act="revert"]', root)?.addEventListener('click', async () => {
      dr.close();
      const ok = await confirmDialog({
        title: 'إعادة المسير إلى مسودة', en: 'Revert Payroll', confirmText: 'إعادة إلى مسودة',
        message: `سيتم إرجاع مسير ${periodLabel(run.period)} إلى مسودة وإتاحة تعديل البدلات والخصومات والمستهدفات مرة أخرى. هل تريدين المتابعة؟`
      });
      if (!ok) { openRunDrawer(id); return; }
      try {
        await api.post(`/api/hr/payroll/${id}/revert`, {});
        toast('تم إرجاع المسير إلى مسودة', 'success');
        await reopen();
      } catch (e) { toastError(e); await loadPayroll(); openRunDrawer(id); }
    });
    qs('[data-run-act="pay"]', root)?.addEventListener('click', () => {
      dr.close();
      openPayModal(run, async () => { await loadPayroll(); openRunDrawer(id); });
    });
    qs('[data-run-act="delete"]', root)?.addEventListener('click', async () => {
      dr.close();
      const ok = await confirmDialog({
        title: 'حذف مسودة المسير', en: 'Delete Draft', confirmText: 'حذف المسودة', danger: true,
        message: `سيتم حذف مسودة مسير ${periodLabel(run.period)} نهائيًا. يمكنك إنشاء مسير جديد لنفس الشهر لاحقًا. هل تريدين المتابعة؟`
      });
      if (!ok) { openRunDrawer(id); return; }
      try {
        await api.del(`/api/hr/payroll/${id}`);
        toast('تم حذف المسودة', 'success');
        await loadPayroll();
      } catch (e) { toastError(e); await loadPayroll(); openRunDrawer(id); }
    });
  }

  function openPayModal(run, onDone) {
    const m = openModal({
      title: `صرف مسير ${periodLabel(run.period)}`, en: 'Pay Payroll', size: 'sm',
      subtitle: 'سيُسجَّل صافي المسير كمصروف «رواتب وأجور» في الخزنة',
      body: `<div class="hr-kv">
          <div><span>صافي المسير</span><b class="num">${money(run.total_net)}</b></div>
          <div><span>عدد القسائم</span><b class="num">${esc(run.payslip_count)}</b></div>
          <div><span>المعتمد بواسطة</span><b>${esc(run.approved_by_name || '—')}</b></div>
        </div>
        <div class="field mt-12"><label>طريقة الصرف <span class="req">*</span></label><select class="select" id="pay-method">
          <option value="cash">نقدي — من الخزنة المفتوحة</option>
          <option value="transfer">تحويل بنكي / إنستاباي</option>
          <option value="wallet">محفظة إلكترونية</option>
          <option value="card">بطاقة</option>
        </select></div>
        <div class="notice mt-12">${icon('info', 16)}<div>الصرف النقدي يتطلب وجود خزنة مفتوحة حاليًا، وسيُخصم المبلغ من النقدية المتوقعة عند الإقفال. البدلات والخصومات المعلّقة لهذا الشهر ستُعلَّم كمُطبَّقة، ولا يمكن التراجع عن الصرف.</div></div>
        <div class="form-error hidden mt-12" id="pay-err"></div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="pay-save">${icon('wallet', 16)} تأكيد الصرف</button>`
    });
    const modal = m.el, errEl = qs('#pay-err', modal);
    qs('.modal-foot [data-close]', modal).addEventListener('click', () => m.close());
    qs('#pay-save', modal).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const btn = ev.currentTarget;
      setLoading(btn, true, 'جارٍ الصرف…');
      try {
        await api.post(`/api/hr/payroll/${run.id}/pay`, { method: qs('#pay-method', modal).value });
        toast('تم صرف الرواتب وتسجيل المصروف في الخزنة', 'success');
        m.close();
        onDone?.();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(btn, false); }
    });
  }
}

/* ================= SELF-SERVICE (specialists) ================= */
async function renderSelf(root) {
  root.innerHTML = `${pageHead('حضوري وراتبي', 'تسجيل الحضور والانصراف، متابعة مستهدف الشهر وعمولاتك، طلبات الإجازة وقسائم الرواتب.', '', 'My HR')}
    <div id="self-root">${loadingBlock()}</div>`;
  let data = null;

  async function load() {
    const box = qs('#self-root', root);
    if (!box) return;
    box.innerHTML = loadingBlock();
    try { data = await api.get('/api/hr/me'); } catch (e) {
      box.innerHTML = errorBlock(e.message, 'self-retry');
      qs('#self-retry', box)?.addEventListener('click', load);
      return;
    }
    paint();
    startClock();
  }

  function startClock() {
    if (clockTimer) clearInterval(clockTimer);
    const tick = () => {
      const c = document.getElementById('hr-clock');
      if (!c) { clearInterval(clockTimer); clockTimer = null; return; }
      const d = new Date();
      c.textContent = `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
    };
    tick();
    clockTimer = setInterval(tick, 1000);
  }

  function paint() {
    const box = qs('#self-root', root);
    if (!box) return;
    const emp = data.employee, t = data.today, rec = t.record, shift = t.shift;
    const hasIn = !!rec?.check_in, hasOut = !!rec?.check_out;
    const m = data.month || {};
    const tg = data.target;
    const leaves = data.leaves || [];
    const payslips = data.payslips || [];
    const today = todayStr();
    const targetPct = tg && tg.attainment !== null ? Number(tg.attainment) : null;
    const w = targetPct === null ? 0 : Math.max(0, Math.min(100, targetPct));

    box.innerHTML = `
      <div class="hr-self-grid">
        <div class="card hr-clock-card">
          <div class="card-body">
            <div class="hr-clock-top">
              <span class="pill pill-dark no-dot">${icon('clock', 13)} اليوم</span>
              <span class="small muted">${esc(fmtDate(t.date))}</span>
              <div class="toolbar-spacer"></div>
              <span class="small muted">${esc(emp.full_name)} · <span class="num">${esc(emp.code || '')}</span></span>
            </div>
            <div class="hr-clock" id="hr-clock">--:--:--</div>
            <div class="hr-shift-line">${shift ? `شيفت اليوم: <b class="num">${esc(to12h(shift.start_time))} – ${esc(to12h(shift.end_time))}</b>` : 'لا يوجد شيفت مجدول اليوم'}</div>
            ${t.leave ? `<div class="notice info mt-12">${icon('info', 16)}<div>لديكِ إجازة معتمدة اليوم (${esc(LEAVE_TYPES[t.leave.leave_type] || '')}) من ${esc(fmtDate(t.leave.start_date))} إلى ${esc(fmtDate(t.leave.end_date))}.</div></div>` : ''}
            <div class="hr-today-times">
              <div><span>تسجيل الحضور</span><b class="num ${hasIn ? '' : 'muted'}">${hasIn ? esc(to12h(rec.check_in)) : '—'}</b></div>
              <div><span>تسجيل الانصراف</span><b class="num ${hasOut ? '' : 'muted'}">${hasOut ? esc(to12h(rec.check_out)) : '—'}</b></div>
              <div><span>حالة اليوم</span>${rec ? statusPill(rec.status, ATT_STATUS) : (t.leave ? '<span class="pill pill-blue">إجازة</span>' : '<span class="pill pill-neutral no-dot">لم يُسجّل</span>')}</div>
            </div>
            ${rec && Number(rec.late_minutes) > 0 ? `<div class="small hr-late-note">${icon('alert', 14)} تسجيلك متأخر <b class="num">${esc(rec.late_minutes)}</b> دقيقة عن بداية الشيفت.</div>` : ''}
            <div class="hr-clock-actions">
              ${t.leave ? '' : !hasIn
                ? `<button class="btn btn-primary btn-lg" id="clk-in">${icon('clock', 17)} تسجيل الحضور</button>`
                : !hasOut
                  ? `<button class="btn btn-primary btn-lg" id="clk-out">${icon('clock', 17)} تسجيل الانصراف</button>`
                  : `<div class="notice success">${icon('check-circle', 16)}<div>تم تسجيل حضورك وانصرافك اليوم — شكرًا لكِ.</div></div>`}
            </div>
            <div class="hr-month-stats">
              <div class="hr-ms-head">ملخص ${esc(periodLabel(data.period))}</div>
              <div class="hr-ms-grid">
                <div><b class="num">${esc(m.present_days || 0)}</b><span>أيام حضور</span></div>
                <div><b class="num">${esc(m.late_days || 0)}</b><span>مرات تأخير</span></div>
                <div><b class="num">${esc(m.absent_days || 0)}</b><span>أيام غياب</span></div>
                <div><b class="num">${esc(m.leave_days || 0)}</b><span>أيام إجازة</span></div>
              </div>
            </div>
          </div>
        </div>

        <div class="card hr-target-card">
          <div class="card-head"><div><h3>مستهدف ${esc(periodLabel(data.period))} <span class="en">Monthly Target</span></h3><div class="sub">إيراد خدماتك المنفّذة خلال الشهر الحالي</div></div></div>
          <div class="card-body">
            ${tg ? `
              <div class="hr-target-big">
                <div><b class="num">${money(tg.revenue)}</b><span>من مستهدف ${money(tg.target_amount)}</span></div>
                <span class="hr-pct num">${targetPct === null ? '—' : esc(targetPct) + '%'}</span>
              </div>
              <div class="progress"><span style="width:${w}%"></span></div>
              <div class="hr-target-rows">
                <div><span>${icon('percent', 14)} عمولات الشهر</span><b class="num">${money(tg.commission)}</b></div>
                <div><span>${icon('gift', 14)} حافز المستهدف (${esc(tg.bonus_rate)}%)</span><b class="num gold-txt">${money(tg.expected_bonus)}</b></div>
              </div>
              <div class="hr-target-note">${targetPct !== null && targetPct >= 100
                ? `${icon('check-circle', 14)} تحقّق المستهدف — الحافز مستحق مع مسير هذا الشهر.`
                : `${icon('trending-up', 14)} متبقٍ ${money(Math.max(0, Number(tg.target_amount || 0) - Number(tg.revenue || 0)))} لتحقيق المستهدف والحافز.`}</div>
              <div class="hr-target-foot small muted">الراتب الأساسي: <b class="num">${money(emp.base_salary)}</b> · الحافز = المستهدف × النسبة عند تحقيق الإيراد بالكامل.</div>
            ` : `<div class="empty" style="padding:20px 8px"><div class="empty-icon">${icon('trending-up', 22)}</div><h4>لا يوجد مستهدف لهذا الشهر</h4><div class="small">يمكن للمدير تحديد مستهدف شهري لكِ، وعندها ستظهر هنا نسبة تحقيقه وحافزه المتوقع.</div></div>`}
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>قسائم رواتبي <span class="en">Payslips</span></h3><div class="sub">المسيرات المعتمدة والمصروفة</div></div></div>
          <div class="card-body">
            ${payslips.length ? `<div class="hr-slip-list">${payslips.map((s) => `
              <div class="hr-slip-row">
                <div class="grow"><b>${esc(periodLabel(s.period))}</b><div class="small muted">${s.run_status === 'paid' ? `صُرف ${esc(fmtDate(s.paid_at))}${s.payment_method ? ' · ' + esc(METHODS[s.payment_method] || '') : ''}` : 'معتمد — بانتظار الصرف'}</div></div>
                <span class="pill pill-${s.run_status === 'paid' ? 'green' : 'blue'} no-dot">${s.run_status === 'paid' ? 'مصروف' : 'معتمد'}</span>
                <b class="num">${money(s.net_pay)}</b>
                <button class="btn btn-ghost btn-sm" data-slip-view="${s.id}">${icon('receipt', 14)} عرض</button>
              </div>`).join('')}</div>` : emptyState('receipt', 'لا توجد قسائم بعد', 'ستظهر قسيمة راتبك هنا بعد اعتماد مسير الشهر.')}
          </div>
        </div>

        <div class="card">
          <div class="card-head">
            <div><h3>طلبات إجازاتي <span class="en">My Leaves</span></h3><div class="sub">الإجازات السنوية والمرضية وبدون أجر</div></div>
            <button class="btn btn-primary btn-sm" id="self-leave-new">${icon('plus', 14)} طلب إجازة</button>
          </div>
          <div class="card-body">
            ${leaves.length ? `<div class="hr-leave-list">${leaves.map((l) => `
              <div class="hr-leave-row">
                <div class="grow">
                  <b>${esc(LEAVE_TYPES[l.leave_type] || l.leave_type)} · <span class="num">${esc(fmtDate(l.start_date))}${l.start_date === l.end_date ? '' : ' – ' + esc(fmtDate(l.end_date))}</span></b>
                  <div class="small muted">${esc(l.days)} يوم${l.reason ? ' · ' + esc(l.reason) : ''}${l.review_note ? ' · ملاحظة الإدارة: ' + esc(l.review_note) : ''}</div>
                </div>
                ${leavePill(l.status)}
                ${(l.status === 'pending' || (l.status === 'approved' && l.start_date >= today)) ? `<button class="btn btn-ghost btn-sm" data-my-leave-cancel="${l.id}">إلغاء</button>` : ''}
              </div>`).join('')}</div>` : emptyState('calendar', 'لا توجد طلبات إجازة', 'يمكنك تقديم طلب إجازة وسيراجعه المدير.')}
            <div class="tiny muted mt-8">الإجازة «بدون أجر» تُخصم أيامها من راتب الشهر عند اعتمادها. لا يمكن إلغاء إجازة معتمدة بدأت بالفعل — تواصلي مع الإدارة.</div>
          </div>
        </div>
      </div>`;

    qs('#clk-in', box)?.addEventListener('click', (ev) => clockAction('in', ev.currentTarget));
    qs('#clk-out', box)?.addEventListener('click', (ev) => clockAction('out', ev.currentTarget));
    qs('#self-leave-new', box)?.addEventListener('click', () => openLeaveModal({ fixedEmployee: emp, onSaved: load }));
    qsa('[data-slip-view]', box).forEach((btn) => btn.addEventListener('click', () => {
      const s = payslips.find((x) => x.id === Number(btn.dataset.slipView));
      if (!s) return;
      const pr = periodRange(s.period);
      openSlipModal({ period: s.period, period_from: pr.from, period_to: pr.to, status: s.run_status, paid_at: s.paid_at, payment_method: s.payment_method, created_by_name: '', approved_by_name: '', notes: '' }, s, { full_name: emp.full_name, code: emp.code, title: emp.title });
    }));
    qsa('[data-my-leave-cancel]', box).forEach((btn) => btn.addEventListener('click', async () => {
      const lv = leaves.find((x) => x.id === Number(btn.dataset.myLeaveCancel));
      if (!lv) return;
      const ok = await confirmDialog({ title: 'إلغاء طلب الإجازة', danger: true, confirmText: 'إلغاء الإجازة', message: `سيتم إلغاء إجازتك (${LEAVE_TYPES[lv.leave_type] || ''}) من ${fmtDate(lv.start_date)} إلى ${fmtDate(lv.end_date)}. هل تريدين المتابعة؟` });
      if (!ok) return;
      try { await api.post(`/api/hr/leaves/${lv.id}/cancel`, {}); toast('تم إلغاء الإجازة', 'success'); load(); } catch (e) { toastError(e); load(); }
    }));
  }

  async function clockAction(action, btn) {
    setLoading(btn, true, action === 'in' ? 'جارٍ تسجيل الحضور…' : 'جارٍ تسجيل الانصراف…');
    try {
      await api.post('/api/hr/attendance/clock', { action });
      toast(action === 'in' ? 'تم تسجيل حضورك — يومًا سعيدًا' : 'تم تسجيل انصرافك — إلى اللقاء', 'success');
      await load();
    } catch (e) { toastError(e); await load(); }
  }

  await load();
}
