export function createRouter() {
  const routes = [];
  const add = (method, pattern, perms, handler) => {
    const keys = [];
    const regex = new RegExp('^' + pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    routes.push({ method, pattern, regex, keys, perms, handler });
  };
  return {
    get: (p, perms, h) => add('GET', p, perms, h),
    post: (p, perms, h) => add('POST', p, perms, h),
    patch: (p, perms, h) => add('PATCH', p, perms, h),
    put: (p, perms, h) => add('PUT', p, perms, h),
    delete: (p, perms, h) => add('DELETE', p, perms, h),
    match(method, pathname) {
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = r.regex.exec(pathname);
        if (!m) continue;
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return { route: r, params };
      }
      return null;
    }
  };
}
