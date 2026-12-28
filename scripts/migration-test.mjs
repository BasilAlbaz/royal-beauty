import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'royal-beauty-migration-test-'));
process.env.NODE_ENV = 'test';
process.env.RB_DATA_DIR = dataDir;
process.env.RB_TIME_ZONE = 'Etc/UTC';

try {
  const { db, run, get, initSchema, runMigrations } = await import('../server/db.js');
  initSchema();
  const invoice = run(
    `INSERT INTO invoices(number, tax_total, total, created_at)
     VALUES('MIGRATION-TAX-001', 30, 330, '2026-01-01T12:00:00')`
  );
  run(
    `INSERT INTO invoice_items(invoice_id, item_type, ref_id, name, qty, unit_price, gross_total, line_total, net_total)
     VALUES(?, 'service', 1, 'Migration line A', 1, 100, 100, 100, 100),
           (?, 'service', 2, 'Migration line B', 1, 200, 200, 200, 200)`,
    invoice.id, invoice.id
  );

  db.exec('ALTER TABLE invoice_items DROP COLUMN tax_snapshot');
  db.exec('ALTER TABLE refund_items DROP COLUMN tax_amount');
  run('DELETE FROM schema_migrations WHERE id = ?', '004_invoice_tax_snapshots');
  runMigrations();

  const snapshots = get('SELECT SUM(tax_snapshot) AS total FROM invoice_items WHERE invoice_id = ?', invoice.id);
  assert.equal(Number(snapshots.total), 30, 'legacy line tax snapshots reconcile to the original invoice tax');
  const lines = get('SELECT COUNT(*) AS count FROM invoice_items WHERE invoice_id = ? AND tax_snapshot > 0', invoice.id);
  assert.equal(Number(lines.count), 2, 'legacy invoice tax is allocated proportionally across its lines');
  const refundColumns = db.prepare('PRAGMA table_info(refund_items)').all().map((column) => column.name);
  assert.ok(refundColumns.includes('tax_amount'), 'legacy refund table receives the tax amount column');
  assert.equal(Number(get('SELECT tax_total FROM invoices WHERE id = ?', invoice.id).tax_total), 30,
    'migration preserves the original invoice tax total');
  console.log('PASS additive tax migration backfills legacy invoice lines and preserves invoice totals.');
  db.close();
} finally {
  fs.rmSync(dataDir, { recursive: true, force: true });
}
