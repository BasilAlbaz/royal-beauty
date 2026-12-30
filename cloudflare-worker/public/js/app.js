// ROYAL BEAUTY — SPA bootstrap: auth, layout, hash router
import { api } from './api.js';
import { store, can, refreshPendingCount } from './store.js';
import { qs, closeAllLayers, toast, toastError, loadingBlock, errorBlock, observeReflowTables } from './ui.js';
import { icon } from './icons.js';
import { esc, dateFullAr, todayStr, ROLES } from './format.js';
import * as loginPage from './pages/login.js';
import * as dashboardPage from './pages/dashboard.js';
import * as appointmentsPage from './pages/appointments.js';
import * as newApptPage from './pages/new-appointment.js';
import * as posPage from './pages/pos.js';
import * as customersPage from './pages/customers.js';
import * as customerProfilePage from './pages/customer-profile.js';
import * as servicesPage from './pages/services.js';
import * as resourcesPage from './pages/resources.js';
import * as employeesPage from './pages/employees.js';
import * as hrPage from './pages/hr.js';
import * as inventoryPage from './pages/inventory.js';
import * as procurementPage from './pages/procurement.js';
import * as financePage from './pages/finance.js';
import * as packagesPage from './pages/packages.js';
import * as reportsPage from './pages/reports.js';
import * as marketingPage from './pages/marketing.js';
import * as settingsPage from './pages/settings.js';
import * as onlinePage from './pages/online.js';

const NAV = [
  { group: 'الرئيسية', items: [
    { key: 'dashboard', path: '/dashboard', label: 'لوحة التحكم', en: 'Royal Overview', ic: 'grid', perm: 'dashboard.view' }
  ] },
  { group: 'العمليات', items: [
    { key: 'appointments', path: '/appointments', label: 'الحجوزات', en: 'Royal Calendar', ic: 'calendar', perm: 'appointments.view' },
    { key: 'online', path: '/online', label: 'الحجز الإلكتروني', en: 'Royal Online', ic: 'globe', perm: 'online.view' },
    { key: 'pos', path: '/pos', label: 'الكاشير', en: 'Royal Checkout', ic: 'card', perm: 'pos.use' },
    { key: 'customers', path: '/customers', label: 'العميلات', en: 'Royal Clients', ic: 'users', perm: 'customers.view' }
  ] },
  { group: 'الفريق والخدمات', items: [
    { key: 'services', path: '/services', label: 'الخدمات', en: 'Royal Services', ic: 'sparkles', perm: 'services.view' },
    { key: 'resources', path: '/resources', label: 'الغرف والموارد', en: 'Royal Resources', ic: 'grid', perm: 'resources.view' },
    { key: 'employees', path: '/employees', label: 'الفريق', en: 'Royal Team', ic: 'crown', perm: 'employees.view' },
    { key: 'hr', path: '/hr', label: 'الحضور والرواتب', en: 'Royal HR', ic: 'clock', perm: ['hr.view', 'hr.manage', 'payroll.view', 'payroll.manage', 'hr.self'] },
    { key: 'inventory', path: '/inventory', label: 'المخزون', en: 'Royal Stock', ic: 'box', perm: 'inventory.view' }
  ] },
  { group: 'المال والنمو', items: [
    { key: 'procurement', path: '/procurement', label: 'الموردون والمشتريات', en: 'Royal Procurement', ic: 'cart', perm: ['suppliers.view', 'procurement.view'] },
    { key: 'finance', path: '/finance', label: 'المالية', en: 'Royal Finance', ic: 'dollar', perm: ['finance.view', 'finance.register'] },
    { key: 'packages', path: '/packages', label: 'الباقات', en: 'Royal Packages', ic: 'package', perm: 'packages.view' },
    { key: 'reports', path: '/reports', label: 'التقارير', en: 'Royal Insights', ic: 'bar-chart', perm: 'reports.view' },
    { key: 'marketing', path: '/marketing', label: 'التسويق', en: 'Royal Marketing', ic: 'megaphone', perm: 'marketing.view' }
  ] },
  { group: 'النظام', items: [
    { key: 'settings', path: '/settings', label: 'الإعدادات', en: 'Royal Settings', ic: 'sliders', perm: ['settings.view', 'users.manage', 'audit.view'] }
  ] }
];

const ROUTES = [
  { re: /^\/dashboard$/, key: 'dashboard', perm: 'dashboard.view', mod: dashboardPage, title: ['لوحة التحكم', 'Royal Overview'] },
  { re: /^\/appointments$/, key: 'appointments', perm: 'appointments.view', mod: appointmentsPage, title: ['الحجوزات', 'Royal Calendar'] },
  { re: /^\/online$/, key: 'online', perm: 'online.view', mod: onlinePage, title: ['الحجز الإلكتروني', 'Royal Online'] },
  { re: /^\/appointments\/new$/, key: 'appointments-new', nav: 'appointments', perm: 'appointments.manage', mod: newApptPage, title: ['حجز جديد', 'New Appointment'] },
  { re: /^\/pos$/, key: 'pos', perm: 'pos.use', mod: posPage, title: ['الكاشير', 'Royal Checkout'] },
  { re: /^\/customers$/, key: 'customers', perm: 'customers.view', mod: customersPage, title: ['العميلات', 'Royal Clients'] },
  { re: /^\/customers\/(\d+)$/, key: 'customer-profile', nav: 'customers', perm: 'customers.view', mod: customerProfilePage, params: ['id'], title: ['ملف العميلة', 'Client Profile'] },
  { re: /^\/services$/, key: 'services', perm: 'services.view', mod: servicesPage, title: ['الخدمات', 'Royal Services'] },
  { re: /^\/resources$/, key: 'resources', perm: 'resources.view', mod: resourcesPage, title: ['الغرف والموارد', 'Royal Resources'] },
  { re: /^\/employees$/, key: 'employees', perm: 'employees.view', mod: employeesPage, title: ['فريق العمل', 'Royal Team'] },
  { re: /^\/hr$/, key: 'hr', perm: ['hr.view', 'hr.manage', 'payroll.view', 'payroll.manage', 'hr.self'], mod: hrPage, title: ['الحضور والرواتب', 'Royal HR'] },
  { re: /^\/inventory$/, key: 'inventory', perm: 'inventory.view', mod: inventoryPage, title: ['المخزون', 'Royal Stock'] },
  { re: /^\/procurement$/, key: 'procurement', perm: ['suppliers.view', 'procurement.view'], mod: procurementPage, title: ['الموردون والمشتريات', 'Royal Procurement'] },
  { re: /^\/finance$/,  key: 'finance', perm: ['finance.view', 'finance.register'], mod: financePage, title: ['المالية والخزنة', 'Royal Finance'] },
  { re: /^\/packages$/, key: 'packages', perm: 'packages.view', mod: packagesPage, title: ['الباقات', 'Royal Packages'] },
  { re: /^\/reports$/, key: 'reports', perm: 'reports.view', mod: reportsPage, title: ['التقارير', 'Royal Insights'] },
  { re: /^\/marketing$/, key: 'marketing', perm: 'marketing.view', mod: marketingPage, title: ['التسويق والولاء', 'Royal Marketing'] },
  { re: /^\/settings$/, key: 'settings', perm: ['settings.view', 'users.manage', 'audit.view'], mod: settingsPage, title: ['الإعدادات', 'Royal Settings'] }
];

const appEl = () => qs('#app');
let navSeq = 0;

export function navigate(path, replace = false) {
  const target = '#' + path;
  if (location.hash === target) { route(); return; }
  if (replace) history.replaceState(null, '', target); else location.hash = target;
  if (replace) route();
}

function allowedNav() {
  return NAV.map((g) => ({ ...g, items: g.items.filter((it) => can(it.perm)) })).filter((g) => g.items.length);
}
function firstAllowedPath() {
  const g = allowedNav();
  return g.length ? g[0].items[0].path : '/dashboard';
}

function cleanupPage(el) {
  if (!el) return;
  for (const key of ['_dashboardCleanup', '_cleanupOnline', '_financeCleanup']) {
    try { if (typeof el[key] === 'function') el[key](); } catch { /* ignore */ }
    el[key] = null;
  }
}

function renderLogin() {
  cleanupPage(qs('#page'));
  window.__royalBootReady?.();
  closeAllLayers();
  document.title = 'تسجيل الدخول — ROYAL BEAUTY';
  loginPage.render(appEl(), { onLoggedIn: onLoggedIn });
}

async function onLoggedIn() {
  const ok = await loadSession();
  if (!ok) { renderLogin(); return; }
  layout();
  navigate(firstAllowedPath(), true);
}

async function loadSession() {
  try {
    // The session lives in an HttpOnly cookie, so a page refresh restores it from /api/auth/me.
    const me = await api.get('/api/auth/me');
    store.user = me.user;
    store.can = me.can || {};
    const info = await api.get('/api/public/info');
    store.info = info;
    return true;
  } catch {
    store.user = null; store.can = {};
    return false;
  }
}

function layout() {
  window.__royalBootReady?.();
  const nav = allowedNav();
  const u = store.user;
  const centerName = store.info?.center_name || 'ROYAL BEAUTY';
  appEl().innerHTML = `
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="sb-brand">
          <div class="sb-logo">RB</div>
          <div class="sb-brand-text">
            <div class="sb-name">ROYAL BEAUTY</div>
            <div class="sb-sub">${esc(store.info?.center_name || 'نظام إدارة مركز التجميل')}</div>
          </div>
          <button class="sb-close" id="btn-menu-close" type="button" aria-label="إغلاق القائمة">${icon('x', 18)}</button>
        </div>
        <nav class="sb-nav">
          ${nav.map((g) => `<div class="sb-group"><div class="sb-group-title">${esc(g.group)}</div>${g.items.map((it) => `
            <a class="sb-link" href="#${it.path}" data-nav="${it.key}">
              ${icon(it.ic, 18)}<span>${esc(it.label)}</span>
              ${it.key === 'appointments' ? `<span class="sb-count hidden" id="sb-pending">0</span>` : `<span class="en">${esc(it.en.replace('Royal ', ''))}</span>`}
            </a>`).join('')}</div>`).join('')}
        </nav>
        <div class="sb-foot">
          <div class="sb-user">
            ${userAvatar(u, 'sm')}
            <div class="grow"><div class="sb-user-name ellipsis">${esc(u.full_name)}</div><div class="sb-user-role">${esc(ROLES[u.role] || u.role)}</div></div>
            <button class="sb-logout" id="btn-logout" title="تسجيل الخروج" aria-label="تسجيل الخروج">${icon('logout', 17)}</button>
          </div>
        </div>
      </aside>
      <div class="sb-overlay" id="sb-overlay"></div>
      <div class="main">
        <header class="topbar">
          <button class="menu-btn" id="btn-menu" type="button" aria-label="فتح القائمة" aria-controls="sidebar" aria-expanded="false">${icon('menu', 20)}</button>
          <div class="topbar-title"><h1 id="tb-title">—</h1><div class="en" id="tb-en"></div></div>
          <div class="topbar-spacer"></div>
          <div class="topbar-date">${icon('calendar', 15)}<span>${esc(dateFullAr(todayStr()))}</span></div>
          ${can('appointments.manage') ? `<button class="btn btn-primary btn-sm" id="tb-new-appt">${icon('plus', 15)} <span class="hide-sm">حجز جديد</span></button>` : ''}
          ${can('pos.use') ? `<button class="btn btn-dark btn-sm" id="tb-new-invoice">${icon('card', 15)} <span class="hide-sm">فاتورة جديدة</span></button>` : ''}
        </header>
        <main class="page" id="page"></main>
      </div>
    </div>`;
  qs('#btn-menu')?.addEventListener('click', () => setSidebarOpen(true));
  qs('#btn-menu-close')?.addEventListener('click', () => { setSidebarOpen(false); qs('#btn-menu')?.focus(); });
  qs('#sb-overlay')?.addEventListener('click', () => setSidebarOpen(false));
  qs('.sb-nav')?.addEventListener('click', (e) => { if (e.target.closest('.sb-link')) setSidebarOpen(false); });
  qs('#btn-logout')?.addEventListener('click', logout);
  qs('#tb-new-appt')?.addEventListener('click', () => navigate('/appointments/new'));
  qs('#tb-new-invoice')?.addEventListener('click', () => navigate('/pos'));
  document.title = `${centerName} — ROYAL BEAUTY`;
  refreshPendingCount();
  observeReflowTables(qs('#page'));
}

function userAvatar(u, cls = '') {
  const [bg, fg] = ['#F6EBD8', '#8A6425'];
  const parts = String(u.full_name || '').trim().split(/\s+/);
  const init = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase();
  return `<span class="avatar ${cls}" style="background:${bg};color:${fg}">${esc(init)}</span>`;
}

async function logout() {
  try { await api.post('/api/auth/logout'); } catch { /* ignore */ }
  store.user = null; store.can = {};
  closeAllLayers();
  renderLogin();
}

function setTopbar(title, en) {
  const t = qs('#tb-title'), e = qs('#tb-en');
  if (t) t.textContent = title;
  if (e) e.textContent = en || '';
  document.title = `${title} — ROYAL BEAUTY`;
}
function highlightNav(key) {
  document.querySelectorAll('.sb-link').forEach((a) => a.classList.toggle('active', a.dataset.nav === key));
}

function setSidebarOpen(open) {
  document.body.classList.toggle('sb-open', open);
  qs('#btn-menu')?.setAttribute('aria-expanded', String(open));
}

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/dashboard';
  const [path, qsStr = ''] = raw.split('?');
  const query = {};
  new URLSearchParams(qsStr).forEach((v, k) => { query[k] = v; });
  return { path: path || '/dashboard', query };
}

async function route() {
  if (!store.user) return;
  const seq = ++navSeq;
  const { path, query } = parseHash();
  if (path === '/login' || path === '/') { navigate(firstAllowedPath(), true); return; }
  let matched = null, m = null, params = {};
  for (const r of ROUTES) {
    const mm = path.match(r.re);
    if (mm) { matched = r; m = mm; break; }
  }
  if (!matched) { navigate('/dashboard', true); return; }
  (matched.params || []).forEach((p, i) => { params[p] = m[i + 1]; });
  closeAllLayers();
  setSidebarOpen(false);
  highlightNav(matched.nav || matched.key);
  setTopbar(matched.title[0], matched.title[1]);
  const pageEl = qs('#page');
  if (!pageEl) return;
  cleanupPage(pageEl);
  if (!can(matched.perm)) {
    pageEl.innerHTML = `<div class="card card-pad">${errorBlock('ليس لديكِ صلاحية للوصول إلى هذه الشاشة.')}</div>`;
    return;
  }
  pageEl.innerHTML = loadingBlock();
  window.scrollTo({ top: 0 });
  try {
    await matched.mod.render(pageEl, { params, query, token: seq });
  } catch (e) {
    if (seq !== navSeq) return;
    console.error('[page render]', e);
    if (e?.status === 403) { pageEl.innerHTML = `<div class="card card-pad">${errorBlock(e.message || 'ليس لديك صلاحية')}</div>`; return; }
    pageEl.innerHTML = `<div class="card card-pad">${errorBlock(e?.message || 'حدث خطأ غير متوقع')}</div>`;
  }
}

window.addEventListener('hashchange', () => { if (store.user) route(); });
window.addEventListener('rb:unauthorized', () => {
  if (!store.user) return;
  store.user = null; store.can = {};
  toast('انتهت الجلسة — سجّلي الدخول مرة أخرى', 'error');
  renderLogin();
});

async function boot() {
  const ok = await loadSession();
  if (!ok) { renderLogin(); return; }
  layout();
  if (!location.hash || location.hash === '#' || location.hash === '#/login') navigate(firstAllowedPath(), true);
  else route();
}
boot();

// expose for debugging in console only
window.__royal = { store, navigate, reloadPending: refreshPendingCount };
