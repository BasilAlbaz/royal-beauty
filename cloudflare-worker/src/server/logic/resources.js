import { all, get } from '../db-core.js';

const BUSY_STATUSES = "'pending','confirmed','arrived','in_progress'";

export function serviceResourceRequirements(serviceId) {
  return all(
    `SELECT r.group_id, r.quantity, g.name AS group_name, g.kind AS group_kind
     FROM service_resource_requirements r JOIN resource_groups g ON g.id=r.group_id
     WHERE r.service_id=? AND g.is_active=1 ORDER BY r.group_id`, serviceId);
}

export function resourceIsAvailable(resourceId, startAt, blockEnd, excludeAppointmentId = null) {
  const busy = get(
    `SELECT ar.id FROM appointment_resources ar JOIN appointments a ON a.id=ar.appointment_id
     WHERE ar.resource_id=? AND a.status IN (${BUSY_STATUSES}) AND ar.block_end>? AND ar.start_at<?
       ${excludeAppointmentId ? 'AND ar.appointment_id != ?' : ''} LIMIT 1`,
    ...(excludeAppointmentId ? [resourceId, startAt, blockEnd, excludeAppointmentId] : [resourceId, startAt, blockEnd]));
  if (busy) return false;
  const downtime = get("SELECT id FROM resource_downtime WHERE resource_id=? AND status='active' AND start_at<? AND end_at>? LIMIT 1",
    resourceId, blockEnd, startAt);
  return !downtime;
}

/** Returns all concrete resources needed by a service, or null if its requirements cannot be met. */
export function allocateServiceResources(serviceId, startAt, blockEnd, excludeAppointmentId = null) {
  const requirements = serviceResourceRequirements(serviceId);
  if (!requirements.length) return [];
  const selected = [];
  for (const req of requirements) {
    const candidates = all('SELECT id FROM resources WHERE group_id=? AND is_active=1 ORDER BY id', req.group_id);
    let assigned = 0;
    for (const candidate of candidates) {
      if (selected.includes(candidate.id)) continue;
      if (!resourceIsAvailable(candidate.id, startAt, blockEnd, excludeAppointmentId)) continue;
      selected.push(candidate.id);
      assigned++;
      if (assigned >= Number(req.quantity)) break;
    }
    if (assigned < Number(req.quantity)) return null;
  }
  return selected;
}
