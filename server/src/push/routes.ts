import type { ControlPlane } from '../core.js';
import { assertSafeOutboundUrl, isPrivateEgressAllowed } from '../channels/egress.js';
import { channelsFor } from '../channels/service.js';
import { ControlPlaneApiError } from '../errors.js';
import { authMode, sessionFromRequest } from '../http/auth.js';
import { MAX_SUBS_PER_OWNER, pushStore } from './store.js';
import { pushSender } from './sender.js';
import { fromB64u } from './webpush.js';

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const bad = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);

function validEndpoint(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2048) throw bad('endpoint is required.');
  let u: URL;
  try { u = new URL(raw); } catch { throw bad('endpoint must be a URL.'); }
  // Plain-http loopback endpoints exist only for local fake push services; never let a real deployment POST to local ports.
  const insecureOk =
    process.env.NODE_ENV !== 'production' &&
    (process.env.NODE_ENV === 'test' || process.env.PA_PUSH_ALLOW_LOOPBACK_ENDPOINT === '1');
  const local = insecureOk && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  if (u.protocol !== 'https:' && !local) throw bad('endpoint must be https.');
  try {
    assertSafeOutboundUrl(u.toString(), { allowPrivate: isPrivateEgressAllowed() || local });
  } catch (err) {
    throw bad(`endpoint rejected (${err instanceof Error ? err.message : 'blocked_target'}).`);
  }
  return u.toString();
}

function validKey(raw: unknown, len: number, name: string): string {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]+$/.test(raw) || fromB64u(raw).length !== len) throw bad(`keys.${name} is invalid.`);
  return raw;
}

/** Owner-scoped Web Push routes; `owner` is already resolved by the caller. */
export async function dispatchPushRoutes(
  request: Request,
  url: URL,
  owner: string,
  control?: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (!p.startsWith('/v1/push/')) return undefined;
  const m = request.method;
  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (m === 'GET' && p === '/v1/push/public-key') {
    const k = pushStore.vapid();
    await pushStore.settle();
    return json({ public_key: k.publicKey });
  }
  if (m === 'POST' && p === '/v1/push/subscriptions') {
    const b = await body();
    const endpoint = validEndpoint(b.endpoint);
    const keys = (b.keys && typeof b.keys === 'object' ? b.keys : {}) as Record<string, unknown>;
    const p256dh = validKey(keys.p256dh, 65, 'p256dh');
    const auth = validKey(keys.auth, 16, 'auth');
    const device = authMode() === 'session' ? sessionFromRequest(request)?.device.device_id : undefined;
    const saved = pushStore.upsert({ endpoint, owner_ref: owner, ...(device ? { device_id: device } : {}), p256dh, auth });
    if (!saved) throw new ControlPlaneApiError(429, 'push_subscription_limit', `At most ${MAX_SUBS_PER_OWNER} push subscriptions are allowed.`, false, 'remove_subscription');
    await pushStore.settle();
    return json({ subscribed: true, count: pushStore.list(owner).length }, 201);
  }
  if (m === 'DELETE' && p === '/v1/push/subscriptions') {
    const b = await body();
    const endpoint = validEndpoint(b.endpoint ?? url.searchParams.get('endpoint'));
    pushStore.remove(endpoint, owner);
    await pushStore.settle();
    return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
  }
  if (m === 'POST' && p === '/v1/push/test') {
    if (control) {
      const channels = channelsFor(control);
      const verdict = channels.evaluatePushTest(owner);
      if (!verdict.ok) {
        await channels.recordPushTestBlocked(owner, verdict.reason);
        if (verdict.reason === 'device_locked') {
          throw new ControlPlaneApiError(
            423,
            'device_locked',
            'Device is locked; unlock before sending push test.',
            false,
            'unlock_device',
            undefined,
            { reason: verdict.reason },
          );
        }
        throw new ControlPlaneApiError(
          409,
          verdict.reason,
          `Web Push test suppressed (${verdict.reason}).`,
          false,
          'inspect_status',
          undefined,
          { reason: verdict.reason },
        );
      }
      if (!pushStore.list(owner).length) throw new ControlPlaneApiError(409, 'no_push_subscription', 'No push subscription is registered.', false, 'subscribe_first');
    } else if (!pushStore.list(owner).length) {
      throw new ControlPlaneApiError(409, 'no_push_subscription', 'No push subscription is registered.', false, 'subscribe_first');
    }
    const out = await pushSender.sendToOwner(owner, { title: '测试通知', body: '推送已打开', url: '#/', tag: 'test' }, 'normal', () => {
      if (!control) return true;
      const verdict = channelsFor(control).evaluatePushTest(owner);
      return verdict.ok ? true : verdict.reason;
    });
    if ((out.skipped ?? 0) > 0) {
      const reason = out.skipReason ?? 'device_locked';
      if (control) await channelsFor(control).recordPushTestBlocked(owner, reason);
      if (reason === 'device_locked') {
        throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before sending push test.', false, 'unlock_device', undefined, { reason });
      }
      throw new ControlPlaneApiError(409, reason, `Web Push test suppressed (${reason}).`, false, 'inspect_status', undefined, { reason });
    }
    return json(out);
  }
  return undefined;
}
