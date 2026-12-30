// Royal Clients — customers directory
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, pageHead, loadingBlock, errorBlock, emptyState, debounce } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, money, fmtDate, fmtNum, avatarHtml, waLink, downloadCSV, todayStr, tierFor
} from '../format.js';
import { openCustomerForm } from '../shared.js';

export async function render(el, ctx) {
  let all = [], loading = true, error = null;
  const state = { search: ctx.query.search || '', filter: ctx.query.filter || 'all', sort: ctx.query.sort || 'recent' };

  el.innerHTML = `
    ${pageHead('عميلات المركز', 'ملفات كاملة لكل عميلة: الزيارات، الإنفاق، الباقات، النقاط والتفضيلات — ابحثي وتصفّحي بسهولة.', `
      <button class="btn btn-ghost" id="cu-export">${icon('download', 16)} تصدير CSV</button>
      ${can('customers.manage') ? `<button class="btn btn-primary" id="cu-new">${icon('user-plus', 16)} عميلة جديدة</button>` : ''}`, 'Royal Clients')}
    <div class="clients-stats" id="cu-stats"></div>
    <div class="card">
      <div class="card-body">
        <div class="toolbar">
          <div class="input-group">${icon('search', 17)}<input class="input" id="cu-search" placeholder="ابحثي بالاسم أو الموبايل أو الكود…" value="${esc(state.search)}"></div>
          <select class="select input-sm" id="cu-filter" style="width:auto;height:40px">
            <option value="all">كل العميلات</option>
            <option value="vip">عميلات VIP</option>
            <option value="packages">لديهن جلسات باقات</option>
            <option value="upcoming">لديهن حجوزات قادمة</option>
            ${can('customers.finance') ? `<option value="dues">عليهن مديونية</option>` : ''}
            <option value="marketing">غير موافقات على التسويق</option>
          </select>
          <select class="select input-sm" id="cu-sort" style="width:auto;height:40px">
            <option value="recent">الأحدث زيارة</option>
            <option value="name">الاسم (أ – ي)</option>
            <option value="visits">الأكثر زيارة</option>
            <option value="points">الأعلى نقاطًا</option>
            ${can('customers.finance') ? `<option value="spent">الأكثر إنفاقًا</option>` : ''}
          </select>
          <div class="toolbar-spacer"></div>
          <span class="small muted" id="cu-count"></span>
        </div>
        <div id="cu-list">${loadingBlock()}</div>
      </div>
    </div>`;
  qs('#cu-filter').value = state.filter; qs('#cu-sort').value = state.sort;

  qs('#cu-new')?.addEventListener('click', () => openCustomerForm(null, { onSaved: () => load() }));
  const applySearch = debounce((value) => { if (!qs('#cu-search')) return; state.search = value.trim(); load(); }, 300);
  qs('#cu-search').addEventListener('input', (e) => applySearch(e.currentTarget.value));
  qs('#cu-filter').addEventListener('change', (e) => { state.filter = e.target.value; paint(); });
  qs('#cu-sort').addEventListener('change', (e) => { state.sort = e.target.value; paint(); });
  qs('#cu-export').addEventListener('click', exportCsv);

  async function load() {
    loading = true; error = null;
    const listEl = qs('#cu-list');
    if (listEl) listEl.innerHTML = loadingBlock();
    try {
      all = await api.get('/api/customers', { search: state.search, limit: 300 });
    } catch (e) { error = e; }
    loading = false;
    paint();
  }

  function rowHtml(c) {
    const tags = String(c.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
    const isVip = tags.some((t) => /vip|ملكية|ذهبية/i.test(t)) || (c.total_spent !== null && Number(c.total_spent) >= 15000);
    const tier = tierFor(c.points);
    return `<tr class="clickable" data-id="${c.id}">
      <td><div class="client-name">${avatarHtml(c.full_name, null, 'sm')}<div><a href="#/customers/${c.id}">${esc(c.full_name)}</a><div class="cell-sub num">${esc(c.code || '')}</div></div></div></td>
      <td><span class="num ltr" style="display:inline-block">${esc(c.phone)}</span>${c.consent_whatsapp === 0 ? ` <span class="consent-off" title="لا توافق على رسائل واتساب">${icon('whatsapp', 13)}</span>` : ''}</td>
      <td><div class="tags-row">${isVip ? `<span class="pill pill-gold no-dot">VIP</span>` : ''}${tags.filter((t) => !/^vip$/i.test(t)).slice(0, 2).map((t) => `<span class="chip">${esc(t)}</span>`).join('')}${!tags.length && !isVip ? '<span class="muted">—</span>' : ''}</div></td>
      <td><span class="bold num">${c.visits}</span>${c.no_shows > 0 ? `<span class="cell-sub">${c.no_shows} عدم حضور</span>` : ''}</td>
      <td>${c.last_visit ? `<span class="num">${esc(fmtDate(c.last_visit, false))}</span><div class="cell-sub">${esc(fmtDate(c.last_visit, false).split(' ').slice(-1)[0] || '')}</div>` : `<span class="muted small">لم تزر بعد</span>`}</td>
      ${can('customers.finance') ? `<td><div class="num bold">${c.total_spent === null ? '—' : money(c.total_spent)}</div>${c.dues > 0 ? `<div class="cell-sub red">عليها ${money(c.dues)}</div>` : ''}</td>` : ''}
      <td>${c.remaining_sessions > 0 ? `<span class="pill pill-gold no-dot num">${c.remaining_sessions} جلسة</span>` : '<span class="muted">—</span>'}</td>
      <td><span class="pill pill-${tier.label === 'عادية' ? 'neutral' : tier.label === 'فضية' ? 'blue' : 'gold'} no-dot num" title="${esc(tier.label)}">${fmtNum(c.points)} نقطة</span></td>
      <td>${c.consent_whatsapp === 0 || c.consent_marketing === 0 ? `<span class="wa-off">${icon('whatsapp', 13)} غير موافقة</span>` : `<a class="wa-btn" href="${waLink(c.phone)}" target="_blank" rel="noopener" data-stop>${icon('whatsapp', 13)} واتساب</a>`}</td>
    </tr>`;
  }

  function paint() {
    const statsEl = qs('#cu-stats'), listEl = qs('#cu-list'), countEl = qs('#cu-count');
    if (!statsEl) return;
    if (error) { statsEl.innerHTML = ''; listEl.innerHTML = errorBlock(error.message, 'cu-retry'); qs('#cu-retry')?.addEventListener('click', load); return; }
    const nowMonth = todayStr().slice(0, 7);
    const newThisMonth = all.filter((c) => String(c.created_at || '').slice(0, 7) === nowMonth).length;
    const hasFin = can('customers.finance');
    const vipCount = all.filter((c) => String(c.tags || '').toLowerCase().includes('vip') || (hasFin && c.total_spent !== null && Number(c.total_spent) >= 15000) || Number(c.total_spent || 0) >= 15000).length;
    const withPkgs = all.filter((c) => c.remaining_sessions > 0).length;
    const totalPoints = all.reduce((s, c) => s + Number(c.points || 0), 0);
    statsEl.innerHTML = `
      <div class="mini-stat"><span class="ms-ic">${icon('users', 18)}</span><div><b class="num">${fmtNum(all.length)}</b><span>إجمالي العميلات المسجلات</span></div></div>
      <div class="mini-stat"><span class="ms-ic" style="background:var(--purple-soft);color:var(--purple)">${icon('sparkles', 18)}</span><div><b class="num">${fmtNum(newThisMonth)}</b><span>عميلات جديدات هذا الشهر</span></div></div>
      <div class="mini-stat"><span class="ms-ic">${icon('crown', 18)}</span><div><b class="num">${fmtNum(vipCount)}</b><span>عميلات VIP · ${fmtNum(withPkgs)} لديهن باقات نشطة</span></div></div>
      <div class="mini-stat"><span class="ms-ic" style="background:var(--green-soft);color:var(--green)">${icon('star', 18)}</span><div><b class="num">${fmtNum(totalPoints)}</b><span>إجمالي نقاط الولاء المتراكمة</span></div></div>`;

    let rows = all.slice();
    if (state.filter === 'vip') rows = rows.filter((c) => String(c.tags || '').toLowerCase().includes('vip') || Number(c.total_spent || 0) >= 15000);
    else if (state.filter === 'packages') rows = rows.filter((c) => c.remaining_sessions > 0);
    else if (state.filter === 'upcoming') rows = rows.filter((c) => !!c.next_appt_at);
    else if (state.filter === 'dues') rows = rows.filter((c) => Number(c.dues || 0) > 0.005);
    else if (state.filter === 'marketing') rows = rows.filter((c) => c.consent_marketing === 0);
    if (state.sort === 'name') rows.sort((a, b) => a.full_name.localeCompare(b.full_name, 'ar'));
    else if (state.sort === 'visits') rows.sort((a, b) => Number(b.visits) - Number(a.visits));
    else if (state.sort === 'points') rows.sort((a, b) => Number(b.points) - Number(a.points));
    else if (state.sort === 'spent') rows.sort((a, b) => Number(b.total_spent || 0) - Number(a.total_spent || 0));

    countEl.textContent = `${rows.length} عميلة`;
    if (!rows.length) {
      listEl.innerHTML = emptyState('users', state.search ? 'لا توجد نتائج مطابقة' : 'لا توجد عميلات بعد', state.search ? 'جرّبي كلمة بحث أخرى أو تأكدي من رقم الموبايل.' : 'أضيفي أول عميلة لبدء بناء قاعدة عميلات المركز.',
        can('customers.manage') ? `<button class="btn btn-primary btn-sm" id="cu-empty-new">${icon('user-plus', 15)} عميلة جديدة</button>` : '');
      qs('#cu-empty-new')?.addEventListener('click', () => openCustomerForm(null, { onSaved: () => load() }));
      return;
    }
    listEl.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>العميلة</th><th>الموبايل</th><th>التصنيفات</th><th>الزيارات</th><th>آخر زيارة</th>${hasFin ? '<th>إجمالي الإنفاق</th>' : ''}<th>جلسات الباقات</th><th>النقاط</th><th>التواصل</th></tr></thead>
      <tbody>${rows.map(rowHtml).join('')}</tbody></table></div>`;
    listEl.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('[data-stop]')) return;
      location.hash = `#/customers/${tr.dataset.id}`;
    }));
  }

  function exportCsv() {
    const hasFin = can('customers.finance');
    const rows = [['الكود', 'الاسم', 'الموبايل', 'التصنيفات', 'الزيارات', 'آخر زيارة', ...(hasFin ? ['إجمالي الإنفاق', 'المديونية'] : []), 'جلسات الباقات', 'النقاط', 'موافقة واتساب', 'موافقة تسويق']];
    for (const c of all) rows.push([c.code, c.full_name, c.phone, c.tags || '', c.visits, c.last_visit || '', ...(hasFin ? [c.total_spent ?? '', c.dues ?? ''] : []), c.remaining_sessions, c.points, c.consent_whatsapp ? 'نعم' : 'لا', c.consent_marketing ? 'نعم' : 'لا']);
    downloadCSV(`royal-beauty-clients-${todayStr()}.csv`, rows);
  }

  await load();
}
