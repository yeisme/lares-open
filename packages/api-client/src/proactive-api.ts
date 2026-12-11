import { getDevUserRef } from './dev-user'

/**
 * `/v1/proactive/*` 控制面传输层（§2.2 / §5.2）：
 * - 统一使用 `/v1/proactive/*` 前缀（不再使用错误的 `/api/v1/proactive`）
 * - 携带 `credentials: 'same-origin'` 与 `X-User-Ref`
 * - SSE 使用 `fetch` 读流，可区分 `410 cursor_expired` 与断网
 */
export class ProactiveApiError extends Error {
  public readonly status: number
  public readonly code: string
  public readonly retryable?: boolean
  public readonly recovery?: string
  public readonly correlationId?: string
  public readonly details?: unknown

  constructor(opts: {
    status: number
    code: string
    message: string
    retryable?: boolean
    recovery?: string
    correlationId?: string
    details?: unknown
  }) {
    super(opts.message)
    this.name = 'ProactiveApiError'
    this.status = opts.status
    this.code = opts.code
    this.retryable = opts.retryable
    this.recovery = opts.recovery
    this.correlationId = opts.correlationId
    this.details = opts.details
  }
}

export function isProactiveUnsupported(err: unknown): boolean {
  return (
    err instanceof ProactiveApiError &&
    (err.status === 404 || err.status === 405 || err.status === 501)
  )
}

export interface ProactiveStreamFrame {
  eventSeq: number
  event: string
  payload: Record<string, unknown>
}

export interface ProactiveEventsPollResult {
  cursor: string
  events: ProactiveStreamFrame[]
}

export interface ProactiveStreamHandlers {
  onOpen?: () => void
  onEvent: (frame: ProactiveStreamFrame) => void
  onBadFrame?: (raw: string) => void
  onCursorExpired?: () => void
  onError?: (err: unknown) => void
  onClose?: () => void
}

export interface ProactiveTransport {
  getSnapshot(signal?: AbortSignal): Promise<Record<string, unknown>>
  pollEvents(cursor?: string | null, signal?: AbortSignal): Promise<ProactiveEventsPollResult>
  openStream(cursor: string | null, handlers: ProactiveStreamHandlers, signal?: AbortSignal): Promise<void>
  resolveContract(contractId: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  resolveCheckpoint(
    checkpointId: string,
    input: Record<string, unknown> & { resolutionId: string },
    signal?: AbortSignal,
  ): Promise<{ checkpoint?: Record<string, unknown>; resumedContinuationToken?: string | null }>
  getReport(reportId: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  getReportByRun(runId: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  rollbackReport(reportId: string, idempotencyKey: string, signal?: AbortSignal): Promise<Record<string, unknown>>
  listTriggers(signal?: AbortSignal): Promise<unknown[]>
  saveTrigger(trigger: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  setTriggerLifecycle(
    triggerId: string,
    lifecycle: 'enabled' | 'paused',
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
  dryRunTrigger(
    triggerId: string,
    input?: { eventPayload?: Record<string, unknown>; nowIso?: string },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>
}

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {}
  const userRef = getDevUserRef()
  if (userRef) headers['X-User-Ref'] = userRef
  if (extra) Object.assign(headers, extra)
  return headers
}

async function parseErrorResponse(res: Response): Promise<ProactiveApiError> {
  let code = res.status === 410 ? 'cursor_expired' : `http_${res.status}`
  let message = res.statusText || `HTTP ${res.status}`
  let retryable: boolean | undefined
  let recovery: string | undefined
  let correlationId: string | undefined
  let details: unknown

  try {
    const body = (await res.json()) as {
      error?: {
        code?: string
        message?: string
        retryable?: boolean
        recovery?: string
        correlation_id?: string
        details?: unknown
      }
      code?: string
      message?: string
    }
    const errObj = body?.error
    if (errObj && typeof errObj === 'object') {
      if (typeof errObj.code === 'string') code = errObj.code
      if (typeof errObj.message === 'string') message = errObj.message
      if (typeof errObj.retryable === 'boolean') retryable = errObj.retryable
      if (typeof errObj.recovery === 'string') recovery = errObj.recovery
      if (typeof errObj.correlation_id === 'string') correlationId = errObj.correlation_id
      details = errObj.details
    } else {
      if (typeof body?.code === 'string') code = body.code
      if (typeof body?.message === 'string') message = body.message
    }
  } catch {
    // 非 JSON 错误响应保留状态码默认文案
  }

  return new ProactiveApiError({
    status: res.status,
    code,
    message,
    retryable,
    recovery,
    correlationId,
    details,
  })
}

function parseSseBlock(block: string): { frame?: ProactiveStreamFrame; bad?: boolean } {
  let id: string | null = null
  let eventName = 'message'
  const dataLines: string[] = []

  for (const rawLine of block.split(/\r?\n/)) {
    if (!rawLine || rawLine.startsWith(':')) continue
    const idx = rawLine.indexOf(':')
    const field = idx >= 0 ? rawLine.slice(0, idx) : rawLine
    let value = idx >= 0 ? rawLine.slice(idx + 1) : ''
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'id') id = value
    else if (field === 'event') eventName = value || 'message'
    else if (field === 'data') dataLines.push(value)
  }

  if (dataLines.length === 0) return {}
  const dataText = dataLines.join('\n')
  try {
    const parsed = JSON.parse(dataText) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { bad: true }
    }
    const seq = id !== null && id !== '' ? Number(id) : 0
    return {
      frame: {
        eventSeq: Number.isFinite(seq) ? seq : 0,
        event: eventName,
        payload: parsed as Record<string, unknown>,
      },
    }
  } catch {
    return { bad: true }
  }
}

const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)

function safeFetcher(custom?: typeof fetch): typeof fetch {
  if (!custom || custom === globalThis.fetch) return defaultFetch
  return custom
}

export async function openProactiveStream(opts: {
  baseUrl?: string
  cursor?: string | null
  fetcher?: typeof fetch
  headers?: Record<string, string>
  signal?: AbortSignal
  handlers: ProactiveStreamHandlers
}): Promise<void> {
  const fetcher = safeFetcher(opts.fetcher)
  const base = (opts.baseUrl ?? '').replace(/\/$/, '')
  const query = opts.cursor !== undefined && opts.cursor !== null && opts.cursor !== ''
    ? `?cursor=${encodeURIComponent(opts.cursor)}`
    : ''
  const url = `${base}/v1/proactive/events${query}`

  const res = await fetcher(url, {
    method: 'GET',
    credentials: 'same-origin',
    headers: buildHeaders({
      Accept: 'text/event-stream',
      ...(opts.cursor ? { 'Last-Event-ID': opts.cursor } : {}),
      ...opts.headers,
    }),
    signal: opts.signal,
  })

  if (res.status === 410) {
    opts.handlers.onCursorExpired?.()
    return
  }
  if (!res.ok || !res.body) {
    throw await parseErrorResponse(res)
  }

  opts.handlers.onOpen?.()
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''

  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      const normalized = buf.replace(/\r\n/g, '\n')
      buf = normalized
      let idx = buf.indexOf('\n\n')
      while (idx >= 0) {
        const block = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        const parsed = parseSseBlock(block)
        if (parsed.bad) {
          opts.handlers.onBadFrame?.(block)
        } else if (parsed.frame) {
          opts.handlers.onEvent(parsed.frame)
        }
        idx = buf.indexOf('\n\n')
      }
    }
    if (buf.trim().length > 0) {
      const parsed = parseSseBlock(buf)
      if (parsed.bad) opts.handlers.onBadFrame?.(buf)
      else if (parsed.frame) opts.handlers.onEvent(parsed.frame)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore
    }
    opts.handlers.onClose?.()
  }
}

export class HttpProactiveTransport implements ProactiveTransport {
  private readonly baseUrl: string
  private readonly fetcher: typeof fetch

  constructor(opts: { baseUrl?: string; fetcher?: typeof fetch } = {}) {
    this.baseUrl = (opts.baseUrl ?? '').replace(/\/$/, '')
    this.fetcher = safeFetcher(opts.fetcher)
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const fetcher = this.fetcher
    const res = await fetcher(`${this.baseUrl}${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: buildHeaders({
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      }),
    })
    if (!res.ok) {
      throw await parseErrorResponse(res)
    }
    return (await res.json()) as T
  }

  async getSnapshot(signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>('/v1/proactive/snapshot', {
      method: 'GET',
      signal,
    })
  }

  async pollEvents(cursor?: string | null, signal?: AbortSignal): Promise<ProactiveEventsPollResult> {
    const q = cursor !== undefined && cursor !== null && cursor !== ''
      ? `?cursor=${encodeURIComponent(cursor)}`
      : '?cursor=0'
    const raw = await this.requestJson<{ cursor?: string | number; events?: unknown[] }>(
      `/v1/proactive/events${q}`,
      { method: 'GET', signal },
    )
    const events: ProactiveStreamFrame[] = []
    if (Array.isArray(raw.events)) {
      for (const item of raw.events) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        const seq = Number(rec.eventSeq ?? rec.seq ?? rec.id ?? 0)
        const event = typeof rec.event === 'string' ? rec.event : typeof rec.type === 'string' ? rec.type : ''
        const payload = rec.payload && typeof rec.payload === 'object' && !Array.isArray(rec.payload)
          ? (rec.payload as Record<string, unknown>)
          : {}
        if (event) {
          events.push({ eventSeq: Number.isFinite(seq) ? seq : 0, event, payload })
        }
      }
    }
    return {
      cursor: raw.cursor !== undefined && raw.cursor !== null ? String(raw.cursor) : '0',
      events,
    }
  }

  async openStream(
    cursor: string | null,
    handlers: ProactiveStreamHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    return openProactiveStream({
      baseUrl: this.baseUrl,
      cursor,
      fetcher: this.fetcher,
      signal,
      handlers,
    })
  }

  async resolveContract(
    contractId: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/contracts/${encodeURIComponent(contractId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        signal,
      },
    )
  }

  async resolveCheckpoint(
    checkpointId: string,
    input: Record<string, unknown> & { resolutionId: string },
    signal?: AbortSignal,
  ): Promise<{ checkpoint?: Record<string, unknown>; resumedContinuationToken?: string | null }> {
    return this.requestJson<{ checkpoint?: Record<string, unknown>; resumedContinuationToken?: string | null }>(
      `/v1/proactive/checkpoints/${encodeURIComponent(checkpointId)}/resolve`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': input.resolutionId },
        body: JSON.stringify(input),
        signal,
      },
    )
  }

  async getReport(reportId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/reports/${encodeURIComponent(reportId)}`,
      { method: 'GET', signal },
    )
  }

  async getReportByRun(runId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/reports/run/${encodeURIComponent(runId)}`,
      { method: 'GET', signal },
    )
  }

  async rollbackReport(
    reportId: string,
    idempotencyKey: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/reports/${encodeURIComponent(reportId)}/rollback`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ idempotencyKey }),
        signal,
      },
    )
  }

  async listTriggers(signal?: AbortSignal): Promise<unknown[]> {
    const raw = await this.requestJson<unknown>('/v1/proactive/triggers', {
      method: 'GET',
      signal,
    })
    if (Array.isArray(raw)) return raw
    if (raw && typeof raw === 'object' && Array.isArray((raw as { triggers?: unknown[] }).triggers)) {
      return (raw as { triggers: unknown[] }).triggers
    }
    return []
  }

  async saveTrigger(
    trigger: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>('/v1/proactive/triggers', {
      method: 'POST',
      body: JSON.stringify(trigger),
      signal,
    })
  }

  async setTriggerLifecycle(
    triggerId: string,
    lifecycle: 'enabled' | 'paused',
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/triggers/${encodeURIComponent(triggerId)}/lifecycle`,
      {
        method: 'PATCH',
        body: JSON.stringify({ lifecycle }),
        signal,
      },
    )
  }

  async dryRunTrigger(
    triggerId: string,
    input: { eventPayload?: Record<string, unknown>; nowIso?: string } = {},
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson<Record<string, unknown>>(
      `/v1/proactive/triggers/${encodeURIComponent(triggerId)}/dry-run`,
      {
        method: 'POST',
        body: JSON.stringify(input),
        signal,
      },
    )
  }
}

export function createProactiveTransport(
  opts: { baseUrl?: string; fetcher?: typeof fetch } = {},
): ProactiveTransport {
  return new HttpProactiveTransport(opts)
}
