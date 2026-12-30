import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { assertPrivateDirectory, CONFIG } from './config.js';
import { nowLocal, round2 } from './util.js';

export const DATA_DIR = CONFIG.dataDir;
if (CONFIG.production) {
  process.umask(0o077);
  assertPrivateDirectory(DATA_DIR, 'RB_DATA_DIR');
} else {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}
export const DB_FILE = path.join(DATA_DIR, 'royal-beauty.db');
if (CONFIG.production && fs.existsSync(DB_FILE)) {
  const stats = fs.lstatSync(DB_FILE);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error('Production database path must be a regular file, not a symlink.');
  }
}

export const db = new DatabaseSync(DB_FILE);
if (CONFIG.production && process.platform !== 'win32') fs.chmodSync(DB_FILE, 0o600);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');

export const all = (sql, ...params) => db.prepare(sql).all(...params);
export const get = (sql, ...params) => db.prepare(sql).get(...params);
export const run = (sql, ...params) => {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
};
let _txDepth = 0;
/** Runs fn inside a transaction. Nested calls join the outer transaction (no-op join). */
export function tx(fn) {
  if (_txDepth > 0) {
    _txDepth++;
    try { return fn(); } finally { _txDepth--; }
  }
  db.exec('BEGIN IMMEDIATE');
  _txDepth = 1;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally {
    _txDepth = 0;
  }
}

export const TABLES = [
  'schema_migrations',
  'purchase_return_items', 'purchase_returns', 'supplier_payments', 'purchase_invoice_items', 'purchase_invoices',
  'purchase_order_items', 'purchase_orders', 'suppliers',
  'payroll_adjustments', 'payroll_items', 'payroll_runs', 'employee_targets', 'leave_requests', 'attendance',
  'audit_logs', 'loyalty_transactions', 'financial_period_locks', 'expenses', 'refunds', 'refund_items', 'payments', 'invoice_items', 'invoices',
  'commission_ledger', 'stock_movements', 'register_sessions', 'customer_package_items', 'customer_packages',
  'package_items', 'packages', 'appointment_history', 'appointment_resources', 'appointment_items', 'appointments', 'customers',
  'service_resource_requirements', 'service_consumables', 'service_employees', 'resource_downtime', 'resources', 'resource_groups', 'employee_shifts', 'employees', 'services', 'service_categories',
  'products', 'login_attempts', 'sessions', 'users', 'settings', 'counters'
];

// HR & Payroll tables — kept in one block so fresh schema creation and the versioned migration share the exact same DDL.
export const HR_SCHEMA = `
CREATE TABLE IF NOT EXISTS attendance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date TEXT NOT NULL,
  check_in TEXT, check_out TEXT,
  status TEXT NOT NULL DEFAULT 'present',
  late_minutes INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  recorded_by INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(employee_id, work_date)
);
CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL DEFAULT 'annual',
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  days REAL NOT NULL DEFAULT 1,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by INTEGER, reviewed_at TEXT, review_note TEXT NOT NULL DEFAULT '',
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS employee_targets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  target_amount REAL NOT NULL DEFAULT 0,
  bonus_rate REAL NOT NULL DEFAULT 0,
  created_by INTEGER, created_at TEXT NOT NULL,
  UNIQUE(employee_id, period)
);
CREATE TABLE IF NOT EXISTS payroll_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft',
  total_base REAL NOT NULL DEFAULT 0, total_commission REAL NOT NULL DEFAULT 0,
  total_bonus REAL NOT NULL DEFAULT 0, total_deduction REAL NOT NULL DEFAULT 0,
  total_advance REAL NOT NULL DEFAULT 0, total_absence_deduction REAL NOT NULL DEFAULT 0,
  total_net REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER, created_at TEXT NOT NULL,
  approved_by INTEGER, approved_at TEXT,
  paid_by INTEGER, paid_at TEXT, payment_method TEXT, expense_id INTEGER,
  payslip_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payroll_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  base_salary REAL NOT NULL DEFAULT 0,
  commission REAL NOT NULL DEFAULT 0,
  bonus REAL NOT NULL DEFAULT 0,
  deduction REAL NOT NULL DEFAULT 0,
  advance REAL NOT NULL DEFAULT 0,
  absence_days REAL NOT NULL DEFAULT 0,
  absence_deduction REAL NOT NULL DEFAULT 0,
  target_amount REAL NOT NULL DEFAULT 0,
  revenue REAL NOT NULL DEFAULT 0,
  target_attainment REAL,
  net_pay REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  UNIQUE(run_id, employee_id)
);
CREATE TABLE IF NOT EXISTS payroll_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  applied_run_id INTEGER,
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(work_date, employee_id);
CREATE INDEX IF NOT EXISTS idx_payroll_items_run ON payroll_items(run_id);
`;

// Suppliers & Procurement tables — shared by fresh schema creation and migration 003 so both stay identical.
export const PROCUREMENT_SCHEMA = `
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  payment_terms INTEGER NOT NULL DEFAULT 0,
  tax_number TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  opening_balance REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  order_date TEXT NOT NULL,
  expected_date TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  notes TEXT NOT NULL DEFAULT '',
  subtotal REAL NOT NULL DEFAULT 0,
  created_by INTEGER, created_at TEXT NOT NULL,
  ordered_by INTEGER, ordered_at TEXT,
  cancelled_by INTEGER, cancelled_at TEXT, cancel_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL,
  unit_cost REAL NOT NULL,
  received_qty REAL NOT NULL DEFAULT 0,
  expiry_date TEXT,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS purchase_invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  supplier_invoice_no TEXT NOT NULL DEFAULT '',
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  order_id INTEGER REFERENCES purchase_orders(id),
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  subtotal REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  returned_total REAL NOT NULL DEFAULT 0,
  paid_total REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER, created_at TEXT NOT NULL,
  voided_by INTEGER, voided_at TEXT, void_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS purchase_invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  order_item_id INTEGER,
  qty REAL NOT NULL,
  unit_cost REAL NOT NULL,
  line_total REAL NOT NULL DEFAULT 0,
  returned_qty REAL NOT NULL DEFAULT 0,
  expiry_date TEXT
);
CREATE TABLE IF NOT EXISTS purchase_returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  invoice_id INTEGER NOT NULL REFERENCES purchase_invoices(id),
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  return_date TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  total REAL NOT NULL DEFAULT 0,
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS purchase_return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
  invoice_item_id INTEGER NOT NULL REFERENCES purchase_invoice_items(id),
  product_id INTEGER NOT NULL,
  qty REAL NOT NULL,
  unit_cost REAL NOT NULL,
  amount REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  invoice_id INTEGER REFERENCES purchase_invoices(id),
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  payment_date TEXT NOT NULL,
  reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  expense_id INTEGER,
  session_id INTEGER,
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_po_supplier ON purchase_orders(supplier_id);
CREATE INDEX IF NOT EXISTS idx_pi_supplier ON purchase_invoices(supplier_id);
CREATE INDEX IF NOT EXISTS idx_sp_supplier ON supplier_payments(supplier_id);
`;

const SCHEMA = `
${PROCUREMENT_SCHEMA}
${HR_SCHEMA}
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  employee_id INTEGER,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failed_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS service_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES service_categories(id),
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  duration_min INTEGER NOT NULL, buffer_min INTEGER NOT NULL DEFAULT 10,
  price REAL NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#C6A15B',
  commission_type TEXT NOT NULL DEFAULT 'percent',
  commission_value REAL NOT NULL DEFAULT 0,
  base_salary REAL NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1, hired_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS employee_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  UNIQUE(employee_id, weekday)
);
CREATE TABLE IF NOT EXISTS service_employees (
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (service_id, employee_id)
);
CREATE TABLE IF NOT EXISTS resource_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'room',
  branch_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL REFERENCES resource_groups(id),
  code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, branch_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resources_group_active ON resources(group_id,is_active);
CREATE TABLE IF NOT EXISTS service_resource_requirements (
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES resource_groups(id), quantity INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(service_id,group_id)
);
CREATE TABLE IF NOT EXISTS resource_downtime (
  id INTEGER PRIMARY KEY AUTOINCREMENT, resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
  start_at TEXT NOT NULL, end_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_resource_downtime_window ON resource_downtime(resource_id,status,start_at,end_at);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE, barcode TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'retail',
  category TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT 'قطعة',
  cost_price REAL NOT NULL DEFAULT 0, sale_price REAL NOT NULL DEFAULT 0,
  stock_qty REAL NOT NULL DEFAULT 0, reorder_level REAL NOT NULL DEFAULT 0,
  expiry_date TEXT, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS service_consumables (
  service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (service_id, product_id)
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL DEFAULT '', birth_date TEXT, address TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '',
  preferred_employee_id INTEGER REFERENCES employees(id),
  preferred_contact TEXT NOT NULL DEFAULT '', preferences TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', medical_alerts TEXT NOT NULL DEFAULT '',
  consent_whatsapp INTEGER NOT NULL DEFAULT 1, consent_marketing INTEGER NOT NULL DEFAULT 1,
  is_archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  start_at TEXT NOT NULL, end_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed', source TEXT NOT NULL DEFAULT 'phone',
  notes TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  cancelled_reason TEXT, cancelled_at TEXT,
  hold_expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_appointments_online ON appointments(source, status, hold_expires_at);
CREATE TABLE IF NOT EXISTS appointment_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id),
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  start_at TEXT NOT NULL, end_at TEXT NOT NULL, block_end TEXT NOT NULL,
  duration_min INTEGER NOT NULL, buffer_min INTEGER NOT NULL DEFAULT 0,
  price REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_emp ON appointment_items(employee_id, start_at, block_end);
CREATE INDEX IF NOT EXISTS idx_ai_appt ON appointment_items(appointment_id);
CREATE TABLE IF NOT EXISTS appointment_resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  appointment_item_id INTEGER NOT NULL REFERENCES appointment_items(id) ON DELETE CASCADE,
  resource_id INTEGER NOT NULL REFERENCES resources(id), start_at TEXT NOT NULL, block_end TEXT NOT NULL,
  UNIQUE(appointment_item_id,resource_id)
);
CREATE INDEX IF NOT EXISTS idx_appointment_resources_window ON appointment_resources(resource_id,start_at,block_end);
CREATE TABLE IF NOT EXISTS appointment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  action TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
  user_id INTEGER REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL, validity_days INTEGER NOT NULL DEFAULT 90,
  is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS package_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id), sessions INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS customer_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  package_id INTEGER NOT NULL REFERENCES packages(id),
  name TEXT NOT NULL, price_paid REAL NOT NULL,
  purchased_at TEXT NOT NULL, expires_at TEXT NOT NULL,
  invoice_id INTEGER REFERENCES invoices(id),
  status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS customer_package_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_package_id INTEGER NOT NULL REFERENCES customer_packages(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL REFERENCES services(id),
  total_sessions INTEGER NOT NULL, used_sessions INTEGER NOT NULL DEFAULT 0,
  unit_value REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  appointment_id INTEGER REFERENCES appointments(id),
  status TEXT NOT NULL DEFAULT 'unpaid',
  subtotal REAL NOT NULL DEFAULT 0, line_discount_total REAL NOT NULL DEFAULT 0,
  invoice_discount REAL NOT NULL DEFAULT 0, discount_total REAL NOT NULL DEFAULT 0,
  discount_type TEXT, discount_value REAL NOT NULL DEFAULT 0, discount_reason TEXT NOT NULL DEFAULT '',
  tax_total REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  paid_total REAL NOT NULL DEFAULT 0, refunded_total REAL NOT NULL DEFAULT 0,
  approved_by INTEGER REFERENCES users(id), approval_note TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', request_id TEXT UNIQUE,
  created_by INTEGER REFERENCES users(id), register_session_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL, ref_id INTEGER NOT NULL, name TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0, gross_total REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0, net_total REAL NOT NULL DEFAULT 0,
  tax_snapshot REAL NOT NULL DEFAULT 0,
  employee_id INTEGER REFERENCES employees(id),
  commission_type TEXT, commission_value REAL NOT NULL DEFAULT 0, commission_amount REAL NOT NULL DEFAULT 0,
  cost_snapshot REAL NOT NULL DEFAULT 0,
  redemption_item_id INTEGER REFERENCES customer_package_items(id),
  allocated_value REAL NOT NULL DEFAULT 0,
  refunded_qty REAL NOT NULL DEFAULT 0,
  appointment_item_id INTEGER
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_no TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  invoice_id INTEGER REFERENCES invoices(id),
  appointment_id INTEGER REFERENCES appointments(id),
  customer_id INTEGER REFERENCES customers(id),
  refund_id INTEGER,
  amount REAL NOT NULL, method TEXT NOT NULL, reference TEXT NOT NULL DEFAULT '',
  register_session_id INTEGER REFERENCES register_sessions(id),
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  amount REAL NOT NULL, reason TEXT NOT NULL, method TEXT NOT NULL,
  register_session_id INTEGER, created_by INTEGER, approved_by INTEGER,
  status TEXT NOT NULL DEFAULT 'approved', approved_at TEXT, rejected_by INTEGER, rejected_at TEXT, rejection_reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refund_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id),
  qty REAL NOT NULL, amount REAL NOT NULL, tax_amount REAL NOT NULL DEFAULT 0,
  commission_reversal REAL NOT NULL DEFAULT 0,
  restock_qty REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS register_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_by INTEGER, opened_at TEXT NOT NULL, opening_balance REAL NOT NULL DEFAULT 0,
  closed_by INTEGER, closed_at TEXT, counted_cash REAL, expected_cash REAL,
  difference REAL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open'
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category TEXT NOT NULL, description TEXT NOT NULL, amount REAL NOT NULL,
  expense_date TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'cash',
  register_session_id INTEGER REFERENCES register_sessions(id),
  created_by INTEGER, created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved', approved_by INTEGER REFERENCES users(id), approved_at TEXT,
  approval_note TEXT NOT NULL DEFAULT '', rejected_by INTEGER REFERENCES users(id), rejected_at TEXT, rejection_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS financial_period_locks (
  period TEXT PRIMARY KEY,
  locked_by INTEGER NOT NULL REFERENCES users(id), locked_at TEXT NOT NULL,
  unlocked_by INTEGER REFERENCES users(id), unlocked_at TEXT, unlock_reason TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL, qty REAL NOT NULL, unit_cost REAL,
  cost_snapshot REAL,
  reference TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  user_id INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  points INTEGER NOT NULL, reason TEXT NOT NULL, invoice_id INTEGER,
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER, action TEXT NOT NULL, entity_type TEXT NOT NULL DEFAULT '',
  entity_id INTEGER, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS commission_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id INTEGER NOT NULL, invoice_id INTEGER, invoice_item_id INTEGER,
  amount REAL NOT NULL, kind TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
`;

function hasColumn(table, column) {
  return all(`PRAGMA table_info(${table})`).some((c) => c.name === column);
}

/**
 * Versioned, idempotent schema migrations for existing databases.
 * Fresh databases are created by SCHEMA (already at latest version); each migration
 * must therefore check for the column/table it adds before altering.
 */
export const MIGRATIONS = [
  {
    id: '001_stock_movement_cost_snapshot',
    up() {
      if (!hasColumn('stock_movements', 'cost_snapshot')) db.exec('ALTER TABLE stock_movements ADD COLUMN cost_snapshot REAL');
      // Backfill historic consumption/sales movements once with the cost known at migration time.
      run(`UPDATE stock_movements SET cost_snapshot = COALESCE((SELECT p.cost_price FROM products p WHERE p.id = stock_movements.product_id), 0)
           WHERE cost_snapshot IS NULL AND type IN ('service_consumption', 'sale', 'refund_return', 'opening', 'purchase', 'adjustment')`);
    }
  },
  {
    id: '002_hr_payroll',
    up() {
      db.exec(HR_SCHEMA);
    }
  },
  {
    id: '003_suppliers_procurement',
    up() {
      db.exec(PROCUREMENT_SCHEMA);
    }
  },
  {
    id: '004_invoice_tax_snapshots',
    up() {
      if (!hasColumn('invoice_items', 'tax_snapshot')) db.exec('ALTER TABLE invoice_items ADD COLUMN tax_snapshot REAL NOT NULL DEFAULT 0');
      if (!hasColumn('refund_items', 'tax_amount')) db.exec('ALTER TABLE refund_items ADD COLUMN tax_amount REAL NOT NULL DEFAULT 0');
      const invoices = all('SELECT id, tax_total FROM invoices WHERE tax_total > 0 ORDER BY id');
      for (const invoice of invoices) {
        const items = all('SELECT id, net_total FROM invoice_items WHERE invoice_id = ? ORDER BY id', invoice.id);
        const base = items.reduce((sum, item) => sum + Number(item.net_total), 0);
        if (base <= 0) continue;
        const taxableItems = items.filter((item) => Number(item.net_total) > 0);
        let allocated = 0;
        taxableItems.forEach((item, index) => {
          const tax = index === taxableItems.length - 1
            ? round2(Number(invoice.tax_total) - allocated)
            : round2(Number(invoice.tax_total) * Number(item.net_total) / base);
          allocated = round2(allocated + tax);
          run('UPDATE invoice_items SET tax_snapshot = ? WHERE id = ?', tax, item.id);
        });
      }
    }
  },
  {
    id: '005_financial_controls',
    up() {
      const expenseColumns = [
        ['status', "TEXT NOT NULL DEFAULT 'approved'"], ['approved_by', 'INTEGER REFERENCES users(id)'], ['approved_at', 'TEXT'],
        ['approval_note', "TEXT NOT NULL DEFAULT ''"], ['rejected_by', 'INTEGER REFERENCES users(id)'], ['rejected_at', 'TEXT'],
        ['rejection_reason', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [name, ddl] of expenseColumns) if (!hasColumn('expenses', name)) db.exec(`ALTER TABLE expenses ADD COLUMN ${name} ${ddl}`);
      const refundColumns = [
        ['status', "TEXT NOT NULL DEFAULT 'approved'"], ['approved_at', 'TEXT'], ['rejected_by', 'INTEGER REFERENCES users(id)'],
        ['rejected_at', 'TEXT'], ['rejection_reason', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [name, ddl] of refundColumns) if (!hasColumn('refunds', name)) db.exec(`ALTER TABLE refunds ADD COLUMN ${name} ${ddl}`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_expenses_status_date ON expenses(status, expense_date);
               CREATE INDEX IF NOT EXISTS idx_refunds_status_created ON refunds(status, created_at);
               CREATE TABLE IF NOT EXISTS financial_period_locks (
                 period TEXT PRIMARY KEY, locked_by INTEGER NOT NULL REFERENCES users(id), locked_at TEXT NOT NULL,
                 unlocked_by INTEGER REFERENCES users(id), unlocked_at TEXT, unlock_reason TEXT NOT NULL DEFAULT ''
               );`);
    }
  },
  {
    id: '006_rooms_resources',
    up() {
      db.exec(`CREATE TABLE IF NOT EXISTS resource_groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'room',
        branch_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS resources (
        id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL REFERENCES resource_groups(id),
        code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, branch_id INTEGER, is_active INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_resources_group_active ON resources(group_id,is_active);
      CREATE TABLE IF NOT EXISTS service_resource_requirements (
        service_id INTEGER NOT NULL REFERENCES services(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES resource_groups(id), quantity INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(service_id,group_id)
      );
      CREATE TABLE IF NOT EXISTS resource_downtime (
        id INTEGER PRIMARY KEY AUTOINCREMENT, resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
        start_at TEXT NOT NULL, end_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'active',
        created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_resource_downtime_window ON resource_downtime(resource_id,status,start_at,end_at);
      CREATE TABLE IF NOT EXISTS appointment_resources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
        appointment_item_id INTEGER NOT NULL REFERENCES appointment_items(id) ON DELETE CASCADE,
        resource_id INTEGER NOT NULL REFERENCES resources(id), start_at TEXT NOT NULL, block_end TEXT NOT NULL,
        UNIQUE(appointment_item_id,resource_id)
      );
      CREATE INDEX IF NOT EXISTS idx_appointment_resources_window ON appointment_resources(resource_id,start_at,block_end);`);
    }
  },
  {
    id: '007_online_booking',
    up() {
      if (!hasColumn('appointments', 'hold_expires_at')) db.exec('ALTER TABLE appointments ADD COLUMN hold_expires_at TEXT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_appointments_online ON appointments(source, status, hold_expires_at);');
    }
  },
  {
    id: '008_session_hardening',
    up() {
      db.exec(`CREATE TABLE IF NOT EXISTS login_attempts (
        key TEXT PRIMARY KEY,
        failed_count INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );`);
    }
  },
  {
    id: '009_session_metadata',
    up() {
      const columns = [
        ['ip', "TEXT NOT NULL DEFAULT ''"],
        ['user_agent', "TEXT NOT NULL DEFAULT ''"],
        ['last_seen_at', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [name, ddl] of columns) {
        if (!hasColumn('sessions', name)) db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${ddl}`);
      }
      run("UPDATE sessions SET last_seen_at = created_at WHERE last_seen_at IS NULL OR last_seen_at = ''");
    }
  }
];

export function runMigrations() {
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const m of MIGRATIONS) {
    if (get('SELECT id FROM schema_migrations WHERE id = ?', m.id)) continue;
    tx(() => {
      m.up();
      run('INSERT INTO schema_migrations(id, applied_at) VALUES(?, ?)', m.id, nowLocal());
    });
  }
}

export function initSchema() {
  db.exec(SCHEMA);
  runMigrations();
}

export function resetSchema() {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  runMigrations();
}

export const DEFAULT_SETTINGS = {
  center_name: 'ROYAL BEAUTY',
  center_name_ar: 'رويال بيوتي',
  center_phone: '',
  center_address: '',
  open_time: '10:00',
  close_time: '22:00',
  working_days: [0, 1, 2, 3, 4],
  slot_step: 15,
  discount_threshold_percent: 10,
  discount_threshold_amount: 200,
  expense_approval_threshold: 1000,
  deposit_percent: 20,
  loyalty_divisor: 10,
  tax_rate: 0,
  late_grace_minutes: 10,
  payroll_work_days: 30,
  currency: 'ج.م',
  // Online booking settings (public page /book + reception inbox)
  online_enabled: 1,
  online_hold_minutes: 60,
  online_min_notice_minutes: 60,
  online_max_advance_days: 30,
  online_cancel_cutoff_hours: 2,
  online_max_services: 3,
  online_booking_policy: 'الحجز الإلكتروني يعني حجز موعد مبدئي بانتظار تأكيد الاستقبال هاتفيًا. يُحجز الموعد مؤقتًا لمدة محددة، وإذا انتهت المهلة دون تأكيد يُلغى الطلب تلقائيًا. يمكن إلغاء الحجز أو إعادة جدولته من صفحة «إدارة حجري» قبل الموعد بالمهلة المعلنة، ويُسدد العربون (إن وُجد) في المركز عند التأكيد.'
};

const JSON_KEYS = new Set(['working_days']);

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of all('SELECT key, value FROM settings')) {
    if (!(row.key in DEFAULT_SETTINGS)) continue;
    if (JSON_KEYS.has(row.key)) {
      try { out[row.key] = JSON.parse(row.value); } catch { /* keep default */ }
    } else if (typeof DEFAULT_SETTINGS[row.key] === 'number') {
      out[row.key] = Number(row.value);
    } else out[row.key] = row.value;
  }
  return out;
}

export function writeSetting(key, value) {
  const v = typeof value === 'object' ? JSON.stringify(value) : String(value);
  run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, v);
}

export function nextCounter(name) {
  const row = get(
    'INSERT INTO counters(name, value) VALUES(?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value',
    name
  );
  return Number(row.value);
}

export function openRegisterSession() {
  return get("SELECT * FROM register_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1");
}

export function audit(userId, action, entityType = '', entityId = null, details = '') {
  run(
    'INSERT INTO audit_logs(user_id, action, entity_type, entity_id, details, created_at) VALUES(?,?,?,?,?,?)',
    userId ?? null, action, entityType, entityId ?? null, typeof details === 'string' ? details : JSON.stringify(details), nowLocal()
  );
}
