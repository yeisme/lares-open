import { authMode } from '../http/auth.js';
import { ControlPlaneApiError } from '../errors.js';

type IpServer = { requestIP?: (request: Request) => { address: string } | null };

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  const a = addr.replace(/^::ffff:/, '');
  return a === '::1' || a.startsWith('127.');
}

function allowedOrigins(): Set<string> {
  // 按 URL.origin 归一：尾斜杠、默认端口、大小写写法都能匹配；写错的条目直接忽略
  const out = new Set<string>();
  for (const raw of (process.env.LARES_FLEET_ALLOWED_ORIGINS ?? '').split(',')) {
    const s = raw.trim();
    if (!s) continue;
    try { out.add(new URL(s).origin); } catch { /* 忽略非法条目 */ }
  }
  return out;
}

/**
 * Origin check for fleet writes and terminal upgrades. No Origin (CLI, server-to-server) passes;
 * otherwise the origin must be same-host, listed in LARES_FLEET_ALLOWED_ORIGINS, or a loopback
 * origin (local dev servers proxying to the Hub) — a remote website can never claim those.
 */
export function fleetOriginAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  let u: URL;
  try { u = new URL(origin); } catch { return false; }
  if (allowedOrigins().has(u.origin)) return true;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (u.host === host) return true;
  return LOOPBACK_HOSTS.has(u.hostname);
}

/** CORS header for fleet responses: echo an allowed origin, never `*`. */
export function fleetCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin');
  if (!origin || !fleetOriginAllowed(request)) return {};
  return { 'access-control-allow-origin': origin, vary: 'Origin' };
}

/**
 * Fleet drives shells on every registered machine, so it is never reachable without real auth:
 * under `dev_owner` (header-asserted identity) only loopback clients may use any fleet route.
 * Writes and terminal upgrades additionally need an allowed Origin (blocks browser CSRF).
 */
export function assertFleetAccess(request: Request, server: IpServer | undefined, write: boolean): void {
  if (authMode() === 'dev_owner' && server?.requestIP) {
    const ip = server.requestIP(request)?.address;
    if (!isLoopbackAddress(ip)) {
      throw new ControlPlaneApiError(403, 'fleet_requires_auth', 'Fleet is only available from this machine in dev_owner mode; configure PA_AUTH_MODE=session or proxy for remote access.', false, 'configure_auth');
    }
  }
  if (write && !fleetOriginAllowed(request)) {
    throw new ControlPlaneApiError(403, 'origin_forbidden', 'Cross-origin fleet writes are not allowed; add the origin to LARES_FLEET_ALLOWED_ORIGINS.');
  }
}
