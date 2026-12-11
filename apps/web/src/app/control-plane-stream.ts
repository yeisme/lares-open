import { toApiErrorView, type ApiErrorView } from './api-transport'

export type ConnectionState =
  | 'connecting'
  | 'connected_awaiting_snapshot'
  | 'synced'
  | 'recovering'
  | 'unavailable'
  | 'reconcile_required'

export interface ControlPlaneEvent {
  seq: number
  event_id: string
  type: string
  correlation_id: string
  timestamp: string
  payload: Record<string, unknown>
}

export interface ControlPlaneBatch {
  events: readonly ControlPlaneEvent[]
  byCorrelation: ReadonlyMap<string, readonly ControlPlaneEvent[]>
  lastSeq: number
}

export interface ControlPlaneStreamListener {
  onBatch?: (batch: ControlPlaneBatch) => void
  onStateChange?: (state: ConnectionState, reason?: string, error?: ApiErrorView) => void
}

export interface ControlPlaneStreamOptions {
  endpoint?: string
  fetchImpl?: typeof fetch
  reconnectBaseMs?: number
  maxReconnectMs?: number
  scheduleFrame?: (cb: () => void) => number
  cancelFrame?: (id: number) => void
}

const RECONCILE_TRIGGERS = new Set(['device_locked', 'events_lost', 'cursor_expired'])

export const CANONICAL_SSE_ENDPOINT = '/v1/ui/events'

function defaultScheduleFrame(cb: () => void): number {
  if (typeof globalThis.requestAnimationFrame === 'function') {
    return globalThis.requestAnimationFrame(cb)
  }
  return Number(setTimeout(cb, 16))
}

function defaultCancelFrame(id: number): void {
  if (typeof globalThis.cancelAnimationFrame === 'function') {
    globalThis.cancelAnimationFrame(id)
    return
  }
  clearTimeout(id)
}

export function parseEventRecord(rawData: string, sseId?: string): ControlPlaneEvent | null {
  try {
    const parsed: unknown = JSON.parse(rawData)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const obj = parsed as Record<string, unknown>
    const seqCandidate = Number(obj.cursor ?? obj.seq ?? sseId ?? 0)
    const seq = Number.isFinite(seqCandidate) && seqCandidate > 0 ? Math.trunc(seqCandidate) : 0
    const event_id =
      typeof obj.event_id === 'string' && obj.event_id.length > 0
        ? obj.event_id
        : sseId && sseId.length > 0
          ? sseId
          : `evt_${seq}`
    const type =
      typeof obj.type === 'string' && obj.type.length > 0
        ? obj.type
        : typeof obj.kind === 'string' && obj.kind.length > 0
          ? obj.kind
          : 'unknown'
    const correlation =
      obj.correlation && typeof obj.correlation === 'object' && !Array.isArray(obj.correlation)
        ? (obj.correlation as Record<string, unknown>)
        : undefined
    const correlation_id =
      typeof obj.correlation_id === 'string' && obj.correlation_id.length > 0
        ? obj.correlation_id
        : typeof correlation?.correlation_id === 'string' && correlation.correlation_id.length > 0
          ? correlation.correlation_id
          : typeof correlation?.goal_ref === 'string' && correlation.goal_ref.length > 0
            ? correlation.goal_ref
            : 'global'
    const timestamp =
      typeof obj.timestamp === 'string'
        ? obj.timestamp
        : typeof obj.created_at === 'string'
          ? obj.created_at
          : new Date().toISOString()

    return {
      seq,
      event_id,
      type,
      correlation_id,
      timestamp,
      payload: obj,
    }
  } catch {
    return null
  }
}

export class ControlPlaneStream {
  readonly endpoint: string
  private readonly fetchImpl: typeof fetch
  private readonly reconnectBaseMs: number
  private readonly maxReconnectMs: number
  private readonly scheduleFrame: (cb: () => void) => number
  private readonly cancelFrame: (id: number) => void

  private listeners = new Set<ControlPlaneStreamListener>()
  private abortController: AbortController | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private frameHandle: number | null = null
  private pendingEvents: ControlPlaneEvent[] = []
  private seenSeqs = new Set<number>()
  private seenEventIds = new Set<string>()
  private lastSeq = 0
  private attempt = 0
  private started = false
  private disposed = false
  private state: ConnectionState = 'connecting'
  private connectCount = 0

  constructor(options: ControlPlaneStreamOptions = {}) {
    this.endpoint = options.endpoint ?? CANONICAL_SSE_ENDPOINT
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch
    this.reconnectBaseMs = options.reconnectBaseMs ?? 1000
    this.maxReconnectMs = options.maxReconnectMs ?? 15000
    this.scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame
    this.cancelFrame = options.cancelFrame ?? defaultCancelFrame
  }

  getConnectionState(): ConnectionState {
    return this.state
  }

  getLastSeq(): number {
    return this.lastSeq
  }

  getConnectCount(): number {
    return this.connectCount
  }

  isStarted(): boolean {
    return this.started
  }

  subscribe(listener: ControlPlaneStreamListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(): void {
    if (this.started || this.disposed) return
    this.started = true
    this.connect()
  }

  reconcileAndRestart(resetCursor = true): void {
    if (this.disposed) return
    if (resetCursor) {
      this.lastSeq = 0
      this.seenSeqs.clear()
      this.seenEventIds.clear()
    }
    this.attempt = 0
    this.stopCurrentConnection()
    this.started = true
    this.connect()
  }

  stop(): void {
    this.started = false
    this.stopCurrentConnection()
    if (this.frameHandle !== null) {
      this.cancelFrame(this.frameHandle)
      this.frameHandle = null
    }
    this.pendingEvents = []
  }

  dispose(): void {
    this.disposed = true
    this.stop()
    this.listeners.clear()
  }

  /** Exposed for deterministic unit testing and direct frame injection. */
  ingestRawEvent(rawData: string, sseId?: string): void {
    const evt = parseEventRecord(rawData, sseId)
    if (!evt) return

    if (RECONCILE_TRIGGERS.has(evt.type)) {
      this.enterReconcileRequired(evt.type)
      return
    }

    if (evt.seq > 0) {
      if (this.seenSeqs.has(evt.seq)) return
      this.seenSeqs.add(evt.seq)
      if (evt.seq > this.lastSeq) this.lastSeq = evt.seq
    } else if (this.seenEventIds.has(evt.event_id)) {
      return
    }
    this.seenEventIds.add(evt.event_id)

    this.pendingEvents.push(evt)
    if (this.frameHandle === null) {
      this.frameHandle = this.scheduleFrame(() => {
        this.frameHandle = null
        this.flushPending()
      })
    }
  }

  private flushPending(): void {
    if (this.pendingEvents.length === 0) return
    const batchEvents = this.pendingEvents
    this.pendingEvents = []

    const byCorrelation = new Map<string, ControlPlaneEvent[]>()
    for (const evt of batchEvents) {
      const group = byCorrelation.get(evt.correlation_id)
      if (group) {
        group.push(evt)
      } else {
        byCorrelation.set(evt.correlation_id, [evt])
      }
    }

    const batch: ControlPlaneBatch = {
      events: batchEvents,
      byCorrelation,
      lastSeq: this.lastSeq,
    }

    for (const listener of this.listeners) {
      listener.onBatch?.(batch)
    }
  }

  private setState(next: ConnectionState, reason?: string, error?: ApiErrorView): void {
    this.state = next
    for (const listener of this.listeners) {
      listener.onStateChange?.(next, reason, error)
    }
  }

  private enterReconcileRequired(reason: string, error?: ApiErrorView): void {
    this.stopCurrentConnection()
    this.started = false
    this.setState('reconcile_required', reason, error)
  }

  private stopCurrentConnection(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.abortController) {
      this.abortController.abort()
      this.abortController = null
    }
  }

  private buildUrl(): string {
    const sep = this.endpoint.includes('?') ? '&' : '?'
    return `${this.endpoint}${sep}cursor=${this.lastSeq}&since_seq=${this.lastSeq}`
  }

  private async connect(): Promise<void> {
    if (!this.started || this.disposed) return

    this.connectCount += 1
    this.setState(this.attempt === 0 ? 'connecting' : 'recovering')

    const controller = new AbortController()
    this.abortController = controller

    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    }
    if (this.lastSeq > 0) {
      headers['Last-Event-ID'] = String(this.lastSeq)
    }

    let response: Response
    try {
      response = await this.fetchImpl(this.buildUrl(), {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        signal: controller.signal,
      })
    } catch {
      if (controller.signal.aborted || !this.started) return
      const err = toApiErrorView({ status: 0 })
      this.setState('unavailable', 'network_unavailable', err)
      this.scheduleReconnect()
      return
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => ({}))
      const err = toApiErrorView({ status: response.status, payload })
      if (
        response.status === 410 ||
        response.status === 423 ||
        RECONCILE_TRIGGERS.has(err.code)
      ) {
        this.enterReconcileRequired(err.code, err)
        return
      }
      this.setState('unavailable', err.code, err)
      if (response.status !== 401 && response.status !== 403) {
        this.scheduleReconnect()
      }
      return
    }

    this.attempt = 0
    this.setState('connected_awaiting_snapshot')

    if (!response.body) {
      this.setState('synced')
      return
    }

    try {
      await this.readStream(response.body, controller.signal)
    } catch {
      if (controller.signal.aborted || !this.started) return
      this.setState('recovering', 'stream_interrupted')
      this.scheduleReconnect()
      return
    }

    if (this.started && !controller.signal.aborted && !this.disposed) {
      this.setState('recovering', 'stream_closed')
      this.scheduleReconnect()
    }
  }

  private async readStream(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let currentId: string | undefined
    let dataLines: string[] = []
    let sawFirstChunk = false

    const dispatchBlock = () => {
      if (dataLines.length > 0) {
        this.ingestRawEvent(dataLines.join('\n'), currentId)
      }
      currentId = undefined
      dataLines = []
    }

    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read()
        if (done) break
        if (!sawFirstChunk) {
          sawFirstChunk = true
          if (this.state === 'connected_awaiting_snapshot') {
            this.setState('synced')
          }
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (line === '') {
            dispatchBlock()
          } else if (line.startsWith(':')) {
            // Comment heartbeat (: connected / : ping)
            if (this.state === 'connected_awaiting_snapshot') {
              this.setState('synced')
            }
          } else if (line.startsWith('id:')) {
            currentId = line.slice(3).trim()
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart())
          }
        }
      }
      dispatchBlock()
    } finally {
      reader.releaseLock()
    }
  }

  private scheduleReconnect(): void {
    if (!this.started || this.disposed) return
    const delay = Math.min(this.reconnectBaseMs * 2 ** this.attempt, this.maxReconnectMs)
    this.attempt += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delay)
  }
}

let singletonStream: ControlPlaneStream | null = null

export function getControlPlaneStream(options?: ControlPlaneStreamOptions): ControlPlaneStream {
  if (!singletonStream) {
    singletonStream = new ControlPlaneStream(options)
  }
  return singletonStream
}

export function resetControlPlaneStreamForTests(): void {
  if (singletonStream) {
    singletonStream.dispose()
    singletonStream = null
  }
}
