// Shared client-side app state
import { api } from './api.js';
import { ROLES } from './format.js';

export const store = {
  user: null,
  can: {},
  info: null,      // /api/public/info (center name, working hours, thresholds …)
  pendingCount: 0
};

export function can(perm) {
  if (!perm) return true;
  if (Array.isArray(perm)) return perm.some((p) => !!store.can[p]);
  return !!store.can[perm];
}
export function canAll(perms) { return perms.every((p) => !!store.can[p]); }

export function roleLabel(role) { return ROLES[role] || role || ''; }

export async function refreshPendingCount() {
  if (!store.user || !can('appointments.view')) return 0;
  try {
    const r = await api.get('/api/appointments/pending-count');
    store.pendingCount = Number(r.count || 0);
    const badge = document.getElementById('sb-pending');
    if (badge) { badge.textContent = store.pendingCount > 99 ? '99+' : String(store.pendingCount); badge.classList.toggle('hidden', store.pendingCount === 0); }
    return store.pendingCount;
  } catch { return 0; }
}
