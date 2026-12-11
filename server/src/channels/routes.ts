import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { CHANNEL_KINDS, channelsFor, type ChannelKind } from './service.js';

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });

const TEST_ROUTE = /^\/v1\/channels\/([^/]+)\/test$/;

/** 通知通道设置、健康状态与测试投递路由（owner 已由调用方解析；密钥只进不出）。 */
export async function dispatchChannelRoutes(
  request: Request,
  url: URL,
  owner: string,
  control: ControlPlane,
): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/channels' && !p.startsWith('/v1/channels/')) return undefined;
  const m = request.method.toUpperCase();
  const svc = channelsFor(control);

  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (m === 'GET' && p === '/v1/channels') {
    const limit = Number(url.searchParams.get('limit') ?? 30);
    return json(svc.overview(owner, Number.isFinite(limit) ? limit : 30));
  }

  if (m === 'GET' && p === '/v1/channels/settings') {
    return json({ settings: svc.getSettings(owner) });
  }

  if (m === 'PUT' && p === '/v1/channels/settings') {
    const input = await body();
    let rev: number | undefined;
    if (typeof input.expected_revision === 'number') {
      rev = input.expected_revision;
    } else {
      const ifMatchRaw = request.headers.get('if-match');
      if (ifMatchRaw !== null && ifMatchRaw.trim() !== '' && ifMatchRaw.trim() !== '*') {
        const cleaned = ifMatchRaw.replace(/^W\//i, '').replace(/^"|"$/g, '').trim();
        // 非法非数字 If-Match → 400，而不是 428
        if (!/^-?\d+$/.test(cleaned)) {
          throw new ControlPlaneApiError(400, 'invalid_argument', 'If-Match must be a numeric revision.');
        }
        rev = Number(cleaned);
      }
    }
    const { expected_revision: _r, ...patch } = input;
    svc.updateSettings(owner, patch, rev);
    await svc.store.settle();
    return json(svc.overview(owner));
  }

  if (m === 'GET' && p === '/v1/channels/deliveries') {
    const limit = Number(url.searchParams.get('limit') ?? 50);
    return json({ deliveries: svc.store.listDeliveries(owner, Number.isFinite(limit) ? limit : 50) });
  }

  const testMatch = TEST_ROUTE.exec(p);
  if (testMatch && m === 'POST') {
    const rawChannel = decodeURIComponent(testMatch[1]!);
    if (!(CHANNEL_KINDS as readonly string[]).includes(rawChannel)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unknown channel: ${rawChannel}.`);
    }
    const input = await body();
    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const result = await svc.testChannel(owner, rawChannel as ChannelKind, {
      chat_id: typeof input.chat_id === 'string' ? input.chat_id : undefined,
      text: typeof input.text === 'string' ? input.text : undefined,
      idempotency_key: idempotencyKey,
    });
    return json(result);
  }

  if (m === 'OPTIONS') return undefined;
  throw new ControlPlaneApiError(404, 'not_found', 'Unknown channel route.');
}
