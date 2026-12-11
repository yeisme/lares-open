import { ApiError, ApiHttpClient, MemoryEtagCache, resolveApiBaseUrl, type ApiRequestOptions, type EtagCache } from './http'
import { getDevUserRef } from './dev-user'

export interface TransportError {
  code: string
  message: string
  tone: 'error' | 'unknown'
  http_status?: number
  retry_after_ms?: number
}

export type TransportResult<T> =
  | { ok: true; data: T }
  | ({ ok: false; error: TransportError } & TransportError)

export function transportFailure(error: TransportError): Extract<TransportResult<never>, { ok: false }> {
  return { ok: false, ...error, error }
}

/** Shared HTTP boundary for schema-validated JSON transports. Writes are issued once and invalidate ETag caches. */
export class ResultHttpTransport {
  private readonly http: ApiHttpClient
  private readonly inflightGets = new Map<string, Promise<TransportResult<unknown>>>()

  constructor(baseUrl = resolveApiBaseUrl(), fetchImpl?: typeof fetch, etagCache: EtagCache | boolean = true) {
    this.http = new ApiHttpClient({
      baseUrl,
      fetch: fetchImpl,
      etagCache: etagCache === false ? false : etagCache === true ? new MemoryEtagCache() : etagCache,
      defaultHeaders: () => ({ 'X-User-Ref': getDevUserRef() }),
    })
  }

  /** Explicitly invalidate cached ETag entries and in-flight GET dedupe slots. */
  protected invalidateCache(path?: string): void {
    this.http.clearEtagCache(path)
    if (path === undefined) {
      this.inflightGets.clear()
      return
    }
    const targetUrl = this.http.resolveUrl(path)
    for (const key of this.inflightGets.keys()) {
      if (key.startsWith(targetUrl)) this.inflightGets.delete(key)
    }
  }

  private async execute<T>(
    path: string,
    schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } },
    options?: ApiRequestOptions,
  ): Promise<TransportResult<T>> {
    try {
      const response = await this.http.requestWithMeta<unknown>(path, options)
      const parsed = schema.safeParse(response.data)
      if (parsed.success) return { ok: true, data: parsed.data }
      return transportFailure({ tone: 'error', code: 'invalid_response', message: 'Unexpected control plane response.', http_status: response.status })
    } catch (error) {
      if (error instanceof ApiError) {
        const unknown = error.status === 0 || error.code === 'reconcile_required' || error.code === 'unknown' || error.status === 408 || error.status === 504
        return transportFailure({ tone: unknown ? 'unknown' : 'error', code: error.code, message: error.message,
          ...(error.status ? { http_status: error.status } : {}),
          ...(error.retryAfterMs !== undefined ? { retry_after_ms: error.retryAfterMs } : {}),
        })
      }
      if (error instanceof SyntaxError) return transportFailure({ tone: 'error', code: 'invalid_response', message: 'Expected a JSON response.' })
      return transportFailure({ tone: 'unknown', code: 'network_unavailable', message: 'The request outcome could not be confirmed.' })
    }
  }

  protected async request<T>(path: string, schema: { safeParse(raw: unknown): { success: true; data: T } | { success: false } }, options?: ApiRequestOptions): Promise<TransportResult<T>> {
    const method = (options?.method ?? 'GET').toUpperCase()
    const isRead = method === 'GET' || method === 'HEAD'
    if (!isRead) {
      this.invalidateCache()
      try {
        return await this.execute(path, schema, options)
      } finally {
        this.invalidateCache()
      }
    }

    const canDedupe = method === 'GET' && !options?.signal && options?.useEtagCache !== false && !options?.ifNoneMatch
    if (!canDedupe) {
      return this.execute(path, schema, options)
    }

    const userRef = getDevUserRef()
    const customHeaders = options?.headers ? JSON.stringify(options.headers) : ''
    const dedupeKey = `${this.http.resolveUrl(path, options?.query)}|u=${userRef}|h=${customHeaders}`
    const existing = this.inflightGets.get(dedupeKey)
    if (existing) {
      return existing as Promise<TransportResult<T>>
    }
    const pending = this.execute(path, schema, options).finally(() => {
      if (this.inflightGets.get(dedupeKey) === pending) {
        this.inflightGets.delete(dedupeKey)
      }
    })
    this.inflightGets.set(dedupeKey, pending as Promise<TransportResult<unknown>>)
    return pending
  }
}
