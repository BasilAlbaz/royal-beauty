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

console.log('Modal layout assertions passed (desktop and mobile rules).');
