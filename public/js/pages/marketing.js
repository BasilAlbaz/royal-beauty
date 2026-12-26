// Royal Marketing — segments & click-to-chat WhatsApp
import { api } from '../api.js';
import { can } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, toast } from '../ui.js';
import { icon } from '../icons.js';
import { esc, money, fmtNum, fmtDate, fmtRelative, avatarHtml, waLink, tierFor, downloadCSV, todayStr, MONTHS_AR, parseDT } from '../format.js';
import { store } from '../store.js';

const SEGMENTS = {
  vip: { label: 'عميلات VIP', icon: 'crown', desc: 'إجمالي إنفاق 15,000 ج.م أو أكثر داخل المركز — أولويات العروض والتجارب الحصرية.',
    tpl: (c) => `أهلاً ${c.full_name} 🌸\nتقديرًا لكونك من عميلاتنا المميزات في رويال بيوتي، يسعدنا أن نخصّك بعرض حصري هذا الأسبوع. تواصلي معنا لحجز موعدك 💛` },
  inactive: { label: 'عميلات غير نشطات', icon: 'clock', desc: 'مرّ أكثر من 45 يومًا على آخر زيارة — فرصة لاستعادتهن بعرض ترحيبي.',
    tpl: (c) => `اشتقنالك ${c.full_name} 🌸\nمرّ أكثر من 45 يومًا على آخر زيارة لك في رويال بيوتي، ووحشنا جمالك! احجزي موعدك هذا الأسبوع واستمتعي بخصم خاص للعودة 💛` },
  birthday: { label: 'أعياد ميلاد الشهر', icon: 'gift', desc: 'عميلات يحتفلن بعيد ميلادهن هذا الشهر — تهنئة + هدية.',
    tpl: (c) => `كل سنة وأنتِ طيبة يا ${c.full_name} 🎂\nبمناسبة عيد ميلادك، رويال بيوتي تهديك هدية خاصة خلال زيارتك القادمة هذا الشهر. بانتظارك 💛` },
  points: { label: 'رصيد نقاط مرتفع', icon: 'star', desc: 'عميلات لديهن 100 نقطة ولاء أو أكثر — ذكّروهن باستبدال النقاط.',
    tpl: (c) => `أهلاً ${c.full_name} 🌸\nلديك رصيد نقاط ولاء في رويال بيوتي يمكنك استبداله في زيارتك القادمة. احجزي الآن واستمتعي بمكافآتك 💛` }
};
const SEG_ORDER = ['vip', 'inactive', 'birthday', 'points'];

export async function render(el, ctx) {
  let d = null, error = null;
  let seg = SEGMENTS[ctx.query.seg] ? ctx.query.seg : 'vip';
  let search = '';
  const customMsg = {};

  el.innerHTML = `${pageHead('التسويق والولاء', 'شرائح عميلات جاهزة للتواصل: عرض خاص للعميلات المميزات، استعادة غير النشطات، تهنئة أعياد الميلاد، وتذكير برصيد النقاط — عبر واتساب بنقرة واحدة.', `
      <a class="btn btn-ghost" href="#/packages">${icon('package', 16)} الباقات</a>`, 'Royal Marketing')}
    <div id="mk-body">${loadingBlock()}</div>`;

  async function load() {
    error = null;
    try { d = await api.get('/api/marketing'); }
    catch (e) { error = e; }
    paint();
  }

  function segRows() { return (d?.segments?.[seg] || []).slice(); }

  function paint() {
    const body = qs('#mk-body');
    if (error) { body.innerHTML = errorBlock(error.message, 'mk-retry'); qs('#mk-retry')?.addEventListener('click', load); return; }
    const t = d.totals;
    body.innerHTML = `
      <div class="mkt-totals">
        ${SEG_ORDER.map((k) => `<div class="mkt-tile ${seg === k ? 'active' : ''}" data-seg="${k}" role="button" tabindex="0">
          <span class="mt-ic">${icon(SEGMENTS[k].icon, 19)}</span>
          <div><b class="num">${fmtNum(t[k])}</b><span>${SEGMENTS[k].label}</span></div>
        </div>`).join('')}
      </div>
      <div class="small muted mb-12" style="display:flex;gap:14px;flex-wrap:wrap">
        <span>${icon('users', 13)} إجمالي العميلات المسجلات: <b class="num">${fmtNum(t.customers)}</b></span>
        <span>${icon('star', 13)} إجمالي رصيد نقاط الولاء: <b class="num">${fmtNum(t.points_balance)}</b> نقطة</span>
        <span>${icon('info', 13)} كل 1 ج.م مدفوع = نقطة واحدة (قابل للتعديل من الإعدادات)</span>
      </div>
      <div class="card"><div class="card-body" id="mk-seg"></div></div>`;
    body.querySelectorAll('[data-seg]').forEach((tile) => {
      const go = () => { seg = tile.dataset.seg; paint(); };
      tile.addEventListener('click', go);
      tile.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });
    paintSeg();
  }

  function paintSeg() {
    const wrap = qs('#mk-seg'); if (!wrap) return;
    const meta = SEGMENTS[seg];
    const rows = segRows();
    const filtered = search ? rows.filter((c) => c.full_name.toLowerCase().includes(search.toLowerCase()) || String(c.phone).includes(search)) : rows;
    const eligible = filtered.filter((c) => c.consent_whatsapp !== 0 && c.consent_marketing !== 0);
    const optedOut = filtered.length - eligible.length;
    const tpl = customMsg[seg] ?? null;

    wrap.innerHTML = `
      <div class="flex-between gap-16 flex-wrap" style="align-items:flex-start;margin-bottom:12px">
        <div>
          <h3 style="font-size:16px;font-weight:600;display:flex;align-items:center;gap:8px">${icon(meta.icon, 18)} ${meta.label} <span class="pill pill-gold no-dot num">${rows.length} عميلة</span></h3>
          <div class="small muted mt-4">${meta.desc}${seg === 'inactive' ? ` (آخر زيارة قبل ${esc(fmtDate(d.cutoff_date))})` : ''}</div>
        </div>
        <div class="flex gap-8 flex-wrap">
          <div class="input-group" style="min-width:200px">${icon('search', 16)}<input class="input" id="mk-search" placeholder="ابحثي بالاسم أو الموبايل…" value="${esc(search)}" style="height:36px"></div>
          <button class="btn btn-ghost btn-sm" id="mk-export">${icon('download', 14)} تصدير الشريحة</button>
        </div>
      </div>
      <div class="msg-box">
        <div class="flex-between gap-8 flex-wrap" style="margin-bottom:6px">
          <span class="small bold" style="display:inline-flex;align-items:center;gap:6px">${icon('whatsapp', 15)} نص رسالة الواتساب (قابل للتعديل — يُرسل مع كل عميلة باسمها)</span>
          <button class="btn btn-ghost btn-sm" id="mk-reset-tpl">${icon('refresh', 13)} استعادة النص الافتراضي</button>
        </div>
        <textarea id="mk-tpl" dir="rtl">${esc(tpl ?? meta.tpl({ full_name: '{الاسم}' }))}</textarea>
        <div class="tiny muted mt-4">${optedOut > 0 ? `${icon('alert', 12)} ${optedOut} عميلة في هذه الشريحة غير موافقة على الرسائل التسويقية — لن يظهر لهن زر الواتساب التزامًا بموافقة العميلات.` : 'جميع العميلات في هذه الشريحة موافقات على التواصل التسويقي.'}</div>
      </div>
      <div id="mk-list"></div>`;

    qs('#mk-search', wrap).addEventListener('input', debounce(() => { search = qs('#mk-search', wrap).value.trim(); syncTpl(); paintSeg(); }, 250));
    qs('#mk-export', wrap).addEventListener('click', exportSeg);
    const ta = qs('#mk-tpl', wrap);
    ta.addEventListener('input', () => { customMsg[seg] = ta.value; });
    qs('#mk-reset-tpl', wrap).addEventListener('click', () => { delete customMsg[seg]; paintSeg(); });

    function syncTpl() { if (customMsg[seg] !== undefined) customMsg[seg] = ta.value; }

    const list = qs('#mk-list', wrap);
    if (!filtered.length) {
      list.innerHTML = emptyState(meta.icon, `لا توجد عميلات في شريحة «${meta.label}» حاليًا`, 'ستظهر العميلات تلقائيًا هنا عند انطباق معايير الشريحة عليهن.');
      return;
    }
    const cols = seg === 'vip' ? ['العميلة', 'الموبايل', 'إجمالي الإنفاق', 'الزيارات', 'آخر زيارة', 'الموافقة', 'التواصل']
      : seg === 'inactive' ? ['العميلة', 'الموبايل', 'آخر زيارة', 'منذ', 'الزيارات', 'الموافقة', 'التواصل']
      : seg === 'birthday' ? ['العميلة', 'الموبايل', 'عيد الميلاد', 'العمر', 'الزيارات', 'الموافقة', 'التواصل']
      : ['العميلة', 'الموبايل', 'رصيد النقاط', 'المستوى', 'الزيارات', 'الموافقة', 'التواصل'];
    list.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr>${cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead>
      <tbody>${filtered.map((c) => {
        const ok = c.consent_whatsapp !== 0 && c.consent_marketing !== 0;
        const msg = (customMsg[seg] ?? meta.tpl(c)).replace(/\{الاسم\}/g, c.full_name);
        const contact = ok
          ? `<a class="wa-btn" href="${waLink(c.phone, msg)}" target="_blank" rel="noopener">${icon('whatsapp', 14)} مراسلة واتساب</a>`
          : `<span class="wa-off" title="غير موافقة على الرسائل التسويقية">${icon('whatsapp', 13)} غير موافقة — لا تُرسل</span>`;
        const consent = ok ? '<span class="pill pill-green no-dot">موافقة</span>' : '<span class="pill pill-neutral no-dot">غير موافقة</span>';
        let mid = '';
        if (seg === 'vip') mid = `<td class="num bold">${money(c.total_spent)}</td><td class="num">${c.visits}</td><td>${c.last_visit_date ? esc(fmtDate(c.last_visit_date)) : '<span class="muted">—</span>'}</td>`;
        else if (seg === 'inactive') mid = `<td>${c.last_visit_date ? esc(fmtDate(c.last_visit_date)) : '<span class="muted">لم تزر بعد</span>'}</td><td>${c.days_since !== null && c.days_since !== undefined ? `<span class="pill pill-amber no-dot num">${c.days_since} يوم</span>` : (c.last_visit_date ? '<span class="muted">—</span>' : `<span class="pill pill-neutral no-dot">مسجلة ${esc(fmtDate(c.created_at))}</span>`)}</td><td class="num">${c.visits}</td>`;
        else if (seg === 'birthday') {
          const bd = String(c.birth_date || '');
          const day = Number(bd.slice(8, 10)); const monthIdx = Number(bd.slice(5, 7)) - 1;
          mid = `<td><span class="pill pill-${c.passed ? 'neutral' : 'gold'} no-dot">${icon('gift', 12)} ${day} ${MONTHS_AR[monthIdx] || ''}${c.passed ? ' (مضى)' : ''}</span></td><td class="num">${c.age_turning} سنة</td><td class="num">${c.visits}</td>`;
        } else {
          const tier = tierFor(c.points);
          mid = `<td class="num bold" style="color:var(--gold-deep);font-size:14px">${fmtNum(c.points)} نقطة</td><td><span class="pill pill-${tier.label === 'عادية' ? 'neutral' : tier.label === 'فضية' ? 'blue' : 'gold'} no-dot">${tier.label}</span></td><td class="num">${c.visits}</td>`;
        }
        return `<tr>
          <td><div style="display:flex;align-items:center;gap:8px">${avatarHtml(c.full_name, null, 'sm')}<div><a href="#/customers/${c.id}" class="bold">${esc(c.full_name)}</a><div class="cell-sub num">${esc(c.code || '')}${c.tags ? ` · ${esc(String(c.tags).split(',').slice(0, 2).join('، '))}` : ''}</div></div></div></td>
          <td class="num ltr" style="text-align:right">${esc(c.phone)}</td>
          ${mid}
          <td>${consent}</td>
          <td>${contact}</td>
        </tr>`;
      }).join('')}</tbody></table></div>
      ${eligible.length === 0 ? `<div class="notice mt-12">${icon('alert', 16)}<div>لا توجد عميلات موافقات على التواصل التسويقي في هذه النتائج — لم يُعرض أي زر واتساب.</div></div>` : ''}`;
  }

  function exportSeg() {
    const meta = SEGMENTS[seg];
    const rows = [[meta.label + ' — ' + todayStr()], ['الاسم', 'الموبايل', 'إجمالي الإنفاق', 'الزيارات', 'آخر زيارة', 'النقاط', 'موافقة واتساب', 'موافقة تسويق']];
    for (const c of segRows()) rows.push([c.full_name, c.phone, c.total_spent, c.visits, c.last_visit_date || '', c.points, c.consent_whatsapp ? 'نعم' : 'لا', c.consent_marketing ? 'نعم' : 'لا']);
    downloadCSV(`royal-beauty-marketing-${seg}-${todayStr()}.csv`, rows);
  }

  await load();
}

function debounce(fn, ms = 250) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
