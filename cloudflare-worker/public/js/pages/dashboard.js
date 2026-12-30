// Royal Overview — Dashboard
import { api } from '../api.js';
import { store, can, refreshPendingCount } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, emptyState, toastError } from '../ui.js';
import { icon } from '../icons.js';
import { areaChart } from '../charts.js';
import {
  esc, money, moneyK, fmtTime, fmtDateTime, fmtDate, timeRange, deltaHtml, dateFullAr, todayStr, nowStr, avatarHtml, parseDT,
  APP_STATUS, INV_STATUS, WEEKDAYS_SHORT, to12h, pctChange
} from '../format.js';
import { openAppointmentDrawer, openInvoiceModal, invStatusPill, statusPill } from '../shared.js';

const RANGES = [['today', 'اليوم'], ['7d', '7 أيام'], ['30d', '30 يومًا'], ['month', 'هذا الشهر']];
const TEAM_STATUS = {
  off: ['غير متاحة اليوم', 'neutral'], soon: ['تبدأ لاحقًا', 'blue'], available: ['متاحة الآن', 'green'],
  busy: ['مشغولة الآن', 'amber'], done: ['انتهى شيفتها', 'neutral']
};

export async function render(el, ctx) {
  let range = ctx.query.range || '7d';
  let loadSeq = 0;
  let approvalTimer = null;
  let approvalSummary = null;
  let approvalSync = { at: '', error: '' };
  let detached = false;
  el._dashboardCleanup = () => { detached = true; if (approvalTimer) clearInterval(approvalTimer); };

  const shell = () => {
    const u = store.user;
    const finance = can('finance.view');
    el.innerHTML = `
      ${pageHead('نظرة عامة', '', `<div class="segmented" id="dash-range">${RANGES.map(([k, l]) => `<button data-range="${k}" class="${k === range ? 'active' : ''}">${l}</button>`).join('')}</div>
        ${can('pos.use') ? `<button class="btn btn-ghost" id="dash-pos">${icon('card', 16)} الكاشير</button>` : ''}
        ${can('appointments.manage') ? `<button class="btn btn-primary" id="dash-new">${icon('plus', 16)} حجز جديد</button>` : ''}`, 'Royal Overview')}
      <div id="dash-body">${loadingBlock()}</div>`;
    el.querySelector('#dash-range').addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      range = b.dataset.range;
      el.querySelectorAll('#dash-range button').forEach((x) => x.classList.toggle('active', x === b));
      load();
    });
    el.querySelector('#dash-pos')?.addEventListener('click', () => { location.hash = '#/pos'; });
    el.querySelector('#dash-new')?.addEventListener('click', () => { location.hash = '#/appointments/new'; });
    el.querySelector('#dash-new')?.insertAdjacentHTML('afterbegin', '');
  };

  const load = async () => {
    const requestSeq = ++loadSeq;
    const body = el.querySelector('#dash-body');
    if (!body) return;
    body.innerHTML = loadingBlock();
    try {
      const canApprovals = can('finance.expense.approve') || can('pos.refund.approve');
      const [dashResult, approvalResult] = await Promise.allSettled([
        api.get('/api/dashboard', { range }),
        canApprovals ? api.get('/api/finance/approvals/summary') : Promise.resolve(null)
      ]);
      if (dashResult.status === 'rejected') throw dashResult.reason;
      if (requestSeq !== loadSeq || detached) return;
      const d = dashResult.value;
      if (canApprovals) {
        if (approvalResult.status === 'fulfilled') {
          approvalSummary = approvalResult.value;
          approvalSync = { at: nowStr(), error: '' };
        } else {
          approvalSync = { ...approvalSync, error: approvalResult.reason?.message || 'تعذر تحميل ملخص الاعتمادات' };
        }
      }
      renderDash(body, d, load, approvalSummary, approvalSync);
      if (approvalTimer) clearInterval(approvalTimer);
      approvalTimer = setInterval(() => {
        if (detached || document.hidden) return;
        refreshApprovalSummary();
      }, 30000);
    } catch (e) {
      if (requestSeq !== loadSeq) return;
      body.innerHTML = `<div class="card card-pad">${errorBlock(e.message, 'dash-retry')}</div>`;
      qs('#dash-retry', body)?.addEventListener('click', load);
    }
  };

  // Refreshes only the approvals alert card; the dashboard data, selected range and scroll position stay intact.
  async function refreshApprovalSummary() {
    if (!(can('finance.expense.approve') || can('pos.refund.approve'))) return;
    try {
      approvalSummary = await api.get('/api/finance/approvals/summary');
      approvalSync = { at: nowStr(), error: '' };
    } catch (e) {
      // Keep the last known counts and surface the refresh error next to the sync time.
      approvalSync = { ...approvalSync, error: e?.message || 'تعذر تحديث الاعتمادات' };
    }
    if (detached) return;
    const body = el.querySelector('#dash-body');
    if (!body) return;
    paintApprovalSlot(body, approvalSummary, approvalSync);
  }

  shell();
  await load();
  refreshPendingCount();
}

function approvalAlertHtml(summary) {
  if (!summary?.action_required) return '';
  const total = Number(summary.total || 0);
  const overdue = Number(summary.overdue || 0);
  return `<a id="dash-action-center" class="dash-action-center ${overdue ? 'overdue' : ''}" href="#/finance?tab=approvals">
    <div class="dac-icon">${icon('shield', 18)}</div>
    <div class="dac-main">
      <div class="dac-kicker">إجراء مطلوب <span class="dac-count num">${total}</span></div>
      <div class="dac-title">طلبات الاعتماد المالي بانتظار القرار</div>
      <div class="dac-copy">${summary.expenses ? `${summary.expenses} مصروفًا` : ''}${summary.expenses && summary.refunds ? ' · ' : ''}${summary.refunds ? `${summary.refunds} استردادًا` : ''}${overdue ? ` · ${overdue} طلب متأخر` : ' · ضمن مهلة القرار'}</div>
    </div>
    <div class="dac-status"><span>بانتظار مراجعتك</span>${icon('arrow-left', 16)}</div>
  </a>`;
}

function bookingAlertHtml(count) {
  if (!count) return '';
  return `<a class="dash-action-card booking" href="#/appointments?status=pending">
    <div class="dac-icon">${icon('clock', 18)}</div>
    <div class="dac-main">
      <div class="dac-kicker">حجوزات بانتظار التأكيد <span class="dac-count blue num">${count}</span></div>
      <div class="dac-title">${count} حجز يحتاج تأكيد الاستقبال</div>
      <div class="dac-copy">راجعي الحجوزات المعلقة وأكديها أو أرفضيها مع كتابة السبب</div>
    </div>
    <div class="dac-status"><span>فتح القائمة</span>${icon('arrow-left', 16)}</div>
  </a>`;
}

function approvalSyncHtml(sync) {
  if (!(can('finance.expense.approve') || can('pos.refund.approve'))) return '';
  const err = sync?.error ? ` · <span class="red-txt">تعذر التحديث: ${esc(sync.error)}</span>` : '';
  return `<span class="tiny muted">${icon('refresh', 12)} آخر مزامنة للاعتمادات: ${esc(sync?.at ? fmtTime(sync.at) : '—')}${err}</span>`;
}

function paintApprovalSlot(body, summary, sync) {
  const slot = body.querySelector('#dash-approvals-slot');
  const grid = body.querySelector('#dash-action-grid');
  const syncEl = body.querySelector('#dash-approvals-sync');
  const html = approvalAlertHtml(summary);
  if (slot) slot.innerHTML = html;
  if (grid) {
    const hasBooking = grid.dataset.hasBooking === '1';
    grid.style.display = (hasBooking || html) ? '' : 'none';
  }
  if (syncEl) syncEl.innerHTML = approvalSyncHtml(sync);
}

function renderDash(body, d, reload, approvalSummary = null, approvalSync = { at: '', error: '' }) {
  const finance = d.can.finance;
  const k = d.kpis;
  const u = store.user;
  const today = todayStr();
  const greet = new Date().getHours() < 12 ? 'صباح الخير' : new Date().getHours() < 18 ? 'مساء الخير' : 'مساء الخير';
  const firstName = String(u.full_name || '').split(' ')[0];
  const sub = document.createElement('div');
  sub.className = 'dash-hero';
  sub.innerHTML = `
    <div>
      <div class="dh-greet">${greet}، ${esc(firstName)} <span class="dh-crown">${icon('crown', 15)}</span></div>
      <div class="small muted">${esc(dateFullAr(today))} · ${d.ops.today_bookings} حجزًا اليوم · ${d.ops.arrived_now} وصلن الآن · ${d.ops.completed_today} اكتملت</div>
    </div>
    <div class="dh-actions">
      ${d.ops.pending_count > 0 && can('appointments.manage') ? `<a class="dh-chip warn" href="#/appointments?status=pending">${icon('clock', 14)} ${d.ops.pending_count} حجز بانتظار التأكيد</a>` : ''}
      ${finance && d.series ? `<div class="dh-chip">${icon('trending-up', 14)} صافي الفترة <b class="num">${money(k.net_sales)}</b></div>` : ''}
    </div>`;

  const bookingCard = can('appointments.manage') ? bookingAlertHtml(d.ops.pending_count) : '';
  const approvalAlert = approvalAlertHtml(approvalSummary);
  const actionCenter = `<div class="dash-action-grid" id="dash-action-grid" data-has-booking="${bookingCard ? '1' : ''}"${bookingCard || approvalAlert ? '' : ' style="display:none"'}>
      ${bookingCard}<div id="dash-approvals-slot">${approvalAlert}</div>
    </div>
    <div id="dash-approvals-sync" class="dash-approval-sync"></div>`;

  const kpisHtml = finance ? `
    <div class="kpi-grid">
      ${kpiCard('صافي المبيعات', money(k.net_sales), deltaHtml(k.deltas.net_sales), 'من ' + k.invoices_count + ' فاتورة · بعد الاسترداد', 'dollar', '')}
      ${kpiCard('المحصّل فعليًا', money(k.collected), deltaHtml(k.deltas.collected), 'تحصيلات ونقدية وعربون خلال الفترة', 'wallet', 'green')}
      ${kpiCard('حجوزات الفترة', String(k.bookings), deltaHtml(k.deltas.bookings), `نسبة الحضور ${k.attendance_rate === null ? '—' : k.attendance_rate + '%'} · ${k.new_customers} عميلة جديدة`, 'calendar', 'blue')}
      ${kpiCard('متوسط قيمة الفاتورة', money(k.avg_ticket), deltaHtml(k.deltas.avg_ticket), 'متوسط الإنفاق لكل فاتورة', 'receipt', 'purple')}
    </div>` : `
    <div class="kpi-grid">
      ${kpiCard('حجوزات اليوم', String(d.ops.today_bookings), '', `${d.ops.completed_today} اكتملت · ${d.ops.no_shows_today} لم تحضر`, 'calendar', '')}
      ${kpiCard('وصلن الآن', String(d.ops.arrived_now), '', 'حجوزات في الاستقبال أو قيد التنفيذ', 'user-plus', 'blue')}
      ${kpiCard('بانتظار التأكيد', String(d.ops.pending_count), '', 'حجوزات تحتاج اتصالًا للتأكيد', 'clock', 'purple')}
      ${kpiCard('اكتملت اليوم', String(d.ops.completed_today), '', 'خدمات تم إتمامها وإصدار فواتيرها', 'check-circle', 'green')}
    </div>`;

  const chartCard = finance ? `
    <div class="card dash-chart-card">
      <div class="card-head">
        <div><h3>حركة المبيعات <span class="en">Revenue Flow</span></h3><div class="sub">${d.range.key === 'today' ? 'صافي المبيعات بالساعة' : 'صافي المبيعات اليومية'} · ${d.range.from === d.range.to ? fmtDate(d.range.from) : fmtDate(d.range.from) + ' ← ' + fmtDate(d.range.to)}</div></div>
        <div class="flex gap-8"><span class="legend-dot"></span><span class="small muted">صافي المبيعات (ج.م)</span></div>
      </div>
      <div class="card-body">
        <div class="chart-summary"><div><div class="small muted">إجمالي الفترة</div><div class="chart-total num">${money(k.net_sales)}</div></div>
          <div class="chart-badges"><span class="chip">${icon('receipt', 14)} ${k.invoices_count} فاتورة</span><span class="chip">${icon('calendar', 14)} ${k.bookings} حجزًا</span></div></div>
        ${areaChart(d.series, { height: 228, labelKey: 'label', valueKey: 'value', color: '#C6A15B', format: moneyK, tipFormat: (row) => `${row.label}: ${money(row.value)} · ${row.bookings} حجز` })}
      </div>
    </div>` : '';

  const fin = d.finance;
  const finCard = finance && fin ? `
    <div class="card card-dark dash-fin">
      <div class="card-head"><div><h3>الأداء المالي <span class="en">Financial Performance</span></h3><div class="sub">ملخص الربحية للفترة المختارة</div></div><a class="btn btn-soft btn-sm" href="#/finance">${icon('arrow-left', 15)} التفاصيل</a></div>
      <div class="card-body">
        <div class="fin-profit">
          <div class="small muted">صافي الربح التقديري</div>
          <div class="fin-profit-val num">${money(fin.net_profit)}</div>
          <div class="flex gap-8 mt-4"><span class="pill pill-gold no-dot">هامش الربح ${fin.margin}%</span><span class="tiny muted">بعد التكاليف والعمولات والمصروفات</span></div>
        </div>
        <div class="fin-lines">
          <div class="fin-line"><span>صافي المبيعات</span><b class="num">${money(fin.net_sales)}</b></div>
          <div class="fin-line"><span>الضريبة المحصلة</span><b class="num">${money(fin.tax_collected)}</b></div>
          <div class="fin-line"><span>الإيراد قبل الضريبة</span><b class="num">${money(fin.revenue_ex_tax)}</b></div>
          ${Number(fin.refunds) > 0 ? `<div class="fin-line"><span>الاستردادات</span><b class="num red-soft-txt">−${money(fin.refunds)}</b></div>` : ''}
          <div class="fin-line"><span>تكلفة الخدمات والمنتجات</span><b class="num">−${money(fin.cogs)}</b></div>
          <div class="fin-line"><span>عمولات الأخصائيات</span><b class="num">−${money(fin.commissions)}</b></div>
          <div class="fin-line"><span>المصروفات التشغيلية</span><b class="num">−${money(fin.expenses)}</b></div>
        </div>
        <div class="fin-bar"><span style="width:${Math.max(2, Math.min(100, fin.margin))}%"></span></div>
        <div class="tiny muted mt-8">النسبة المئوية تمثل هامش الربح الصافي من المبيعات.</div>
      </div>
    </div>` : '';

  const todayRows = d.today_appointments.map((a) => {
    const st = APP_STATUS[a.status] || { label: a.status, pill: 'neutral' };
    return `<button type="button" class="dash-appt" data-appt="${a.id}">
      <span class="da-time num"><b>${fmtTime(a.start_at)}</b><small>${fmtTime(a.end_at)}</small></span>
      <span class="da-bar" style="background:${a.items[0]?.employee_color || '#C6A15B'}"></span>
      <span class="da-main"><b>${esc(a.customer_name)}</b><small>${esc(a.items.map((i) => i.service_name).join('، '))} · ${esc([...new Set(a.items.map((i) => i.employee_name))].join('، '))}</small></span>
      <span class="da-side"><span class="pill pill-${st.pill}">${esc(st.label)}</span>${a.items.some((i) => i.price !== undefined) ? `<span class="num small muted">${money(a.items.reduce((s, i) => s + Number(i.price || 0), 0))}</span>` : ''}</span>
    </button>`;
  }).join('');

  const todayCard = `
    <div class="card dash-appts">
      <div class="card-head">
        <div><h3>حجوزات اليوم <span class="en">Today&rsquo;s Schedule</span></h3><div class="sub">${d.today_appointments.length} حجزًا · اضغطي على أي حجز لعرض تفاصيله</div></div>
        <a class="btn btn-ghost btn-sm" href="#/appointments">${icon('calendar', 15)} فتح التقويم</a>
      </div>
      <div class="card-body flush dash-appts-list">${todayRows || emptyState('calendar', 'لا توجد حجوزات اليوم', 'ابدئي بإضافة حجز جديد لعملائك.', can('appointments.manage') ? `<a class="btn btn-primary btn-sm" href="#/appointments/new">${icon('plus', 15)} حجز جديد</a>` : '')}</div>
      ${d.today_appointments.length > 5 ? `<div class="dash-scroll-hint"><span>${icon('calendar', 13)} ${d.today_appointments.length} حجزًا اليوم</span><span>مرري داخل القائمة لعرض البقية</span></div>` : ''}
    </div>`;

  const teamRows = d.team.map((t) => {
    const [lbl, cls] = TEAM_STATUS[t.status] || TEAM_STATUS.off;
    const sub = t.status === 'off' ? 'لا يوجد شيفت اليوم' : t.status === 'soon' ? `تبدأ ${to12h(t.shift.start)} · تنتهي ${to12h(t.shift.end)}` : t.status === 'busy' ? `مع ${esc(t.now_appointment ? fmtTime(t.now_appointment.start_at) + ' – ' + fmtTime(t.now_appointment.end_at) : '')}` : t.status === 'available' ? `حتى ${to12h(t.shift.end)}${t.next_start ? ' · التالية ' + fmtTime(t.next_start) : ''}` : 'انتهى شيفتها';
    return `<div class="team-row">
      ${avatarHtml(t.name, t.color)}
      <div class="grow"><div class="flex gap-6"><b>${esc(t.name)}</b><span class="tiny muted">${esc(t.title || '')}</span></div><div class="tiny muted">${sub}</div></div>
      <div class="team-right"><span class="pill pill-${cls}">${esc(lbl)}</span><div class="team-util"><span class="tiny muted num">${t.today_count} حجز · ${t.utilization}%</span><div class="progress"><span style="width:${t.utilization}%"></span></div></div></div>
    </div>`;
  }).join('');
  const teamCard = `
    <div class="card dash-team">
      <div class="card-head"><div><h3>فريق اليوم <span class="en">Available Team</span></h3><div class="sub">حالة الأخصائيات الآن ونسبة إشغال اليوم</div></div></div>
      <div class="card-body team-list">${teamRows || emptyState('users', 'لا يوجد فريق', '')}</div>
    </div>`;

  const invRows = d.latest_invoices.map((i) => `
    <tr class="clickable" data-inv="${i.id}">
      <td class="t-primary"><div><div class="cell-main num">${esc(i.number)}</div><div class="cell-sub">${esc(fmtDateTime(i.created_at))}</div></div></td>
      <td data-label="العميلة">${esc(i.customer_name || 'عميلة نقدية')}</td>
      <td class="small muted" data-label="البنود">${i.items_count} بند</td>
      <td class="num bold" data-label="الإجمالي">${money(i.total)}</td>
      <td data-label="الحالة">${invStatusPill(i.status)}</td>
    </tr>`).join('');
  const latestCard = finance ? `
    <div class="card dash-invoices">
      <div class="card-head"><div><h3>أحدث الفواتير <span class="en">Latest Invoices</span></h3><div class="sub">آخر 6 عمليات بيع</div></div>${can('finance.view') ? `<a class="btn btn-ghost btn-sm" href="#/finance?tab=overview">${icon('receipt', 15)} كل الفواتير</a>` : ''}</div>
      <div class="card-body flush table-wrap">${invRows ? `<table class="table table-compact dash-inv-table table-reflow cols-2"><thead><tr><th>الفاتورة</th><th>العميلة</th><th>البنود</th><th>الإجمالي</th><th>الحالة</th></tr></thead><tbody>${invRows}</tbody></table>` : emptyState('receipt', 'لا توجد فواتير بعد', '')}</div>
    </div>` : '';

  const lowRows = d.low_stock.map((p) => {
    const out = Number(p.stock_qty) <= 0;
    return `<div class="stock-row">
      <span class="stock-ic ${out ? 'out' : ''}">${icon(p.kind === 'retail' ? 'bag' : 'box', 17)}</span>
      <div class="grow"><div class="bold ellipsis">${esc(p.name)}</div><div class="tiny muted">${p.kind === 'retail' ? 'منتج للبيع' : 'مستهلك خدمة'} · الحد ${Number(p.reorder_level)} ${esc(p.unit || '')}</div></div>
      <div class="text-left"><div class="num bold ${out ? 'red' : 'amber'}">${Number(p.stock_qty)} ${esc(p.unit || '')}</div><span class="pill pill-${out ? 'red' : 'amber'}">${out ? 'نفدت الكمية' : 'مخزون منخفض'}</span></div>
    </div>`;
  }).join('');
  const expRows = d.expiring.map((p) => {
    const days = Math.round((parseDT(p.expiry_date) - parseDT(today)) / 86400000);
    return `<div class="stock-row"><span class="stock-ic ${days < 0 ? 'out' : 'warn'}">${icon('clock', 17)}</span>
      <div class="grow"><div class="bold ellipsis">${esc(p.name)}</div><div class="tiny muted">صلاحية ${esc(fmtDate(p.expiry_date))}</div></div>
      <span class="pill pill-${days < 0 ? 'red' : days <= 7 ? 'amber' : 'blue'}">${days < 0 ? 'منتهي الصلاحية' : `متبقي ${days} يوم`}</span></div>`;
  }).join('');
  const stockCard = (can('inventory.view')) ? `
    <div class="card dash-stock">
      <div class="card-head"><div><h3>تنبيهات المخزون <span class="en">Stock Alerts</span></h3><div class="sub">${d.low_stock.length} منتج بحاجة لإعادة طلب</div></div><a class="btn btn-ghost btn-sm" href="#/inventory">${icon('box', 15)} المخزون</a></div>
      <div class="card-body stock-list">
        ${lowRows || `<div class="stock-ok">${icon('check-circle', 18)} كل المنتجات فوق حد إعادة الطلب</div>`}
        ${expRows ? `<div class="sec-title" style="margin-top:14px">صلاحية قريبة الانتهاء (30 يومًا)</div>${expRows}` : ''}
      </div>
    </div>` : '';

  body.innerHTML = `<style></style>${sub.outerHTML}${actionCenter}${kpisHtml}
    <div class="dash-grid-2">${chartCard}${finCard}</div>
    <div class="dash-grid-3">${todayCard}${teamCard}</div>
    <div class="dash-grid-bottom">${latestCard}${stockCard}</div>`;

  paintApprovalSlot(body, approvalSummary, approvalSync);
  // bindings
  body.querySelectorAll('[data-appt]').forEach((b) => b.addEventListener('click', () => openAppointmentDrawer(Number(b.dataset.appt), { onChanged: reload })));
  body.querySelectorAll('[data-inv]').forEach((b) => b.addEventListener('click', () => openInvoiceModal(Number(b.dataset.inv), { onChanged: reload })));
}

function kpiCard(label, value, delta, foot, ic, tone) {
  return `<div class="card kpi">
    <div class="kpi-top"><span class="kpi-label">${esc(label)}</span><span class="kpi-icon ${tone}">${icon(ic, 18)}</span></div>
    <div class="kpi-value num">${esc(value)}</div>
    <div class="kpi-foot">${delta}<span>${esc(foot)}</span></div>
  </div>`;
}
