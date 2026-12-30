import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const dialogPages = ['employees', 'inventory', 'packages', 'services', 'settings'];

for (const page of dialogPages) {
  const source = await readFile(new URL(`../public/js/pages/${page}.js`, import.meta.url), 'utf8');
  assert.match(source, /size:\s*'lg'/, `${page} add/edit dialog must use the shared large modal`);
}

function rule(selector, source = css) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `missing CSS rule: ${selector}`);
  return match[1];
}

const modal = rule('.modal');
assert.match(modal, /width:\s*100%/);
assert.match(modal, /min-width:\s*min\(100%,\s*320px\)/);
assert.match(rule('.modal.lg'), /max-width:\s*720px/);
assert.match(rule('.modal.wide'), /max-width:\s*760px/);
assert.match(rule('.modal.xl'), /max-width:\s*940px/);
assert.match(rule('.modal.sm'), /max-width:\s*430px/);
assert.match(rule('.modal-body'), /min-width:\s*0/);
assert.match(rule('.form-grid'), /min-width:\s*0/);
assert.match(rule('.modal-foot'), /flex-wrap:\s*wrap/);

const mobileStyles = css.slice(css.indexOf('@media (max-width: 760px)'));
assert.notEqual(mobileStyles, css, 'missing mobile breakpoint');
assert.match(rule('.modal', mobileStyles), /min-width:\s*0/);
assert.match(rule('.modal', mobileStyles), /max-width:\s*100%/);
assert.match(rule('.form-grid, .form-grid.cols-3, .form-grid.cols-4', mobileStyles), /grid-template-columns:\s*1fr/);

const pages5 = await readFile(new URL('../public/pages5.css', import.meta.url), 'utf8');
const indexHtml = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
assert.ok(indexHtml.indexOf('/pages5.css') > indexHtml.indexOf('/pages4.css'), 'pages5.css must load after pages4.css');

const overviewStart = pages5.indexOf('@media (max-width: 820px)');
const stackStart = pages5.indexOf('@media (max-width: 760px)', overviewStart);
const overviewMobile = pages5.slice(overviewStart, stackStart);
assert.ok(overviewStart >= 0 && stackStart > overviewStart, 'missing overview mobile breakpoints');
assert.match(rule('.table-reflow', overviewMobile), /display:\s*block/);
assert.match(rule('.table-reflow thead', overviewMobile), /display:\s*none/);
assert.match(rule('.table-reflow td', overviewMobile), /min-width:\s*0\s*!important/);
assert.match(rule('.table-reflow td::before', overviewMobile), /content:\s*attr\(data-label\)/);
assert.match(rule('.table-reflow td.t-primary', overviewMobile), /grid-column:\s*1\s*\/\s*-1/);
assert.match(rule('.table-reflow td.actions, .table-reflow td.t-actions', overviewMobile), /grid-column:\s*1\s*\/\s*-1/);

const stackMobile = pages5.slice(stackStart);
assert.ok(stackMobile.length > 0, 'missing procurement stack breakpoint');
assert.match(rule('.proc-stack thead', stackMobile), /display:\s*none/);
assert.match(rule('.proc-stack td.proc-stack-main', stackMobile), /grid-column:\s*1\s*\/\s*-1/);

assert.match(rule('.fin-ap-sync', pages5), /margin-inline-start:\s*auto/);
assert.match(rule('.dash-approval-sync', pages5), /margin:/);

const dashboardSource = await readFile(new URL('../public/js/pages/dashboard.js', import.meta.url), 'utf8');
const approvalStart = dashboardSource.indexOf('async function refreshApprovalSummary');
const approvalEnd = dashboardSource.indexOf('\n  }\n', approvalStart);
const approvalRefresh = approvalStart >= 0 && approvalEnd > approvalStart ? dashboardSource.slice(approvalStart, approvalEnd) : '';
assert.ok(approvalRefresh.length > 0, 'dashboard approval refresh helper not found');
assert.doesNotMatch(approvalRefresh, /\bload\s*\(/, 'dashboard approvals refresh must update only the approvals card, not reload the dashboard');
assert.match(approvalRefresh, /paintApprovalSlot/, 'dashboard approvals refresh must repaint only the approvals slot');
assert.match(dashboardSource, /id="dash-approvals-slot"/);
assert.match(dashboardSource, /dash-approval-sync/);

const financeSource = await readFile(new URL('../public/js/pages/finance.js', import.meta.url), 'utf8');
assert.match(financeSource, /loadApprovals\(\{\s*silent:\s*true\s*\}\)/, 'finance approvals list must poll silently');
assert.match(financeSource, /_financeCleanup\s*=\s*stopApprovalsAuto/, 'finance approvals polling must stop when leaving the page');
assert.match(financeSource, /approvalsView/, 'finance approvals view state must survive refreshes');
assert.match(financeSource, /fin-ap-sync/, 'finance approvals toolbar must show last sync / errors');
assert.match(financeSource, /typeof x\.overdue === 'boolean'/, 'approval cards must honor the server overdue flag');

const appSource = await readFile(new URL('../public/js/app.js', import.meta.url), 'utf8');
assert.doesNotMatch(appSource, /if \(!getToken\(\)\)/, 'boot must restore a cookie session instead of checking localStorage');
assert.match(appSource, /cleanupPage/, 'route changes must invoke page cleanup callbacks');

const loginSource = await readFile(new URL('../public/js/pages/login.js', import.meta.url), 'utf8');
assert.doesNotMatch(loginSource, /royal123|demo-item|demo-grid|حساب تجريبي/, 'login screen must not expose demo accounts or the demo password');

// Public booking mobile regression: the step-3 honeypot must not create a ~10000px
// horizontal overflow (it produced a blank page on phones after the date step).
const bookCss = await readFile(new URL('../public/book.css', import.meta.url), 'utf8');
assert.doesNotMatch(bookCss, /\.pub-hp[^}]*left:\s*-\s*10000px/, 'booking honeypot must not use a -10000px left offset');
assert.match(bookCss, /overflow-x:\s*clip/, 'booking page must clip horizontal overflow');
const bookSource = await readFile(new URL('../public/js/book.js', import.meta.url), 'utf8');
assert.match(bookSource, /pub-content \.pub-panel[\s\S]{0,120}scrollIntoView/, 'step 3 must scroll the details panel into view on mobile');

const settingsSource = await readFile(new URL('../public/js/pages/settings.js', import.meta.url), 'utf8');
assert.match(settingsSource, /s\.device/, 'session management modal must show device metadata');
assert.match(settingsSource, /s\.last_seen_at/, 'session management modal must show last-seen time');

console.log('Modal and overview layout assertions passed (desktop and mobile rules).');
