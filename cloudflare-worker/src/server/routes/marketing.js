import { all, getSettings } from '../db-core.js';
import { todayLocal, addDays, round2, diffDays } from '../util.js';

const BASE = `
  SELECT c.id, c.code, c.full_name, c.phone, c.email, c.birth_date, c.tags, c.preferred_contact,
         c.consent_whatsapp, c.consent_marketing, c.created_at,
    COALESCE((SELECT SUM(i.total - i.refunded_total) FROM invoices i WHERE i.customer_id = c.id AND i.status != 'voided'), 0) AS total_spent,
    COALESCE((SELECT COUNT(*) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'completed'), 0) AS visits,
    (SELECT MAX(a.start_at) FROM appointments a WHERE a.customer_id = c.id AND a.status = 'completed') AS last_visit,
    COALESCE((SELECT SUM(l.points) FROM loyalty_transactions l WHERE l.customer_id = c.id), 0) AS points
  FROM customers c WHERE c.is_archived = 0`;

export default function register(r) {
  r.get('/api/marketing', 'marketing.view', () => {
    const today = todayLocal();
    const cutoff = addDays(today, -45);
    const curMonth = today.slice(5, 7);
    const settings = getSettings();
    const rows = all(BASE).map((c) => ({
      ...c,
      total_spent: round2(Number(c.total_spent)),
      visits: Number(c.visits),
      points: Number(c.points),
      last_visit_date: c.last_visit ? c.last_visit.slice(0, 10) : null,
      days_since: c.last_visit ? diffDays(c.last_visit.slice(0, 10), today) : null
    }));

    const vip = rows.filter((c) => c.total_spent >= 15000).sort((a, b) => b.total_spent - a.total_spent);
    const inactive = rows.filter((c) => {
      const ref = c.last_visit_date || c.created_at.slice(0, 10);
      return ref <= cutoff;
    }).sort((a, b) => (b.days_since ?? 999) - (a.days_since ?? 999));
    const birthday = rows.filter((c) => c.birth_date && c.birth_date.slice(5, 7) === curMonth)
      .map((c) => ({
        ...c,
        birth_day: Number(c.birth_date.slice(8, 10)),
        age_turning: Number(today.slice(0, 4)) - Number(c.birth_date.slice(0, 4)),
        passed: c.birth_date.slice(5, 10) < today.slice(5, 10)
      }))
      .sort((a, b) => a.birth_day - b.birth_day);
    const points = rows.filter((c) => c.points >= 100).sort((a, b) => b.points - a.points);
    const totalPoints = rows.reduce((s, c) => s + Math.max(0, c.points), 0);
    return {
      segments: { vip, inactive, birthday, points },
      totals: {
        vip: vip.length, inactive: inactive.length, birthday: birthday.length, points: points.length,
        points_balance: totalPoints, customers: rows.length
      },
      loyalty_divisor: Number(settings.loyalty_divisor || 10),
      cutoff_date: cutoff
    };
  });
}
