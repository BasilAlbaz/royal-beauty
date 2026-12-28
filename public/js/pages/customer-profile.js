// Royal Clients — customer profile
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, loadingBlock, errorBlock, emptyState, toast, toastError, confirmDialog } from '../ui.js';
import { icon } from '../icons.js';
import {
  esc, money, fmtDate, fmtTime, fmtDateTime, fmtNum, fmtRelative, avatarHtml, waLink, tierFor, todayStr, parseDT, dateFullAr, SOURCES, timeRange
} from '../format.js';
import { openCustomerForm, openAppointmentDrawer, statusPill, invStatusPill, openInvoiceModal } from '../shared.js';

export async function render(el, ctx) {
  const id = Number(ctx.params.id);
  const tab = ['overview', 'appointments', 'invoices', 'packages'].includes(ctx.query.tab) ? ctx.query.tab : 'overview';
  el.innerHTML = `<div class="page-head"><div><h2>ملف العميلة</h2></div></div>${loadingBlock()}`;

  let data, appts = [], invs = [], pkgs = null;
  try {
    data = await api.get(`/api/customers/${id}`);
  } catch (e) {
    el.innerHTML = errorBlock(e.status === 404 ? 'العميلة غير موجودة أو تم حذفها.' : e.message, 'cp-retry');
    qs('#cp-retry')?.addEventListener('click', () => render(el, ctx));
    return;
  }
  const c = data.customer;
  const canFin = !!data.can_finance && can('customers.finance');
  const reRender = () => render(el, { ...ctx, query: { ...ctx.query, tab: curTab } });
  let curTab = tab;

  try { appts = await api.get(`/api/customers/${id}/appointments`); } catch { appts = []; }
  if (canFin) { try { invs = await api.get(`/api/customers/${id}/invoices`); } catch { invs = []; } }
  try { pkgs = await api.get(`/api/customers/${id}/packages`); } catch { pkgs = { packages: [], loyalty: [], points_balance: 0 }; }

  const tags = String(c.tags || '').split(',').map((t) => t.trim()).filter(Boolean);
  const tier = tierFor(c.points);
  const upcoming = data.upcoming || [];
  const points = pkgs?.points_balance ?? c.points ?? 0;

  el.innerHTML = `
    <div class="page-head">
      <div>
        <a class="small muted" href="#/customers" style="display:inline-flex;align-items:center;gap:4px;margin-bottom:6px">${icon('arrow-right', 15)} كل العميلات</a>
        <h2>ملف العميلة</h2>
      </div>
      <div class="page-actions">
        <button class="btn btn-ghost" id="cp-wa" ${c.consent_whatsapp === 0 ? 'disabled title="العميلة غير موافقة على رسائل واتساب"' : ''}>${icon('whatsapp', 16)} واتساب</button>
        ${can('customers.manage') ? `<button class="btn btn-ghost" id="cp-edit">${icon('edit', 16)} تعديل البيانات</button>` : ''}
        ${can('pos.use') ? `<a class="btn btn-ghost" href="#/pos?customer=${id}">${icon('receipt', 16)} فاتورة جديدة</a>` : ''}
        ${can('appointments.manage') ? `<a class="btn btn-primary" href="#/appointments/new?customer=${id}">${icon('calendar-plus', 16)} حجز موعد</a>` : ''}
      </div>
    </div>

    <div class="profile-hero">
      ${avatarHtml(c.full_name, null, 'xl')}
      <div class="ph-main">
        <div class="ph-name">${esc(c.full_name)}
          ${tags.map((t) => `<span class="pill pill-gold no-dot">${esc(t)}</span>`).join('')}
          <span class="pill pill-${tier.label === 'عادية' ? 'neutral' : tier.label === 'فضية' ? 'blue' : 'gold'} no-dot" title="مستوى الولاء">${icon('crown', 12)} ${tier.label}</span>
        </div>
        <div class="ph-meta">
          <span class="num muted">${esc(c.code || '')}</span>
          <a class="num" href="tel:${esc(c.phone)}">${icon('phone', 14)} ${esc(c.phone)}</a>
          ${c.email ? `<a href="mailto:${esc(c.email)}">${icon('mail', 14)} ${esc(c.email)}</a>` : ''}
          <span>${icon('calendar', 14)} عضوة منذ ${esc(fmtDate(c.created_at))}</span>
          ${c.preferred_employee_name ? `<span>${icon('user', 14)} تفضّل ${esc(c.preferred_employee_name)}</span>` : ''}
        </div>
      </div>
    </div>

    ${c.medical_alerts ? `<div class="alert-box">${icon('alert', 17)}<div><b>تنبيه طبي مهم:</b> ${esc(c.medical_alerts)}</div></div>` : ''}

    <div class="profile-stats">
      ${canFin ? `<div class="ps-card"><div class="small">إجمالي الإنفاق</div><b class="num">${c.total_spent === null ? '—' : money(c.total_spent)}</b>${Number(c.dues || 0) > 0.005 ? `<div class="small red">عليها مديونية ${money(c.dues)}</div>` : '<div class="small muted">لا توجد مديونية</div>'}</div>` : ''}
      <div class="ps-card"><div class="small">الزيارات المكتملة</div><b class="num">${fmtNum(c.visits)}</b><div class="small muted">${c.no_shows > 0 ? `${c.no_shows} عدم حضور` : 'بدون غياب'}</div></div>
      ${canFin ? `<div class="ps-card"><div class="small">متوسط قيمة الزيارة</div><b class="num">${c.avg_ticket === null ? '—' : money(c.avg_ticket)}</b><div class="small muted">من الفواتير المسددة</div></div>` : ''}
      <div class="ps-card"><div class="small">جلسات الباقات المتبقية</div><b class="num">${fmtNum(c.remaining_sessions)}</b><div class="small muted">${(pkgs?.packages || []).filter((p) => p.effective_status === 'active').length} باقة نشطة</div></div>
      <div class="ps-card"><div class="small">نقاط الولاء</div><b class="num">${fmtNum(points)}</b><div class="small muted">المستوى: ${tier.label}</div></div>
      <div class="ps-card"><div class="small">آخر زيارة</div><b style="font-size:15px">${c.last_visit ? esc(fmtDate(c.last_visit)) : 'لم تزر بعد'}</b><div class="small muted">${c.last_visit ? esc(fmtRelative(c.last_visit)) : '—'}</div></div>
    </div>

    <div class="card">
      <div class="tabs" id="cp-tabs">
        <button class="tab ${curTab === 'overview' ? 'active' : ''}" data-tab="overview">${icon('user', 15)} نظرة عامة</button>
        <button class="tab ${curTab === 'appointments' ? 'active' : ''}" data-tab="appointments">${icon('calendar', 15)} المواعيد <span class="tab-count">${appts.length}</span></button>
        ${canFin ? `<button class="tab ${curTab === 'invoices' ? 'active' : ''}" data-tab="invoices">${icon('receipt', 15)} الفواتير <span class="tab-count">${invs.length}</span></button>` : ''}
        <button class="tab ${curTab === 'packages' ? 'active' : ''}" data-tab="packages">${icon('package', 15)} الباقات والنقاط</button>
      </div>
      <div class="card-body" id="cp-tab-body"></div>
    </div>`;

  qs('#cp-wa')?.addEventListener('click', () => {
    if (c.consent_whatsapp === 0) return;
    window.open(waLink(c.phone, `أهلاً ${c.full_name} 🌸 معك مركز رويال بيوتي…`), '_blank', 'noopener');
  });
  qs('#cp-edit')?.addEventListener('click', () => openCustomerForm(c, { onSaved: (saved) => { Object.assign(c, saved); reRender(); } }));
  qsa('#cp-tabs .tab').forEach((b) => b.addEventListener('click', () => {
    curTab = b.dataset.tab;
    qsa('#cp-tabs .tab').forEach((x) => x.classList.toggle('active', x === b));
    paintTab();
  }));

  function paintTab() {
    const body = qs('#cp-tab-body');
    if (!body) return;
    if (curTab === 'overview') body.innerHTML = overviewHtml();
    else if (curTab === 'appointments') { body.innerHTML = apptsHtml(); bindAppts(); }
    else if (curTab === 'invoices') { body.innerHTML = invsHtml(); bindInvs(); }
    else { body.innerHTML = pkgsHtml(); bindPkgs(); }
  }

  function overviewHtml() {
    const src = SOURCES[c.source] || c.source || '—';
    return `<div class="profile-grid">
      <div>
        <div class="sec-title" style="margin-top:0">${icon('id', 15)} البيانات الشخصية</div>
        <div class="info-list">
          <div class="info-item"><div class="ii-lbl">الاسم الكامل</div><div class="ii-val">${esc(c.full_name)}</div></div>
          <div class="info-item"><div class="ii-lbl">كود العميلة</div><div class="ii-val num">${esc(c.code || '—')}</div></div>
          <div class="info-item"><div class="ii-lbl">الموبايل / واتساب</div><div class="ii-val num">${esc(c.phone)} ${c.consent_whatsapp === 0 ? '<span class="pill pill-neutral no-dot">لا توافق على واتساب</span>' : ''}</div></div>
          <div class="info-item"><div class="ii-lbl">البريد الإلكتروني</div><div class="ii-val ltr" style="text-align:right">${esc(c.email || '—')}</div></div>
          <div class="info-item"><div class="ii-lbl">تاريخ الميلاد</div><div class="ii-val">${c.birth_date ? esc(fmtDate(c.birth_date)) : '—'}</div></div>
          <div class="info-item"><div class="ii-lbl">قناة التواصل المفضلة</div><div class="ii-val">${esc(c.preferred_contact || '—')}</div></div>
          <div class="info-item full"><div class="ii-lbl">العنوان</div><div class="ii-val">${esc(c.address || '—')}</div></div>
          <div class="info-item"><div class="ii-lbl">مصدر التعريف بالمركز</div><div class="ii-val">${esc(src)}</div></div>
          <div class="info-item"><div class="ii-lbl">موافقة الرسائل التسويقية</div><div class="ii-val">${c.consent_marketing ? '<span class="pill pill-green no-dot">موافقة</span>' : '<span class="pill pill-neutral no-dot">غير موافقة</span>'}</div></div>
          <div class="info-item full"><div class="ii-lbl">التصنيفات</div><div class="ii-val">${tags.length ? tags.map((t) => `<span class="chip">${esc(t)}</span>`).join(' ') : '—'}</div></div>
        </div>

        <div class="sec-title">${icon('heart', 15)} تفضيلات وملاحظات</div>
        <div class="info-list">
          <div class="info-item full"><div class="ii-lbl">تفضيلات العميلة</div><div class="ii-val">${c.preferences ? esc(c.preferences).replace(/\n/g, '<br>') : '<span class="muted">لا توجد تفضيلات مسجّلة</span>'}</div></div>
          <div class="info-item full"><div class="ii-lbl">ملاحظات عامة</div><div class="ii-val">${c.notes ? esc(c.notes).replace(/\n/g, '<br>') : '<span class="muted">لا توجد ملاحظات</span>'}</div></div>
        </div>
      </div>

      <div>
        <div class="sec-title" style="margin-top:0">${icon('calendar', 15)} المواعيد القادمة</div>
        ${upcoming.length ? `<div class="timeline">${upcoming.map((a) => {
          const d = parseDT(a.start_at);
          return `<div class="tl-item" data-appt="${a.id}" style="cursor:pointer">
            <div class="tl-date"><b class="num">${d.getDate()}</b><small>${esc(dateFullAr(a.start_at).split(' ')[0])}</small></div>
            <div class="tl-main">
              <b>${esc(a.services || 'موعد')}</b>
              <div class="small muted">${esc(fmtTime(a.start_at))} · ${esc(a.employees || '')}</div>
              <div class="mt-4">${statusPill(a.status)}</div>
            </div>
            <span class="muted">${icon('chevron-left', 16)}</span>
          </div>`;
        }).join('')}</div>` : `<div class="note-box muted">لا توجد مواعيد قادمة حالياً.</div>`}

        ${canFin && data.last_invoice ? `<div class="sec-title">${icon('receipt', 15)} آخر فاتورة</div>
        <button class="linked-invoice" id="cp-last-inv" style="width:100%;text-align:right;cursor:pointer">
          <span class="kpi-icon" style="width:34px;height:34px">${icon('receipt', 16)}</span>
          <div class="grow"><b class="num">${esc(data.last_invoice.number)}</b><div class="small muted">${esc(fmtDate(data.last_invoice.created_at))} · ${money(data.last_invoice.total)}</div></div>
          ${icon('chevron-left', 16)}
        </button>` : ''}

        ${can('loyalty.adjust') ? `<div class="sec-title">${icon('gift', 15)} نقاط الولاء</div>
        <button class="btn btn-ghost btn-sm btn-block" id="cp-adjust-points">${icon('star', 15)} تعديل نقاط الولاء</button>` : ''}
      </div>
    </div>`;
  }

  function apptsHtml() {
    if (!appts.length) return emptyState('calendar', 'لا توجد مواعيد لهذه العميلة', 'ابدئي بحجز أول موعد للعميلة.');
    return `<div class="table-wrap"><table class="table">
      <thead><tr><th>التاريخ والوقت</th><th>الخدمات</th><th>الأخصائيات</th><th>الحالة</th><th>الفاتورة</th><th></th></tr></thead>
      <tbody>${appts.map((a) => `<tr class="clickable" data-appt="${a.id}">
        <td><div class="bold num">${esc(fmtDate(a.start_at, false))}</div><div class="cell-sub">${esc(fmtTime(a.start_at))} — ${esc(fmtTime(a.end_at))}</div></td>
        <td>${(a.items || []).map((it) => `<div class="small">${esc(it.service_name)}${it.price != null ? ` <span class="muted num">· ${money(it.price)}</span>` : ''}</div>`).join('') || '<span class="muted">—</span>'}</td>
        <td>${(a.items || []).map((it) => `<div class="small" style="display:flex;align-items:center;gap:5px">${avatarHtml(it.employee_name, it.employee_color, 'sm')} ${esc(it.employee_name)}</div>`).join('') || '<span class="muted">—</span>'}</td>
        <td>${statusPill(a.status)}</td>
        <td>${a.invoice_id ? `<span class="pill pill-gold no-dot num">${esc(a.code || '')}</span>` : '<span class="muted small">لم تُفوتر</span>'}</td>
        <td class="text-left"><span class="muted">${icon('chevron-left', 16)}</span></td>
      </tr>`).join('')}</tbody></table></div>`;
  }
  function bindAppts() {
    qsa('#cp-tab-body [data-appt]').forEach((row) => row.addEventListener('click', () => {
      const apptId = Number(row.dataset.appt);
      openAppointmentDrawer(apptId, { onChanged: () => reRender() });
    }));
  }

  function invsHtml() {
    if (!invs.length) return emptyState('receipt', 'لا توجد فواتير بعد', 'ستظهر هنا كل فواتير العميلة عند إصدارها من نقطة البيع.');
    return `<div class="table-wrap"><table class="table">
      <thead><tr><th>رقم الفاتورة</th><th>التاريخ</th><th>الأصناف</th><th>الإجمالي</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${invs.map((i) => {
        const due = Math.max(0, Number(i.total || 0) - Number(i.paid_total || 0) - Number(i.refunded_total || 0));
        return `<tr class="clickable" data-inv="${i.id}">
          <td class="num bold">${esc(i.number)}</td>
          <td class="num">${esc(fmtDate(i.created_at))}</td>
          <td class="num">${i.items_count}</td>
          <td class="num bold">${money(i.total)}</td>
          <td class="num">${money(i.paid_total)}</td>
          <td class="num ${due > 0.005 ? 'red bold' : 'muted'}">${due > 0.005 ? money(due) : '—'}</td>
          <td>${invStatusPill(i.status)}</td>
          <td class="text-left"><span class="muted">${icon('chevron-left', 16)}</span></td>
        </tr>`;
      }).join('')}</tbody></table></div>`;
  }
  function bindInvs() {
    qsa('#cp-tab-body [data-inv]').forEach((row) => row.addEventListener('click', () => {
      openInvoiceModal(Number(row.dataset.inv), { onChanged: () => reRender() });
    }));
  }

  function pkgsHtml() {
    const list = pkgs?.packages || [];
    const ledger = pkgs?.loyalty || [];
    return `<div class="profile-grid">
      <div>
        <div class="sec-title" style="margin-top:0">${icon('package', 15)} باقات العميلة</div>
        ${list.length ? list.map((p) => {
          const st = p.effective_status;
          const cls = st === 'active' ? 'green' : st === 'exhausted' ? 'neutral' : st === 'expired' ? 'amber' : st === 'refunded' ? 'red' : 'neutral';
          const label = st === 'active' ? 'نشطة' : st === 'exhausted' ? 'مستهلكة بالكامل' : st === 'expired' ? 'منتهية الصلاحية' : st === 'refunded' ? 'مستردة' : st;
          const totalAll = (p.items || []).reduce((s, it) => s + it.total_sessions, 0);
          const usedAll = (p.items || []).reduce((s, it) => s + it.used_sessions, 0);
          return `<div class="pkg-card-sold">
            <div class="pcs-head">
              <div>
                <b>${esc(p.name)}</b>
                <div class="small muted">اشتُريت في ${esc(fmtDate(p.purchased_at, false))}${p.expires_at ? ` · تنتهي ${esc(fmtDate(p.expires_at, false))}` : ''}${p.invoice_number ? ` · فاتورة ${esc(p.invoice_number)}` : ''}</div>
              </div>
              <div style="text-align:left">
                <span class="pill pill-${cls} no-dot">${label}</span>
                <div class="small muted mt-4 num">${usedAll} / ${totalAll} جلسة</div>
              </div>
            </div>
            <div class="pcs-items">
              ${(p.items || []).map((it) => {
                const pct = it.total_sessions ? Math.round((it.used_sessions / it.total_sessions) * 100) : 0;
                return `<div class="pcs-item">
                  <span class="grow"><b>${esc(it.service_name)}</b><span class="small muted num">${it.used_sessions} مستخدمة من ${it.total_sessions} · متبقي ${it.total_sessions - it.used_sessions}</span></span>
                  <div class="progress"><span style="width:${pct}%"></span></div>
                </div>`;
              }).join('')}
            </div>
          </div>`;
        }).join('') : emptyState('package', 'لا توجد باقات مسجّلة', 'عند بيع باقة من نقطة البيع ستظهر هنا مع رصيد الجلسات.')}
      </div>
      <div>
        <div class="sec-title" style="margin-top:0">${icon('star', 15)} نقاط الولاء</div>
        <div class="loyalty-card">
          <div class="lc-pts num">${fmtNum(points)}</div>
          <div class="lc-info"><b>نقطة متاحة</b><span class="small" style="color:rgba(243,236,224,.6)">المستوى الحالي: ${tier.label}${tier.min > 0 ? ` (من ${fmtNum(tier.min)})` : ''}</span></div>
          ${icon('crown', 26)}
        </div>
        <div class="mt-12">
          ${ledger.length ? ledger.slice(0, 15).map((l) => `<div class="ledger-row">
            <div><b>${esc(l.reason || (l.points > 0 ? 'إضافة نقاط' : 'استبدال نقاط'))}</b><div class="tiny muted">${esc(fmtDateTime(l.created_at))}${l.invoice_id ? ` · فاتورة #${l.invoice_id}` : ''}</div></div>
            <span class="lr-amt num ${l.points >= 0 ? 'plus' : 'minus'}">${l.points > 0 ? '+' : ''}${fmtNum(l.points)}</span>
          </div>`).join('') : '<div class="note-box muted">لا توجد حركات نقاط بعد. تُضاف النقاط تلقائياً بعد كل فاتورة مسددة.</div>'}
        </div>
      </div>
    </div>`;
  }
  function bindPkgs() {}

  // Loose handlers on overview (delegated on tab body)
  qs('#cp-tab-body').addEventListener('click', (e) => {
    const a = e.target.closest('#cp-tab-body [data-appt]');
    if (a && curTab === 'overview') { openAppointmentDrawer(Number(a.dataset.appt), { onChanged: () => reRender() }); return; }
    if (e.target.closest('#cp-last-inv') && data.last_invoice) { openInvoiceModal(data.last_invoice.id, { onChanged: () => reRender() }); return; }
    if (e.target.closest('#cp-adjust-points')) openPointsModal();
  });

  function openPointsModal() {
    openLoyaltyModal();
  }

  paintTab();

  // ---- loyalty adjust modal (uses ui.js openModal dynamically imported to avoid clutter) ----
  async function openLoyaltyModal() {
    const { openModal } = await import('../ui.js');
    const m = openModal({
      title: 'تعديل نقاط الولاء', subtitle: `الرصيد الحالي: ${fmtNum(points)} نقطة`, en: 'Loyalty',
      body: `<div class="form-grid">
        <div class="field span-2"><label>عدد النقاط <span class="req">*</span></label><input class="input" id="lp-points" type="number" step="1" placeholder="مثال: 500 أو -200" value="100"><div class="hint">قيمة موجبة لإضافة نقاط، وقيمة سالبة لخصمها.</div></div>
        <div class="field span-2"><label>السبب <span class="req">*</span></label><input class="input" id="lp-reason" placeholder="مثال: تعويض عن تأخير، ترحيب بعضوية…"></div>
        <div class="form-error span-2 hidden" id="lp-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="lp-save">${icon('check', 16)} حفظ التعديل</button>`
    });
    const mEl = m.el;
    mEl.querySelector('.modal-foot [data-close]').addEventListener('click', () => m.close());
    mEl.querySelector('#lp-save').addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const pts = Number(qs('#lp-points', mEl).value);
      const reason = qs('#lp-reason', mEl).value.trim();
      const errEl = qs('#lp-err', mEl);
      if (!pts || !Number.isInteger(pts)) { errEl.textContent = 'أدخلي عدد نقاط صحيح (ليس صفراً).'; errEl.classList.remove('hidden'); return; }
      if (!reason) { errEl.textContent = 'اكتبي سبب تعديل النقاط.'; errEl.classList.remove('hidden'); return; }
      btn.disabled = true;
      try {
        await api.post('/api/loyalty/adjust', { customer_id: id, points: pts, reason });
        toast('تم تعديل نقاط الولاء بنجاح', 'success');
        m.close();
        reRender();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); btn.disabled = false; }
    });
  }
}
