import { all, get, run, tx, audit } from '../db-core.js';
import { HttpError, nowLocal, todayLocal, addDays, round2, isValidDateStr } from '../util.js';

function parseProductBody(body, existing = null) {
  const b = body || {};
  const val = (k, d) => (b[k] !== undefined ? b[k] : (existing ? existing[k] : d));
  const name = String(val('name', '')).trim();
  if (name.length < 2) throw new HttpError(400, 'اكتبي اسم المنتج');
  const kind = val('kind', 'retail') === 'consumable' ? 'consumable' : 'retail';
  const cost_price = round2(Number(val('cost_price', 0) || 0));
  const sale_price = round2(Number(val('sale_price', 0) || 0));
  if (cost_price < 0) throw new HttpError(400, 'التكلفة غير صحيحة');
  if (kind === 'retail' && !(sale_price > 0)) throw new HttpError(400, 'سعر البيع لازم يكون أكبر من صفر للمنتجات المعروضة للبيع');
  const reorder_level = round2(Number(val('reorder_level', 0) || 0));
  if (reorder_level < 0) throw new HttpError(400, 'حد إعادة الطلب غير صحيح');
  let expiry_date = val('expiry_date', null) || null;
  if (expiry_date && !isValidDateStr(expiry_date)) throw new HttpError(400, 'تاريخ الصلاحية غير صحيح');
  let sku = String(val('sku', '') || '').trim().toUpperCase();
  const dup = get('SELECT id, name FROM products WHERE sku = ? AND id != ?', sku, existing ? existing.id : 0);
  if (sku && dup) throw new HttpError(409, `كود المنتج مستخدم بالفعل للمنتج «${dup.name}»`, 'duplicate_sku');
  if (!sku) sku = `P-${Date.now().toString().slice(-7)}`;
  return {
    name, sku, barcode: String(val('barcode', '') || '').trim(), kind,
    category: String(val('category', '') || '').trim(), unit: String(val('unit', '') || (kind === 'retail' ? 'قطعة' : 'عبوة')).trim(),
    cost_price, sale_price: kind === 'retail' ? sale_price : Number(val('sale_price', 0) || 0), reorder_level, expiry_date,
    is_active: val('is_active', true) ? 1 : 0
  };
}

export default function register(r) {
  r.get('/api/inventory/products', 'inventory.view', (ctx) => {
    const today = todayLocal();
    const limitDate = addDays(today, 30);
    return all('SELECT * FROM products ORDER BY is_active DESC, kind, name').map((p) => ({
      ...p,
      is_active: !!p.is_active,
      low: p.kind === 'retail' ? p.stock_qty <= p.reorder_level : p.stock_qty <= p.reorder_level,
      out: p.stock_qty <= 0,
      expiring_soon: !!p.expiry_date && p.expiry_date <= limitDate,
      expired: !!p.expiry_date && p.expiry_date < today
    }));
  });

  r.post('/api/inventory/products', 'inventory.manage', (ctx) => {
    const data = parseProductBody(ctx.body || {});
    const openingQty = round2(Number(ctx.body?.opening_qty || 0));
    if (openingQty < 0) throw new HttpError(400, 'الرصيد الافتتاحي غير صحيح');
    return tx(() => {
      const res = run(
        `INSERT INTO products(sku, barcode, name, kind, category, unit, cost_price, sale_price, stock_qty, reorder_level, expiry_date, is_active, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        data.sku, data.barcode, data.name, data.kind, data.category, data.unit, data.cost_price, data.sale_price, openingQty, data.reorder_level, data.expiry_date, data.is_active, nowLocal()
      );
      if (openingQty > 0) {
        run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
          res.id, 'opening', openingQty, data.cost_price, data.cost_price, 'OPENING', 'رصيد افتتاحي عند إنشاء المنتج', ctx.user.id, nowLocal());
      }
      audit(ctx.user.id, 'product.created', 'product', res.id, { name: data.name, sku: data.sku, opening_qty: openingQty });
      return { id: res.id };
    });
  });

  r.patch('/api/inventory/products/:id', 'inventory.manage', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = get('SELECT * FROM products WHERE id = ?', id);
    if (!existing) throw new HttpError(404, 'المنتج غير موجود');
    const data = parseProductBody(ctx.body || {}, existing);
    run(
      `UPDATE products SET sku=?, barcode=?, name=?, kind=?, category=?, unit=?, cost_price=?, sale_price=?, reorder_level=?, expiry_date=?, is_active=? WHERE id=?`,
      data.sku, data.barcode, data.name, data.kind, data.category, data.unit, data.cost_price, data.sale_price, data.reorder_level, data.expiry_date, data.is_active, id
    );
    audit(ctx.user.id, 'product.updated', 'product', id, { name: data.name, cost_price: data.cost_price, sale_price: data.sale_price, reorder_level: data.reorder_level, is_active: data.is_active });
    return { id };
  });

  r.post('/api/inventory/movements', 'inventory.manage', (ctx) => {
    const b = ctx.body || {};
    const productId = Number(b.product_id);
    const product = get('SELECT * FROM products WHERE id = ?', productId);
    if (!product) throw new HttpError(404, 'المنتج غير موجود');
    const type = b.type === 'adjustment' ? 'adjustment' : 'purchase';
    const qty = round2(Number(b.qty || 0));
    if (!Number.isFinite(qty) || qty === 0) throw new HttpError(400, 'أدخلي كمية صحيحة');
    if (type === 'purchase' && qty < 0) throw new HttpError(400, 'كمية الشراء لازم تكون أكبر من صفر');
    if (type === 'adjustment' && !String(b.notes || '').trim()) throw new HttpError(400, 'اكتبي سبب التسوية');
    const newStock = round2(product.stock_qty + qty);
    if (newStock < 0) throw new HttpError(400, `الرصيد الحالي ${product.stock_qty} — لا يمكن خصم ${Math.abs(qty)}`);
    return tx(() => {
      const unitCost = b.unit_cost !== undefined && b.unit_cost !== '' ? round2(Number(b.unit_cost)) : null;
      let expiry = product.expiry_date;
      if (type === 'purchase' && b.expiry_date && isValidDateStr(b.expiry_date)) expiry = b.expiry_date;
      run('UPDATE products SET stock_qty = ?, expiry_date = ?, cost_price = ? WHERE id = ?',
        newStock, expiry, type === 'purchase' && unitCost > 0 ? unitCost : product.cost_price, productId);
      const ref = type === 'purchase' ? `PUR-${Date.now().toString().slice(-6)}` : `ADJ-${Date.now().toString().slice(-6)}`;
      const movementCost = type === 'purchase' ? (unitCost || product.cost_price) : product.cost_price;
      run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        productId, type, qty, type === 'purchase' ? movementCost : null, movementCost, ref, String(b.notes || (type === 'purchase' ? 'شراء مخزون' : '')).trim(), ctx.user.id, nowLocal());
      audit(ctx.user.id, `inventory.${type}`, 'product', productId, { name: product.name, qty, before: product.stock_qty, after: newStock, notes: b.notes || '' });
      return { id: productId, stock_qty: newStock };
    });
  });

  r.get('/api/inventory/movements', 'inventory.view', (ctx) => {
    const params = [];
    let sql = `SELECT sm.*, p.name AS product_name, p.unit, u.full_name AS user_name
               FROM stock_movements sm JOIN products p ON p.id = sm.product_id LEFT JOIN users u ON u.id = sm.user_id WHERE 1=1`;
    if (ctx.query.product_id) { sql += ' AND sm.product_id = ?'; params.push(Number(ctx.query.product_id)); }
    if (ctx.query.type) { sql += ' AND sm.type = ?'; params.push(String(ctx.query.type)); }
    const limit = Math.min(Number(ctx.query.limit) || 120, 500);
    sql += ` ORDER BY sm.id DESC LIMIT ${limit}`;
    return all(sql, ...params);
  });
}
