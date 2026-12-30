// UI primitives: toasts, modal, drawer, confirm dialogs, helpers
import { esc } from './format.js';
import { icon } from './icons.js';

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function on(root, event, selector, handler) {
  root.addEventListener(event, (e) => {
    const target = e.target.closest(selector);
    if (target && root.contains(target)) handler(e, target);
  });
}

/* ---------------- Toast ---------------- */
export function toast(message, type = 'info', ms = 3800) {
  const root = qs('#toast-root');
  if (!root) return;
  const ic = type === 'success' ? 'check-circle' : type === 'error' ? 'alert' : 'info';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(ic, 18)}<div class="grow">${esc(message)}</div>`;
  root.appendChild(el);
  const remove = () => { el.classList.add('out'); setTimeout(() => el.remove(), 230); };
  el.addEventListener('click', remove);
  setTimeout(remove, ms);
}
export function toastError(e) {
  const msg = e?.message || 'حدث خطأ غير متوقع';
  toast(msg, 'error', 5000);
}

/* ---------------- Layers (modal / drawer) ---------------- */
const layers = [];
function syncBodyScroll() { document.body.style.overflow = layers.length ? 'hidden' : ''; }
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && layers.length) {
    const top = layers[layers.length - 1];
    if (top.dismissible !== false) { e.preventDefault(); top.close(); }
  }
});

export function openModal({ title = '', subtitle = '', en = '', body = '', footer = '', size = '', dismissible = true, onMount, onClose, className = '' }) {
  const root = qs('#modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal ${size} ${className}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div class="grow"><h3>${esc(title)} ${en ? `<span class="en">${esc(en)}</span>` : ''}</h3>${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ''}</div>
        <button class="modal-close" type="button" aria-label="إغلاق">${icon('x', 18)}</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-foot"${footer ? '' : ' hidden'}>${footer}</div>
    </div>`;
  let closed = false;
  const layer = {
    dismissible,
    close() {
      if (closed) return;
      closed = true;
      overlay.remove();
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
      syncBodyScroll();
      onClose?.();
    }
  };
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && dismissible) layer.close(); });
  qs('.modal-close', overlay).addEventListener('click', () => layer.close());
  root.appendChild(overlay);
  layers.push(layer);
  syncBodyScroll();
  const handle = {
    el: overlay, modal: qs('.modal', overlay), body: qs('.modal-body', overlay), foot: qs('.modal-foot', overlay),
    close: layer.close, setTitle(t) { qs('.modal-head h3', overlay).innerHTML = esc(t); }
  };
  onMount?.(handle);
  setTimeout(() => { const f = qs('[autofocus]', overlay) || qs('input:not([type=hidden]):not([disabled]), select, textarea', qs('.modal-body', overlay)); if (f && window.innerWidth > 760) { try { f.focus({ preventScroll: true }); } catch { /* ignore */ } } }, 60);
  return handle;
}

export function openDrawer({ title = '', subtitle = '', body = '', footer = '', wide = false, onMount, onClose }) {
  const root = qs('#modal-root');
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div class="drawer-overlay"></div>
    <aside class="drawer ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
      <div class="drawer-head">
        <div class="grow"><h3>${esc(title)}</h3>${subtitle ? `<div class="sub small muted">${esc(subtitle)}</div>` : ''}</div>
        <button class="modal-close" type="button" aria-label="إغلاق">${icon('x', 18)}</button>
      </div>
      <div class="drawer-body">${body}</div>
      <div class="drawer-foot"${footer ? '' : ' hidden'}>${footer}</div>
    </aside>`;
  const overlayEl = wrap.firstElementChild;
  const drawerEl = qs('.drawer', wrap);
  let closed = false;
  const layer = {
    close() {
      if (closed) return;
      closed = true;
      wrap.remove();
      const i = layers.indexOf(layer);
      if (i >= 0) layers.splice(i, 1);
      syncBodyScroll();
      onClose?.();
    }
  };
  overlayEl.addEventListener('click', layer.close);
  qs('.modal-close', wrap).addEventListener('click', layer.close);
  root.appendChild(wrap);
  layers.push(layer);
  syncBodyScroll();
  const handle = {
    el: wrap, drawer: drawerEl, body: qs('.drawer-body', wrap), foot: qs('.drawer-foot', wrap),
    close: layer.close, setTitle(t) { qs('.drawer-head h3', wrap).innerHTML = t; }
  };
  onMount?.(handle);
  return handle;
}

export function closeAllLayers() {
  while (layers.length) layers[layers.length - 1].close();
}

/* ---------------- Confirm dialog ---------------- */
export function confirmDialog({ title = 'تأكيد الإجراء', message = '', confirmText = 'تأكيد', cancelText = 'إلغاء', danger = false, en = '' }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; resolve(v); };
    const m = openModal({
      title, en, size: 'sm',
      body: `<p style="font-size:14px;line-height:1.8;color:var(--ink-2)">${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">${esc(cancelText)}</button><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok" autofocus>${esc(confirmText)}</button>`,
      onClose: () => finish(false)
    });
    qs('[data-act=cancel]', m.el).addEventListener('click', () => { finish(false); m.close(); });
    qs('[data-act=ok]', m.el).addEventListener('click', () => { finish(true); m.close(); });
  });
}

/* ---------------- Button loading ---------------- */
export function setLoading(btn, loading, loadingText = 'جارٍ الحفظ…') {
  if (!btn) return;
  if (loading) {
    if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner ${btn.classList.contains('btn-primary') || btn.classList.contains('btn-gold') ? 'dark' : ''}"></span><span>${esc(loadingText)}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.origHtml) { btn.innerHTML = btn.dataset.origHtml; delete btn.dataset.origHtml; }
  }
}

/* ---------------- Common blocks ---------------- */
export function loadingBlock(text = 'جارٍ التحميل…') {
  return `<div class="loading-block"><span class="spinner"></span><span>${esc(text)}</span></div>`;
}
export function emptyState(iconName, title, text = '', actionHtml = '') {
  return `<div class="empty"><div class="empty-icon">${icon(iconName, 24)}</div><h4>${esc(title)}</h4>${text ? `<div class="small">${esc(text)}</div>` : ''}${actionHtml ? `<div class="mt-12">${actionHtml}</div>` : ''}</div>`;
}
export function errorBlock(message, retryId = '') {
  return `<div class="empty"><div class="empty-icon" style="background:var(--red-soft);color:var(--red)">${icon('alert', 24)}</div><h4>تعذّر تحميل البيانات</h4><div class="small">${esc(message)}</div>${retryId ? `<div class="mt-12"><button class="btn btn-ghost btn-sm" id="${retryId}">${icon('refresh', 15)} إعادة المحاولة</button></div>` : ''}</div>`;
}
export function pill(text, cls = 'neutral', dot = true) {
  return `<span class="pill pill-${cls} ${dot ? '' : 'no-dot'}">${esc(text)}</span>`;
}
export function pageHead(title, sub = '', actions = '', en = '') {
  return `<div class="page-head"><div><h2>${esc(title)}${en ? `<span class="en">${esc(en)}</span>` : ''}</h2>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div><div class="page-actions">${actions}</div></div>`;
}

/* ---------------- Form helpers ---------------- */
export function field(label, controlHtml, opts = {}) {
  const { id, required, hint = '', cls = '', span = '' } = opts;
  return `<div class="field ${cls} ${span ? 'span-' + span : ''}">${label ? `<label ${id ? `for="${id}"` : ''}>${esc(label)}${required ? '<span class="req">*</span>' : ''}</label>` : ''}${controlHtml}${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
}
export function input({ id, name, type = 'text', value = '', placeholder = '', attrs = '' }) {
  return `<input class="input" ${id ? `id="${id}"` : ''} ${name ? `name="${name}"` : ''} type="${type}" value="${esc(value ?? '')}" placeholder="${esc(placeholder)}" ${attrs}>`;
}
export function select({ id, name, options, value = '', attrs = '', placeholder = null }) {
  const opts = (placeholder !== null ? [{ value: '', label: placeholder }] : []).concat(options);
  return `<select class="select" ${id ? `id="${id}"` : ''} ${name ? `name="${name}"` : ''} ${attrs}>${opts.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
}
export function textarea({ id, name, value = '', placeholder = '', attrs = '' }) {
  return `<textarea class="textarea" ${id ? `id="${id}"` : ''} ${name ? `name="${name}"` : ''} placeholder="${esc(placeholder)}" ${attrs}>${esc(value ?? '')}</textarea>`;
}

/* ---------------- Clipboard & misc ---------------- */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('تم النسخ', 'success', 1600);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('تم النسخ', 'success', 1600); } catch { toast('تعذّر النسخ', 'error'); }
    ta.remove();
    return false;
  }
}
export function renderInto(el, html) { el.innerHTML = html; return el; }
export { debounce } from './format.js';

/* ---------------- Responsive table cards ----------------
   Tables marked .table-reflow-auto are annotated from their <thead> at runtime:
   every body row gets a primary first cell, header labels on each cell, and a
   full-width action row. This lets dense operational tables reflow into readable
   cards on phones (matching the hand-annotated .table-reflow tables) without
   repeating labels in every render template. */
let reflowRoot = null, reflowObserver = null;
export function decorateReflowTables(root = document) {
  root.querySelectorAll('table.table-reflow-auto').forEach((table) => {
    table.classList.add('table-reflow', 't-primary-stack');
    const ths = Array.from(table.querySelectorAll('thead tr:last-child th')).map((th) => (th.textContent || '').trim());
    table.querySelectorAll('tbody tr').forEach((tr) => {
      if (tr.dataset.rfReady) return;
      const tds = Array.from(tr.children).filter((c) => c.tagName === 'TD');
      if (!tds.length || tds.some((td) => td.hasAttribute('colspan'))) return;
      if (ths.length && tds.length !== ths.length) return;
      tds.forEach((td, i) => {
        if (i === 0) td.classList.add('t-primary');
        if (!td.hasAttribute('data-label')) td.setAttribute('data-label', ths[i] || '');
        const label = ths[i] || '';
        const last = i === tds.length - 1;
        if (last && (!label || /إجراء/.test(label)) && (td.classList.contains('actions') || td.querySelector('.actions') || td.querySelector('button'))) {
          td.classList.add('t-actions');
        }
      });
      tr.dataset.rfReady = '1';
    });
  });
}
export function observeReflowTables(root) {
  if (!root) return;
  if (reflowRoot === root) { decorateReflowTables(root); return; }
  if (reflowObserver) reflowObserver.disconnect();
  reflowRoot = root;
  decorateReflowTables(root);
  reflowObserver = new MutationObserver(() => decorateReflowTables(root));
  reflowObserver.observe(root, { childList: true, subtree: true });
}
