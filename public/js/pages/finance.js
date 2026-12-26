// Royal Finance — overview, transactions, register, expenses
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading, confirmDialog, debounce } from '../ui.js';
import { icon } from '../icons.js';
import { areaChart, barList } from '../charts.js';
import {
  esc, money, moneyK, fmtDate, fmtDateTime, fmtTime, todayStr, addDaysStr, downloadCSV, METHODS, PAY_TYPES, EXPENSE_CATEGORIES, parseDT
} from '../format.js';

const METHOD_COLORS = { cash: '#C6A15B', card: '#4A7FB0', wallet: '#7C5FB5', transfer: '#3A946D' };

function rangePresets() {
  const t = todayStr();
  return [
    ['today', 'اليوم', t, t],
    ['7d', 'آخر 7 أيام', addDaysStr(t, -6), t],
    ['30d', 'آخر 30 يومًا', addDaysStr(t, -29), t],
    ['month', 'هذا الشهر', t.slice(0, 8) + '01', t]
  ];
}

export async function render(el, ctx) {
  const canView = can('finance.view');
  const canReg = can('finance.register');
  const canManage = can('finance.manage');
  const tabs = [];
  if (canView) tabs.push(['overview', 'نظرة عامة', 'chart'], ['transactions', 'الحركات المالية', 'swap'], ['register', 'الخزنة', 'wallet'], ['expenses', 'المصروفات', 'receipt']);
  else if (canReg) tabs.push(['register', 'الخزنة', 'wallet']);
  let tab = tabs.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : tabs[0][0];

  const st = {
    preset: '30d', from: addDaysStr(todayStr(), -29), to: todayStr(),
    txKind: 'all', txFrom: addDaysStr(todayStr(), -29), txTo: todayStr(),
    expFrom: addDaysStr(todayStr(), -29), expTo: todayStr()
  };

  el.innerHTML = `
    ${pageHead('المالية', canView ? 'متابعة الإيرادات والمصروفات والأرباح، حركة الخزنة اليومية، وإقفال الدرج ومطابقة النقدية.' : 'إدارة الخزنة اليومية: فتح الدرج، متابعة النقدية والمبيعات، والإقفال ومطابقة الفرق.', `
      ${canView ? `<button class="btn btn-ghost" id="fin-export-tx">${icon('download', 16)} تصدير الحركات</button>` : ''}
      ${canManage ? `<button class="btn btn-primary" id="fin-new-exp">${icon('plus', 16)} مصروف جديد</button>` : ''}`, 'Royal Finance')}
    <div class="card">
      ${tabs.length > 1 ? `<div class="tabs" id="fin-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}">${icon(ic, 15)} ${l}</button>`).join('')}</div>` : ''}
      <div class="card-body" id="fin-body">${loadingBlock()}</div>
    </div>`;

  qsa('#fin-tabs .tab').forEach((b) => b.addEventListener('click', () => {
    tab = b.dataset.tab; qsa('#fin-tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); paintTab();
  }));
  qs('#fin-new-exp')?.addEventListener('click', () => openExpenseModal());
  qs('#fin-export-tx')?.addEventListener('click', exportTx);
  await paintTab();

  function paintTab() {
    if (tab === 'overview') loadOverview();
    else if (tab === 'transactions') loadTransactions();
    else if (tab === 'register') loadRegister();
    else if (tab === 'expenses') loadExpenses();
  }

  /* ================= OVERVIEW ================= */
  let ovCache = null;
  async function loadOverview() {
    const body = qs('#fin-body'); body.innerHTML = loadingBlock();
    try {
      const d = await api.get('/api/finance/overview', { from: st.from, to: st.to });
      ovCache = d;
      paintOverview(d);
    } catch (e) {
      body.innerHTML = errorBlock(e.message, 'fin-ov-retry'); qs('#fin-ov-retry')?.addEventListener('click', loadOverview);
    }
  }

  function paintOverview(d) {
    const body = qs('#fin-body');
    const t = d.totals;
    const presets = rangePresets();
    const canProfit = can('finance.profit');
    const kpi = (label, val, sub, ic, cls = '') => `<div class="card kpi"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon ${cls}">${icon(ic, 17)}</span></div><div class="kpi-value num">${val}</div><div class="kpi-foot">${sub}</div></div>`;
    body.innerHTML = `
      <div class="toolbar">
        <div class="segmented gold" id="fin-presets">${presets.map(([k, l]) => `<button data-preset="${k}" class="${st.from === presets.find((p) => p[0] === k)[2] && st.to === presets.find((p) => p[0] === k)[3] ? 'active' : ''}">${l}</button>`).join('')}</div>
        <input type="date" class="input" id="fin-from" value="${st.from}" style="width:150px;height:36px" max="${todayStr()}">
        <span class="muted small">إلى</span>
        <input type="date" class="input" id="fin-to" value="${st.to}" style="width:150px;height:36px" max="${todayStr()}">
        <button class="btn btn-ghost btn-sm" id="fin-apply">${icon('check', 14)} تطبيق</button>
        <div class="toolbar-spacer"></div>
        <button class="btn btn-ghost btn-sm" id="fin-exp-ov">${icon('receipt', 14)} مصروف جديد</button>
      </div>

      <div class="fin-kpis">
        ${kpi('صافي المبيعات', money(t.net_sales), `${t.invoices_count} فاتورة · ${t.refunds > 0 ? `استرداد ${money(t.refunds)}` : 'بدون استردادات'}`, 'dollar')}
        ${kpi('المحصّل فعليًا', money(t.collected), 'كل التحصيلات والعربون خلال الفترة', 'wallet', 'green')}
        ${kpi('المصروفات', money(t.expenses), `${d.expenses_by_category.length} بند مصروف`, 'receipt', 'red')}
        ${canProfit ? kpi('صافي الربح التقديري', money(t.net_profit), `هامش ${t.net_sales > 0 ? ((t.net_profit / t.net_sales) * 100).toFixed(1) : '0.0'}% من صافي المبيعات`, 'trending-up', 'purple') : kpi('متوسط الفاتورة', money(t.avg_ticket), 'متوسط قيمة الفاتورة', 'receipt', 'purple')}
      </div>

      <div class="fin-grid-2">
        <div class="card">
          <div class="card-head"><div><h3>التدفق المالي <span class="en">Cash Flow</span></h3><div class="sub">صافي المبيعات اليومية خلال ${esc(fmtDate(d.range.from))} ← ${esc(fmtDate(d.range.to))}</div></div><span class="chip">${icon('calendar', 13)} ${d.series.length} يوم</span></div>
          <div class="card-body">${areaChart(d.series, { height: 220, format: moneyK, color: '#C6A15B', tipFormat: (r) => `${r.label}: ${money(r.value)} · ${r.bookings} حجز` })}</div>
        </div>
        <div>
          <div class="card">
            <div class="card-head"><div><h3>${canProfit ? 'تحليل الربحية' : 'ملخص الفترة'}</h3><div class="sub">${canProfit ? 'من صافي المبيعات إلى صافي الربح' : 'المؤشرات التشغيلية للفترة'}</div></div></div>
            <div class="card-body">
              ${canProfit ? `
              <div class="reg-line"><span>صافي المبيعات</span><b class="num">${money(t.net_sales)}</b></div>
              <div class="reg-line"><span>تكلفة البضاعة والمستهلكات (COGS)</span><b class="num">− ${money(t.cogs)}</b></div>
              <div class="reg-line"><span>عمولات الأخصائيات</span><b class="num">− ${money(t.commissions)}</b></div>
              <div class="reg-line"><span>المصروفات التشغيلية</span><b class="num">− ${money(t.expenses)}</b></div>
              <div class="reg-line total"><span>صافي الربح التقديري</span><b class="num ${t.net_profit < 0 ? 'red' : ''}">${money(t.net_profit)}</b></div>
              <div class="tiny muted mt-8">* الربح تقديري: يعتمد على تكلفة المخزون المسجّلة ولا يشمل الإهلاك أو الضرائب أو الرواتب إن لم تُسجّل كمصروف.</div>` : `
              <div class="reg-line"><span>عدد الفواتير</span><b class="num">${t.invoices_count}</b></div>
              <div class="reg-line"><span>متوسط الفاتورة</span><b class="num">${money(t.avg_ticket)}</b></div>
              <div class="reg-line"><span>إجمالي الخصومات</span><b class="num">${money(t.discounts)}</b></div>
              <div class="reg-line"><span>عميلات جديدات</span><b class="num">${t.new_customers}</b></div>
              <div class="reg-line"><span>الحجوزات</span><b class="num">${t.bookings}</b></div>
              <div class="reg-line"><span>نسبة الحضور</span><b class="num">${t.attendance_rate === null ? '—' : t.attendance_rate + '%'}</b></div>`}
            </div>
          </div>
          <div class="card mt-16">
            <div class="card-head"><div><h3>التحصيل حسب طريقة الدفع</h3></div></div>
            <div class="card-body">${barList(d.by_method.map((m) => ({ label: METHODS[m.method] || m.method, value: m.total, color: METHOD_COLORS[m.method] || '#C6A15B', sharePct: null })), { format: money })}</div>
          </div>
        </div>
      </div>

      <div class="fin-grid-3">
        <div class="card">
          <div class="card-head"><div><h3>المصروفات حسب البند</h3><div class="sub">${d.expenses_by_category.reduce((s, c) => s + c.count, 0)} مصروف بإجمالي ${money(t.expenses)}</div></div><button class="btn btn-ghost btn-sm" id="fin-exp-ov2">${icon('plus', 14)} إضافة</button></div>
          <div class="card-body">${barList(d.expenses_by_category.map((c) => ({ label: c.category, value: c.total, color: '#B65C8A' })), { format: money })}</div>
        </div>
        <div class="card">
          <div class="card-head"><div><h3>مؤشرات الفترة</h3></div></div>
          <div class="card-body">
            <div class="reg-breakdown" style="grid-template-columns:1fr">
              <div class="reg-line"><span>صافي المبيعات</span><b class="num">${money(t.net_sales)}</b></div>
              <div class="reg-line"><span>المحصّل</span><b class="num">${money(t.collected)}</b></div>
              <div class="reg-line"><span>الاستردادات</span><b class="num ${t.refunds > 0 ? 'red' : ''}">${money(t.refunds)}</b></div>
              <div class="reg-line"><span>إجمالي الخصومات</span><b class="num">${money(t.discounts)}</b></div>
              <div class="reg-line"><span>عميلات جديدات</span><b class="num">${t.new_customers}</b></div>
              <div class="reg-line"><span>الحجوزات / المكتملة / الغياب</span><b class="num">${t.bookings} / ${t.completed} / ${t.no_shows}</b></div>
            </div>
          </div>
        </div>
      </div>`;

    body.querySelectorAll('#fin-presets button').forEach((b) => b.addEventListener('click', () => {
      const p = presets.find((x) => x[0] === b.dataset.preset);
      st.from = p[2]; st.to = p[3]; loadOverview();
    }));
    qs('#fin-apply', body).addEventListener('click', () => {
      const f = qs('#fin-from', body).value, t2 = qs('#fin-to', body).value;
      if (!f || !t2) { toast('اختاري الفترة من وإلى', 'error'); return; }
      if (f > t2) { toast('تاريخ البداية لازم يكون قبل النهاية', 'error'); return; }
      st.from = f; st.to = t2; loadOverview();
    });
    qs('#fin-exp-ov', body).addEventListener('click', () => openExpenseModal());
    qs('#fin-exp-ov2', body).addEventListener('click', () => openExpenseModal());
  }

  /* ================= TRANSACTIONS ================= */
  let txCache = [];
  let txNav = 0;
  async function loadTransactions() {
    const body = qs('#fin-body');
    const nav = ++txNav;
    body.innerHTML = loadingBlock();
    try {
      const rows = await api.get('/api/finance/transactions', { from: st.txFrom, to: st.txTo, kind: st.txKind });
      if (nav !== txNav) return;
      txCache = rows; paintTransactions(rows);
    } catch (e) {
      if (nav !== txNav) return;
      body.innerHTML = errorBlock(e.message, 'fin-tx-retry'); qs('#fin-tx-retry')?.addEventListener('click', loadTransactions);
    }
  }
  function paintTransactions(rows) {
    const body = qs('#fin-body');
    const pays = rows.filter((r) => r.kind === 'payment');
    const exps = rows.filter((r) => r.kind === 'expense');
    const inSum = pays.reduce((s, r) => s + Number(r.amount || 0), 0);
    const outSum = exps.reduce((s, r) => s + Number(r.amount || 0), 0);
    body.innerHTML = `
      <div class="toolbar">
        <input type="date" class="input" id="tx-from" value="${st.txFrom}" style="width:150px;height:36px" max="${todayStr()}">
        <span class="muted small">إلى</span>
        <input type="date" class="input" id="tx-to" value="${st.txTo}" style="width:150px;height:36px" max="${todayStr()}">
        <select class="select" id="tx-kind" style="width:auto;min-width:150px;height:36px">
          <option value="all" ${st.txKind === 'all' ? 'selected' : ''}>كل الحركات</option>
          <option value="payments" ${st.txKind === 'payments' ? 'selected' : ''}>المقبوضات فقط</option>
          <option value="expenses" ${st.txKind === 'expenses' ? 'selected' : ''}>المصروفات فقط</option>
        </select>
        <button class="btn btn-ghost btn-sm" id="tx-apply">${icon('check', 14)} تطبيق</button>
        <div class="toolbar-spacer"></div>
        <span class="chip">${icon('arrow-down-left', 13)} مقبوضات <b class="num" style="color:var(--green)">${money(inSum)}</b></span>
        <span class="chip">${icon('arrow-up-right', 13)} مصروفات <b class="num" style="color:var(--red)">${money(Math.abs(outSum))}</b></span>
        <span class="chip" style="background:var(--black);color:var(--gold-light)">الصافي <b class="num">${money(inSum + outSum)}</b></span>
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>التاريخ والوقت</th><th>النوع</th><th>البيان</th><th>العميلة / المرجع</th><th>طريقة الدفع</th><th>المبلغ</th><th>بواسطة</th></tr></thead>
        <tbody>${rows.map((r) => {
          const isPay = r.kind === 'payment';
          const label = isPay ? (PAY_TYPES[r.subtype] || 'تحصيل') : 'مصروف';
          const cls = isPay ? (Number(r.amount) < 0 ? 'purple' : 'green') : 'red';
          return `<tr class="${isPay ? '' : 'low-row'}">
            <td class="num" style="white-space:nowrap">${esc(fmtDate(r.dt))}<div class="cell-sub">${esc(fmtTime(r.dt))}</div></td>
            <td><span class="pill pill-${cls} no-dot">${esc(label)}</span></td>
            <td>${esc(r.description || '—')}${!isPay && r.ref ? `<div class="cell-sub">${esc(r.ref)}</div>` : ''}</td>
            <td>${r.customer_name ? esc(r.customer_name) : '<span class="muted">—</span>'}${r.ref ? `<div class="cell-sub num">${esc(r.ref)}</div>` : ''}</td>
            <td><span class="method-dot" style="background:${METHOD_COLORS[r.method] || '#999'}"></span>${esc(METHODS[r.method] || r.method || '—')}</td>
            <td class="num tx-amt ${Number(r.amount) >= 0 ? 'plus' : 'minus'}">${Number(r.amount) > 0 ? '+' : ''}${money(r.amount)}</td>
            <td class="small">${esc(r.user_name || '—')}</td>
          </tr>`;
        }).join('')}</tbody></table></div>` : emptyState('swap', 'لا توجد حركات مالية في الفترة', 'اختاري فترة أخرى أو عدّلي نوع الحركة.')}`;
    qs('#tx-apply', body).addEventListener('click', () => {
      const f = qs('#tx-from', body).value, t = qs('#tx-to', body).value;
      if (!f || !t || f > t) { toast('الفترة غير صحيحة', 'error'); return; }
      st.txFrom = f; st.txTo = t; loadTransactions();
    });
    qs('#tx-kind', body).addEventListener('change', (e) => { st.txKind = e.target.value; loadTransactions(); });
  }
  function exportTx() {
    if (tab !== 'transactions' || !txCache.length) { toast('افتحي تبويب «الحركات المالية» أولاً لتصدير بياناته', 'error'); return; }
    const rows = [['التاريخ', 'الوقت', 'النوع', 'البيان', 'العميلة', 'المرجع', 'طريقة الدفع', 'المبلغ', 'بواسطة']];
    for (const r of txCache) rows.push([fmtDate(r.dt), fmtTime(r.dt), r.kind === 'payment' ? (PAY_TYPES[r.subtype] || 'تحصيل') : 'مصروف', r.description || '', r.customer_name || '', r.ref || '', METHODS[r.method] || r.method || '', r.amount, r.user_name || '']);
    downloadCSV(`royal-beauty-transactions-${st.txFrom}_${st.txTo}.csv`, rows);
  }

  /* ================= REGISTER ================= */
  async function loadRegister() {
    const body = qs('#fin-body'); body.innerHTML = loadingBlock();
    try {
      const [cur, hist] = await Promise.all([
        api.get('/api/finance/register/current'),
        canView ? api.get('/api/finance/register/history').catch(() => []) : Promise.resolve([])
      ]);
      paintRegister(cur, hist);
    } catch (e) {
      body.innerHTML = errorBlock(e.message, 'fin-reg-retry'); qs('#fin-reg-retry')?.addEventListener('click', loadRegister);
    }
  }

  function paintRegister(cur, hist) {
    const body = qs('#fin-body');
    const s = cur.session, sum = cur.summary;
    const openHtml = s ? `
      <div class="card register-card mb-16">
        <div class="reg-status">
          <span class="rs-icon open">${icon('unlock', 20)}</span>
          <div class="grow">
            <b style="font-size:15.5px">الخزنة مفتوحة</b>
            <div class="small muted">فُتحت بواسطة ${esc(s.opened_by_name || '—')} · ${esc(fmtDateTime(s.opened_at))} · الرصيد الافتتاحي <span class="num">${money(s.opening_balance)}</span></div>
          </div>
          <span class="pill pill-green">جارية الآن</span>
        </div>
        <div class="card-body">
          <div class="fin-grid-2" style="margin-top:0">
            <div>
              <div class="sec-title" style="margin-top:0">${icon('wallet', 15)} المقبوضات حسب طريقة الدفع</div>
              ${(sum.by_method || []).length ? `<div class="reg-breakdown" style="grid-template-columns:1fr">
                ${sum.by_method.map((m) => `<div class="reg-line"><span><span class="method-dot" style="background:${METHOD_COLORS[m.method] || '#999'}"></span>${esc(METHODS[m.method] || m.method)} <span class="muted small">(${m.count} عملية)</span></span><b class="num ${Number(m.total) < 0 ? 'red' : ''}">${money(m.total)}</b></div>`).join('')}
              </div>` : `<div class="note-box muted">لا توجد مقبوضات مسجّلة في هذه الخزنة بعد.</div>`}
              <div class="sec-title">${icon('receipt', 15)} ملخص الخزنة</div>
              <div class="reg-line"><span>الرصيد الافتتاحي</span><b class="num">${money(sum.opening_balance)}</b></div>
              <div class="reg-line"><span>النقدية الواردة (نقدي)</span><b class="num">+ ${money(sum.cash_in)}</b></div>
              <div class="reg-line"><span>المصروفات النقدية</span><b class="num">− ${money(sum.cash_out)}</b></div>
              <div class="reg-line"><span>إجمالي المقبوضات (كل الطرق)</span><b class="num">${money(sum.net_payments)}</b></div>
              <div class="reg-line"><span>عدد عمليات المقبوضات</span><b class="num">${sum.payments_count} · مصروفات: ${sum.expenses_count}</b></div>
            </div>
            <div>
              ${canReg ? `
              <div class="reg-expected">
                <div class="re-lbl">النقدية المتوقعة في الدرج</div>
                <div class="re-val num">${money(sum.expected_cash)}</div>
                <div class="tiny muted">افتتاحي + نقدي وارد − مصروفات نقدية</div>
              </div>
              <div class="field mt-16"><label>النقدية الفعلية الموجودة في الدرج (بعد العدّ) <span class="req">*</span></label>
                <div class="input-suffix"><input class="input" id="reg-counted" type="number" min="0" step="0.5" placeholder="0.00" inputmode="decimal"><span>ج.م</span></div>
              </div>
              <div class="reg-diff" id="reg-diff"><span>الفرق (الفعلي − المتوقع)</span><b class="num">—</b></div>
              <div class="field mt-12"><label>ملاحظات الإقفال</label><input class="input" id="reg-notes" placeholder="مثال: فرق 10 ج.م بسبب فكّة، تم مراجعة الفواتير…"></div>
              <button class="btn btn-danger btn-lg btn-block mt-12" id="reg-close">${icon('lock', 17)} إقفال الخزنة ومطابقة الدرج</button>
              <div class="tiny muted mt-8">بعد الإقفال تُقفل الخزنة ولا يمكن تسجيل مقبوضات أو مصروفات نقدية حتى تُفتح خزنة جديدة. (BR-09)</div>` : `<div class="notice info">${icon('info', 16)}<div>إقفال الخزنة متاح لصلاحية «إدارة الخزنة». يمكنك متابعة حالة الخزنة والمقبوضات الحالية.</div></div>`}
            </div>
          </div>
        </div>
      </div>` : `
      <div class="card register-card mb-16">
        <div class="reg-status">
          <span class="rs-icon closed">${icon('lock', 20)}</span>
          <div class="grow">
            <b style="font-size:15.5px">لا توجد خزنة مفتوحة حاليًا</b>
            <div class="small muted">بدون خزنة مفتوحة لا يمكن تسجيل مقبوضات جديدة أو مصروفات نقدية. افتحي الخزنة برصيد الدرج الحالي.</div>
          </div>
          <span class="pill pill-neutral">مغلقة</span>
        </div>
        ${canReg ? `<div class="card-body">
          <div class="form-grid" style="max-width:520px">
            <div class="field span-full"><label>الرصيد الافتتاحي للدرج (ج.م) <span class="req">*</span></label>
              <div class="input-suffix"><input class="input" id="reg-opening" type="number" min="0" step="0.5" value="0" inputmode="decimal"><span>ج.م</span></div>
              <div class="hint">المبلغ النقدي الموجود فعليًا في الدرج قبل بدء اليوم (فكّة).</div></div>
            <div class="form-error span-full hidden" id="reg-open-err"></div>
            <div class="span-full"><button class="btn btn-primary btn-lg" id="reg-open">${icon('unlock', 17)} فتح الخزنة</button></div>
          </div>
        </div>` : ''}
      </div>`;

    const histHtml = canView ? `
      <div class="card">
        <div class="card-head"><div><h3>سجل إقفالات الخزنة <span class="en">Register History</span></h3><div class="sub">آخر ${hist.length} خزنة مُقفلة — المتوقع مقابل الفعلي والفرق</div></div>${canView ? `<button class="btn btn-ghost btn-sm" id="reg-hist-export">${icon('download', 14)} تصدير CSV</button>` : ''}</div>
        <div class="card-body">${hist.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>فتحت / أُقفلت</th><th>بواسطة</th><th>افتتاحي</th><th>المتوقع</th><th>الفعلي</th><th>الفرق</th><th>ملاحظات</th></tr></thead>
          <tbody>${hist.map((h) => {
            const diff = Number(h.difference || 0);
            const dcls = Math.abs(diff) < 0.005 ? 'ok' : diff < 0 ? 'short' : 'over';
            const dlabel = Math.abs(diff) < 0.005 ? 'مطابق' : diff < 0 ? `عجز ${money(Math.abs(diff))}` : `زيادة ${money(diff)}`;
            return `<tr>
              <td class="num" style="white-space:nowrap">${esc(fmtDate(h.opened_at, false))} <span class="cell-sub">${esc(fmtTime(h.opened_at))}</span><div class="cell-sub">حتى ${esc(fmtDate(h.closed_at, false))} ${esc(fmtTime(h.closed_at))}</div></td>
              <td class="small">${esc(h.opened_by_name || '—')}<div class="cell-sub">أقفلها: ${esc(h.closed_by_name || '—')}</div></td>
              <td class="num">${money(h.opening_balance)}</td>
              <td class="num">${money(h.expected_cash)}</td>
              <td class="num bold">${money(h.counted_cash)}</td>
              <td><span class="pill pill-${dcls === 'ok' ? 'green' : dcls === 'short' ? 'red' : 'amber'} no-dot num">${esc(dlabel)}</span></td>
              <td class="small muted" style="max-width:200px">${esc(h.notes || '—')}</td>
            </tr>`;
          }).join('')}</tbody></table></div>` : emptyState('wallet', 'لا توجد خزائن مُقفلة بعد', 'ستظهر هنا كل الخزائن بعد إقفالها مع نتيجة المطابقة.')}</div>
      </div>` : '';

    body.innerHTML = openHtml + histHtml;

    if (s) {
      const countedEl = qs('#reg-counted', body), diffEl = qs('#reg-diff', body);
      const expected = Number(sum.expected_cash);
      const syncDiff = () => {
        if (countedEl.value === '') { diffEl.className = 'reg-diff'; diffEl.innerHTML = '<span>الفرق (الفعلي − المتوقع)</span><b class="num">—</b>'; return; }
        const diff = Math.round((Number(countedEl.value) - expected) * 100) / 100;
        const cls = Math.abs(diff) < 0.005 ? 'ok' : diff < 0 ? 'short' : 'over';
        const lbl = Math.abs(diff) < 0.005 ? 'مطابق تمامًا ✓' : diff < 0 ? `عجز ${money(Math.abs(diff))}` : `زيادة ${money(diff)}`;
        diffEl.className = `reg-diff ${cls}`;
        diffEl.innerHTML = `<span>الفرق (الفعلي − المتوقع)</span><b class="num">${lbl}</b>`;
      };
      countedEl?.addEventListener('input', syncDiff);
      qs('#reg-close', body)?.addEventListener('click', async () => {
        const countedRaw = countedEl.value;
        if (countedRaw === '') { toast('أدخلي المبلغ الفعلي الموجود في الدرج', 'error'); countedEl.focus(); return; }
        const counted = Number(countedRaw);
        if (!(counted >= 0)) { toast('المبلغ الفعلي غير صحيح', 'error'); return; }
        const diff = Math.round((counted - expected) * 100) / 100;
        const ok = await confirmDialog({
          title: 'إقفال الخزنة', en: 'Close Register', danger: true, confirmText: 'إقفال الخزنة',
          message: `المتوقع في الدرج ${money(expected)} والفعلي ${money(counted)} — ${Math.abs(diff) < 0.005 ? 'مطابق تمامًا' : diff < 0 ? `عجز ${money(Math.abs(diff))}` : `زيادة ${money(diff)}`}. بعد الإقفال لا يمكن التراجع.`
        });
        if (!ok) return;
        const btn = qs('#reg-close', body);
        setLoading(btn, true, 'جارٍ الإقفال…');
        try {
          await api.post('/api/finance/register/close', { counted_cash: counted, notes: qs('#reg-notes', body).value.trim() });
          const diffTxt = Math.abs(diff) < 0.005 ? 'الدرج مطابق تمامًا' : diff < 0 ? `يوجد عجز ${money(Math.abs(diff))} — سُجّل في تقرير الإقفال` : `توجد زيادة ${money(diff)} — سُجّلت في تقرير الإقفال`;
          toast(`تم إقفال الخزنة بنجاح · ${diffTxt}`, Math.abs(diff) < 0.005 ? 'success' : 'info', 5000);
          await loadRegister();
        } catch (e) { toast(e.message, 'error', 5000); setLoading(btn, false); }
      });
    } else {
      qs('#reg-open', body)?.addEventListener('click', async () => {
        const val = qs('#reg-opening', body).value;
        const opening = Number(val || 0);
        const errEl = qs('#reg-open-err', body);
        errEl.classList.add('hidden');
        if (val === '' || !(opening >= 0)) { errEl.textContent = 'أدخلي رصيداً افتتاحياً صحيحاً (صفر أو أكثر).'; errEl.classList.remove('hidden'); return; }
        const btn = qs('#reg-open', body);
        setLoading(btn, true, 'جارٍ الفتح…');
        try {
          await api.post('/api/finance/register/open', { opening_balance: opening });
          toast('تم فتح الخزنة بنجاح', 'success');
          await loadRegister();
        } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(btn, false); }
      });
    }
    qs('#reg-hist-export', body)?.addEventListener('click', () => {
      const rows = [['فُتحت', 'أُقفلت', 'فتحها', 'أقفلها', 'افتتاحي', 'المتوقع', 'الفعلي', 'الفرق', 'ملاحظات']];
      for (const h of (hist || [])) rows.push([fmtDateTime(h.opened_at), h.closed_at ? fmtDateTime(h.closed_at) : '', h.opened_by_name || '', h.closed_by_name || '', h.opening_balance, h.expected_cash, h.counted_cash, h.difference, h.notes || '']);
      downloadCSV(`royal-beauty-register-history-${todayStr()}.csv`, rows);
    });
  }

  /* ================= EXPENSES ================= */
  let expCache = [];
  async function loadExpenses() {
    const body = qs('#fin-body'); body.innerHTML = loadingBlock();
    try {
      const rows = await api.get('/api/finance/expenses', { from: st.expFrom, to: st.expTo });
      expCache = rows; paintExpenses(rows);
    } catch (e) {
      body.innerHTML = errorBlock(e.message, 'fin-exp-retry'); qs('#fin-exp-retry')?.addEventListener('click', loadExpenses);
    }
  }
  function paintExpenses(rows) {
    const body = qs('#fin-body');
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const byMethod = {};
    for (const r of rows) byMethod[r.method] = (byMethod[r.method] || 0) + Number(r.amount || 0);
    body.innerHTML = `
      <div class="toolbar">
        <input type="date" class="input" id="ex-from" value="${st.expFrom}" style="width:150px;height:36px" max="${todayStr()}">
        <span class="muted small">إلى</span>
        <input type="date" class="input" id="ex-to" value="${st.expTo}" style="width:150px;height:36px" max="${todayStr()}">
        <button class="btn btn-ghost btn-sm" id="ex-apply">${icon('check', 14)} تطبيق</button>
        <div class="toolbar-spacer"></div>
        <span class="chip">${icon('receipt', 13)} ${rows.length} مصروف · الإجمالي <b class="num" style="color:var(--red)">${money(total)}</b></span>
        ${Object.entries(byMethod).map(([m, v]) => `<span class="chip"><span class="method-dot" style="background:${METHOD_COLORS[m] || '#999'}"></span>${esc(METHODS[m] || m)}: <b class="num">${money(v)}</b></span>`).join('')}
        ${canManage ? `<button class="btn btn-primary btn-sm" id="ex-new">${icon('plus', 14)} مصروف جديد</button>` : ''}
      </div>
      ${rows.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>التاريخ</th><th>البند</th><th>الوصف</th><th>طريقة الدفع</th><th>المبلغ</th><th>سُجّل بواسطة</th></tr></thead>
        <tbody>${rows.map((r) => `<tr>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(r.expense_date))}${r.register_opened_at ? '<div class="cell-sub">داخل خزنة مفتوحة</div>' : ''}</td>
          <td><span class="chip">${esc(r.category)}</span></td>
          <td>${esc(r.description)}</td>
          <td><span class="method-dot" style="background:${METHOD_COLORS[r.method] || '#999'}"></span>${esc(METHODS[r.method] || r.method)}</td>
          <td class="num tx-amt minus">− ${money(r.amount)}</td>
          <td class="small">${esc(r.created_by_name || '—')}</td>
        </tr>`).join('')}</tbody></table></div>` : emptyState('receipt', 'لا توجد مصروفات في الفترة', 'سجّلي الإيجار، الرواتب، المستلزمات والمصاريف الأخرى لتظهر في تحليل الربحية.',
          canManage ? `<button class="btn btn-primary btn-sm" id="ex-empty-new">${icon('plus', 15)} مصروف جديد</button>` : '')}`;
    qs('#ex-apply', body).addEventListener('click', () => {
      const f = qs('#ex-from', body).value, t = qs('#ex-to', body).value;
      if (!f || !t || f > t) { toast('الفترة غير صحيحة', 'error'); return; }
      st.expFrom = f; st.expTo = t; loadExpenses();
    });
    qs('#ex-new', body)?.addEventListener('click', () => openExpenseModal());
    qs('#ex-empty-new', body)?.addEventListener('click', () => openExpenseModal());
  }

  function openExpenseModal() {
    const mh = openModal({
      title: 'تسجيل مصروف جديد', en: 'Expense', subtitle: 'تُسجّل المصروفات النقدية داخل الخزنة المفتوحة وتُخصم من النقدية المتوقعة عند الإقفال.',
      body: `<div class="form-grid">
        <div class="field"><label>بند المصروف <span class="req">*</span></label><select class="select" id="xf-cat">${EXPENSE_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></div>
        <div class="field"><label>تاريخ المصروف <span class="req">*</span></label><input class="input" id="xf-date" type="date" value="${todayStr()}" max="${todayStr()}"></div>
        <div class="field span-2"><label>وصف المصروف <span class="req">*</span></label><input class="input" id="xf-desc" placeholder="مثال: إيجار شهر ديسمبر — شيك رقم 123"></div>
        <div class="field"><label>المبلغ (ج.م) <span class="req">*</span></label><div class="input-suffix"><input class="input" id="xf-amount" type="number" min="0" step="0.5" placeholder="0.00" inputmode="decimal"><span>ج.م</span></div></div>
        <div class="field"><label>طريقة الدفع</label><select class="select" id="xf-method"><option value="cash">نقدي (من الدرج)</option><option value="card">بطاقة</option><option value="wallet">محفظة إلكترونية</option><option value="transfer">تحويل بنكي</option></select><div class="hint">«نقدي» يتطلب خزنة مفتوحة ويُخصم من الدرج.</div></div>
        <div class="form-error span-2 hidden" id="xf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="xf-save">${icon('check', 16)} تسجيل المصروف</button>`
    });
    const m = mh.el;
    const errEl = qs('#xf-err', m);
    m.querySelector('.modal-foot [data-close]').addEventListener('click', () => mh.close());
    qs('#xf-save', m).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const body = { category: qs('#xf-cat', m).value, description: qs('#xf-desc', m).value.trim(), amount: Number(qs('#xf-amount', m).value), method: qs('#xf-method', m).value, expense_date: qs('#xf-date', m).value || todayStr() };
      if (!body.description) { errEl.textContent = 'اكتبي وصف المصروف.'; errEl.classList.remove('hidden'); return; }
      if (!(body.amount > 0)) { errEl.textContent = 'أدخلي مبلغ المصروف.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true);
      try {
        await api.post('/api/finance/expenses', body);
        toast('تم تسجيل المصروف بنجاح', 'success');
        mh.close();
        if (tab === 'expenses') await loadExpenses();
        else if (tab === 'overview') await loadOverview();
        else if (tab === 'register') await loadRegister();
        else { tab = canView ? 'expenses' : 'register'; paintTab(); }
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }
}
