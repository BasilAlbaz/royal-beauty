import { nextCounter } from '../db.js';
import { nowLocal } from '../util.js';

const year = (dt) => String(dt || nowLocal()).slice(0, 4);
export const nextInvoiceNo = (dt) => `INV-${year(dt)}-${String(nextCounter('invoice_' + year(dt))).padStart(6, '0')}`;
export const nextCreditNo = (dt) => `CN-${year(dt)}-${String(nextCounter('credit_' + year(dt))).padStart(6, '0')}`;
export const nextPaymentNo = (dt) => `PAY-${year(dt)}-${String(nextCounter('pay_' + year(dt))).padStart(6, '0')}`;
export const nextCustomerCode = () => `CUS-${String(nextCounter('customer')).padStart(5, '0')}`;
