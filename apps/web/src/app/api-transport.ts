import type { ZodType } from 'zod'

export interface ApiErrorView {
  status: number
  code: string
  message: string
  recovery: string
  correlation_id: string
  retryable?: boolean
}

export class TransportApiError extends Error {
  readonly view: ApiErrorView

  constructor(view: ApiErrorView) {
    super(view.message)
    this.name = 'TransportApiError'
    this.view = view
  }
}

export function isExplicitMockMode(search?: string): boolean {
  const qs = search ?? (typeof window !== 'undefined' ? window.location.search : '')
  const params = new URLSearchParams(qs)
  return params.get('mode') === 'mock'
}

export function defaultRecoveryForStatus(status: number, code?: string): string {
  if (code === 'cursor_expired' || code === 'events_lost' || status === 410) {
    return '事件游标已过期，请点击「重新对账」拉取最新控制面快照。'
  }
  if (code === 'device_locked' || status === 423) {
    return '控制面已锁定（423），请先在本地桌面或 CLI 解锁设备后重新对账。'
  }
  if (status === 401) {
    return '未鉴权或会话已过期（401），请通过 owner 会话重新登录后重试。'
  }
  if (status === 403) {
    return '当前操作超出 Owner 权限边界（403），请确认访问路径与权限策略。'
  }
  if (status === 409) {
    return '状态存在冲突或需要破坏性确认（409），请先刷新状态后再操作。'
  }
  if (status === 503 || status === 0) {
    return '控制面不可用（503），请检查本地 server 是否运行（bun run dev）并重试。'
  }
  return '请检查控制面日志并稍后重试，或点击「重新连接」对账。'
}

export function toApiErrorView(input: {
  status: number
  payload?: unknown
  fallbackMessage?: string
}): ApiErrorView {
  const obj =
    input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload)
      ? (input.payload as Record<string, unknown>)
      : {}

  const code =
    typeof obj.code === 'string' && obj.code.length > 0
      ? obj.code
      : typeof obj.error === 'string' && obj.error.length > 0
        ? obj.error
        : input.status === 0
          ? 'network_unavailable'
          : `http_${input.status}`

  const message =
    typeof obj.message === 'string' && obj.message.length > 0
      ? obj.message
      : input.fallbackMessage ??
        (input.status === 0
          ? '无法连接到 Lares 控制面'
          : `控制面请求失败（HTTP ${input.status}）`)

  const recovery =
    typeof obj.recovery === 'string' && obj.recovery.length > 0
      ? obj.recovery
      : defaultRecoveryForStatus(input.status, code)

  const correlation_id =
    typeof obj.correlation_id === 'string' && obj.correlation_id.length > 0
      ? obj.correlation_id
      : `client_${Date.now().toString(36)}`

  const retryable = typeof obj.retryable === 'boolean' ? obj.retryable : input.status === 503 || input.status === 0

  return { status: input.status, code, message, recovery, correlation_id, retryable }
}

export interface ApiRequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  headers?: Record<string, string>
  schema?: ZodType<T>
  fetchImpl?: typeof fetch
  baseUrl?: string
}

export type TransportResult<T> =
  | { ok: true; data: T; status: number }
  | { ok: false; error: ApiErrorView }

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions<T> = {},
): Promise<TransportResult<T>> {
  const base = options.baseUrl ?? '/api/v1'
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const url = normalizedPath.startsWith('/api/v1') || normalizedPath.startsWith('/v1')
    ? normalizedPath
    : `${base}${normalizedPath}`

  const doFetch = options.fetchImpl ?? globalThis.fetch
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  }

  let bodyStr: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    bodyStr = JSON.stringify(options.body)
  }

  let response: Response
  try {
    response = await doFetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: bodyStr,
      credentials: 'same-origin',
      signal: options.signal,
    })
  } catch (err) {
    const isAbort = err instanceof DOMException && err.name === 'AbortError'
    return {
      ok: false,
      error: toApiErrorView({
        status: isAbort ? 499 : 0,
        fallbackMessage: isAbort ? '请求已取消' : '无法连接到 Lares 控制面，请检查服务是否启动。',
      }),
    }
  }

  let payload: unknown = undefined
  const text = await response.text().catch(() => '')
  if (text.length > 0) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = { message: text.slice(0, 240) }
    }
  }

  if (!response.ok) {
    return {
      ok: false,
      error: toApiErrorView({ status: response.status, payload }),
    }
  }

  if (options.schema) {
    const parsed = options.schema.safeParse(payload)
    if (!parsed.success) {
      return {
        ok: false,
        error: toApiErrorView({
          status: 502,
          payload: {
            code: 'contract_validation_failed',
            message: `控制面响应不符合契约：${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
            recovery: '请升级本地控制面或前端版本后重新对账。',
          },
        }),
      }
    }
    return { ok: true, data: parsed.data, status: response.status }
  }

  return { ok: true, data: payload as T, status: response.status }
}
