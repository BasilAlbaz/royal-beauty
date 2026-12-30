import { get } from '../db-core.js';
import { HttpError, isValidDateStr } from '../util.js';

export function periodOf(date) {
  if (!isValidDateStr(date)) throw new HttpError(400, 'تاريخ مالي غير صحيح', 'invalid_financial_date');
  return String(date).slice(0, 7);
}

export function isPeriodLocked(period) {
  return !!get('SELECT period FROM financial_period_locks WHERE period = ? AND unlocked_at IS NULL', period);
}

export function assertPeriodOpen(date, operation = 'تسجيل حركة مالية') {
  const period = periodOf(date);
  if (isPeriodLocked(period)) {
    throw new HttpError(423, `الفترة المالية ${period} مقفلة — لا يمكن ${operation} فيها`, 'financial_period_locked', { period });
  }
  return period;
}

export function validatePeriod(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ''))) {
    throw new HttpError(400, 'اختاري شهرًا ماليًا بصيغة YYYY-MM', 'invalid_financial_period');
  }
  return String(period);
}
