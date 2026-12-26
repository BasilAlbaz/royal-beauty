import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowLocal } from './util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
export const DB_FILE = path.join(DATA_DIR, 'royal-beauty.db');

export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

export const all = (sql, ...params) => db.prepare(sql).all(...params);
export const get = (sql, ...params) => db.prepare(sql).get(...params);
export const run = (sql, ...params) => {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
};
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  }
}

export const TABLES = [
  'audit_logs', 'loyalty_transactions', 'expenses', 'refunds', 'refund_items', 'payments', 'invoice_items', 'invoices',
  'commission_ledger', 'stock_movements', 'register_sessions', 'customer_package_items', 'customer_packages',
  'package_items', 'packages', 'appointment_history', 'appointment_items', 'appointments', 'customers',
  'service_consumables', 'service_employees', 'employee_shifts', 'employees', 'services', 'service_categories',
  'products', 'sessions', 'users', 'settings', 'counters'
];

const SCHEMA = `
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
  expires_at TEXT NOT NULL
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
  cancelled_reason TEXT, cancelled_at TEXT
);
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
  register_session_id INTEGER, created_by INTEGER, approved_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refund_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  refund_id INTEGER NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  invoice_item_id INTEGER NOT NULL REFERENCES invoice_items(id),
  qty REAL NOT NULL, amount REAL NOT NULL, commission_reversal REAL NOT NULL DEFAULT 0,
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
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL, qty REAL NOT NULL, unit_cost REAL,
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

export function initSchema() {
  db.exec(SCHEMA);
}

export function resetSchema() {
  db.exec('PRAGMA foreign_keys = OFF;');
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${t};`);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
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
  deposit_percent: 20,
  loyalty_divisor: 10,
  tax_rate: 0,
  currency: 'ج.م'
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
