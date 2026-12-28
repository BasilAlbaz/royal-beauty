// Formatting, labels & small helpers shared by all pages
export const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
export const WEEKDAYS_AR = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
export const WEEKDAYS_SHORT = ['سبت', 'أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة'];

export const APP_STATUS = {
  pending: { label: 'بانتظار التأكيد', pill: 'amber', color: '#C08A2E' },
  confirmed: { label: 'مؤكد', pill: 'blue', color: '#3E6E9E' },
  arrived: { label: 'وصلت', pill: 'purple', color: '#7357A6' },
  in_progress: { label: 'جاري التنفيذ', pill: 'teal', color: '#1F7A7A' },
  completed: { label: 'مكتمل', pill: 'green', color: '#2E7D5B' },
  cancelled: { label: 'ملغي', pill: 'red', color: '#B23A3A' },
  no_show: { label: 'لم تحضر', pill: 'neutral', color: '#8B8175' }
};
export const INV_STATUS = {
  paid: { label: 'مدفوعة', pill: 'green' },
  partially_paid: { label: 'مدفوعة جزئيًا', pill: 'amber' },
  unpaid: { label: 'غير مدفوعة', pill: 'red' },
  partially_refunded: { label: 'مستردة جزئيًا', pill: 'purple' },
  refunded: { label: 'مستردة', pill: 'neutral' }
};
export const METHODS = { cash: 'نقدي', card: 'بطاقة', wallet: 'محفظة إلكترونية', transfer: 'تحويل بنكي / إنستاباي' };
export const PAY_TYPES = {
  payment: 'تحصيل', deposit: 'عربون', deposit_applied: 'تطبيق عربون', deposit_refund: 'استرداد عربون', deposit_refunded: 'عربون مسترد',
  deposit_forfeit: 'مصادرة عربون', refund: 'استرداد'
};
export const ROLES = {
  owner: 'المالكة', manager: 'مديرة المركز', receptionist: 'موظفة الاستقبال', accountant: 'المحاسبة',
  specialist: 'أخصائية', inventory_manager: 'مسؤولة المخزون'
};
export const SOURCES = { phone: 'هاتف', whatsapp: 'واتساب', online: 'أونلاين', walk_in: 'حضور مباشر', instagram: 'إنستجرام', referrer: 'ترشيح', other: 'أخرى' };
export const MOVE_TYPES = {
  opening: 'رصيد افتتاحي', purchase: 'شراء / توريد', purchase_return: 'مرتجع مشتريات', adjustment: 'تسوية جرد', sale: 'بيع', service_consumption: 'استهلاك خدمة', refund_return: 'مرتجع بيع'
};
export const PACKAGE_STATUS = {
  active: { label: 'نشطة', pill: 'green' }, exhausted: { label: 'منتهية الجلسات', pill: 'neutral' }, expired: { label: 'منتهية الصلاحية', pill: 'red' }
};
export const EXPENSE_CATEGORIES = ['إيجار', 'رواتب وأجور', 'مستلزمات ومخزون', 'كهرباء ومياه', 'إنترنت واتصالات', 'تسويق وإعلانات', 'صيانة ونظافة', 'مستلزمات مكتبية', 'أخرى'];
export const LOYALTY_TIERS = [['عادية', 0, '#8B8175'], ['فضية', 5000, '#6B7280'], ['ذهبية', 15000, '#B8862B'], ['ملكية', 40000, '#12100E']];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function fmtNum(n, digits = 0) {
  const v = Number(n || 0);
  return v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });
}
export function money(n, cur = true) {
  const v = Number(n || 0);
  const neg = v < 0;
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return `${neg ? '−' : ''}${s}${cur ? ' ج.م' : ''}`;
}
export function moneyK(n) {
  const v = Number(n || 0);
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1000) return `${(v / 1000).toFixed(1)}K`;
  return String(Math.round(v));
}
export function parseDT(dt) {
  if (!dt) return null;
  const m = String(dt).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
}
export function pad2(n) { return String(n).padStart(2, '0'); }
export function ymd(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
export function todayStr() { return ymd(new Date()); }
export function nowStr() { const d = new Date(); return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; }
export function addDaysStr(s, n) { const d = parseDT(s); d.setDate(d.getDate() + n); return ymd(d); }
export function weekdayOf(dateStr) { const d = parseDT(dateStr); return (d.getDay() + 1) % 7; } // 0 = Saturday
export function weekDates(dateStr) { const ws = addDaysStr(dateStr, -weekdayOf(dateStr)); return Array.from({ length: 7 }, (_, i) => addDaysStr(ws, i)); }
export function fmtDate(dt, withYear = true) {
  const d = parseDT(dt);
  if (!d) return '';
  return `${d.getDate()} ${MONTHS_AR[d.getMonth()]}${withYear ? ' ' + d.getFullYear() : ''}`;
}
export function fmtDateTime(dt) {
  if (!dt) return '';
  const d = parseDT(dt);
  return `${d.getDate()} ${MONTHS_AR[d.getMonth()]} · ${to12h(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`)}`;
}
export function to12h(hhmm) {
  if (!hhmm) return '';
  const [h, m] = String(hhmm).split(':').map(Number);
  const suffix = h >= 12 ? 'م' : 'ص';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${pad2(m)} ${suffix}`;
}
export function fmtTime(dt) {
  const d = parseDT(dt);
  if (!d) return '';
  return to12h(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
}
export function timeRange(a, b) { return `${fmtTime(a)} – ${fmtTime(b)}`; }
export function fmtRelative(dt) {
  const d = parseDT(dt);
  if (!d) return '';
  const diff = Math.round((Date.now() - d.getTime()) / 60000);
  if (diff < 1) return 'الآن';
  if (diff < 60) return `قبل ${diff} دقيقة`;
  const hrs = Math.round(diff / 60);
  if (hrs < 24) return `قبل ${hrs} ساعة`;
  const days = Math.round(hrs / 24);
  if (days === 1) return 'أمس';
  if (days < 30) return `قبل ${days} يوم`;
  return fmtDate(dt);
}
export function dateFullAr(dateStr) {
  const d = parseDT(dateStr);
  return `${WEEKDAYS_AR[weekdayOf(dateStr)]} ${d.getDate()} ${MONTHS_AR[d.getMonth()]} ${d.getFullYear()}`;
}
export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '؟';
  return (parts[0][0] + (parts[1] ? parts[1][0] : '')).toUpperCase();
}
const AVATAR_COLORS = [
  ['#F6EBD8', '#8A6425'], ['#E4F1EA', '#236147'], ['#E8F0F8', '#2B547E'], ['#EFE9F8', '#5D4389'],
  ['#FBE9E7', '#9C3D33'], ['#E3F2F2', '#1B6A6A'], ['#FBEFD5', '#8C5E14'], ['#EDE9E4', '#4B4238']
];
export function colorFor(str) {
  let h = 0;
  for (const ch of String(str || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length];
}
export function avatarHtml(name, color = null, cls = '') {
  const [bg, fg] = color ? [color + '22', color] : colorFor(name);
  return `<span class="avatar ${cls}" style="background:${bg};color:${fg}">${esc(initials(name))}</span>`;
}
export function tierFor(points) {
  let t = LOYALTY_TIERS[0];
  for (const x of LOYALTY_TIERS) if (Number(points || 0) >= x[1]) t = x;
  return { label: t[0], min: t[1], color: t[2] };
}
export function waPhone(phone) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.startsWith('0')) p = '20' + p.slice(1);
  if (p.startsWith('20') && p.length === 12) return p;
  return p;
}
export function waLink(phone, text = '') {
  return `https://wa.me/${waPhone(phone)}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}
export function debounce(fn, ms = 250) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
export function pctChange(cur, prev) {
  if (prev === null || prev === undefined || Math.abs(prev) < 1e-9) return null;
  return ((cur - prev) / Math.abs(prev)) * 100;
}
export function deltaHtml(v) {
  if (v === null || v === undefined) return '';
  const cls = v > 0.05 ? 'up' : v < -0.05 ? 'down' : 'flat';
  const arrow = v > 0.05 ? '▲' : v < -0.05 ? '▼' : '—';
  return `<span class="delta ${cls}">${arrow} ${Math.abs(v).toFixed(1)}%</span>`;
}
export function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function downloadCSV(filename, rows) {
  const csv = '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
export function inRange(dateStr, from, to) { return dateStr >= from && dateStr <= to; }
