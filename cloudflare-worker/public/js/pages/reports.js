// Royal Insights — reports & analytics
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, toast } from '../ui.js';
import { icon } from '../icons.js';
import { areaChart, barList } from '../charts.js';
import {
  esc, money, moneyK, fmtDate, fmtNum, todayStr, addDaysStr, downloadCSV, METHODS, avatarHtml, parseDT
} from '../format.js';

const METHOD_COLORS = { cash: '#C6A15B', card: '#4A7FB0', wallet: '#7C5FB5', transfer: '#3A946D' };

function presets() {
  const t = todayStr();
  return [
    ['today', 'اليوم', t, t],
    ['7d', 'آخر 7 أيام', addDaysStr(t, -6), t],
    ['30d', 'آخر 30 يومًا', addDaysStr(t, -29), t],
    ['month', 'هذا الشهر', t.slice(0, 8) + '01', t],
    ['lastmonth', 'الشهر الماضي', addDaysStr(t.slice(0, 8) + '01', -1).slice(0, 8) + '01', addDaysStr(t.slice(0, 8) + '01', -1)]
  ];
}

export async function render(el, ctx) {
  const t = todayStr();
  const st = { from: ctx.query.from || addDaysStr(t, -29), to: ctx.query.to || t };
  let data = null, error = null;

  el.innerHTML = `${pageHead('التقارير والتحليلات', 'تحليل أداء المركز خلال الفترة المختارة: الإيرادات، الأرباح، الخدمات والأخصائيات الأكثر تحقيقًا، أفضل العميلات وطرق الدفع.', `
      <button class="btn btn-ghost" id="rp-export">${icon('download', 16)} تصدير التقرير CSV</button>`, 'Royal Insights')}
    <div class="card mb-16"><div class="card-body">
      <div class="toolbar" style="margin-bottom:0">
        <div class="segmented gold" id="rp-presets">${presets().map((p) => `<button data-p="${p[0]}" class="${st.from === p[2] && st.to === p[3] ? 'active' : ''}">${p[1]}</button>`).join('')}</div>
        <input type="date" class="input" id="rp-from" value="${st.from}" max="${t}" style="width:150px;height:36px">
        <span class="muted small">إلى</span>
        <input type="date" class="input" id="rp-to" value="${st.to}" max="${t}" style="width:150px;height:36px">
        <button class="btn btn-ghost btn-sm" id="rp-apply">${icon('check', 14)} تطبيق</button>
        <div class="toolbar-spacer"></div>
        <span class="small muted" id="rp-range-lbl"></span>
      </div>
    </div></div>
    <div id="rp-body">${loadingBlock()}</div>`;

  qsa('#rp-presets button').forEach((b) => b.addEventListener('click', () => {
    const p = presets().find((x) => x[0] === b.dataset.p);
    st.from = p[2]; st.to = p[3]; qs('#rp-from').value = st.from; qs('#rp-to').value = st.to;
    qsa('#rp-presets button').forEach((x) => x.classList.toggle('active', x === b));
    load();
  }));
  qs('#rp-apply').addEventListener('click', () => {
    const f = qs('#rp-from').value, to = qs('#rp-to').value;
    if (!f || !to) { toast('اختاري الفترة', 'error'); return; }
    if (f > to) { toast('تاريخ البداية لازم يكون قبل النهاية', 'error'); return; }
    st.from = f; st.to = to;
    qsa('#rp-presets button').forEach((x) => x.classList.remove('active'));
    load();
  });
  qs('#rp-export').addEventListener('click', exportCsv);

  async function load() {
    error = null; qs('#rp-body').innerHTML = loadingBlock();
    try { data = await api.get('/api/reports', { from: st.from, to: st.to }); }
    catch (e) { error = e; }
    paint();
  }

  function paint() {
    const body = qs('#rp-body');
    if (error) { body.innerHTML = errorBlock(error.message, 'rp-retry'); qs('#rp-retry')?.addEventListener('click', load); return; }
    const d = data, s = d.summary, inv = d.inventory;
    const canProfit = can('finance.profit');
    qs('#rp-range-lbl').textContent = `الفترة: ${fmtDate(d.range.from)} ← ${fmtDate(d.range.to)}`;
    const kpi = (label, val, sub, ic, cls = '') => `<div class="card kpi"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon ${cls}">${icon(ic, 17)}</span></div><div class="kpi-value num">${val}</div><div class="kpi-foot">${sub}</div></div>`;

    body.innerHTML = `
      <div class="rep-kpis">
        ${kpi('صافي المبيعات', money(s.net_sales), `${fmtNum(s.invoices_count)} فاتورة · خصومات ${money(s.discounts)}`, 'dollar')}
        ${kpi('المحصّل فعليًا', money(s.collected), `استردادات ${money(s.refunds)}`, 'wallet', 'green')}
        ${canProfit ? kpi('صافي الربح التقديري', money(s.net_profit), `بعد استبعاد ضريبة ${money(s.tax_collected)} · تكلفة ${money(s.cogs)} · عمولات ${money(s.commissions)} · مصروفات ${money(s.expenses)}`, 'trending-up', s.net_profit >= 0 ? 'purple' : 'red') : kpi('متوسط الفاتورة', money(s.avg_ticket), 'لكل فاتورة', 'receipt', 'purple')}
        ${kpi('الحجوزات', fmtNum(s.bookings), `مكتملة ${s.completed_appointments} · ملغاة ${s.cancelled_appointments} · غياب ${s.no_shows} · حضور ${s.attendance_rate === null ? '—' : s.attendance_rate + '%'}`, 'calendar', 'blue')}
      </div>

      <div class="card">
        <div class="card-head">
          <div><h3>الإيرادات اليومية <span class="en">Daily Revenue</span></h3><div class="sub">صافي المبيعات (بعد الاسترداد) لكل يوم خلال الفترة</div></div>
          <div class="chart-badges"><span class="chip">${icon('dollar', 13)} الإجمالي ${money(s.net_sales)}</span><span class="chip">${icon('calendar', 13)} ${s.completed} زيارة مكتملة</span></div>
        </div>
        <div class="card-body">${areaChart(d.revenue_by_day, { height: 240, format: moneyK, color: '#C6A15B', tipFormat: (r) => `${r.label}: ${money(r.value)} · ${r.bookings} حجز` })}</div>
      </div>

      <div class="rep-grid-2">
        <div class="card">
          <div class="card-head"><div><h3>الخدمات والمنتجات الأكثر إيرادًا <span class="en">Top Services</span></h3><div class="sub">أعلى 10 أصناف من حيث صافي الإيراد</div></div></div>
          <div class="card-body">${d.top_services.length ? `<div class="table-wrap"><table class="table table-reflow"><thead><tr><th>الصنف</th><th>الكمية</th><th>الإيراد</th><th>المتوسط</th></tr></thead><tbody>${d.top_services.map((x, i) => `<tr>
            <td class="t-primary"><span class="rank-num">${i + 1}</span><b>${esc(x.name)}</b></td>
            <td class="num" data-label="الكمية">${fmtNum(x.qty)}</td>
            <td class="num bold" data-label="الإيراد">${money(x.revenue)}</td>
            <td class="num muted" data-label="المتوسط">${money(x.qty > 0 ? x.revenue / x.qty : 0)}</td>
          </tr>`).join('')}</tbody></table></div>` : emptyState('sparkles', 'لا توجد مبيعات في الفترة')}</div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3>أداء الأخصائيات <span class="en">Team Performance</span></h3><div class="sub">الإيراد والعمولات المستحقة خلال الفترة</div></div></div>
          <div class="card-body">${d.top_employees.length ? `<div class="table-wrap"><table class="table table-reflow"><thead><tr><th>الأخصائية</th><th>عدد الخدمات</th><th>الإيراد</th><th>العمولة</th></tr></thead><tbody>${d.top_employees.map((e) => `<tr>
            <td class="t-primary"><div class="rep-person">${avatarHtml(e.name, e.color, 'sm')}<b>${esc(e.name)}</b></div></td>
            <td class="num" data-label="عدد الخدمات">${fmtNum(e.services_count)}</td>
            <td class="num bold" data-label="الإيراد">${money(e.revenue)}</td>
            <td class="num ${Number(e.commission) < 0 ? 'red' : ''}" data-label="العمولة">${money(e.commission)}</td>
          </tr>`).join('')}</tbody></table></div>` : emptyState('users', 'لا توجد خدمات منجزة في الفترة')}</div>
        </div>
      </div>

      <div class="rep-grid-2">
        <div class="card">
          <div class="card-head"><div><h3>أفضل العميلات <span class="en">Top Clients</span></h3><div class="sub">أعلى 10 عميلات من حيث الإنفاق خلال الفترة</div></div></div>
          <div class="card-body">${d.top_customers.length ? `<div class="table-wrap"><table class="table table-reflow cols-2"><thead><tr><th>العميلة</th><th>الفواتير</th><th>الإنفاق</th></tr></thead><tbody>${d.top_customers.map((c, i) => `<tr>
            <td class="t-primary"><span class="rank-num">${i + 1}</span><div class="rep-person">${avatarHtml(c.name, null, 'sm')}<div><a href="#/customers/${c.id}" class="bold">${esc(c.name)}</a><div class="cell-sub num ltr">${esc(c.phone || '')}</div></div></div></td>
            <td class="num" data-label="الفواتير">${fmtNum(c.invoices_count)}</td>
            <td class="num bold" data-label="الإنفاق">${money(c.spent)}</td>
          </tr>`).join('')}</tbody></table></div>` : emptyState('users', 'لا توجد فواتير في الفترة')}</div>
        </div>
        <div>
          <div class="card">
            <div class="card-head"><div><h3>طرق الدفع</h3><div class="sub">توزيع التحصيلات خلال الفترة</div></div></div>
            <div class="card-body">${barList(d.payment_methods.map((m) => { const tot = d.payment_methods.reduce((a, x) => a + Math.max(0, x.total), 0); return { label: `${METHODS[m.method] || m.method} (${m.count})`, value: m.total, color: METHOD_COLORS[m.method] || '#C6A15B', sharePct: tot ? (Math.max(0, m.total) / tot) * 100 : 0 }; }), { format: money })}</div>
          </div>
          <div class="card mt-16">
            <div class="card-head"><div><h3>المصروفات حسب البند</h3><div class="sub">إجمالي ${money(s.expenses)}</div></div></div>
            <div class="card-body">${barList(d.expenses_by_category.map((c) => ({ label: `${c.category} (${c.count})`, value: c.total, color: '#B65C8A' })), { format: money })}</div>
          </div>
          <div class="card mt-16">
            <div class="card-head"><div><h3>لمحة عن المخزون</h3><div class="sub">الوضع الحالي للمخزون وقت إعداد التقرير</div></div><a class="btn btn-ghost btn-sm" href="#/inventory">${icon('arrow-left', 14)} المخزون</a></div>
            <div class="card-body">
              <div class="reg-breakdown" style="grid-template-columns:1fr">
                <div class="reg-line"><span>عدد المنتجات النشطة</span><b class="num">${fmtNum(inv.sku_count)}</b></div>
                <div class="reg-line"><span>قيمة مخزون البيع (تكلفة)</span><b class="num">${money(inv.retail_cost_value)}</b></div>
                <div class="reg-line"><span>قيمة المستهلكات (تكلفة)</span><b class="num">${money(inv.consumables_cost_value)}</b></div>
                <div class="reg-line"><span>منتجات تحت حد الطلب</span><b class="num ${inv.low_stock_count > 0 ? 'red' : ''}">${fmtNum(inv.low_stock_count)}</b></div>
                <div class="reg-line"><span>تنتهي صلاحيتها خلال 30 يومًا</span><b class="num ${inv.expiring_count > 0 ? 'red' : ''}">${fmtNum(inv.expiring_count)}</b></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="card mt-16">
        <div class="card-head"><div><h3>ملخص الأداء المالي <span class="en">Financial Summary</span></h3><div class="sub">${esc(fmtDate(d.range.from))} ← ${esc(fmtDate(d.range.to))}</div></div></div>
        <div class="card-body">
          <div class="reg-breakdown">
            <div class="reg-line"><span>إجمالي المبيعات قبل الاسترداد</span><b class="num">${money(s.net_sales + s.refunds)}</b></div>
            <div class="reg-line"><span>الاستردادات</span><b class="num">− ${money(s.refunds)}</b></div>
            <div class="reg-line"><span>صافي المبيعات</span><b class="num">${money(s.net_sales)}</b></div>
            <div class="reg-line"><span>الضريبة المحصلة بعد الاستردادات</span><b class="num">${money(s.tax_collected)}</b></div>
            <div class="reg-line"><span>الإيراد قبل الضريبة</span><b class="num">${money(s.revenue_ex_tax)}</b></div>
            <div class="reg-line"><span>الخصومات الممنوحة</span><b class="num">${money(s.discounts)}</b></div>
            <div class="reg-line"><span>تكلفة المنتجات والمستهلكات (COGS)</span><b class="num">${money(s.cogs)}</b></div>
            <div class="reg-line"><span>عمولات الأخصائيات</span><b class="num">${money(s.commissions)}</b></div>
            <div class="reg-line"><span>المصروفات التشغيلية</span><b class="num">${money(s.expenses)}</b></div>
            <div class="reg-line"><span>عدد الفواتير / متوسط الفاتورة</span><b class="num">${fmtNum(s.invoices_count)} · ${money(s.avg_ticket)}</b></div>
            <div class="reg-line"><span>عميلات جديدات خلال الفترة</span><b class="num">${fmtNum(s.new_customers)}</b></div>
            ${canProfit ? `<div class="reg-line total"><span>صافي الربح التقديري</span><b class="num ${s.net_profit < 0 ? 'red' : ''}">${money(s.net_profit)}</b></div>` : ''}
          </div>
          <div class="tiny muted mt-8">* الأرقام تقديرية لأغراض الإدارة الداخلية: الربح محسوب بعد استبعاد الضريبة؛ تكلفة المنتج تُحتسب من حركة المخزون ولقطة التكلفة، والمصروفات تشمل فقط ما سُجّل في النظام خلال الفترة.</div>
        </div>
      </div>`;
  }

  function exportCsv() {
    if (!data) return;
    const s = data.summary;
    const rows = [];
    rows.push(['تقرير رويال بيوتي', `${data.range.from} إلى ${data.range.to}`]);
    rows.push([]);
    rows.push(['الملخص المالي', 'القيمة (ج.م)']);
    rows.push(['صافي المبيعات شامل الضريبة', s.net_sales], ['الضريبة المحصلة بعد الاستردادات', s.tax_collected], ['الإيراد قبل الضريبة', s.revenue_ex_tax], ['الاستردادات', s.refunds], ['المحصّل', s.collected], ['الخصومات', s.discounts], ['تكلفة المنتجات والمستهلكات', s.cogs], ['العمولات', s.commissions], ['المصروفات', s.expenses], ['صافي الربح التقديري', s.net_profit], ['عدد الفواتير', s.invoices_count], ['متوسط الفاتورة', s.avg_ticket], ['الحجوزات', s.bookings], ['المكتملة', s.completed_appointments], ['الملغاة', s.cancelled_appointments], ['الغياب', s.no_shows], ['نسبة الحضور', s.attendance_rate ?? ''], ['عميلات جديدات', s.new_customers]);
    rows.push([]);
    rows.push(['الإيرادات اليومية', 'التاريخ', 'صافي المبيعات', 'الحجوزات']);
    for (const r of data.revenue_by_day) rows.push([r.label, r.date, r.value, r.bookings]);
    rows.push([]);
    rows.push(['أفضل الخدمات', 'الكمية', 'الإيراد']);
    for (const x of data.top_services) rows.push([x.name, x.qty, x.revenue]);
    rows.push([]);
    rows.push(['أداء الأخصائيات', 'عدد الخدمات', 'الإيراد', 'العمولة']);
    for (const e of data.top_employees) rows.push([e.name, e.services_count, e.revenue, e.commission]);
    rows.push([]);
    rows.push(['أفضل العميلات', 'الموبايل', 'عدد الفواتير', 'الإنفاق']);
    for (const c of data.top_customers) rows.push([c.name, c.phone, c.invoices_count, c.spent]);
    rows.push([]);
    rows.push(['طرق الدفع', 'عدد العمليات', 'الإجمالي']);
    for (const m of data.payment_methods) rows.push([METHODS[m.method] || m.method, m.count, m.total]);
    rows.push([]);
    rows.push(['المصروفات حسب البند', 'عدد المصروفات', 'الإجمالي']);
    for (const c of data.expenses_by_category) rows.push([c.category, c.count, c.total]);
    downloadCSV(`royal-beauty-report-${data.range.from}_${data.range.to}.csv`, rows);
  }

  await load();
}
