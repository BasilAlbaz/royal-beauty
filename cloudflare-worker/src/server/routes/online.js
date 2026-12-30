import * as O from '../logic/online-booking.js';

function parseItemIds(raw) {
  if (!raw) return [];
  return String(raw).split(',').filter(Boolean).map((x) => Number(x));
}

export default function register(r) {
  // ---------- Public booking page (no authentication) ----------
  r.get('/api/public/booking/info', null, () => O.getPublicInfo());
  r.get('/api/public/booking/token', null, () => ({ token: O.issueFormToken() }));
  r.get('/api/public/booking/services', null, () => O.getPublicServices());
  r.get('/api/public/booking/slots', null, (ctx) => O.getPublicSlots(
    String(ctx.query.date || ''),
    parseItemIds(ctx.query.items),
    ctx.query.employee_id ? Number(ctx.query.employee_id) : null,
    ctx.req
  ));
  r.post('/api/public/booking', null, (ctx) => O.createPublicBooking(ctx.body || {}, ctx.req));
  r.post('/api/public/booking/lookup', null, (ctx) => O.publicLookup(ctx.body || {}, ctx.req));
  r.post('/api/public/booking/cancel', null, (ctx) => O.publicCancel(ctx.body || {}, ctx.req));
  r.post('/api/public/booking/reschedule', null, (ctx) => O.publicReschedule(ctx.body || {}, ctx.req));

  // ---------- Reception / management dashboard ----------
  r.get('/api/online/overview', 'online.view', () => O.onlineOverview());
  r.get('/api/online/bookings', 'online.view', (ctx) => O.listOnlineBookings(ctx.query));
  r.post('/api/online/bookings/:id/confirm', 'online.manage', (ctx) => O.confirmOnlineBooking(ctx.user, Number(ctx.params.id)));
  r.post('/api/online/bookings/:id/reject', 'online.manage', (ctx) => O.rejectOnlineBooking(ctx.user, Number(ctx.params.id), ctx.body || {}));
  r.get('/api/online/settings', 'online.view', () => O.getOnlineSettings());
  r.patch('/api/online/settings', 'online.settings', (ctx) => O.updateOnlineSettings(ctx.user, ctx.body || {}));
}
