import { getDevUserRef } from './dev-user'

/**
 * 分阶段执行 / 预算 / Bot 模板 / 从剧本建队 共用的 JSON 传输小工具。
 * 旧控制面没有这些路由（404/405/501）或连不上：调用方按 unsupported 处理并收起入口；绝不回退假数据（`?mode=mock` 除外）。
 */
export class OrchestrationApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message)
  }
}

/** 控制面没有这类路由（404/405/501）或连不上。带业务 code 的 404（如 `not_found`）是「对象不存在」，不算 unsupported */
export const isOrchestrationUnsupported = (e: unknown): boolean =>
  e instanceof OrchestrationApiError && ((e.status === 404 && (e.code === 'unknown' || e.code === 'not_implemented' || e.code === 'route_not_found')) || e.status === 405 || e.status === 501 || e.status === 0)

/** 能力位被服务端关掉（503 / 403 feature_disabled）：同样收起入口 */
export const isOrchestrationDisabled = (e: unknown): boolean =>
  e instanceof OrchestrationApiError && (e.status === 503 || e.code === 'feature_disabled' || e.code === 'capability_disabled')

export const isOrchestrationGone = (e: unknown): boolean => isOrchestrationUnsupported(e) || isOrchestrationDisabled(e)

export const newIdempotencyKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export async function callOrchestration<T>(baseUrl: string, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${baseUrl}${path}`, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-User-Ref': getDevUserRef(),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}),
        ...init.headers,
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    })
  } catch {
    throw new OrchestrationApiError(0, 'network_unavailable', '连不上服务器。')
  }
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
  if (!res.ok) throw new OrchestrationApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText, body.error?.details)
  return body as T
}

export { resolveApiBaseUrl as defaultBaseUrl } from './http'
