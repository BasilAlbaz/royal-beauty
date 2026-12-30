import { nextCounter } from '../db-core.js';
import { nowLocal } from '../util.js';

const year = (dt) => String(dt || nowLocal()).slice(0, 4);
export const nextInvoiceNo = (dt) => `INV-${year(dt)}-${String(nextCounter('invoice_' + year(dt))).padStart(6, '0')}`;
export const nextCreditNo = (dt) => `CN-${year(dt)}-${String(nextCounter('credit_' + year(dt))).padStart(6, '0')}`;
export const nextPaymentNo = (dt) => `PAY-${year(dt)}-${String(nextCounter('pay_' + year(dt))).padStart(6, '0')}`;
export const nextCustomerCode = () => `CUS-${String(nextCounter('customer')).padStart(5, '0')}`;
// Suppliers & procurement documents
export const nextSupplierCode = () => `SUP-${String(nextCounter('supplier')).padStart(3, '0')}`;
export const nextPONo = (dt) => `PO-${year(dt)}-${String(nextCounter('po_' + year(dt))).padStart(4, '0')}`;
export const nextPurchaseNo = (dt) => `PUR-${year(dt)}-${String(nextCounter('purchase_' + year(dt))).padStart(4, '0')}`;
export const nextSupplierPayNo = (dt) => `SP-${year(dt)}-${String(nextCounter('supplier_pay_' + year(dt))).padStart(4, '0')}`;
export const nextReturnNo = (dt) => `SR-${year(dt)}-${String(nextCounter('purchase_return_' + year(dt))).padStart(4, '0')}`;
