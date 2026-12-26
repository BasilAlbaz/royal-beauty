// Static heuristic: finds helper identifiers used in a module but neither imported nor declared locally.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('../public/js/', import.meta.url));
const CORE = ['format.js', 'ui.js', 'icons.js', 'charts.js', 'shared.js', 'invoice-ui.js', 'store.js', 'api.js'];

function walk(dir) {
  const out = [];
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith('.js')) out.push(p);
  }
  return out;
}
function exportsOf(src) {
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const t = part.trim().split(/\s+as\s+/);
      if (t.length) names.add((t[1] || t[0]).trim());
    }
  }
  return names;
}
const pool = new Map(); // name -> module
const coreExports = {};
for (const c of CORE) {
  const src = readFileSync(join(ROOT, c), 'utf8');
  const ex = exportsOf(src);
  coreExports[c] = ex;
  for (const n of ex) if (!pool.has(n)) pool.set(n, c);
}
const files = walk(ROOT);
let issues = 0;
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  const imported = new Set();
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from/g)) {
    for (const part of m[1].split(',')) {
      const t = part.trim().split(/\s+as\s+/);
      if (t.length) imported.add((t[1] || t[0]).trim());
    }
  }
  for (const m of src.matchAll(/import\s+\*\s+as\s+([A-Za-z_$][\w$]*)/g)) imported.add(m[1]);
  // local declarations (very rough): any name followed by '=' , 'function name', 'const/let/var name', params
  const declared = new Set(imported);
  for (const m of src.matchAll(/(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1]);
  for (const m of src.matchAll(/\(([^)]*)\)\s*=>/g)) {
    for (const p of m[1].split(',')) { const n = p.trim().split(/[=\s:]/)[0]; if (n) declared.add(n); }
  }
  for (const m of src.matchAll(/function\s*[\w$]*\s*\(([^)]*)\)/g)) {
    for (const p of m[1].split(',')) { const n = p.trim().split(/[=\s:]/)[0]; if (n) declared.add(n); }
  }
  // strip strings and comments for usage search
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1 ')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
  // imported names actually used? (unused is fine)
  for (const [name, mod] of pool) {
    if (imported.has(name)) continue;
    const re = new RegExp('(?<![\\w$.\'"])' + name.replace(/\$/g, '\\$') + '(?![\\w$])');
    // only flag calls / property-style helper usage (name followed by '(' or '.')
    const reUse = new RegExp('(?<![\\w$.\'"])' + name.replace(/\$/g, '\\$') + '\\s*[(.]');
    if (!reUse.test(code)) continue;
    // if locally declared somewhere in file, skip (shadow / own helper)
    if (declared.has(name)) continue;
    console.log(`${rel}: uses '${name}' (from ${mod}) without import/declaration`);
    issues++;
  }
}
console.log(issues ? `\n${issues} potential issue(s)` : 'No missing-import heuristics triggered.');
