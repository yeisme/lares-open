import { retryAfterMs } from '../channels/policy.js';
/**
 * 飞书 OpenAPI 出站传输（`tenant_access_token` 缓存 + `im/v1/messages` / `task/v2/tasks` / `calendar/v4/calendars/primary/events`）。
 *
 * 设计约束：
 * - 明文 `app_secret` / `user_access_token` 只通过 `resolveCredentials` 闭包在发送瞬间读取，
 *   绝不写入日志、错误消息、收据或响应体。
 * - 网络异常、请求超时与 HTTP 5xx 一律返回 `{ kind: 'timeout' }`，由上层 `FeishuOfficeAdapter`
 *   映射为 `status: 'unknown', reconcile_required: true`，绝不盲目重试。
 * - `base_url` 出网前做 SSRF 校验：生产环境禁止 loopback / 私网 / 链路本地 / 元数据地址。
 */
import type { FeishuAdapterOptions, FeishuIdentityKind, FeishuOutboundAction, FeishuTransportOutcome } from './feishu.js';
import {
  assertSafeOutboundUrlAsync,
  isBlockedEgressHost,
  resolveSafeOutboundUrl,
  isLiteralIpHost,
  isPrivateEgressAllowed,
  normalizeHost,
  pinnedOutboundRequest,
  type DnsLookupFn,
} from '../channels/egress.js';

export interface FeishuTransportCredentials {
  app_id?: string;
  app_secret?: string;
  user_access_token?: string;
  base_url?: string;
}

export type FeishuFetch = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;

export interface FeishuOpenApiTransportOptions {
  resolveCredentials: () => FeishuTransportCredentials | undefined;
  testFetch?: FeishuFetch;
  lookupFn?: DnsLookupFn;
  timeoutMs?: number;
  allowSend?: () => boolean;
  now?: () => number;
  /** 生产环境（NODE_ENV=production）默认禁止 loopback；测试可用该开关放行。 */
  allowLoopbackBaseUrl?: boolean;
}

export const DEFAULT_FEISHU_BASE_URL = 'https://open.feishu.cn';

export function resolveFeishuEnvCredentials(): FeishuTransportCredentials {
  const appId = process.env.LARES_FEISHU_APP_ID?.trim() || process.env.PA_FEISHU_APP_ID?.trim() || process.env.FEISHU_APP_ID?.trim() || undefined;
  const appSecret = process.env.LARES_FEISHU_APP_SECRET?.trim() || process.env.PA_FEISHU_APP_SECRET?.trim() || process.env.FEISHU_APP_SECRET?.trim() || undefined;
  const userAccessToken =
    process.env.LARES_FEISHU_USER_ACCESS_TOKEN?.trim() || process.env.PA_FEISHU_USER_ACCESS_TOKEN?.trim() || process.env.FEISHU_USER_ACCESS_TOKEN?.trim() || undefined;
  const baseUrl = (
    process.env.LARES_FEISHU_BASE_URL?.trim() || process.env.PA_FEISHU_BASE_URL?.trim() || process.env.FEISHU_BASE_URL?.trim() || DEFAULT_FEISHU_BASE_URL
  ).replace(/\/+$/, '');
  return {
    ...(appId ? { app_id: appId } : {}),
    ...(appSecret ? { app_secret: appSecret } : {}),
    ...(userAccessToken ? { user_access_token: userAccessToken } : {}),
    base_url: baseUrl,
  };
}

export function inferReceiveIdType(receiveId: string): 'open_id' | 'union_id' | 'email' | 'chat_id' {
  const trimmed = receiveId.trim();
  if (trimmed.startsWith('ou_')) return 'open_id';
  if (trimmed.startsWith('on_')) return 'union_id';
  if (trimmed.includes('@')) return 'email';
  return 'chat_id';
}

type TokenEntry = { token: string; expiresAtMs: number };

/** 校验飞书 base_url（同步快速路径）：http(s)、不带凭据、非被禁网段；生产环境强制拒绝 loopback。 */
export function assertFeishuBaseUrl(
  raw: string,
  opts: { production: boolean; allowLoopback?: boolean; allowPrivate?: boolean },
): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error('feishu_invalid_base_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('feishu_invalid_base_url');
  if (u.username || u.password) throw new Error('feishu_invalid_base_url');
  const host = normalizeHost(u.hostname);
  if (isBlockedEgressHost(host)) {
    const allowPrivate = Boolean(opts.allowPrivate) && !opts.production;
    if (opts.allowPrivate && opts.production) {
      console.warn('[feishu-transport] LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1 is ignored in production.');
    }
    // loopback/private 仅在非生产且显式放行时可用（本地联调假端点）。
    const loopbackOnly = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.startsWith('127.');
    if (!allowPrivate && !(loopbackOnly && !opts.production && opts.allowLoopback)) {
      throw new Error(opts.production ? 'feishu_base_url_loopback_forbidden' : 'feishu_base_url_blocked_target');
    }
  }
  return trimmed;
}

/** 校验飞书 base_url（含 DNS 解析后 IP 校验，fail-closed）。 */
export async function assertFeishuBaseUrlAsync(
  raw: string,
  opts: { production: boolean; allowLoopback?: boolean; allowPrivate?: boolean; lookupFn?: DnsLookupFn },
): Promise<string> {
  const trimmed = assertFeishuBaseUrl(raw, opts);
  const allowPrivate = Boolean(opts.allowPrivate) && !opts.production;
  if (allowPrivate) return trimmed;
  const host = normalizeHost(new URL(trimmed).hostname);
  if (isLiteralIpHost(host)) return trimmed;
  try {
    await assertSafeOutboundUrlAsync(trimmed, { allowPrivate: false, lookupFn: opts.lookupFn });
  } catch (err) {
    const code = err instanceof Error ? err.message : 'blocked_target';
    if (code === 'dns_lookup_failed') throw new Error('feishu_base_url_dns_failed');
    throw new Error(opts.production ? 'feishu_base_url_loopback_forbidden' : 'feishu_base_url_blocked_target');
  }
  return trimmed;
}

export function createFeishuOpenApiTransport(
  options: FeishuOpenApiTransportOptions,
): NonNullable<FeishuAdapterOptions['transport']> {
  const timeoutMs = Math.max(500, options.timeoutMs ?? 8_000);
  const nowMs = options.now ?? (() => Date.now());
  const tokenCache = new Map<string, TokenEntry>();

  // pinned 解析结果按调用传递，绝不放在 adapter 级可变闭包里：
  // 并发请求 / 配置变更时共享状态会让 A 请求的 URL 配上 B 请求的连接地址。
  const request = (
    raw: string,
    init: RequestInit,
    pinned: Awaited<ReturnType<typeof resolveSafeOutboundUrl>>,
  ): Promise<Response> => {
    const url = new URL(raw);
    return pinnedOutboundRequest(url.toString(), {
      ...init,
      resolved: { ...pinned, url },
      ...(options.testFetch ? { testFetch: options.testFetch } : {}),
    });
  };

  async function fetchTenantAccessToken(
    baseUrl: string,
    appId: string,
    appSecret: string,
    pinned: Awaited<ReturnType<typeof resolveSafeOutboundUrl>>,
  ): Promise<{ ok: true; token: string } | { ok: false; outcome: FeishuTransportOutcome }> {
    const cacheKey = `${baseUrl}|${appId}`;
    const cached = tokenCache.get(cacheKey);
    const t = nowMs();
    if (cached && t < cached.expiresAtMs - 60_000) {
      return { ok: true, token: cached.token };
    }
    try {
      const res = await request(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      }, pinned);
      if (res.status === 429) return { ok: false, outcome: { kind: 'error', retryable: true, detail: 'rate_limited', retry_after_ms: retryAfterMs(res.headers) } };
      if (res.status >= 500) {
        // 5xx/超时：结果未知（上游可能已受理），映射为 timeout 交由上层 reconcile，绝不盲目重试
        return { ok: false, outcome: { kind: 'timeout' } };
      }
      const data = (await res.json().catch(() => ({}))) as {
        code?: number;
        tenant_access_token?: string;
        expire?: number;
      };
      if (!res.ok || data.code !== 0 || typeof data.tenant_access_token !== 'string' || !data.tenant_access_token) {
        return {
          ok: false,
          outcome: {
            kind: 'error',
            retryable: res.status === 429,
            detail: `feishu_auth_error:${typeof data.code === 'number' ? data.code : res.status}`,
          },
        };
      }
      const ttlSec = typeof data.expire === 'number' && Number.isFinite(data.expire) && data.expire > 0 ? data.expire : 7200;
      tokenCache.set(cacheKey, {
        token: data.tenant_access_token,
        expiresAtMs: nowMs() + ttlSec * 1000,
      });
      return { ok: true, token: data.tenant_access_token };
    } catch {
      return { ok: false, outcome: { kind: 'timeout' } };
    }
  }

  function buildRequest(
    baseUrl: string,
    action: FeishuOutboundAction,
    payload: Record<string, unknown>,
  ): { url: string; body: Record<string, unknown> } | undefined {
    if (action === 'sendMessage') {
      const chatId = String(payload.chat_id ?? '').trim();
      const text = String(payload.text ?? '');
      if (!chatId || !text) return undefined;
      const receiveIdType = inferReceiveIdType(chatId);
      return {
        url: `${baseUrl}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`,
        body: {
          receive_id: chatId,
          msg_type: 'text',
          content: JSON.stringify({ text }),
        },
      };
    }
    if (action === 'createTask') {
      const summary = String(payload.summary ?? '').trim();
      if (!summary) return undefined;
      const dueAt = typeof payload.due_at === 'string' ? Date.parse(payload.due_at) : NaN;
      return {
        url: `${baseUrl}/open-apis/task/v2/tasks`,
        body: {
          summary,
          ...(Number.isFinite(dueAt) ? { due: { timestamp: String(Math.floor(dueAt / 1000)) } } : {}),
        },
      };
    }
    if (action === 'createCalendarEvent') {
      const summary = String(payload.summary ?? '').trim();
      const startsAt = Date.parse(String(payload.starts_at ?? ''));
      const endsAt = Date.parse(String(payload.ends_at ?? ''));
      if (!summary || !Number.isFinite(startsAt) || !Number.isFinite(endsAt)) return undefined;
      return {
        url: `${baseUrl}/open-apis/calendar/v4/calendars/primary/events`,
        body: {
          summary,
          start_time: { timestamp: String(Math.floor(startsAt / 1000)) },
          end_time: { timestamp: String(Math.floor(endsAt / 1000)) },
        },
      };
    }
    return undefined;
  }

  return async ({
    action,
    identity,
    payload,
  }: {
    action: FeishuOutboundAction;
    identity: FeishuIdentityKind;
    payload: Record<string, unknown>;
  }): Promise<FeishuTransportOutcome> => {
    const creds = options.resolveCredentials();
    if (!creds) {
      return { kind: 'error', retryable: false, detail: 'feishu_credentials_missing' };
    }
    const production = process.env.NODE_ENV === 'production';
    const allowPrivate = isPrivateEgressAllowed();
    let baseUrl: string;
    let pinned: Awaited<ReturnType<typeof resolveSafeOutboundUrl>>;
    try {
      baseUrl = assertFeishuBaseUrl(creds.base_url?.trim() || DEFAULT_FEISHU_BASE_URL, {
        production,
        allowLoopback: !production && (options.allowLoopbackBaseUrl || process.env.LARES_FEISHU_ALLOW_LOOPBACK === '1'),
        allowPrivate,
      });
      pinned = await resolveSafeOutboundUrl(baseUrl, { allowPrivate, lookupFn: options.lookupFn });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'feishu_invalid_base_url';
      return {
        kind: 'error',
        retryable: false,
        detail: code === 'dns_lookup_failed' ? 'feishu_base_url_dns_failed' : production && code === 'blocked_target' ? 'feishu_base_url_loopback_forbidden' : code === 'blocked_target' ? 'feishu_base_url_blocked_target' : code,
      };
    }

    let bearer: string | undefined;
    if (identity === 'user_identity') {
      bearer = creds.user_access_token?.trim();
      if (!bearer) {
        return { kind: 'error', retryable: false, detail: 'feishu_user_identity_missing' };
      }
    } else {
      const appId = creds.app_id?.trim();
      const appSecret = creds.app_secret?.trim();
      if (!appId || !appSecret) {
        return { kind: 'error', retryable: false, detail: 'feishu_bot_credentials_missing' };
      }
      const auth = await fetchTenantAccessToken(baseUrl, appId, appSecret, pinned);
      if (!auth.ok) return auth.outcome;
      bearer = auth.token;
    }

    const reqSpec = buildRequest(baseUrl, action, payload);
    if (!reqSpec) {
      return { kind: 'error', retryable: false, detail: 'feishu_invalid_payload' };
    }

    if (options.allowSend && !options.allowSend()) return { kind: 'error', retryable: false, detail: 'channel_blocked' };
    try {
      const res = await request(reqSpec.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(reqSpec.body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      }, pinned);
      if (res.status === 429) return { kind: 'error', retryable: true, detail: 'rate_limited', retry_after_ms: retryAfterMs(res.headers) };
      // HTTP 5xx 一律视为结果未知（可能上游已受理），交由上层 reconcile，绝不盲目重发
      if (res.status >= 500) {
        return { kind: 'timeout' };
      }
      const data = (await res.json().catch(() => ({}))) as {
        code?: number;
        data?: { message_id?: string; task?: { guid?: string }; event?: { event_id?: string } };
      };
      if (res.ok && (data.code === undefined || data.code === 0)) {
        const providerId = data.data?.message_id ?? data.data?.task?.guid ?? data.data?.event?.event_id;
        return { kind: 'ok', ...(providerId ? { provider_message_id: providerId } : {}) };
      }
      // token 失效时清掉缓存，下次调用重新换取
      if (identity === 'bot_identity' && (res.status === 401 || data.code === 99991663 || data.code === 99991664)) {
        tokenCache.delete(`${baseUrl}|${creds.app_id?.trim()}`);
      }
      return {
        kind: 'error',
        retryable: res.status === 429,
        detail: `feishu_api_${typeof data.code === 'number' ? data.code : res.status}`,
      };
    } catch {
      return { kind: 'timeout' };
    }
  };
}
