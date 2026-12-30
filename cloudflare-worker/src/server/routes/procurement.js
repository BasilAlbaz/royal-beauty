// Suppliers & Procurement routes — suppliers, purchase orders, receiving, purchase invoices, payments, returns
import { HttpError, todayLocal, addDays, isValidDateStr } from '../util.js';
import {
  listSuppliers, supplierDetail, createSupplier, updateSupplier,
  listOrders, orderDetail, createOrder, updateOrder, sendOrder, cancelOrder, receiveOrder,
  listInvoices, invoiceDetail, createDirectInvoice, createInvoiceReturn, voidInvoice,
  listPayments, recordSupplierPayment, procurementOverview, procurementReport
} from '../logic/procurement.js';

function idParam(ctx, notFound) {
  const id = Number(ctx.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, notFound);
  return id;
}

const VIEW = ['suppliers.view', 'procurement.view'];

export default function register(r) {
  // ---------------- Overview & reports ----------------
  r.get('/api/procurement/overview', VIEW, () => procurementOverview());

  r.get('/api/procurement/report', VIEW, (ctx) => {
    const today = todayLocal();
    const from = ctx.query.from && isValidDateStr(ctx.query.from) ? ctx.query.from : addDays(today, -29);
    const to = ctx.query.to && isValidDateStr(ctx.query.to) ? ctx.query.to : today;
    if (from > to) throw new HttpError(400, 'الفترة غير صحيحة');
    return procurementReport(from, to);
  });

  // ---------------- Suppliers ----------------
  r.get('/api/suppliers', VIEW, (ctx) => listSuppliers(ctx.query));

  r.get('/api/suppliers/:id', VIEW, (ctx) => supplierDetail(idParam(ctx, 'المورد غير موجود')));

  r.post('/api/suppliers', 'suppliers.manage', (ctx) => createSupplier(ctx.body || {}, ctx.user.id));

  r.patch('/api/suppliers/:id', 'suppliers.manage', (ctx) => updateSupplier(idParam(ctx, 'المورد غير موجود'), ctx.body || {}, ctx.user.id));

  // ---------------- Purchase orders ----------------
  r.get('/api/procurement/orders', 'procurement.view', (ctx) => listOrders(ctx.query));

  r.get('/api/procurement/orders/:id', 'procurement.view', (ctx) => orderDetail(idParam(ctx, 'أمر الشراء غير موجود')));

  r.post('/api/procurement/orders', 'procurement.manage', (ctx) => createOrder(ctx.body || {}, ctx.user.id));

  r.patch('/api/procurement/orders/:id', 'procurement.manage', (ctx) => updateOrder(idParam(ctx, 'أمر الشراء غير موجود'), ctx.body || {}, ctx.user.id));

  r.post('/api/procurement/orders/:id/send', 'procurement.manage', (ctx) => sendOrder(idParam(ctx, 'أمر الشراء غير موجود'), ctx.user.id));

  r.post('/api/procurement/orders/:id/cancel', 'procurement.manage', (ctx) => cancelOrder(idParam(ctx, 'أمر الشراء غير موجود'), ctx.body || {}, ctx.user.id));

  r.post('/api/procurement/orders/:id/receive', 'procurement.manage', (ctx) => receiveOrder(idParam(ctx, 'أمر الشراء غير موجود'), ctx.body || {}, ctx.user.id));

  // ---------------- Purchase invoices ----------------
  r.get('/api/procurement/invoices', 'procurement.view', (ctx) => listInvoices(ctx.query));

  r.get('/api/procurement/invoices/:id', 'procurement.view', (ctx) => invoiceDetail(idParam(ctx, 'فاتورة المشتريات غير موجودة')));

  r.post('/api/procurement/invoices', 'procurement.manage', (ctx) => createDirectInvoice(ctx.body || {}, ctx.user.id));

  r.post('/api/procurement/invoices/:id/returns', 'procurement.manage', (ctx) => createInvoiceReturn(idParam(ctx, 'فاتورة المشتريات غير موجودة'), ctx.body || {}, ctx.user.id));

  r.post('/api/procurement/invoices/:id/void', 'procurement.manage', (ctx) => voidInvoice(idParam(ctx, 'فاتورة المشتريات غير موجودة'), ctx.body || {}, ctx.user.id));

  // ---------------- Supplier payments ----------------
  r.get('/api/procurement/payments', 'procurement.view', (ctx) => listPayments(ctx.query));

  r.post('/api/procurement/payments', 'procurement.pay', (ctx) => recordSupplierPayment(ctx.body || {}, ctx.user.id));
}
