// ROYAL BEAUTY — Core utilities (dates are stored & handled as center-local time)
export class HttpError extends Error {
  constructor(status, message, code = 'error', details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const p2 = (n) => String(n).padStart(2, '0');

export function fmtDT(d) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

// The Workers runtime runs in UTC and does not honor process.env.TZ for Date getters, so the
// current instant is converted explicitly into the center's IANA wall time (Africa/Cairo by default).
// Stored business timestamps are always center-local "YYYY-MM-DDTHH:mm:ss" strings.
let CENTER_TIME_ZONE = 'Africa/Cairo';
export function setCenterTimeZone(tz) {
  const value = String(tz || '').trim();
  if (!value) return;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    CENTER_TIME_ZONE = value;
  } catch { /* keep the previous valid zone */ }
}

const wallPartsFormatter = () => new Intl.DateTimeFormat('en-US', {
  timeZone: CENTER_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});

/** Convert an absolute epoch millisecond value to a center-local wall-time string. */
export function localWallFromMs(ms) {
  const map = {};
  for (const part of wallPartsFormatter().formatToParts(new Date(ms))) map[part.type] = part.value;
  let hour = Number(map.hour);
  if (hour === 24) hour = 0; // ICU can emit 24 at midnight with hour12:false.
  return `${map.year}-${map.month}-${map.day}T${p2(hour)}:${map.minute}:${map.second}`;
}

export function nowLocal() { return localWallFromMs(Date.now()); }
export function todayLocal() { return nowLocal().slice(0, 10); }
function validCalendarDate(date) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}
export function parseDT(s) {
  if (!s) return null;
  const str = String(s);
  if (!validCalendarDate(str.slice(0, 10))) return null;
  const d = new Date(str.length <= 10 ? str + 'T00:00:00' : str);
  return isNaN(d.getTime()) ? null : d;
}
export function addMin(dt, mins) {
  const d = parseDT(dt);
  d.setMinutes(d.getMinutes() + Number(mins));
  return fmtDT(d);
}
export function addDays(dateStr, days) {
  const d = parseDT(String(dateStr).slice(0, 10));
  d.setDate(d.getDate() + Number(days));
  return fmtDT(d).slice(0, 10);
}
export function startOfDay(dt) { return String(dt).slice(0, 10) + 'T00:00:00'; }
export function endOfDay(dt) { return String(dt).slice(0, 10) + 'T23:59:59'; }
export function dateOnly(dt) { return String(dt).slice(0, 10); }
/** 0 = Saturday ... 6 = Friday (Egyptian week) */
export function weekdayIdx(dateOrDt) { return (parseDT(dateOrDt).getDay() + 1) % 7; }
export function weekStart(dateStr) { return addDays(dateStr, -weekdayIdx(dateStr)); }
export function minutesOf(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}
// An END time of "00:00" means midnight at the end of the day (24:00), not 0 minutes.
export function endMinutes(hhmm) {
  const m = minutesOf(hhmm);
  return m === 0 ? 1440 : m;
}
// Minutes from `date` 00:00 to an appointment block_end timestamp.
// A block ending at 00:00 on the following calendar day is exactly 24:00 of `date`.
export function blockEndMinutes(blockEndIso, date) {
  const endDate = String(blockEndIso || '').slice(0, 10);
  const m = minutesOf(String(blockEndIso || '').slice(11, 16));
  return endDate && endDate !== date ? m + 1440 : m;
}
export function minutesToHm(mins) { return `${p2(Math.floor(mins / 60))}:${p2(mins % 60)}`; }
export function atTime(dateStr, hhmm) { return `${String(dateStr).slice(0, 10)}T${hhmm.length === 5 ? hhmm + ':00' : hhmm}`; }
export function overlap(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }
export function isValidDateStr(s) { return validCalendarDate(s); }
export function diffDays(a, b) { return Math.round((parseDT(String(b).slice(0, 10)) - parseDT(String(a).slice(0, 10))) / 86400000); }
export function todayWithOffset(n = 0) { return addDays(todayLocal(), n); }

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomCode(len = 4) {
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return out;
}
export function normalizePhone(raw) {
  let s = String(raw || '').replace(/[\s\-()]/g, '');
  if (s.startsWith('+20')) s = '0' + s.slice(3);
  else if (s.startsWith('0020')) s = '0' + s.slice(4);
  else if (s.startsWith('20') && s.length === 12) s = '0' + s.slice(2);
  return s;
}
export function isValidEgyptPhone(p) { return /^01[0125][0-9]{8}$/.test(normalizePhone(p)); }
export function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }
export function sum(arr, fn = (x) => x) { return arr.reduce((a, b) => a + fn(b), 0); }
