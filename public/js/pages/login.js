// Login screen
import { api } from '../api.js';
import { icon } from '../icons.js';
import { esc } from '../format.js';

const DEMO = [
  ['owner', 'المالكة', 'كل الصلاحيات', 'crown'],
  ['manager', 'مديرة المركز', 'كل الصلاحيات عدا المستخدمين', 'sparkles'],
  ['reception', 'الاستقبال', 'الحجوزات والعميلات والكاشير', 'calendar'],
  ['accountant', 'المحاسبة', 'المالية والتقارير والاسترداد', 'dollar'],
  ['inventory', 'مسؤولة المخزون', 'المخزون والخدمات', 'box'],
  ['mona', 'أخصائية', 'جدولها وعميلاتها فقط', 'scissors']
];

export function render(root, { onLoggedIn }) {
  root.innerHTML = `
  <div class="login">
    <section class="login-visual">
      <div class="lv-top">
        <div class="lv-logo">RB</div>
        <div><div class="lv-wordmark">ROYAL BEAUTY</div><div class="lv-tag">BEAUTY CENTER MANAGEMENT</div></div>
      </div>
      <div class="lv-mid">
        <div class="lv-eyebrow">${icon('sparkles', 15)} نظام إدارة مراكز التجميل</div>
        <h1>فنّ إدارة الجمال،<br><em>بلمسة ملكية.</em></h1>
        <p>كل مواعيد مركزك، عميلاتك، فريقك، مخزونك وحساباتك في مكان واحد — مصمّم ليمنحكِ رؤية كاملة وتحكّمًا هادئًا في كل تفصيلة.</p>
        <ul class="lv-features">
          <li>${icon('calendar', 17)}<div><b>حجوزات بلا تعارض</b><span>جدول يومي بالأخصائيات، تأكيد وتذكير وإدارة عربون.</span></div></li>
          <li>${icon('card', 17)}<div><b>كاشير وفواتير فورية</b><span>خدمات، باقات، منتجات، خصومات معتمدة واسترداد موثّق.</span></div></li>
          <li>${icon('bar-chart', 17)}<div><b>أرقام واضحة كل يوم</b><span>إيرادات، أرباح، عمولات، خزنة وتقارير جاهزة للتصدير.</span></div></li>
          <li>${icon('users', 17)}<div><b>عميلاتك أولًا</b><span>ملفات كاملة، باقات، نقاط ولاء وبرامج تسويق ذكية.</span></div></li>
        </ul>
      </div>
      <div class="lv-foot"><span>© ${new Date().getFullYear()} ROYAL BEAUTY</span><span>صُنع بعناية لمراكز التجميل الراقية</span></div>
    </section>
    <section class="login-panel">
      <form class="login-card" id="login-form" novalidate autocomplete="on">
        <div class="lc-head">
          <span class="lc-eyebrow">مرحبًا بعودتكِ</span>
          <h2>تسجيل الدخول</h2>
          <p>أدخلي بيانات حسابك للوصول إلى مساحة العمل</p>
        </div>
        <div class="field">
          <label for="lg-user">اسم المستخدم</label>
          <div class="input-group">${icon('user', 17)}<input class="input" id="lg-user" name="username" type="text" autocomplete="username" placeholder="مثال: owner" autocapitalize="off" spellcheck="false" autofocus></div>
        </div>
        <div class="field">
          <label for="lg-pass">كلمة المرور</label>
          <div class="input-group">${icon('lock', 17)}<input class="input" id="lg-pass" name="password" type="password" autocomplete="current-password" placeholder="••••••••" style="padding-left:38px">
            <button type="button" class="pass-toggle" id="lg-eye" aria-label="إظهار كلمة المرور">${icon('eye', 17)}</button>
          </div>
        </div>
        <div class="login-error hidden" id="login-error" role="alert"></div>
        <button type="submit" class="btn btn-primary btn-lg btn-block" id="lg-submit">دخول إلى النظام ${icon('arrow-left', 18)}</button>
        <div class="login-divider"><span>أو ادخلي بحساب تجريبي</span></div>
        <div class="demo-grid" id="demo-grid">
          ${DEMO.map(([u, r, d, ic]) => `<button type="button" class="demo-item" data-user="${u}">
            <span class="demo-ic">${icon(ic, 17)}</span>
            <span class="demo-text"><b>${esc(r)}</b><span class="ltr">${u}</span></span>
          </button>`).join('')}
        </div>
        <p class="login-hint">كلمة المرور الموحّدة للحسابات التجريبية <span class="kbd ltr">royal123</span></p>
      </form>
    </section>
  </div>`;

  const form = root.querySelector('#login-form');
  const userEl = root.querySelector('#lg-user');
  const passEl = root.querySelector('#lg-pass');
  const errEl = root.querySelector('#login-error');
  const btn = root.querySelector('#lg-submit');
  const showErr = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
  const hideErr = () => errEl.classList.add('hidden');

  root.querySelector('#lg-eye').addEventListener('click', () => {
    const show = passEl.type === 'password';
    passEl.type = show ? 'text' : 'password';
    root.querySelector('#lg-eye').innerHTML = icon(show ? 'eye-off' : 'eye', 17);
    passEl.focus();
  });
  root.querySelectorAll('.demo-item').forEach((b) => b.addEventListener('click', () => {
    userEl.value = b.dataset.user;
    passEl.value = 'royal123';
    hideErr();
    passEl.focus();
  }));
  [userEl, passEl].forEach((el) => el.addEventListener('input', hideErr));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideErr();
    const username = userEl.value.trim();
    const password = passEl.value;
    if (!username || !password) { showErr('أدخلي اسم المستخدم وكلمة المرور'); return; }
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner dark"></span><span>جارٍ التحقق…</span>`;
    try {
      const res = await api.post('/api/auth/login', { username, password });
      await onLoggedIn(res.token);
    } catch (err) {
      showErr(err.message || 'تعذّر تسجيل الدخول');
      btn.disabled = false;
      btn.innerHTML = orig;
      passEl.select();
    }
  });
}
