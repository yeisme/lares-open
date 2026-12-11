export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD'

export type QueryParamValue = string | number | boolean | null | undefined

export interface ApiErrorInit {
  status: number
  code: string
  message: string
  hint?: string
  retryable?: boolean
  correlationId?: string
  retryAfterMs?: number
  details?: Record<string, unknown>
}

/**
 * Structured HTTP/API error preserving status (401/402/423/429/etc.),
 * machine-readable `code`, and actionable `hint` from `lares-api`.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly hint?: string
  readonly retryable: boolean
  readonly correlationId?: string
  readonly retryAfterMs?: number
  readonly details?: Record<string, unknown>

  constructor(init: ApiErrorInit) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.hint = init.hint
    this.retryable =
      init.retryable ??
      (init.status === 0 || init.status === 429 || init.status === 502 || init.status === 503 || init.status === 504)
    this.correlationId = init.correlationId
    this.retryAfterMs = init.retryAfterMs
    this.details = init.details
  }

  get isUnauthorized(): boolean {
    return this.status === 401
  }

  get isPaymentRequired(): boolean {
    return this.status === 402
  }

  get isLocked(): boolean {
    return this.status === 423
  }

  get isRateLimited(): boolean {
    return this.status === 429
  }

  get isNotFound(): boolean {
    return this.status === 404
  }

  get isConflict(): boolean {
    return this.status === 409
  }
}

export interface EtagCacheEntry {
  etag: string
  data: unknown
}

export interface EtagCache {
  get(key: string): EtagCacheEntry | undefined
  set(key: string, entry: EtagCacheEntry): void
  delete(key: string): void
  clear(): void
}

export class MemoryEtagCache implements EtagCache {
  private readonly store = new Map<string, EtagCacheEntry>()

  constructor(private readonly maxEntries = 256) {}

  get(key: string): EtagCacheEntry | undefined {
    return this.store.get(key)
  }

  set(key: string, entry: EtagCacheEntry): void {
    if (this.store.has(key)) {
      this.store.delete(key)
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value
      if (oldest !== undefined) {
        this.store.delete(oldest)
      }
    }
    this.store.set(key, entry)
  }

  delete(key: string): void {
    this.store.delete(key)
  }

  clear(): void {
    this.store.clear()
  }
}

export type HeaderProvider = Record<string, string> | (() => Record<string, string>)
export type TokenProvider = string | (() => string | null | undefined)

export interface ApiHttpClientOptions {
  /** Base URL for direct `lares-api` calls. Defaults to `""` (same-origin). */
  baseUrl?: string
  /** Optional Bearer token or lazy token provider. */
  bearerToken?: TokenProvider
  /** Fetch credentials mode. Defaults to `'include'` for Cookie session support. */
  credentials?: RequestCredentials
  /** Extra default headers sent on every request. */
  defaultHeaders?: HeaderProvider
  /** Custom fetch implementation (useful for tests or non-browser runtimes). */
  fetch?: typeof globalThis.fetch
  /** ETag cache for conditional GET (`If-None-Match` / `304`). Pass `false` to disable. */
  etagCache?: EtagCache | false
  /** Custom generator for `Idempotency-Key` when `idempotencyKey: true` is passed. */
  generateIdempotencyKey?: () => string
}

export interface ApiRequestOptions {
  method?: HttpMethod
  query?: Record<string, QueryParamValue>
  body?: unknown
  headers?: Record<string, string>
  /**
   * Custom `Idempotency-Key` header.
   * Pass a string to set an explicit key, or `true` to generate one automatically.
   */
  idempotencyKey?: string | true
  /** Optimistic concurrency guard (`If-Match`). */
  ifMatch?: string
  /** Explicit conditional GET header (`If-None-Match`). Overrides ETag cache lookup. */
  ifNoneMatch?: string
  /** Whether to read/write the ETag cache for `GET` requests. Defaults to `true`. */
  useEtagCache?: boolean
  signal?: AbortSignal
  responseType?: 'json' | 'text' | 'raw'
}

export interface ApiResponseMeta<T> {
  data: T
  status: number
  etag?: string
  notModified: boolean
  headers: Headers
}

export function resolveApiBaseUrl(explicit?: string): string {
  if (explicit !== undefined) return normalizeBaseUrl(explicit)
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
  return normalizeBaseUrl(metaEnv?.VITE_API_BASE_URL ?? metaEnv?.VITE_PA_BFF_BASE_URL ?? '')
}

export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  if (!trimmed || trimmed === '/') return ''
  return trimmed.replace(/\/+$/, '')
}

export function defaultIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `idem-${crypto.randomUUID()}`
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const seconds = Number(headerValue)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000)
  }
  const timestamp = Date.parse(headerValue)
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - Date.now())
  }
  return undefined
}

function defaultCodeForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'invalid_argument'
    case 401:
      return 'authentication_required'
    case 402:
      return 'quota_exceeded'
    case 403:
      return 'permission_denied'
    case 404:
      return 'not_found'
    case 409:
      return 'revision_conflict'
    case 410:
      return 'cursor_expired'
    case 423:
      return 'device_locked'
    case 429:
      return 'rate_limited'
    default:
      return status >= 500 ? 'internal_error' : 'request_failed'
  }
}

function extractErrorPayload(body: unknown, status: number, statusText: string, headers: Headers): ApiError {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const nested =
    record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : undefined

  const rawCode =
    (typeof nested?.code === 'string' && nested.code) ||
    (typeof record.code === 'string' && record.code) ||
    (typeof record.error === 'string' && record.error) ||
    defaultCodeForStatus(status)

  const rawMessage =
    (typeof nested?.message === 'string' && nested.message) ||
    (typeof record.message === 'string' && record.message) ||
    statusText ||
    `HTTP ${status}`

  const rawHint =
    (typeof nested?.hint === 'string' && nested.hint) ||
    (typeof record.hint === 'string' && record.hint) ||
    (typeof nested?.recovery === 'string' && nested.recovery) ||
    (typeof record.recovery === 'string' && record.recovery) ||
    undefined

  const rawCorrelationId =
    (typeof nested?.correlation_id === 'string' && nested.correlation_id) ||
    (typeof record.correlation_id === 'string' && record.correlation_id) ||
    headers.get('x-correlation-id') ||
    undefined

  const rawRetryable =
    typeof nested?.retryable === 'boolean'
      ? nested.retryable
      : typeof record.retryable === 'boolean'
        ? record.retryable
        : undefined

  const rawDetails =
    nested?.details && typeof nested.details === 'object'
      ? (nested.details as Record<string, unknown>)
      : record.details && typeof record.details === 'object'
        ? (record.details as Record<string, unknown>)
        : undefined

  return new ApiError({
    status,
    code: rawCode,
    message: rawMessage,
    hint: rawHint,
    retryable: rawRetryable,
    correlationId: rawCorrelationId,
    retryAfterMs: parseRetryAfterMs(headers.get('retry-after')),
    details: rawDetails,
  })
}

export class ApiHttpClient {
  readonly baseUrl: string
  private readonly bearerToken?: TokenProvider
  private readonly credentials: RequestCredentials
  private readonly defaultHeaders?: HeaderProvider
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly etagCache: EtagCache | null
  private readonly generateIdempotencyKey: () => string

  constructor(options: ApiHttpClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? '')
    this.bearerToken = options.bearerToken
    this.credentials = options.credentials ?? 'include'
    this.defaultHeaders = options.defaultHeaders
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.etagCache = options.etagCache === false ? null : (options.etagCache ?? new MemoryEtagCache())
    this.generateIdempotencyKey = options.generateIdempotencyKey ?? defaultIdempotencyKey
  }

  resolveUrl(path: string, query?: Record<string, QueryParamValue>): string {
    const isAbsolute = /^https?:\/\//i.test(path)
    const normalizedPath = isAbsolute ? path : path.startsWith('/') ? path : `/${path}`
    const base = isAbsolute ? normalizedPath : `${this.baseUrl}${normalizedPath}`
    if (!query) return base

    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue
      params.set(key, String(value))
    }
    const qs = params.toString()
    if (!qs) return base
    return base.includes('?') ? `${base}&${qs}` : `${base}?${qs}`
  }

  getAuthHeaders(): Record<string, string> {
    const token = typeof this.bearerToken === 'function' ? this.bearerToken() : this.bearerToken
    return token ? { Authorization: `Bearer ${token}` } : {}
  }

  getDefaultHeaders(): Record<string, string> {
    if (!this.defaultHeaders) return {}
    return typeof this.defaultHeaders === 'function' ? this.defaultHeaders() : { ...this.defaultHeaders }
  }

  getCredentials(): RequestCredentials {
    return this.credentials
  }

  getFetch(): typeof globalThis.fetch {
    return this.fetchImpl
  }

  getCachedEtag(path: string, query?: Record<string, QueryParamValue>): string | undefined {
    if (!this.etagCache) return undefined
    return this.etagCache.get(this.resolveUrl(path, query))?.etag
  }

  clearEtagCache(path?: string, query?: Record<string, QueryParamValue>): void {
    if (!this.etagCache) return
    if (path === undefined) {
      this.etagCache.clear()
    } else {
      this.etagCache.delete(this.resolveUrl(path, query))
    }
  }

  async requestWithMeta<T>(path: string, options: ApiRequestOptions = {}): Promise<ApiResponseMeta<T>> {
    const method = options.method ?? 'GET'
    const url = this.resolveUrl(path, options.query)
    const responseType = options.responseType ?? 'json'
    const useCache = method === 'GET' && options.useEtagCache !== false && this.etagCache !== null
    const cachedEntry = useCache ? this.etagCache?.get(url) : undefined

    const headers = new Headers()
    headers.set('Accept', responseType === 'text' ? 'text/plain' : 'application/json')

    for (const [k, v] of Object.entries(this.getDefaultHeaders())) {
      headers.set(k, v)
    }
    for (const [k, v] of Object.entries(this.getAuthHeaders())) {
      headers.set(k, v)
    }
    if (options.ifMatch) {
      headers.set('If-Match', options.ifMatch)
    }
    const ifNoneMatch = options.ifNoneMatch ?? cachedEntry?.etag
    if (ifNoneMatch) {
      headers.set('If-None-Match', ifNoneMatch)
    }
    if (options.idempotencyKey === true) {
      headers.set('Idempotency-Key', this.generateIdempotencyKey())
    } else if (typeof options.idempotencyKey === 'string' && options.idempotencyKey.trim()) {
      headers.set('Idempotency-Key', options.idempotencyKey)
    }
    if (options.headers) {
      for (const [k, v] of Object.entries(options.headers)) {
        headers.set(k, v)
      }
    }

    let requestBody: BodyInit | undefined
    if (options.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      if (
        typeof options.body === 'string' ||
        options.body instanceof ArrayBuffer ||
        ArrayBuffer.isView(options.body) ||
        (typeof FormData !== 'undefined' && options.body instanceof FormData) ||
        (typeof Blob !== 'undefined' && options.body instanceof Blob)
      ) {
        requestBody = options.body as BodyInit
      } else {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json')
        }
        requestBody = JSON.stringify(options.body)
      }
    }

    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method,
        credentials: this.credentials,
        headers,
        body: requestBody,
        signal: options.signal,
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error
      }
      throw new ApiError({
        status: 0,
        code: 'network_unavailable',
        message: error instanceof Error ? error.message : 'Network request failed',
        hint: 'check_network_and_retry',
        retryable: true,
      })
    }

    const responseEtag = response.headers.get('etag') ?? undefined

    if (response.status === 304) {
      return {
        data: (cachedEntry ? cachedEntry.data : undefined) as T,
        status: 304,
        etag: responseEtag ?? ifNoneMatch,
        notModified: true,
        headers: response.headers,
      }
    }

    if (!response.ok) {
      const errorBody = await response.json().catch(async () => {
        const text = await response.text().catch(() => '')
        return text ? { message: text } : {}
      })
      throw extractErrorPayload(errorBody, response.status, response.statusText, response.headers)
    }

    if (response.status === 204 || method === 'HEAD') {
      return {
        data: undefined as T,
        status: response.status,
        etag: responseEtag,
        notModified: false,
        headers: response.headers,
      }
    }

    let data: T
    if (responseType === 'raw') {
      data = response as unknown as T
    } else if (responseType === 'text') {
      data = (await response.text()) as unknown as T
    } else {
      const text = await response.text()
      data = (text ? JSON.parse(text) : undefined) as T
    }

    if (useCache && responseEtag && responseType !== 'raw') {
      this.etagCache?.set(url, { etag: responseEtag, data })
    }

    return {
      data,
      status: response.status,
      etag: responseEtag,
      notModified: false,
      headers: response.headers,
    }
  }

  async request<T>(path: string, options?: ApiRequestOptions): Promise<T> {
    const res = await this.requestWithMeta<T>(path, options)
    return res.data
  }

  get<T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
    return this.request<T>(path, { ...options, method: 'GET' })
  }

  post<T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
    return this.request<T>(path, { ...options, method: 'POST', body })
  }

  patch<T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
    return this.request<T>(path, { ...options, method: 'PATCH', body })
  }

  put<T>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
    return this.request<T>(path, { ...options, method: 'PUT', body })
  }

  delete<T>(path: string, options?: Omit<ApiRequestOptions, 'method'>): Promise<T> {
    return this.request<T>(path, { ...options, method: 'DELETE' })
  }
}
