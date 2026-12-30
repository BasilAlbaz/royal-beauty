import * as A from '../logic/appointments.js';
import { HttpError } from '../util.js';
import { get } from '../db-core.js';
import { hasPerm } from '../auth.js';

function parseItemsQuery(raw) {
  if (!raw) return [];
  return String(raw).split(',').filter(Boolean).map((part) => {
    const [sid, eid] = part.split(':');
    return { service_id: Number(sid), employee_id: eid && Number(eid) > 0 ? Number(eid) : null };
  });
}

export default function register(r) {
  r.get('/api/appointments/pending-count', 'appointments.view', (ctx) => {
    const params = [];
    let sql = "SELECT COUNT(*) AS c FROM appointments WHERE status = 'pending'";
    if (ctx.user.role === 'specialist') {
      sql += ' AND EXISTS (SELECT 1 FROM appointment_items ai WHERE ai.appointment_id = appointments.id AND ai.employee_id = ?)';
      params.push(ctx.user.employee_id || 0);
    }
    return { count: get(sql, ...params).c };
  });

  r.get('/api/appointments/slots', 'appointments.view', (ctx) => {
    const items = parseItemsQuery(ctx.query.items);
    return A.getSlots(ctx.query.date, items);
  });

  r.get('/api/appointments', 'appointments.view', (ctx) => A.listAppointments(ctx.user, ctx.query));

  r.post('/api/appointments', 'appointments.manage', (ctx) => A.createAppointment(ctx.user, ctx.body || {}));

  r.get('/api/appointments/:id', 'appointments.view', (ctx) => A.getAppointmentDetail(ctx.user, Number(ctx.params.id)));

  r.post('/api/appointments/:id/status', '*', (ctx) => A.changeAppointmentStatus(ctx.user, Number(ctx.params.id), String(ctx.body?.status || '')));

  r.post('/api/appointments/:id/reschedule', 'appointments.manage', (ctx) => A.rescheduleAppointment(ctx.user, Number(ctx.params.id), ctx.body || {}));

  r.post('/api/appointments/:id/cancel', 'appointments.manage', (ctx) => A.cancelAppointment(ctx.user, Number(ctx.params.id), ctx.body || {}));
}
