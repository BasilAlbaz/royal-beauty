// Settings — center configuration, users & audit log
import { api } from '../api.js';
import { can, store, refreshPendingCount } from '../store.js';
import { qs, qsa, pageHead, loadingBlock, errorBlock, emptyState, openModal, toast, setLoading, confirmDialog, debounce } from '../ui.js';
import { icon } from '../icons.js';
import { esc, fmtDate, fmtDateTime, fmtTime, ROLES, WEEKDAYS_AR, avatarHtml } from '../format.js';

const ROLE_DESC = {
  owner: 'صلاحيات كاملة على كل وحدات النظام بما فيها إدارة المستخدمين والإعدادات.',
  manager: 'كل الصلاحيات التشغيلية والمالية والإدارية ما عدا إدارة المستخدمين.',
  receptionist: 'الحجوزات، العميلات، نقطة البيع وإدارة الخزنة اليومية.',
  accountant: 'المالية والخزنة، اعتماد طلبات الاسترداد من مستخدم آخر، عرض الموردين والمشتريات وسداد الموردين، الحضور وإعداد مسير الرواتب (بدون اعتماد أو صرف)، التقارير والتسويق وسجل التدقيق. لا تقفل الفترات المالية.',
  specialist: 'ترى حجوزاتها وعميلاتها فقط — بدون أسعار أو بيانات مالية. بالإضافة إلى شاشة «حضوري وراتبي»: تسجيل الحضور والانصراف، طلبات إجازتها، مستهدفها وقسائم رواتبها.',
  inventory: 'إدارة المخزون والمنتجات والموردين وأوامر الشراء وفواتير المشتريات والمرتجعات؛ دون صلاحية سداد الموردين أو إدارة الخزنة.'
};

const AUDIT_LABELS = {
  'auth.login': 'تسجيل دخول', 'auth.login_failed': 'محاولة دخول فاشلة', 'auth.logout': 'تسجيل خروج',
  'customer.created': 'إضافة عميلة', 'customer.updated': 'تعديل عميلة',
  'appointment.created': 'حجز موعد', 'appointment.status_changed': 'تغيير حالة حجز', 'appointment.cancelled': 'إلغاء حجز', 'appointment.rescheduled': 'إعادة جدولة حجز',
  'invoice.issued': 'إصدار فاتورة', 'invoice.payment_collected': 'تحصيل مديونية فاتورة', 'invoice.refund_requested': 'طلب استرداد فاتورة', 'invoice.refunded': 'اعتماد وتنفيذ استرداد', 'invoice.refund_rejected': 'رفض طلب استرداد',
  'register.opened': 'فتح الخزنة', 'register.closed': 'إقفال الخزنة', 'expense.created': 'تسجيل مصروف', 'expense.approval_requested': 'طلب اعتماد مصروف', 'expense.approved': 'اعتماد مصروف', 'expense.rejected': 'رفض مصروف', 'finance.period_locked': 'قفل فترة مالية', 'finance.period_unlocked': 'إعادة فتح فترة مالية',
  'service.created': 'إضافة خدمة', 'service.updated': 'تعديل خدمة', 'employee.created': 'إضافة أخصائية', 'employee.updated': 'تعديل أخصائية',
  'product.created': 'إضافة منتج', 'product.updated': 'تعديل منتج', 'inventory.purchase': 'توريد مخزون', 'inventory.adjustment': 'تسوية مخزون',
  'package.created': 'إنشاء باقة', 'package.updated': 'تعديل باقة',
  'supplier.created': 'إضافة مورد', 'supplier.updated': 'تعديل بيانات مورد',
  'po.created': 'إنشاء أمر شراء', 'po.updated': 'تعديل أمر شراء', 'po.ordered': 'إرسال أمر شراء للمورد', 'po.cancelled': 'إلغاء أمر شراء', 'po.received': 'استلام أمر شراء',
  'purchase_invoice.created': 'تسجيل فاتورة مشتريات', 'purchase_invoice.voided': 'إلغاء فاتورة مشتريات', 'supplier_payment.created': 'سداد لمورد', 'purchase_return.created': 'تسجيل مرتجع مشتريات',
  'settings.updated': 'تعديل الإعدادات', 'user.created': 'إضافة مستخدم', 'user.updated': 'تعديل مستخدم', 'user.updated_password': 'تغيير كلمة مرور', 'user.password_changed': 'تغيير كلمة المرور وإبطال الجلسات', 'user.deactivated': 'تعطيل الحساب وإبطال الجلسات', 'user.sessions_revoked': 'إبطال جميع الجلسات', 'user.session_terminated': 'إنهاء جلسة واحدة',
  'loyalty.adjusted': 'تعديل نقاط ولاء', 'discount.approved': 'اعتماد خصم',
  'hr.attendance_recorded': 'تسجيل حضور وانصراف', 'hr.attendance_deleted': 'حذف سجل حضور',
  'hr.clock_in': 'تسجيل حضور ذاتي', 'hr.clock_out': 'تسجيل انصراف ذاتي',
  'hr.leave_requested': 'طلب إجازة', 'hr.leave_approved': 'اعتماد إجازة', 'hr.leave_rejected': 'رفض إجازة', 'hr.leave_cancelled': 'إلغاء إجازة',
  'hr.target_set': 'تحديد مستهدف شهري', 'hr.target_deleted': 'حذف مستهدف شهري',
  'hr.adjustment_created': 'إضافة بدل / خصم / سلفة', 'hr.adjustment_deleted': 'حذف بدل / خصم / سلفة',
  'hr.payroll_created': 'إنشاء مسودة مسير رواتب', 'hr.payroll_refreshed': 'تحديث مسير رواتب', 'hr.payroll_approved': 'اعتماد مسير رواتب',
  'hr.payroll_reverted': 'إرجاع مسير رواتب لمسودة', 'hr.payroll_paid': 'صرف مسير رواتب', 'hr.payroll_deleted': 'حذف مسودة مسير رواتب'
};

export async function render(el, ctx) {
  const tabs = [];
  if (can('settings.view')) tabs.push(['center', 'إعدادات المركز', 'settings']);
  if (can('users.manage')) tabs.push(['users', 'المستخدمون والصلاحيات', 'users']);
  if (can('audit.view')) tabs.push(['audit', 'سجل التدقيق', 'shield']);
  let tab = tabs.some((t) => t[0] === ctx.query.tab) ? ctx.query.tab : tabs[0][0];

  el.innerHTML = `${pageHead('الإعدادات', 'إعدادات المركز التشغيلية وقواعد العمل، إدارة حسابات المستخدمين وصلاحياتهم، وسجل التدقيق الكامل لكل العمليات الحساسة.', '', 'Royal Settings')}
    <div class="card">
      <div class="tabs" id="st-tabs">${tabs.map(([k, l, ic]) => `<button class="tab ${k === tab ? 'active' : ''}" data-tab="${k}">${icon(ic, 15)} ${l}</button>`).join('')}</div>
      <div class="card-body" id="st-body">${loadingBlock()}</div>
    </div>`;
  qsa('#st-tabs .tab').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; qsa('#st-tabs .tab').forEach((x) => x.classList.toggle('active', x === b)); paintTab(); }));

  function paintTab() {
    if (tab === 'center') loadCenter();
    else if (tab === 'users') loadUsers();
    else loadAudit();
  }

  /* ================= CENTER SETTINGS ================= */
  async function loadCenter() {
    const body = qs('#st-body'); body.innerHTML = loadingBlock();
    try {
      const s = await api.get('/api/settings');
      paintCenter(s);
    } catch (e) { body.innerHTML = errorBlock(e.message, 'st-c-retry'); qs('#st-c-retry')?.addEventListener('click', loadCenter); }
  }

  function paintCenter(s) {
    const body = qs('#st-body');
    const ro = can('settings.manage') ? '' : 'disabled';
    const wd = new Set((s.working_days || []).map(Number));
    body.innerHTML = `
      ${can('settings.manage') ? '' : `<div class="notice info mb-16">${icon('info', 16)}<div>عرض فقط — تعديل الإعدادات يتطلب صلاحية «إدارة الإعدادات».</div></div>`}
      <div class="set-grid">
        <div class="card">
          <div class="card-head"><div><h3>بيانات المركز</h3><div class="sub">تظهر على الفواتير المطبوعة وفي ترويسة النظام</div></div></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label>الاسم التجاري (بالإنجليزية)</label><input class="input ltr" id="set-name-en" value="${esc(s.center_name || '')}" ${ro}></div>
              <div class="field"><label>اسم المركز (بالعربية)</label><input class="input" id="set-name-ar" value="${esc(s.center_name_ar || '')}" ${ro}></div>
              <div class="field"><label>رقم الهاتف</label><input class="input ltr" id="set-phone" value="${esc(s.center_phone || '')}" ${ro}></div>
              <div class="field"><label>العملة</label><input class="input" id="set-currency" value="${esc(s.currency || 'ج.م')}" ${ro}></div>
              <div class="field span-full"><label>عنوان المركز</label><input class="input" id="set-address" value="${esc(s.center_address || '')}" ${ro}></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>مواعيد العمل والحجوزات</h3><div class="sub">تُستخدم في شاشة الحجز وتقويم المواعيد ومنع التعارض (BR-01)</div></div></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label>وقت الفتح</label><input class="input" type="time" id="set-open" value="${esc(s.open_time || '10:00')}" ${ro}></div>
              <div class="field"><label>وقت الإغلاق</label><input class="input" type="time" id="set-close" value="${esc(s.close_time || '22:00')}" ${ro}></div>
              <div class="field span-full"><label>أيام العمل</label>
                <div class="days-check">${WEEKDAYS_AR.map((d, i) => `<label class="day-check"><input type="checkbox" class="set-day" value="${i}" ${wd.has(i) ? 'checked' : ''} ${ro}><span>${d}</span></label>`).join('')}</div>
              </div>
              <div class="field"><label>خطوة المواعيد المتاحة (دقيقة)</label>
                <select class="select" id="set-step" ${ro}>${[5, 10, 15, 20, 30, 45, 60].map((v) => `<option value="${v}" ${Number(s.slot_step) === v ? 'selected' : ''}>${v} دقيقة</option>`).join('')}</select></div>
              <div class="field"><label>نسبة العربون من إجمالي الحجز (%)</label><input class="input" type="number" min="0" max="100" id="set-deposit" value="${s.deposit_percent ?? 20}" ${ro}></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>قواعد البيع والخصومات</h3><div class="sub">BR-07: الخصومات التي تتجاوز الحد تحتاج اعتماد الإدارة</div></div></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label>حد الخصم بدون اعتماد — نسبة (%)</label><input class="input" type="number" min="0" max="100" id="set-disc-pct" value="${s.discount_threshold_percent ?? 10}" ${ro}><div class="hint">أي خصم نسبي أعلى من هذه النسبة يوقف إصدار الفاتورة حتى تعتمد المديرة/المالكة. (0 = كل خصم يحتاج اعتماد)</div></div>
              <div class="field"><label>حد الخصم بدون اعتماد — مبلغ (ج.م)</label><div class="input-suffix"><input class="input" type="number" min="0" id="set-disc-amt" value="${s.discount_threshold_amount ?? 200}" ${ro}><span>ج.م</span></div><div class="hint">أي خصم بمبلغ أكبر من هذا الحد يحتاج اعتماد إدارة.</div></div>
              <div class="field"><label>حد اعتماد المصروفات (ج.م)</label><div class="input-suffix"><input class="input" type="number" min="0" max="1000000" id="set-exp-threshold" value="${s.expense_approval_threshold ?? 1000}" ${ro}><span>ج.م</span></div><div class="hint">المصروفات الأعلى من هذا الحد تتطلب اعتماد مديرة/مالكة أخرى قبل احتسابها ماليًا. 0 = كل مصروف يحتاج اعتمادًا.</div></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>الحضور والرواتب</h3><div class="sub">تُستخدم في حساب التأخير وخصم الغياب بمسير الرواتب</div></div></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label>فترة السماح للتأخير (دقيقة)</label><input class="input" type="number" min="0" max="120" step="1" id="set-grace" value="${s.late_grace_minutes ?? 10}" ${ro}><div class="hint">التسجيل بعد (بداية الشيفت + فترة السماح) يُحتسب تأخيرًا بعدد الدقائق الزائدة. 0 = بدون سماح.</div></div>
              <div class="field"><label>أيام العمل الشهرية لخصم الغياب</label><input class="input" type="number" min="20" max="31" step="1" id="set-workdays" value="${s.payroll_work_days ?? 30}" ${ro}><div class="hint">خصم اليوم = الراتب الأساسي ÷ عدد أيام العمل. الافتراضي 30 يومًا.</div></div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><div><h3>الضرائب والولاء</h3><div class="sub">تُطبّق تلقائيًا على الفواتير ونقاط العميلات</div></div></div>
          <div class="card-body">
            <div class="form-grid">
              <div class="field"><label>نسبة ضريبة القيمة المضافة (%)</label><input class="input" type="number" min="0" max="100" step="0.01" id="set-tax" value="${s.tax_rate ?? 0}" ${ro}><div class="hint">0 = بدون ضريبة (الافتراضي).</div></div>
              <div class="field"><label>مقسّم نقاط الولاء</label><input class="input" type="number" min="1" step="1" id="set-loyalty" value="${s.loyalty_divisor ?? 10}" ${ro}><div class="hint">كل 1 ج.م مدفوع = نقطة واحدة. مثال: 10 يعني كل 10 ج.م = نقطة.</div></div>
            </div>
            ${can('settings.manage') ? `<div class="form-error mt-16 hidden" id="set-err"></div>
            <button class="btn btn-primary btn-lg mt-16" id="set-save">${icon('check', 17)} حفظ جميع الإعدادات</button>
            <div class="tiny muted mt-8">التغييرات تُسجّل في سجل التدقيق وتُطبّق فورًا على كل المستخدمين.</div>` : ''}
          </div>
        </div>
      </div>`;

    qs('#set-save', body)?.addEventListener('click', async (ev) => {
      const errEl = qs('#set-err', body);
      errEl.classList.add('hidden');
      const payload = {
        center_name: qs('#set-name-en', body).value.trim(), center_name_ar: qs('#set-name-ar', body).value.trim(),
        center_phone: qs('#set-phone', body).value.trim(), center_address: qs('#set-address', body).value.trim(), currency: qs('#set-currency', body).value.trim(),
        open_time: qs('#set-open', body).value, close_time: qs('#set-close', body).value,
        working_days: qsa('.set-day', body).filter((c) => c.checked).map((c) => Number(c.value)),
        slot_step: Number(qs('#set-step', body).value), deposit_percent: Number(qs('#set-deposit', body).value),
        discount_threshold_percent: Number(qs('#set-disc-pct', body).value), discount_threshold_amount: Number(qs('#set-disc-amt', body).value),
        expense_approval_threshold: Number(qs('#set-exp-threshold', body).value),
        tax_rate: Number(qs('#set-tax', body).value), loyalty_divisor: Number(qs('#set-loyalty', body).value),
        late_grace_minutes: Number(qs('#set-grace', body).value), payroll_work_days: Number(qs('#set-workdays', body).value)
      };
      if (!Number.isInteger(payload.late_grace_minutes) || payload.late_grace_minutes < 0 || payload.late_grace_minutes > 120) { errEl.textContent = 'فترة السماح للتأخير لازم تكون رقمًا صحيحًا بين 0 و120 دقيقة.'; errEl.classList.remove('hidden'); return; }
      if (!Number.isInteger(payload.payroll_work_days) || payload.payroll_work_days < 20 || payload.payroll_work_days > 31) { errEl.textContent = 'أيام العمل الشهرية لخصم الغياب لازم تكون رقمًا صحيحًا بين 20 و31.'; errEl.classList.remove('hidden'); return; }
      if (!payload.working_days.length) { errEl.textContent = 'اختاري يوم عمل واحدًا على الأقل.'; errEl.classList.remove('hidden'); return; }
      const tMin = (t) => { const [h, m] = String(t || '').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
      const closeEff = tMin(payload.close_time) === 0 ? 1440 : tMin(payload.close_time); // 00:00 = منتصف الليل نهاية اليوم
      if (tMin(payload.open_time) >= closeEff) { errEl.textContent = 'وقت الفتح لازم يكون قبل وقت الإغلاق (ولو الإغلاق 12 منتصف الليل اختاري 00:00).'; errEl.classList.remove('hidden'); return; }
      if (!payload.center_name) { errEl.textContent = 'اكتبي الاسم التجاري للمركز.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true, 'جارٍ الحفظ…');
      try {
        const updated = await api.patch('/api/settings', payload);
        store.info = { ...(store.info || {}), ...updated };
        toast('تم حفظ الإعدادات بنجاح', 'success');
        paintCenter(updated);
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  /* ================= USERS ================= */
  let users = [], employees = [];
  let uSearch = '';
  async function loadUsers() {
    const body = qs('#st-body'); body.innerHTML = loadingBlock();
    try {
      [users, employees] = await Promise.all([api.get('/api/users'), api.get('/api/employees').catch(() => [])]);
      paintUsers();
    } catch (e) { body.innerHTML = errorBlock(e.message, 'st-u-retry'); qs('#st-u-retry')?.addEventListener('click', loadUsers); }
  }
  function paintUsers() {
    const body = qs('#st-body');
    const list = uSearch ? users.filter((u) => (u.full_name + ' ' + u.username + ' ' + (u.employee_name || '')).toLowerCase().includes(uSearch.toLowerCase())) : users;
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="us-search" placeholder="ابحثي بالاسم أو اسم المستخدم…" value="${esc(uSearch)}"></div>
        <div class="toolbar-spacer"></div>
        <button class="btn btn-primary" id="us-new">${icon('user-plus', 16)} مستخدم جديد</button>
      </div>
      <div class="notice info mb-16">${icon('shield', 16)}<div>حسابات الأخصائيات مرتبطة بملفات الموظفات (تظهر لهن حجوزاتهن وعميلاتهن فقط). كلمات المرور مشفّرة ولا يمكن استعراضها — يمكن فقط تعيين كلمة مرور جديدة.</div></div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>المستخدم</th><th>اسم الدخول</th><th>الدور الوظيفي</th><th>مرتبط بملف</th><th>الحالة</th><th>أُضيف في</th><th></th></tr></thead>
        <tbody>${list.map((u) => `<tr>
          <td><div style="display:flex;align-items:center;gap:9px">${avatarHtml(u.full_name, null, 'sm')}<div><b>${esc(u.full_name)}</b>${u.id === store.user.id ? ' <span class="pill pill-gold no-dot">أنت</span>' : ''}</div></div></td>
          <td><span class="ltr num">${esc(u.username)}</span></td>
          <td><span class="pill pill-${u.role === 'owner' ? 'gold' : u.role === 'manager' ? 'purple' : u.role === 'accountant' ? 'blue' : u.role === 'specialist' ? 'teal' : u.role === 'inventory' ? 'amber' : 'neutral'} no-dot">${esc(ROLES[u.role] || u.role)}</span><div class="cell-sub role-desc">${esc(ROLE_DESC[u.role] || '')}</div></td>
          <td class="small">${u.employee_name ? esc(u.employee_name) : '<span class="muted">—</span>'}</td>
          <td>${u.is_active ? '<span class="pill pill-green no-dot">نشط</span>' : '<span class="pill pill-neutral no-dot">موقوف</span>'}</td>
          <td class="num small">${esc(fmtDate(u.created_at))}</td>
          <td class="text-left flex gap-6"><button class="btn btn-ghost btn-sm" data-usessions="${u.id}">${icon('lock', 14)} الجلسات</button><button class="btn btn-ghost btn-sm" data-uedit="${u.id}">${icon('edit', 14)} تعديل</button></td>
        </tr>`).join('')}</tbody></table></div>`;
    qs('#us-search', body).addEventListener('input', debounce(() => { uSearch = qs('#us-search', body).value.trim(); paintUsers(); const inp = qs('#us-search'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }, 250));
    qs('#us-new', body).addEventListener('click', () => openUserModal(null));
    body.querySelectorAll('[data-uedit]').forEach((b) => b.addEventListener('click', () => openUserModal(users.find((u) => u.id === Number(b.dataset.uedit)))));
    body.querySelectorAll('[data-usessions]').forEach((b) => b.addEventListener('click', () => openSessionModal(users.find((u) => u.id === Number(b.dataset.usessions)))));
  }

  function openUserModal(user) {
    const isEdit = !!user;
    const role = user?.role || 'receptionist';
    const mh = openModal({
      title: isEdit ? `تعديل مستخدم: ${user.full_name}` : 'مستخدم جديد', en: 'Users', size: 'lg',
      body: `<div class="form-grid">
        <div class="field"><label>الاسم بالكامل <span class="req">*</span></label><input class="input" id="uf-name" value="${esc(user?.full_name || '')}" placeholder="مثال: مستخدم تجريبي"></div>
        <div class="field"><label>اسم الدخول (بالإنجليزية) <span class="req">*</span></label><input class="input ltr" id="uf-username" value="${esc(user?.username || '')}" placeholder="hoda" ${isEdit ? 'disabled' : ''} autocomplete="off"><div class="hint">${isEdit ? 'اسم الدخول غير قابل للتعديل.' : '3–30 حرف إنجليزي/أرقام صغيرة بدون مسافات.'}</div></div>
        <div class="field"><label>الدور الوظيفي <span class="req">*</span></label><select class="select" id="uf-role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === role ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select><div class="hint" id="uf-roledesc">${esc(ROLE_DESC[role] || '')}</div></div>
        <div class="field"><label>مرتبط بملف موظفة</label><select class="select" id="uf-emp"><option value="">— بدون ربط —</option>${employees.map((e) => `<option value="${e.id}" ${Number(user?.employee_id) === e.id ? 'selected' : ''}>${esc(e.full_name)}${e.is_active ? '' : ' (موقوفة)'}</option>`).join('')}</select><div class="hint" id="uf-emp-hint">إلزامي لحساب «أخصائية» — يحدد الحجوزات والعميلات التي تراها.</div></div>
        <div class="field"><label>${isEdit ? 'كلمة مرور جديدة (اتركيها فارغة للإبقاء على الحالية)' : 'كلمة المرور'} ${isEdit ? '' : '<span class="req">*</span>'}</label><input class="input ltr" id="uf-pass" type="password" autocomplete="new-password" placeholder="كلمة مرور قوية"><div class="hint">6 أحرف على الأقل محليًا؛ في الإنتاج 16 حرفًا وثلاثة أنواع أحرف، دون اسم المستخدم. تُخزَّن مشفّرة (scrypt).</div></div>
        <div class="field"><label>الحالة</label><label class="check" style="margin-top:6px"><input type="checkbox" id="uf-active" ${!user || user.is_active ? 'checked' : ''}> <span>الحساب نشط ويمكنه تسجيل الدخول</span></label>${isEdit && user.id === store.user.id ? '<div class="hint">أنت تعدّل حسابك الحالي.</div>' : ''}</div>
        <div class="form-error span-2 hidden" id="uf-err"></div>
      </div>`,
      footer: `<button class="btn btn-ghost" data-close>إلغاء</button><button class="btn btn-primary" id="uf-save">${icon('check', 16)} ${isEdit ? 'حفظ التعديلات' : 'إنشاء المستخدم'}</button>`
    });
    const m = mh.el, errEl = qs('#uf-err', m);
    const roleSel = qs('#uf-role', m), empSel = qs('#uf-emp', m);
    const syncRole = () => {
      qs('#uf-roledesc', m).textContent = ROLE_DESC[roleSel.value] || '';
      const isSpec = roleSel.value === 'specialist';
      empSel.disabled = !isSpec && roleSel.value !== 'manager' && roleSel.value !== 'accountant' && roleSel.value !== 'receptionist' && roleSel.value !== 'inventory' ? false : false;
      qs('#uf-emp-hint', m).textContent = isSpec ? 'إلزامي لحساب «أخصائية» — اخترى ملف الأخصائية المطابق.' : 'اختياري لبقية الأدوار (مفيد لربط الحساب بملف الموظفة).';
      qs('#uf-emp-hint', m).style.color = isSpec ? 'var(--red)' : '';
    };
    roleSel.addEventListener('change', syncRole); syncRole();
    m.querySelector('.modal-foot [data-close]').addEventListener('click', () => mh.close());
    qs('#uf-save', m).addEventListener('click', async (ev) => {
      errEl.classList.add('hidden');
      const pass = qs('#uf-pass', m).value;
      const body = {
        full_name: qs('#uf-name', m).value.trim(), role: roleSel.value, employee_id: empSel.value ? Number(empSel.value) : null,
        is_active: qs('#uf-active', m).checked
      };
      if (!isEdit) { body.username = qs('#uf-username', m).value.trim().toLowerCase(); body.password = pass; }
      else if (pass) body.password = pass;
      if (body.full_name.length < 2) { errEl.textContent = 'اكتبي الاسم بالكامل.'; errEl.classList.remove('hidden'); return; }
      if (!isEdit && !/^[a-z0-9._]{3,30}$/.test(body.username || '')) { errEl.textContent = 'اسم الدخول لازم يكون 3–30 حرف إنجليزي/أرقام/نقطة بدون مسافات.'; errEl.classList.remove('hidden'); return; }
      if ((!isEdit || pass) && pass.length < 6) { errEl.textContent = 'كلمة المرور لازم تكون 6 أحرف على الأقل.'; errEl.classList.remove('hidden'); return; }
      if (body.role === 'specialist' && !body.employee_id) { errEl.textContent = 'حساب الأخصائية لازم يرتبط بملف موظفة — اختاري الملف المطابق.'; errEl.classList.remove('hidden'); return; }
      setLoading(ev.currentTarget, true);
      try {
        if (isEdit) await api.patch(`/api/users/${user.id}`, body); else await api.post('/api/users', body);
        toast(isEdit ? 'تم تحديث المستخدم بنجاح' : 'تم إنشاء المستخدم بنجاح', 'success');
        mh.close();
        if (isEdit && user.id === store.user.id) refreshPendingCount();
        await loadUsers();
      } catch (e) { errEl.textContent = e.message; errEl.classList.remove('hidden'); setLoading(ev.currentTarget, false); }
    });
  }

  /* ================= USER SESSIONS ================= */
  async function openSessionModal(user) {
    if (!user) return;
    let data = { sessions: [] };
    try { data = await api.get(`/api/users/${user.id}/sessions`); } catch (e) { toast(e.message, 'error'); return; }
    const rows = (data.sessions || []).map((s) => `
      <div class="flex-between mb-8" style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;gap:10px;flex-wrap:wrap">
        <div style="min-width:0;flex:1">
          <div class="bold">${esc(s.device || 'جهاز غير معروف')} ${s.current ? '<span class="pill pill-green no-dot">هذه الجلسة</span>' : ''}</div>
          <div class="small muted num ltr" style="text-align:right">${esc(s.id)} · IP: ${esc(s.ip || '—')}</div>
          <div class="small muted">بدأت: ${esc(fmtDateTime(s.created_at))} · آخر نشاط: ${esc(fmtDateTime(s.last_seen_at || s.created_at))}</div>
          <div class="tiny muted">تنتهي: ${esc(fmtDateTime(s.expires_at))}${s.user_agent ? ` · <span title="${esc(s.user_agent)}">${esc(s.user_agent.slice(0, 70))}${s.user_agent.length > 70 ? '…' : ''}</span>` : ''}</div>
        </div>
        <button class="btn btn-danger btn-sm" data-term="${esc(s.id)}">${icon('x', 14)} إنهاء الجلسة</button>
      </div>`).join('') || '<div class="empty"><div class="small muted">لا توجد جلسات نشطة لهذا المستخدم.</div></div>';
    const mh = openModal({
      title: `جلسات المستخدم: ${user.full_name}`, en: 'Active Sessions', size: 'md',
      body: `<div class="mb-12">يمكن للمستخدم امتلاك 5 جلسات نشطة كحد أقصى (تُستبدل الأقدم تلقائيًا). يمكنك إنهاء جلسة محددة أو كل الجلسات؛ لن يستطيع المستخدم الاستمرار حتى يسجل الدخول من جديد.</div>${rows}`,
      footer: `<button class="btn btn-ghost" data-close>إغلاق</button><button class="btn btn-danger" id="us-revoke-all">${icon('logout', 15)} إنهاء جميع الجلسات</button>`
    });
    qs('[data-close]', mh.el)?.addEventListener('click', () => mh.close());
    mh.el.querySelectorAll('[data-term]').forEach((b) => b.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'إنهاء الجلسة', danger: true, confirmText: 'إنهاء', message: 'سيُلغى الوصول من هذا الجهاز. هل تريدين المتابعة؟' });
      if (!ok) return;
      try { await api.del(`/api/users/${user.id}/sessions/${encodeURIComponent(b.dataset.term)}`); toast('تم إنهاء الجلسة', 'success'); mh.close(); }
      catch (e) { toast(e.message, 'error'); }
    }));
    qs('#us-revoke-all', mh.el)?.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: 'إنهاء جميع الجلسات', danger: true, confirmText: 'إنهاء الكل', message: `سيُجبر المستخدم «${user.full_name}» على تسجيل الدخول من جديد من جميع الأجهزة.` });
      if (!ok) return;
      try { await api.post(`/api/users/${user.id}/sessions/revoke-all`); toast('تم إنهاء جميع الجلسات', 'success'); mh.close(); }
      catch (e) { toast(e.message, 'error'); }
    });
  }

  /* ================= AUDIT ================= */
  let auditRows = [], auditSearch = '';
  async function loadAudit() {
    const body = qs('#st-body'); body.innerHTML = loadingBlock();
    try { auditRows = await api.get('/api/audit', { limit: 200 }); paintAudit(); }
    catch (e) { body.innerHTML = errorBlock(e.message, 'st-a-retry'); qs('#st-a-retry')?.addEventListener('click', loadAudit); }
  }
  function paintAudit() {
    const body = qs('#st-body');
    const list = auditSearch ? auditRows.filter((r) => `${r.action} ${r.entity_type || ''} ${r.user_name || ''} ${JSON.stringify(r.details || {})}`.toLowerCase().includes(auditSearch.toLowerCase())) : auditRows;
    body.innerHTML = `
      <div class="toolbar">
        <div class="input-group">${icon('search', 17)}<input class="input" id="au-search" placeholder="ابحثي في السجل بالإجراء أو المستخدم أو التفاصيل…" value="${esc(auditSearch)}"></div>
        <div class="toolbar-spacer"></div>
        <span class="small muted">${list.length} من ${auditRows.length} سجل (آخر 200 عملية)</span>
        <button class="btn btn-ghost btn-sm" id="au-refresh">${icon('refresh', 14)} تحديث</button>
      </div>
      ${list.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>التاريخ والوقت</th><th>المستخدم</th><th>الإجراء</th><th>العنصر</th><th>التفاصيل</th></tr></thead>
        <tbody>${list.map((r) => `<tr>
          <td class="num" style="white-space:nowrap">${esc(fmtDate(r.created_at))}<div class="cell-sub">${esc(fmtTime(r.created_at))}</div></td>
          <td><b class="small">${esc(r.user_name || 'النظام')}</b><div class="cell-sub">${esc(ROLES[r.user_role] || r.user_role || '')}</div></td>
          <td><span class="pill pill-${/failed|cancel|refund|forfeit|closed/.test(r.action) ? 'amber' : /created|issued|opened|login$/.test(r.action) ? 'green' : 'blue'} no-dot">${esc(AUDIT_LABELS[r.action] || r.action)}</span><div class="cell-sub ltr" style="text-align:right">${esc(r.action)}</div></td>
          <td class="small">${r.entity_type ? `<span class="chip">${esc(r.entity_type)}${r.entity_id ? ` #${esc(r.entity_id)}` : ''}</span>` : '<span class="muted">—</span>'}</td>
          <td><div class="audit-details">${r.details ? esc(JSON.stringify(r.details)) : '—'}</div></td>
        </tr>`).join('')}</tbody></table></div>` : emptyState('shield', 'لا توجد سجلات', auditRows.length ? 'لا توجد نتائج مطابقة للبحث.' : 'ستظهر هنا كل العمليات الحساسة تلقائيًا.')}`;
    qs('#au-search', body).addEventListener('input', debounce(() => { auditSearch = qs('#au-search', body).value.trim(); paintAudit(); const inp = qs('#au-search'); if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }, 250));
    qs('#au-refresh', body).addEventListener('click', loadAudit);
  }

  paintTab();
}
