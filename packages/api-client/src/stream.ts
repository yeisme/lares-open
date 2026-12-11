import { ApiError, normalizeBaseUrl, type HeaderProvider, type TokenProvider } from './http'

export type StreamConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed'

export interface ReconnectPolicy {
  initialDelayMs?: number
  maxDelayMs?: number
  multiplier?: number
  jitterRatio?: number
  maxRetries?: number
}

export interface StreamEvent<T = unknown> {
  event: string
  id?: string
  seq?: number
  data: T
  rawData: string
}

export interface StreamEnvironment {
  addOnlineListener?(listener: () => void): () => void
  addVisibilityListener?(listener: (visible: boolean) => void): () => void
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void
  setInterval?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  clearInterval?: (id: ReturnType<typeof setInterval>) => void
  random?: () => number
}

function createDefaultEnvironment(): Required<StreamEnvironment> {
  return {
    addOnlineListener(listener) {
      if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
        return () => {}
      }
      window.addEventListener('online', listener)
      return () => window.removeEventListener('online', listener)
    },
    addVisibilityListener(listener) {
      if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
        return () => {}
      }
      const handler = () => {
        listener(document.visibilityState === 'visible')
      }
      document.addEventListener('visibilitychange', handler)
      return () => document.removeEventListener('visibilitychange', handler)
    },
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
    setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
    clearInterval: (id) => globalThis.clearInterval(id),
    random: () => Math.random(),
  }
}

function mergeEnvironment(env?: StreamEnvironment): Required<StreamEnvironment> {
  const defaults = createDefaultEnvironment()
  return {
    addOnlineListener: env?.addOnlineListener ?? defaults.addOnlineListener,
    addVisibilityListener: env?.addVisibilityListener ?? defaults.addVisibilityListener,
    setTimeout: env?.setTimeout ?? defaults.setTimeout,
    clearTimeout: env?.clearTimeout ?? defaults.clearTimeout,
    setInterval: env?.setInterval ?? defaults.setInterval,
    clearInterval: env?.clearInterval ?? defaults.clearInterval,
    random: env?.random ?? defaults.random,
  }
}

function computeBackoffDelay(attempt: number, policy: Required<ReconnectPolicy>, random: () => number): number {
  const raw = Math.min(policy.maxDelayMs, policy.initialDelayMs * Math.pow(policy.multiplier, attempt))
  if (policy.jitterRatio <= 0) return Math.round(raw)
  const delta = raw * policy.jitterRatio
  const jitter = (random() * 2 - 1) * delta
  return Math.max(0, Math.round(raw + jitter))
}

function defaultParseSseData<T>(raw: string): T {
  if (!raw) return '' as unknown as T
  try {
    return JSON.parse(raw) as T
  } catch {
    return raw as unknown as T
  }
}

function defaultExtractSeq(event: StreamEvent<unknown>): number | undefined {
  if (event.id !== undefined && /^\d+$/.test(event.id.trim())) {
    const parsed = Number(event.id.trim())
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed
  }
  if (event.data && typeof event.data === 'object') {
    const record = event.data as Record<string, unknown>
    if (typeof record.seq === 'number' && Number.isSafeInteger(record.seq) && record.seq >= 0) {
      return record.seq
    }
    if (typeof record.cursor === 'number' && Number.isSafeInteger(record.cursor) && record.cursor >= 0) {
      return record.cursor
    }
    if (typeof record.cursor === 'string' && /^\d+$/.test(record.cursor)) {
      return Number(record.cursor)
    }
  }
  return undefined
}

function appendQueryParam(url: string, key: string, value: string): string {
  const hashIdx = url.indexOf('#')
  const withoutHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : ''

  const qIdx = withoutHash.indexOf('?')
  const base = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash
  const params = new URLSearchParams(qIdx >= 0 ? withoutHash.slice(qIdx + 1) : '')
  params.set(key, value)
  return `${base}?${params.toString()}${hash}`
}

export interface ResumableEventStreamOptions<T = unknown> {
  url: string
  baseUrl?: string
  /** Initial monotonic sequence cursor. Defaults to `0`. */
  sinceSeq?: number
  /** Query parameter name used for cursor resumption. Defaults to `'since_seq'`. */
  cursorParam?: string
  /** Additional static or dynamic headers. */
  headers?: HeaderProvider
  /** Optional Bearer token or provider. */
  bearerToken?: TokenProvider
  /** Fetch credentials mode. Defaults to `'include'`. */
  credentials?: RequestCredentials
  /** Custom fetch implementation. */
  fetch?: typeof globalThis.fetch
  parseData?: (raw: string, eventName: string) => T
  extractSeq?: (event: StreamEvent<T>) => number | undefined
  reconnect?: ReconnectPolicy
  onEvent?: (event: StreamEvent<T>) => void
  onReset?: (event: StreamEvent<T>) => void
  onStateChange?: (state: StreamConnectionState) => void
  onError?: (error: unknown) => void
  env?: StreamEnvironment
}

/**
 * Fetch-based SSE stream with monotonic `?since_seq=<n>` cursor resumption,
 * exponential backoff reconnection, and immediate recovery on network/page visibility restore.
 */
export class ResumableEventStream<T = unknown> {
  private readonly baseUrl: string
  private readonly targetUrl: string
  private readonly cursorParam: string
  private readonly headers?: HeaderProvider
  private readonly bearerToken?: TokenProvider
  private readonly credentials: RequestCredentials
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly parseData: (raw: string, eventName: string) => T
  private readonly extractSeq: (event: StreamEvent<T>) => number | undefined
  private readonly policy: Required<ReconnectPolicy>
  private readonly env: Required<StreamEnvironment>
  private readonly onEvent?: (event: StreamEvent<T>) => void
  private readonly onReset?: (event: StreamEvent<T>) => void
  private readonly onStateChange?: (state: StreamConnectionState) => void
  private readonly onError?: (error: unknown) => void

  private state: StreamConnectionState = 'idle'
  private lastSeq: number
  private retryAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private abortController: AbortController | null = null
  private disposed = false
  private removeOnlineListener: (() => void) | null = null
  private removeVisibilityListener: (() => void) | null = null

  constructor(options: ResumableEventStreamOptions<T>) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl ?? '')
    this.targetUrl = options.url
    this.lastSeq = Math.max(0, Math.floor(options.sinceSeq ?? 0))
    this.cursorParam = options.cursorParam ?? 'since_seq'
    this.headers = options.headers
    this.bearerToken = options.bearerToken
    this.credentials = options.credentials ?? 'include'
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.parseData = options.parseData ?? ((raw) => defaultParseSseData<T>(raw))
    this.extractSeq = options.extractSeq ?? ((evt) => defaultExtractSeq(evt as StreamEvent<unknown>))
    this.policy = {
      initialDelayMs: options.reconnect?.initialDelayMs ?? 500,
      maxDelayMs: options.reconnect?.maxDelayMs ?? 30_000,
      multiplier: options.reconnect?.multiplier ?? 2,
      jitterRatio: options.reconnect?.jitterRatio ?? 0,
      maxRetries: options.reconnect?.maxRetries ?? Number.POSITIVE_INFINITY,
    }
    this.env = mergeEnvironment(options.env)
    this.onEvent = options.onEvent
    this.onReset = options.onReset
    this.onStateChange = options.onStateChange
    this.onError = options.onError
  }

  getState(): StreamConnectionState {
    return this.state
  }

  getLastSeq(): number {
    return this.lastSeq
  }

  setLastSeq(seq: number): void {
    if (Number.isSafeInteger(seq) && seq >= 0) {
      this.lastSeq = seq
    }
  }

  buildRequestUrl(): string {
    const isAbsolute = /^https?:\/\//i.test(this.targetUrl)
    const base = isAbsolute
      ? this.targetUrl
      : `${this.baseUrl}${this.targetUrl.startsWith('/') ? this.targetUrl : `/${this.targetUrl}`}`
    return appendQueryParam(base, this.cursorParam, String(this.lastSeq))
  }

  start(): void {
    if (this.state === 'connecting' || this.state === 'open') return
    this.disposed = false
    this.attachRecoveryListeners()
    this.retryAttempt = 0
    void this.connectOnce()
  }

  reconnectNow(): void {
    if (this.disposed) return
    this.clearReconnectTimer()
    this.retryAttempt = 0
    if (this.abortController) {
      this.abortController.abort()
      this.abortController = null
    }
    void this.connectOnce()
  }

  close(): void {
    this.disposed = true
    this.clearReconnectTimer()
    this.detachRecoveryListeners()
    if (this.abortController) {
      this.abortController.abort()
      this.abortController = null
    }
    this.transition('closed')
  }

  private transition(next: StreamConnectionState): void {
    if (this.state === next) return
    this.state = next
    this.onStateChange?.(next)
  }

  private attachRecoveryListeners(): void {
    if (!this.removeOnlineListener) {
      this.removeOnlineListener = this.env.addOnlineListener(() => {
        if (!this.disposed && this.state === 'reconnecting') {
          this.reconnectNow()
        }
      })
    }
    if (!this.removeVisibilityListener) {
      this.removeVisibilityListener = this.env.addVisibilityListener((visible) => {
        if (visible && !this.disposed && this.state === 'reconnecting') {
          this.reconnectNow()
        }
      })
    }
  }

  private detachRecoveryListeners(): void {
    this.removeOnlineListener?.()
    this.removeOnlineListener = null
    this.removeVisibilityListener?.()
    this.removeVisibilityListener = null
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.env.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private buildHeaders(): Headers {
    const headers = new Headers()
    headers.set('Accept', 'text/event-stream')
    headers.set('Cache-Control', 'no-cache')
    if (this.lastSeq > 0) {
      headers.set('Last-Event-ID', String(this.lastSeq))
    }
    const extra = typeof this.headers === 'function' ? this.headers() : this.headers
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        headers.set(k, v)
      }
    }
    const token = typeof this.bearerToken === 'function' ? this.bearerToken() : this.bearerToken
    if (token) {
      headers.set('Authorization', `Bearer ${token}`)
    }
    return headers
  }

  private async connectOnce(): Promise<void> {
    if (this.disposed) return
    this.transition('connecting')
    const controller = new AbortController()
    this.abortController = controller

    try {
      const response = await this.fetchImpl(this.buildRequestUrl(), {
        method: 'GET',
        credentials: this.credentials,
        headers: this.buildHeaders(),
        signal: controller.signal,
      })

      if (this.disposed || this.abortController !== controller) return

      if (response.status === 410) {
        const body = await response.json().catch(() => ({}))
        const resetEvent: StreamEvent<T> = {
          event: 'reset',
          data: body as T,
          rawData: JSON.stringify(body),
        }
        this.onReset?.(resetEvent)
        this.transition('closed')
        return
      }

      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
        const nested =
          record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : undefined
        throw new ApiError({
          status: response.status,
          code:
            (typeof nested?.code === 'string' && nested.code) ||
            (typeof record.code === 'string' && record.code) ||
            'stream_connect_failed',
          message:
            (typeof nested?.message === 'string' && nested.message) ||
            (typeof record.message === 'string' && record.message) ||
            response.statusText ||
            `HTTP ${response.status}`,
          hint:
            (typeof nested?.hint === 'string' && nested.hint) ||
            (typeof record.hint === 'string' && record.hint) ||
            undefined,
        })
      }

      if (!response.body) {
        throw new Error('SSE response has no readable body')
      }

      this.retryAttempt = 0
      this.transition('open')
      await this.consumeStream(response.body, controller)

      if (!this.disposed && this.abortController === controller) {
        this.scheduleReconnect()
      }
    } catch (error) {
      if (this.disposed || this.abortController !== controller) return
      this.onError?.(error)
      this.scheduleReconnect()
    }
  }

  private async consumeStream(body: ReadableStream<Uint8Array>, controller: AbortController): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      while (!this.disposed && this.abortController === controller) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        buffer = this.flushFrames(buffer)
      }
      buffer += decoder.decode()
      if (buffer.trim()) {
        this.flushFrames(`${buffer}\n\n`)
      }
    } finally {
      reader.releaseLock()
    }
  }

  private flushFrames(buffer: string): string {
    const normalized = buffer.replace(/\r\n/g, '\n')
    let idx = normalized.indexOf('\n\n')
    let rest = normalized

    while (idx !== -1) {
      const frame = rest.slice(0, idx)
      rest = rest.slice(idx + 2)
      this.processFrame(frame)
      idx = rest.indexOf('\n\n')
    }
    return rest
  }

  private processFrame(frame: string): void {
    if (!frame.trim()) return
    let eventName = 'message'
    let id: string | undefined
    const dataLines: string[] = []

    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colonIdx = line.indexOf(':')
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx)
      const rawValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1)
      const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue

      if (field === 'event') {
        eventName = value || 'message'
      } else if (field === 'id') {
        id = value
      } else if (field === 'data') {
        dataLines.push(value)
      }
    }

    if (dataLines.length === 0 && eventName === 'message') return

    const rawData = dataLines.join('\n')
    const data = this.parseData(rawData, eventName)
    const event: StreamEvent<T> = {
      event: eventName,
      ...(id !== undefined ? { id } : {}),
      data,
      rawData,
    }

    if (eventName === 'reset') {
      this.onReset?.(event)
      return
    }

    const seq = this.extractSeq(event)
    if (seq !== undefined) {
      event.seq = seq
      if (seq > 0 && seq <= this.lastSeq) {
        return
      }
      if (seq > this.lastSeq) {
        this.lastSeq = seq
      }
    }

    this.onEvent?.(event)
  }

  private scheduleReconnect(): void {
    if (this.disposed) return
    if (this.retryAttempt >= this.policy.maxRetries) {
      this.transition('closed')
      return
    }
    this.transition('reconnecting')
    const delay = computeBackoffDelay(this.retryAttempt, this.policy, this.env.random)
    this.retryAttempt += 1
    this.clearReconnectTimer()
    this.reconnectTimer = this.env.setTimeout(() => {
      this.reconnectTimer = null
      if (!this.disposed) {
        void this.connectOnce()
      }
    }, delay)
  }
}

export interface WebSocketLike {
  readonly readyState: number
  send(data: string | ArrayBuffer | ArrayBufferView | Blob): void
  close(code?: number, reason?: string): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { code?: number; reason?: string; wasClean?: boolean }) => void) | null
}

export interface ManagedWebSocketOptions {
  url: string
  baseUrl?: string
  protocols?: string | string[]
  webSocketFactory?: (url: string, protocols?: string | string[]) => WebSocketLike
  /** Heartbeat ping interval in ms. Set to `0` to disable. Defaults to `20_000`. */
  heartbeatIntervalMs?: number
  /** Max time to wait for pong/message after ping before recycling socket. Defaults to `10_000`. */
  heartbeatTimeoutMs?: number
  /** Heartbeat ping payload. Defaults to `'{"type":"ping"}'`. */
  heartbeatPayload?: string | (() => string)
  /** Predicate to detect heartbeat pong frames. */
  isPongMessage?: (data: unknown) => boolean
  /** Whether to suppress pong messages from `onMessage`. Defaults to `true`. */
  suppressPong?: boolean
  reconnect?: ReconnectPolicy
  onOpen?: () => void
  onMessage?: (data: unknown, rawEvent: { data: unknown }) => void
  onClose?: (event: { code: number; reason: string; wasClean: boolean }) => void
  onError?: (error: unknown) => void
  onStateChange?: (state: StreamConnectionState) => void
  env?: StreamEnvironment
}

function defaultIsPongMessage(data: unknown): boolean {
  if (data === 'pong') return true
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as { type?: unknown }
      return parsed?.type === 'pong'
    } catch {
      return false
    }
  }
  return false
}

export function resolveWebSocketUrl(url: string, baseUrl = ''): string {
  if (/^wss?:\/\//i.test(url)) return url
  if (/^https?:\/\//i.test(url)) return url.replace(/^http/i, 'ws')
  const normalizedBase = normalizeBaseUrl(baseUrl)
  const path = url.startsWith('/') ? url : `/${url}`
  if (/^wss?:\/\//i.test(normalizedBase)) return `${normalizedBase}${path}`
  if (/^https?:\/\//i.test(normalizedBase)) return `${normalizedBase.replace(/^http/i, 'ws')}${path}`
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin.replace(/^http/i, 'ws')}${path}`
  }
  return path
}

/**
 * Managed WebSocket with heartbeat keepalive, dead-peer detection,
 * exponential backoff reconnection, and network/visibility recovery.
 */
export class ManagedWebSocket {
  private readonly wsUrl: string
  private readonly protocols?: string | string[]
  private readonly webSocketFactory: (url: string, protocols?: string | string[]) => WebSocketLike
  private readonly heartbeatIntervalMs: number
  private readonly heartbeatTimeoutMs: number
  private readonly heartbeatPayload: string | (() => string)
  private readonly isPongMessage: (data: unknown) => boolean
  private readonly suppressPong: boolean
  private readonly policy: Required<ReconnectPolicy>
  private readonly env: Required<StreamEnvironment>
  private readonly onOpen?: () => void
  private readonly onMessage?: (data: unknown, rawEvent: { data: unknown }) => void
  private readonly onClose?: (event: { code: number; reason: string; wasClean: boolean }) => void
  private readonly onError?: (error: unknown) => void
  private readonly onStateChange?: (state: StreamConnectionState) => void

  private socket: WebSocketLike | null = null
  private state: StreamConnectionState = 'idle'
  private disposed = false
  private retryAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private pongTimeoutTimer: ReturnType<typeof setTimeout> | null = null
  private removeOnlineListener: (() => void) | null = null
  private removeVisibilityListener: (() => void) | null = null

  constructor(options: ManagedWebSocketOptions) {
    this.wsUrl = resolveWebSocketUrl(options.url, options.baseUrl)
    this.protocols = options.protocols
    this.webSocketFactory =
      options.webSocketFactory ??
      ((url, protocols) => new WebSocket(url, protocols) as unknown as WebSocketLike)
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 20_000
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000
    this.heartbeatPayload = options.heartbeatPayload ?? '{"type":"ping"}'
    this.isPongMessage = options.isPongMessage ?? defaultIsPongMessage
    this.suppressPong = options.suppressPong ?? true
    this.policy = {
      initialDelayMs: options.reconnect?.initialDelayMs ?? 500,
      maxDelayMs: options.reconnect?.maxDelayMs ?? 30_000,
      multiplier: options.reconnect?.multiplier ?? 2,
      jitterRatio: options.reconnect?.jitterRatio ?? 0,
      maxRetries: options.reconnect?.maxRetries ?? Number.POSITIVE_INFINITY,
    }
    this.env = mergeEnvironment(options.env)
    this.onOpen = options.onOpen
    this.onMessage = options.onMessage
    this.onClose = options.onClose
    this.onError = options.onError
    this.onStateChange = options.onStateChange
  }

  getState(): StreamConnectionState {
    return this.state
  }

  getUrl(): string {
    return this.wsUrl
  }

  connect(): void {
    if (this.state === 'connecting' || this.state === 'open') return
    this.disposed = false
    this.retryAttempt = 0
    this.attachRecoveryListeners()
    this.openSocket()
  }

  send(data: string | ArrayBuffer | ArrayBufferView | Blob): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false
    this.socket.send(data)
    return true
  }

  reconnectNow(): void {
    if (this.disposed) return
    this.clearReconnectTimer()
    this.stopHeartbeat()
    this.retryAttempt = 0
    if (this.socket) {
      const prev = this.socket
      this.socket = null
      prev.onopen = null
      prev.onmessage = null
      prev.onerror = null
      prev.onclose = null
      try {
        prev.close(1000, 'reconnect')
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    this.openSocket()
  }

  close(code = 1000, reason = 'client_closed'): void {
    this.disposed = true
    this.clearReconnectTimer()
    this.stopHeartbeat()
    this.detachRecoveryListeners()
    if (this.socket) {
      const prev = this.socket
      this.socket = null
      prev.onopen = null
      prev.onmessage = null
      prev.onerror = null
      prev.onclose = null
      try {
        prev.close(code, reason)
      } catch {
        // Ignore close errors.
      }
    }
    this.transition('closed')
  }

  private transition(next: StreamConnectionState): void {
    if (this.state === next) return
    this.state = next
    this.onStateChange?.(next)
  }

  private attachRecoveryListeners(): void {
    if (!this.removeOnlineListener) {
      this.removeOnlineListener = this.env.addOnlineListener(() => {
        if (!this.disposed && this.state === 'reconnecting') {
          this.reconnectNow()
        }
      })
    }
    if (!this.removeVisibilityListener) {
      this.removeVisibilityListener = this.env.addVisibilityListener((visible) => {
        if (visible && !this.disposed && this.state === 'reconnecting') {
          this.reconnectNow()
        }
      })
    }
  }

  private detachRecoveryListeners(): void {
    this.removeOnlineListener?.()
    this.removeOnlineListener = null
    this.removeVisibilityListener?.()
    this.removeVisibilityListener = null
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      this.env.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private clearPongTimeout(): void {
    if (this.pongTimeoutTimer !== null) {
      this.env.clearTimeout(this.pongTimeoutTimer)
      this.pongTimeoutTimer = null
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.env.clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    this.clearPongTimeout()
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    if (this.heartbeatIntervalMs <= 0) return
    this.heartbeatTimer = this.env.setInterval(() => {
      if (this.disposed || !this.socket || this.socket.readyState !== 1) return
      const payload = typeof this.heartbeatPayload === 'function' ? this.heartbeatPayload() : this.heartbeatPayload
      try {
        this.socket.send(payload)
      } catch {
        this.recycleDeadSocket()
        return
      }
      this.clearPongTimeout()
      if (this.heartbeatTimeoutMs > 0) {
        this.pongTimeoutTimer = this.env.setTimeout(() => {
          this.pongTimeoutTimer = null
          this.recycleDeadSocket()
        }, this.heartbeatTimeoutMs)
      }
    }, this.heartbeatIntervalMs)
  }

  private recycleDeadSocket(): void {
    if (this.disposed || !this.socket) return
    const dead = this.socket
    try {
      dead.close(4000, 'heartbeat_timeout')
    } catch {
      this.socket = null
      this.stopHeartbeat()
      this.scheduleReconnect()
    }
  }

  private openSocket(): void {
    if (this.disposed) return
    this.transition('connecting')
    let ws: WebSocketLike
    try {
      ws = this.webSocketFactory(this.wsUrl, this.protocols)
    } catch (error) {
      this.onError?.(error)
      this.scheduleReconnect()
      return
    }
    this.socket = ws

    ws.onopen = () => {
      if (this.disposed || this.socket !== ws) return
      this.retryAttempt = 0
      this.transition('open')
      this.startHeartbeat()
      this.onOpen?.()
    }

    ws.onmessage = (event) => {
      if (this.disposed || this.socket !== ws) return
      this.clearPongTimeout()
      if (this.suppressPong && this.isPongMessage(event.data)) {
        return
      }
      this.onMessage?.(event.data, event)
    }

    ws.onerror = (error) => {
      if (this.disposed || this.socket !== ws) return
      this.onError?.(error)
    }

    ws.onclose = (event) => {
      if (this.socket !== ws) return
      this.socket = null
      this.stopHeartbeat()
      const normalized = {
        code: event?.code ?? 1006,
        reason: event?.reason ?? '',
        wasClean: Boolean(event?.wasClean),
      }
      this.onClose?.(normalized)
      if (!this.disposed) {
        this.scheduleReconnect()
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed) return
    if (this.retryAttempt >= this.policy.maxRetries) {
      this.transition('closed')
      return
    }
    this.transition('reconnecting')
    const delay = computeBackoffDelay(this.retryAttempt, this.policy, this.env.random)
    this.retryAttempt += 1
    this.clearReconnectTimer()
    this.reconnectTimer = this.env.setTimeout(() => {
      this.reconnectTimer = null
      if (!this.disposed) {
        this.openSocket()
      }
    }, delay)
  }
}
