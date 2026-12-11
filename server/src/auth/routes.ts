import { ControlPlaneApiError } from '../errors.js';
import type { ResolvedActorContext } from '../../../packages/contracts/src/workspace-rbac.js';
import { requireTopLevel } from './workspace.js';
import { authStore } from './store.js';
import { pushStore } from '../push/store.js';
import { authMode, ownerRefConfig, resolveOwner, sessionCookie, sessionFromRequest } from '../http/auth.js';

const CORS = { 'access-control-allow-origin': '*' };
const json = (data: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(data, { status, headers: { ...CORS, ...extra } });

/** Issue a device session: always set the HttpOnly cookie; omit the token from the body when the browser asked for cookie transport. */
function issued(request: Request, body: Record<string, unknown>, result: { token: string } & Record<string, unknown>): Response {
  const { token, ...rest } = result;
  const payload = body.transport === 'cookie' ? rest : result;
  return json(payload, 201, { 'set-cookie': sessionCookie(request, token) });
}
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

type IpSource = { requestIP?: (req: Request) => { address: string } | null };

function clientIp(request: Request, server?: IpSource): string {
  return server?.requestIP?.(request)?.address ?? 'unknown';
}

function isLoopback(request: Request, server?: IpSource): boolean {
  // A reverse proxy on the same host would make every client look local.
  if (request.headers.has('x-forwarded-for') || request.headers.has('forwarded')) return false;
  return LOOPBACK.has(clientIp(request, server));
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const v: unknown = await request.json().catch(() => ({}));
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function deviceName(body: Record<string, unknown>): string {
  const n = typeof body.device_name === 'string' ? body.device_name.trim() : '';
  if (!n || n.length > 80) throw new ControlPlaneApiError(400, 'invalid_argument', 'device_name is required (1-80 characters).');
  return n;
}

function throttle(request: Request, server?: IpSource): void {
  if (!authStore.rateLimit(clientIp(request, server))) {
    throw new ControlPlaneApiError(429, 'rate_limited', 'Too many attempts. Try again in a minute.', true, 'retry_later');
  }
}

function requireSession(request: Request) {
  if (authMode() !== 'session') throw new ControlPlaneApiError(404, 'not_found', 'Resource not found.');
  const s = sessionFromRequest(request);
  if (!s) throw new ControlPlaneApiError(401, 'authentication_required', 'A device token is required.', false, 'authenticate');
  return s;
}

/** Returns undefined when the path is not an /v1/auth route. Throws ControlPlaneApiError for failures. */
export async function dispatchAuthRoutes(request: Request, url: URL, server?: IpSource, resolveActor?: () => Promise<ResolvedActorContext>): Promise<Response | undefined> {
  const p = url.pathname;
  if (!p.startsWith('/v1/auth/')) return undefined;
  const method = request.method;
  const mode = authMode();

  if (method === 'GET' && p === '/v1/auth/session') {
    if (mode === 'session') {
      const s = sessionFromRequest(request);
      const actor = s && resolveActor ? await resolveActor() : undefined;
      return json({
        mode, authenticated: Boolean(s),
        ...(s ? { owner_ref: s.owner_ref, device: s.device } : {}), ...(actor && { actor }),
        bootstrap_available: !authStore.hasOwner(),
      }, 200);
    }
    let owner: string | undefined;
    let actor: ResolvedActorContext | undefined;
    try {
      actor = await resolveActor?.();
      owner = actor?.user_ref ?? resolveOwner(request);
    } catch { owner = undefined; }
    return json({ mode, authenticated: Boolean(owner), ...(owner ? { owner_ref: owner } : {}), ...(actor && { actor }), bootstrap_available: false }, 200);
  }

  if (method === 'POST' && p === '/v1/auth/bootstrap') {
    if (mode !== 'session') throw new ControlPlaneApiError(404, 'not_found', 'Resource not found.');
    throttle(request, server);
    const body = await readBody(request);
    if (authStore.hasOwner()) throw new ControlPlaneApiError(409, 'already_bootstrapped', 'An owner already exists.', false, 'pair_device');
    const name = deviceName(body);
    if (!isLoopback(request, server) && !authStore.setupCodeMatches(body.setup_code)) {
      throw new ControlPlaneApiError(403, 'bootstrap_forbidden', 'Bootstrap requires a loopback request or the setup code.', false, 'use_setup_code');
    }
    const res = authStore.bootstrap(ownerRefConfig(), name);
    await authStore.settle();
    return issued(request, body, res);
  }

  if (method === 'POST' && p === '/v1/auth/pair') {
    if (mode !== 'session') throw new ControlPlaneApiError(404, 'not_found', 'Resource not found.');
    throttle(request, server);
    const body = await readBody(request);
    const name = deviceName(body);
    const paired = typeof body.code === 'string' ? authStore.pair(body.code, name) : undefined;
    if (!paired) throw new ControlPlaneApiError(401, 'pairing_code_invalid', 'Pairing code is invalid, expired or already used.', false, 'request_new_code');
    await authStore.settle();
    return issued(request, body, paired);
  }

  if (method === 'POST' && p === '/v1/auth/pairing-codes') {
    const s = requireSession(request);
    if (resolveActor) requireTopLevel(await resolveActor());
    const made = authStore.createPairingCode(s.owner_ref);
    if (!made) throw new ControlPlaneApiError(429, 'pairing_code_limit', 'At most 5 live pairing codes are allowed.', true, 'wait_for_expiry');
    await authStore.settle();
    return json(made, 201);
  }

  if (method === 'GET' && p === '/v1/auth/devices') {
    const s = requireSession(request);
    if (resolveActor) await resolveActor();
    return json({ devices: authStore.listDevices(s.owner_ref, s.device.device_id) }, 200);
  }

  const del = p.match(/^\/v1\/auth\/devices\/([^/]+)$/);
  if (method === 'DELETE' && del) {
    const s = requireSession(request);
    if (resolveActor) requireTopLevel(await resolveActor());
    const target = decodeURIComponent(del[1]);
    if (!authStore.revoke(s.owner_ref, target)) throw new ControlPlaneApiError(404, 'not_found', 'Device not found.');
    pushStore.removeForDevice(s.owner_ref, target);
    await pushStore.settle();
    await authStore.settle();
    const self = target === s.device.device_id;
    return new Response(null, { status: 204, headers: { ...CORS, ...(self ? { 'set-cookie': sessionCookie(request, null) } : {}) } });
  }

  if (method === 'POST' && p === '/v1/auth/logout') {
    const s = requireSession(request);
    authStore.revoke(s.owner_ref, s.device.device_id);
    pushStore.removeForDevice(s.owner_ref, s.device.device_id);
    await pushStore.settle();
    await authStore.settle();
    return new Response(null, { status: 204, headers: { ...CORS, 'set-cookie': sessionCookie(request, null) } });
  }
  return undefined;
}
