import { all, get, openRegisterSession } from '../db-core.js';
import { HttpError, todayLocal } from '../util.js';
import * as A from '../logic/appointments.js';
import { issueInvoice, getInvoiceDetail, createRefund, collectInvoicePayment } from '../logic/billing.js';

function customerPackagesForPos(customerId) {
  const today = todayLocal();
  return all(
    `SELECT cpi.id, cpi.customer_package_id, cp.name AS package_name, cp.expires_at, cpi.service_id, s.name AS service_name,
            cpi.total_sessions, cpi.used_sessions, (cpi.total_sessions - cpi.used_sessions) AS remaining, cpi.unit_value
     FROM customer_package_items cpi
     JOIN customer_packages cp ON cp.id = cpi.customer_package_id
     JOIN services s ON s.id = cpi.service_id
     WHERE cp.customer_id = ? AND cp.status = 'active' AND cp.expires_at >= ? AND cpi.used_sessions < cpi.total_sessions
     ORDER BY cp.expires_at, cpi.id`, customerId, today);
}

export default function register(r) {
  r.get('/api/pos/catalog', 'pos.use', () => {
    const links = all('SELECT service_id, employee_id FROM service_employees');
    const empIds = {};
    for (const l of links) (empIds[l.service_id] ||= []).push(l.employee_id);
    const services = all(
      `SELECT s.id, s.name, s.description, s.duration_min, s.price, s.category_id, c.name AS category_name
       FROM services s JOIN service_categories c ON c.id = s.category_id WHERE s.is_active = 1 ORDER BY c.sort, s.id`)
      .map((s) => ({ ...s, employee_ids: empIds[s.id] || [] }));
    const products = all(
      `SELECT id, name, sku, barcode, category, unit, sale_price, stock_qty FROM products
       WHERE is_active = 1 AND kind = 'retail' ORDER BY name`);
    const packages = all('SELECT * FROM packages WHERE is_active = 1 ORDER BY price DESC');
    for (const p of packages) {
      p.items = all(
        `SELECT pi.service_id, pi.sessions, s.name AS service_name, s.price AS list_price
         FROM package_items pi JOIN services s ON s.id = pi.service_id WHERE pi.package_id = ?`, p.id);
    }
    return { services, products, packages };
  });

  r.get('/api/pos/context', 'pos.use', (ctx) => {
    let customer = null, appointment = null, appointmentInvoice = null, packageItems = [];
    let customerId = ctx.query.customer_id ? Number(ctx.query.customer_id) : null;
    if (ctx.query.appointment_id) {
      appointment = A.getAppointmentDetail(ctx.user, Number(ctx.query.appointment_id));
      customer = {
        id: appointment.customer.id, code: appointment.customer.code, full_name: appointment.customer.full_name,
        phone: appointment.customer.phone, tags: appointment.customer.tags, medical_alerts: appointment.customer.medical_alerts
      };
      customerId = customer.id;
      if (appointment.invoice) appointmentInvoice = appointment.invoice;
      else {
        const inv = get('SELECT id, number, status, total FROM invoices WHERE appointment_id = ? ORDER BY id DESC LIMIT 1', appointment.id);
        if (inv) appointmentInvoice = inv;
      }
    } else if (customerId) {
      const c = get('SELECT id, code, full_name, phone, tags, medical_alerts FROM customers WHERE id = ? AND is_archived = 0', customerId);
      if (!c) throw new HttpError(404, 'العميلة غير موجودة');
      customer = c;
    }
    if (customerId) packageItems = customerPackagesForPos(customerId);
    const session = openRegisterSession();
    return {
      customer, package_items: packageItems, appointment,
      appointment_invoice: appointmentInvoice,
      register: { open: !!session, session_id: session?.id || null, opened_at: session?.opened_at || null }
    };
  });

  r.post('/api/invoices', 'pos.use', (ctx) => issueInvoice(ctx.user, ctx.body || {}));

  r.get('/api/invoices/:id', ['pos.use', 'finance.view', 'customers.finance'], (ctx) => getInvoiceDetail(ctx.user, Number(ctx.params.id)));

  r.post('/api/invoices/:id/payments', 'pos.use', (ctx) => collectInvoicePayment(ctx.user, Number(ctx.params.id), ctx.body || {}));

  r.post('/api/invoices/:id/refunds', 'pos.refund', (ctx) => createRefund(ctx.user, Number(ctx.params.id), ctx.body || {}));
}
