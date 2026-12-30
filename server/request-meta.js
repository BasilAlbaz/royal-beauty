// Client address and origin resolution behind a trusted reverse proxy.
// Forwarded headers are ignored unless RB_TRUST_PROXY_HOPS is set to the number of trusted proxy hops.

export function trustedProxyHops() {
  const hops = Number(process.env.RB_TRUST_PROXY_HOPS || 0);
  return Number.isFinite(hops) && hops > 0 ? Math.floor(hops) : 0;
}

export function isPlainIp(value) {
  const v = String(value || '').trim();
  if (!v) return false;
  if (v.includes(':')) {
    // Accept a normalized IPv6 address, including scoped/link-local addresses, but exclude URL/port payloads.
    return /^[0-9A-Fa-f:.]+(?:%[0-9A-Za-z_.-]+)?$/.test(v);
  }
  const octets = v.split('.');
  return octets.length === 4 && octets.every((x) => /^\d{1,3}$/.test(x) && Number(x) >= 0 && Number(x) <= 255);
}

export function resolveClientIp(req) {
  const socketIp = String(req?.socket?.remoteAddress || '').trim();
  const hops = trustedProxyHops();
  if (!hops) return socketIp || 'unknown';

  // Nginx overwrites X-Real-IP; Cloudflare strips client-supplied X-Real-IP and sets CF-Connecting-IP itself.
  const realIp = String(req?.headers?.['x-real-ip'] || '').trim();
  if (realIp && !realIp.includes(',') && isPlainIp(realIp)) return realIp;

  const cfIp = String(req?.headers?.['cf-connecting-ip'] || '').trim();
  if (cfIp && !cfIp.includes(',') && isPlainIp(cfIp)) return cfIp;

  const forwarded = String(req?.headers?.['x-forwarded-for'] || '').trim();
  if (!forwarded) return socketIp || 'unknown';
  const parts = forwarded.split(',').map((v) => v.trim()).filter(Boolean);
  // Each trusted proxy appends one address. Anything to the left of the trusted chain is client-supplied
  // (for example a spoofed X-Forwarded-For that Cloudflare appends the real client IP to).
  const index = Math.max(0, parts.length - hops);
  const candidate = parts[index] || '';
  return isPlainIp(candidate) ? candidate : (socketIp || 'unknown');
}

export function resolveRequestProtocol(req) {
  const socketProto = req?.socket?.encrypted ? 'https' : 'http';
  if (!trustedProxyHops()) return socketProto;
  const forwarded = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https' || forwarded === 'http' ? forwarded : socketProto;
}

export function resolveRequestOrigin(req) {
  const host = String(req?.headers?.host || '').trim();
  if (!host) return null;
  try {
    return new URL(`${resolveRequestProtocol(req)}://${host}`).origin;
  } catch {
    return null;
  }
}
