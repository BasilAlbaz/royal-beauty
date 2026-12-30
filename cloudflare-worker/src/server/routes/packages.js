import { all, get, run, tx, audit } from '../db-core.js';
import { HttpError, nowLocal, todayLocal, round2 } from '../util.js';

function parsePackageBody(body, existing = null) {
  const b = body || {};
  const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
  const name = String(val('name', '')).trim();
  if (name.length < 2) throw new HttpError(400, 'اكتبي اسم الباقة');
  const price = round2(Number(val('price', 0)));
  if (!(price > 0)) throw new HttpError(400, 'سعر الباقة لازم يكون أكبر من صفر');
  const validity_days = Number(val('validity_days', 90));
  if (!Number.isInteger(validity_days) || !(validity_days >= 1 && validity_days <= 3650)) throw new HttpError(400, 'مدة الصلاحية لازم تكون عددًا صحيحًا بين يوم و3650 يوم');
  const is_active = val('is_active', true) ? 1 : 0;
  const existingItems = existing ? all('SELECT service_id, sessions FROM package_items WHERE package_id = ?', existing.id) : [];
  const rawItems = Array.isArray(val('items', existingItems)) ? val('items', existingItems) : [];
  const items = rawItems.map((it) => ({ service_id: Number(it.service_id), sessions: Number(it.sessions) })).filter((it) => it.service_id > 0);
  if (!items.length) throw new HttpError(400, 'أضيفي خدمة واحدة على الأقل للباقة');
  const seen = new Set();
  for (const it of items) {
    if (seen.has(it.service_id)) throw new HttpError(400, 'الخدمة مكررة داخل الباقة');
    seen.add(it.service_id);
    if (!Number.isInteger(it.sessions) || !(it.sessions >= 1 && it.sessions <= 365)) throw new HttpError(400, 'عدد الجلسات لازم يكون عددًا صحيحًا بين 1 و365');
    const s = get('SELECT id, is_active FROM services WHERE id = ?', it.service_id);
    if (!s) throw new HttpError(400, 'خدمة غير موجودة داخل الباقة');
  }
  return { name, description: String(val('description', '') || '').trim(), price, validity_days, is_active, items };
}

export default function register(r) {
  r.get('/api/packages', ['packages.view', 'pos.use'], () => {
    const pkgs = all('SELECT * FROM packages ORDER BY is_active DESC, price DESC');
    const items = all(
      `SELECT pi.*, s.name AS service_name, s.price AS list_price, s.duration_min
       FROM package_items pi JOIN services s ON s.id = pi.service_id ORDER BY pi.id`);
    return pkgs.map((p) => {
      const its = items.filter((i) => i.package_id === p.id);
      return {
        ...p, is_active: !!p.is_active, items: its,
        list_value: round2(its.reduce((s, i) => s + i.sessions * i.list_price, 0)),
        total_sessions: its.reduce((s, i) => s + i.sessions, 0),
        sold_count: Number(get('SELECT COUNT(*) AS c FROM customer_packages WHERE package_id = ?', p.id).c)
      };
    });
  });

  r.post('/api/packages', 'packages.manage', (ctx) => {
    const data = parsePackageBody(ctx.body || {});
    return tx(() => {
      const res = run('INSERT INTO packages(name, description, price, validity_days, is_active, created_at) VALUES(?,?,?,?,?,?)',
        data.name, data.description, data.price, data.validity_days, data.is_active, nowLocal());
      for (const it of data.items) run('INSERT INTO package_items(package_id, service_id, sessions) VALUES(?,?,?)', res.id, it.service_id, it.sessions);
      audit(ctx.user.id, 'package.created', 'package', res.id, { name: data.name, price: data.price });
      return { id: res.id };
    });
  });

  r.patch('/api/packages/:id', 'packages.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = get('SELECT * FROM packages WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'الباقة غير موجودة');
    const data = parsePackageBody(ctx.body || {}, existing);
    return tx(() => {
      run('UPDATE packages SET name=?, description=?, price=?, validity_days=?, is_active=? WHERE id=?',
        data.name, data.description, data.price, data.validity_days, data.is_active, id);
      // Existing sold packages snapshot names/prices; only active catalog definition changes.
      run('DELETE FROM package_items WHERE package_id = ?', id);
      for (const it of data.items) run('INSERT INTO package_items(package_id, service_id, sessions) VALUES(?,?,?)', id, it.service_id, it.sessions);
      audit(ctx.user.id, 'package.updated', 'package', id, { name: data.name, price: data.price, is_active: data.is_active });
      return { id };
    });
  });

  r.get('/api/packages/sold', 'packages.view', (ctx) => {
    const today = todayLocal();
    const rows = all(
      `SELECT cp.*, c.full_name AS customer_name, c.phone AS customer_phone, i.number AS invoice_number
       FROM customer_packages cp JOIN customers c ON c.id = cp.customer_id LEFT JOIN invoices i ON i.id = cp.invoice_id
       ORDER BY cp.id DESC LIMIT 300`);
    const out = [];
    for (const cp of rows) {
      const items = all(
        `SELECT cpi.*, s.name AS service_name FROM customer_package_items cpi JOIN services s ON s.id = cpi.service_id
         WHERE cpi.customer_package_id = ? ORDER BY cpi.id`, cp.id);
      const remaining = items.reduce((s, it) => s + (it.total_sessions - it.used_sessions), 0);
      const effective = remaining <= 0 ? 'exhausted' : (cp.expires_at < today ? 'expired' : 'active');
      if (ctx.query.status && ctx.query.status !== 'all' && effective !== ctx.query.status) continue;
      out.push({ ...cp, items, remaining, total_sessions: items.reduce((s, it) => s + it.total_sessions, 0), effective_status: effective });
    }
    return out;
  });
}
