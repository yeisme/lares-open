import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { fireRateLimiter, type FireLimitScope } from './fire-limit.js';
import { routinesFor } from './service.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

const ROUTINE_ROUTE = /^\/v1\/routines\/([^/]+)(?:\/(run|pause|resume|firings|rotate-token))?$/;

/**
 * `/v1/routines*` (lares.routine.v1). List responses are `{ items, total }`. `/fire` is NOT here: it authenticates with a
 * routine token instead of an owner, so it is handled before owner resolution (see `handleRoutineFire`).
 */
export async function dispatchRoutineRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/routines' && !p.startsWith('/v1/routines/')) return undefined;
  const m = request.method;
  const svc = routinesFor(control);
  svc.assertEnabled();
  const body = async (): Promise<Record<string, unknown>> => {
    const raw = await request.text();
    if (!raw.trim()) return {};
    let v: unknown;
    try { v = JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
    return v as Record<string, unknown>;
  };

  if (p === '/v1/routines') {
    if (m === 'GET') return json(svc.list(owner, { target_ref: url.searchParams.get('target_ref') ?? undefined, state: url.searchParams.get('state') ?? undefined }));
    if (m === 'POST') {
      const { routine, replayed } = svc.createIdempotent(owner, await body(), request.headers.get('idempotency-key') ?? undefined);
      // A replay returns the routine the key already created (200, Idempotent-Replayed), never a second schedule.
      return Response.json(routine, { status: replayed ? 200 : 201, headers: { 'access-control-allow-origin': '*', ...(replayed ? { 'idempotent-replayed': 'true' } : {}) } });
    }
    throw notAllowed(m, p);
  }
  if (p === '/v1/routines/preview') {
    if (m !== 'POST') throw notAllowed(m, p);
    return json(svc.preview(await body()));
  }

  const match = ROUTINE_ROUTE.exec(p);
  if (!match) return undefined;
  const ref = decodeURIComponent(match[1]!);
  const sub = match[2];
  if (!sub) {
    if (m === 'GET') return json(svc.get(owner, ref));
    if (m === 'PATCH') return json(svc.patch(owner, ref, await body(), request.headers.get('if-match') ?? undefined));
    if (m === 'DELETE') return json(svc.remove(owner, ref));
    throw notAllowed(m, p);
  }
  if (sub === 'firings' && m === 'GET') {
    const limit = url.searchParams.get('limit');
    return json(svc.firings(owner, ref, limit ? Number(limit) : undefined));
  }
  if (m !== 'POST') throw notAllowed(m, p);
  if (sub === 'run') {
    const res = await svc.runNow(owner, ref, request.headers.get('idempotency-key') ?? undefined);
    return json(res, res.decision === 'fired' || res.decision === 'pending' ? 202 : 200);
  }
  if (sub === 'rotate-token') {
    const res = Response.json(svc.rotateToken(owner, ref), { status: 200, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });
    return res;
  }
  if (sub === 'pause') return json(svc.setState(owner, ref, 'paused'));
  if (sub === 'resume') return json(svc.setState(owner, ref, 'active'));
  throw notAllowed(m, p);
}

const notAllowed = (m: string, p: string) => new ControlPlaneApiError(405, 'method_not_allowed', `${m} ${p} is not supported.`);

const FIRE_ROUTE = /^\/v1\/routines\/([^/]+)\/fire$/;
export const FIRE_BODY_LIMIT = 16 * 1024;
const LOOPBACK = /^(127\.|::1$|::ffff:127\.)/;

/** 429 with Retry-After; never says which bucket tripped beyond the scope name. */
const rateLimited = (scope: FireLimitScope, retryAfter: number) =>
  Response.json({ error: 'rate_limited', message: 'Too many webhook requests. Retry later.', scope }, {
    status: 429, headers: { 'access-control-allow-origin': '*', 'retry-after': String(retryAfter) },
  });
const errorJson = (err: ControlPlaneApiError) => Response.json({ error: err.code, message: err.message }, { status: err.status, headers: { 'access-control-allow-origin': '*' } });

/** Read at most `limit` bytes; `undefined` means the body was larger (the rest is not buffered). */
export async function readLimitedBytes(request: Request, limit: number): Promise<Uint8Array | undefined> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return undefined;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel().catch(() => undefined); return undefined; }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * `POST /v1/routines/:ref/fire` (webhook trigger). Runs BEFORE owner resolution: the Bearer `rtk_` token is the credential
 * and the owner comes from the routine. Loopback-only unless `LARES_ROUTINE_FIRE_REMOTE=true` (an unknown address
 * fails closed). Returns undefined when the request is not a fire request.
 */
export async function handleRoutineFire(request: Request, url: URL, remoteAddress: string | undefined, control: ControlPlane): Promise<Response | undefined> {
  const m = FIRE_ROUTE.exec(url.pathname);
  if (!m) return undefined;
  try {
    if (request.method !== 'POST') throw notAllowed(request.method, url.pathname);
    const svc = routinesFor(control);
    svc.assertEnabled();
    if (process.env.LARES_ROUTINE_FIRE_REMOTE?.trim().toLowerCase() !== 'true' && !LOOPBACK.test(remoteAddress ?? '')) {
      throw new ControlPlaneApiError(403, 'forbidden', 'Routine webhooks are loopback-only (set LARES_ROUTINE_FIRE_REMOTE=true to allow remote callers).');
    }
    // Request-level limits run before auth and before the body is read; the hourly business cap still applies after.
    const source = remoteAddress || 'unknown';
    const failWait = fireRateLimiter.blocked('auth_fail', source);
    if (failWait) return rateLimited('auth_fail', failWait);
    const sourceWait = fireRateLimiter.hit('source', source);
    if (sourceWait) return rateLimited('source', sourceWait);
    const bearer = /^Bearer\s+(rtk_[A-Za-z0-9_-]+)$/.exec(request.headers.get('authorization')?.trim() ?? '')?.[1];
    let rec: ReturnType<typeof svc.authenticateFire>;
    try {
      rec = svc.authenticateFire(decodeURIComponent(m[1]!), bearer);
    } catch (err) {
      fireRateLimiter.hit('auth_fail', source);
      throw err;
    }
    const routineWait = fireRateLimiter.hit('routine', rec.routine_ref);
    if (routineWait) return rateLimited('routine', routineWait);
    // Only authenticated callers get their body read.
    const bytes = await readLimitedBytes(request, FIRE_BODY_LIMIT);
    if (bytes === undefined) throw new ControlPlaneApiError(413, 'payload_too_large', `Body must be at most ${FIRE_BODY_LIMIT} bytes.`);
    const raw = new TextDecoder().decode(bytes);
    let payload: unknown;
    if (raw.trim()) {
      let v: unknown;
      try { v = JSON.parse(raw); } catch { throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be valid JSON.'); }
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
      payload = (v as { payload?: unknown }).payload;
    }
    const res = await svc.fire(rec, { idempotencyKey: request.headers.get('idempotency-key') ?? undefined, payload });
    return Response.json(res, { status: res.decision === 'fired' || res.decision === 'pending' || res.decision === 'deduped' ? 202 : 200, headers: { 'access-control-allow-origin': '*' } });
  } catch (err) {
    if (err instanceof ControlPlaneApiError) return errorJson(err);
    throw err;
  }
}
