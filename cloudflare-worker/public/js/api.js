// Thin fetch wrapper around the ROYAL BEAUTY REST API
const TOKEN_KEY = 'rb_token';

export class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code || 'error';
    this.details = details || null;
  }
}

// Session is HttpOnly in the browser. Keep this compatibility bridge for legacy clients only;
// royal-beauty UI no longer persists the bearer token in localStorage.
export function getToken() { return ''; }
export function setToken(t) { /* HttpOnly cookie owns the modern session; legacy bearer bridge is intentionally disabled. */ }

function buildUrl(path, params) {
  if (!params) return path;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `${path}?${s}` : path;
}

async function request(method, path, { params, body } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(buildUrl(path, params), { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  } catch {
    throw new ApiError('تعذّر الاتصال بالخادم — تأكدي أن النظام يعمل ثم حاولي مرة أخرى', 0, 'network_error');
  }
  const txt = await res.text();
  let data = null;
  try { data = txt ? JSON.parse(txt) : null; } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/login')) {
      setToken('');
      window.dispatchEvent(new CustomEvent('rb:unauthorized'));
    }
    throw new ApiError(data?.error || `حدث خطأ غير متوقع (${res.status})`, res.status, data?.code, data?.details);
  }
  return data;
}

export const api = {
  get: (path, params) => request('GET', path, { params }),
  post: (path, body = {}, params) => request('POST', path, { body, params }),
  patch: (path, body = {}, params) => request('PATCH', path, { body, params }),
  put: (path, body = {}, params) => request('PUT', path, { body, params }),
  del: (path, params) => request('DELETE', path, { params })
};

export function uid() {
  if (window.crypto?.randomUUID) return window.crypto.randomUUID();
  return 'r-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
