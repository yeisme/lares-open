import { defaultBaseUrl } from './orchestration-http'
import {
  normalizeArtifact,
  normalizeFleetEvent,
  normalizeForward,
  normalizeFsEntry,
  normalizeFsFile,
  normalizeFsRoot,
  normalizeGitDiff,
  normalizeListeningPort,
  normalizeMachine,
  normalizeOverview,
  normalizePlacement,
  normalizeQuota,
  normalizeTelemetry,
  normalizeThread,
  normalizeTodo,
  normalizeTranscriptSnapshot,
  type ArtifactItem,
  type FleetEvent,
  type FleetForward,
  type FleetListeningPort,
  type FleetMachine,
  type FleetOverview,
  type FleetPlacement,
  type FleetQuota,
  type FleetTelemetry,
  type FleetThread,
  type FleetTranscriptSnapshot,
  type ForwardExposure,
  type ForwardProtocol,
  type ForwardTicket,
  type RemoteFsEntry,
  type RemoteFsFile,
  type RemoteFsRoot,
  type RemoteGitDiff,
  type TodoItem,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/** lares.fleet.v1 的传输接口：Hub 是唯一真源，客户端只读投影 + 带幂等键的写入。 */
export class FleetApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'FleetApiError'
  }
}

export interface FleetProbe {
  probe_ref: string
  ssh_target: string
  host_key_fingerprint: string
  host_key_type: string
}

export interface DispatchInput {
  machine_ref?: string | 'auto'
  cwd: string
  runtime: string
  prompt: string
  title?: string
  bot_ref?: string
  pty_mode?: 'auto' | 'raw'
  worktree?: { branch?: string; base?: string }
}

export interface TerminalOpenOptions {
  mode?: 'raw' | 'raster' | 'auto'
  cols?: number
  rows?: number
}

export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export interface FleetSubscriber {
  onEvent(e: FleetEvent): void
  /** 游标过期（410）或服务端要求重来：调用方重新拉 overview 再订阅 */
  onReset(): void
  onState?(s: 'live' | 'reconnecting'): void
}

export interface TerminalHandlers {
  onFrame(f: { seq: number; text: string }): void
  onData?(d: { seq: number; data_b64: string; initial?: boolean }): void
  onHistory?(text: string): void
  onState?(
    s: 'open' | 'closed' | 'error' | 'reconnecting',
    info?: {
      status?: string
      observability?: string
      stream_mode?: 'raw' | 'raster'
      resize_supported?: boolean
      reason?: string
      code?: string
      fatal?: boolean
    },
  ): void
}
export interface TerminalSession {
  sendText(text: string): void
  /** 原始 VT/xterm 字节透传（含 Esc、Alt/Ctrl modifier、SGR 鼠标报告与 UTF-8）。 */
  sendRaw?(data: string): void
  /** 键名：Enter / Escape / C-c / Tab / Shift-Tab / C-d / C-l / Up / Down / Left / Right … */
  sendKeys(keys: string[]): void
  resize?(cols: number, rows: number): void
  close(): void
}

export interface FleetTransport {
  overview(): Promise<FleetOverview>
  machines(): Promise<FleetMachine[]>
  /** 只取主机指纹，不登录 */
  probe(input: { ssh_target: string; label?: string }): Promise<FleetProbe>
  addMachine(input: { probe_ref: string; confirm_fingerprint: string; label?: string }): Promise<FleetMachine>
  updateMachine(ref: string, opts?: { force?: boolean }): Promise<FleetMachine>
  restartMachine(ref: string): Promise<FleetMachine>
  removeMachine(ref: string): Promise<void>
  telemetry(window?: string): Promise<FleetTelemetry>
  threads(filter?: { machine?: string; bot?: string; bot_ref?: string; unassigned?: boolean }): Promise<FleetThread[]>
  bindThread(threadRef: string, botRef: string | null): Promise<FleetThread>
  dispatch(input: DispatchInput): Promise<{ thread: FleetThread; placement: FleetPlacement }>
  prompt(ref: string, text: string): Promise<FleetThread>
  stop(ref: string): Promise<FleetThread>
  settle(ref: string): Promise<FleetThread>
  move(ref: string, targetMachineRef: string): Promise<{ thread: FleetThread; moved_from: string }>
  read(ref: string, lines?: number): Promise<string>
  readTranscript?(ref: string, limit?: number): Promise<FleetTranscriptSnapshot>
  toTodo?(ref: string, input?: { title?: string; priority?: string; project_ref?: string }): Promise<TodoItem>
  captureArtifact?(ref: string, input?: { title?: string; lines?: number; todo_ref?: string; snapshot_text?: string }): Promise<ArtifactItem>
  placement(q: { runtime?: string; cwd?: string }): Promise<FleetPlacement[]>
  quota(): Promise<FleetQuota>
  subscribe(h: FleetSubscriber, cursor?: number): () => void
  terminalUrl(terminalRef: string): string
  openTerminal(terminalRef: string, h: TerminalHandlers, opts?: TerminalOpenOptions): TerminalSession
  ports?(machineRef: string, includeSystem?: boolean): Promise<FleetListeningPort[]>
  forwards?(filter?: { machine?: string; thread?: string }): Promise<FleetForward[]>
  createForward?(input: {
    machine_ref: string
    remote_port: number
    remote_host?: string
    label?: string
    protocol?: ForwardProtocol
    exposure?: ForwardExposure
    thread_ref?: string
    local_port_hint?: number
  }): Promise<FleetForward>
  startForward?(ref: string): Promise<FleetForward>
  stopForward?(ref: string): Promise<FleetForward>
  removeForward?(ref: string): Promise<void>
  forwardTicket?(ref: string): Promise<ForwardTicket>
  fsRoots?(machineRef: string, threadCwd?: string): Promise<RemoteFsRoot[]>
  fsList?(machineRef: string, opts: { root: string; path?: string; showHidden?: boolean }): Promise<{ root: string; path: string; entries: RemoteFsEntry[]; truncated: boolean }>
  fsSearch?(machineRef: string, opts: { root: string; query: string }): Promise<{ root: string; entries: RemoteFsEntry[]; truncated: boolean }>
  fsRead?(machineRef: string, opts: { root: string; path: string; offset?: number }): Promise<RemoteFsFile>
  gitDiff?(machineRef: string, opts: { cwd: string; path?: string; staged?: boolean }): Promise<RemoteGitDiff>
}

const newKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k_${Date.now()}_${Math.random().toString(36).slice(2)}`)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export class HttpFleetTransport implements FleetTransport {
  constructor(private readonly baseUrl = '') {}

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Accept: 'application/json', 'X-User-Ref': getDevUserRef(), ...extra }
  }

  private async call<T>(path: string, init: { method?: string; body?: unknown; write?: boolean } = {}): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: this.headers({
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.write ? { 'Idempotency-Key': newKey() } : {}),
        }),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new FleetApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new FleetApiError(res.status, body.error?.code ?? 'unknown', body.error?.message ?? res.statusText)
    return body as T
  }

  private write<T>(path: string, body: unknown = {}, method = 'POST') {
    return this.call<T>(path, { method, body, write: true })
  }

  async overview() {
    return normalizeOverview(await this.call('/v1/fleet'))
  }
  async machines() {
    const r = await this.call<{ machines?: unknown }>('/v1/fleet/machines')
    return arr(r.machines).map(normalizeMachine).filter((m): m is FleetMachine => Boolean(m))
  }
  async probe(input: { ssh_target: string; label?: string }) {
    const r = await this.write<Partial<FleetProbe>>('/v1/fleet/machines/probe', input)
    return {
      probe_ref: String(r.probe_ref ?? ''),
      ssh_target: String(r.ssh_target ?? input.ssh_target),
      host_key_fingerprint: String(r.host_key_fingerprint ?? ''),
      host_key_type: String(r.host_key_type ?? ''),
    }
  }
  private async machineOf(p: Promise<{ machine?: unknown }>): Promise<FleetMachine> {
    const m = normalizeMachine((await p).machine)
    if (!m) throw new FleetApiError(502, 'bad_response', '服务器返回的机器信息不完整。')
    return m
  }
  addMachine(input: { probe_ref: string; confirm_fingerprint: string; label?: string }) {
    return this.machineOf(this.write('/v1/fleet/machines', input))
  }
  updateMachine(ref: string, opts: { force?: boolean } = {}) {
    return this.machineOf(this.write(`/v1/fleet/machines/${encodeURIComponent(ref)}/update`, opts.force ? { force: true } : {}))
  }
  restartMachine(ref: string) {
    return this.machineOf(this.write(`/v1/fleet/machines/${encodeURIComponent(ref)}/restart`))
  }
  async removeMachine(ref: string) {
    await this.call(`/v1/fleet/machines/${encodeURIComponent(ref)}`, { method: 'DELETE', write: true })
  }
  async telemetry(window = '1h') {
    return normalizeTelemetry(await this.call(`/v1/fleet/telemetry?window=${encodeURIComponent(window)}`))
  }
  async threads(filter: { machine?: string; bot?: string; bot_ref?: string; unassigned?: boolean } = {}) {
    const q = new URLSearchParams()
    if (filter.machine) q.set('machine', filter.machine)
    const botRef = filter.bot_ref ?? filter.bot
    if (botRef) q.set('bot_ref', botRef)
    if (filter.unassigned) q.set('unassigned', 'true')
    const r = await this.call<{ threads?: unknown }>(`/v1/fleet/threads${q.size ? `?${q}` : ''}`)
    return arr(r.threads).map(normalizeThread).filter((t): t is FleetThread => Boolean(t))
  }
  bindThread(threadRef: string, botRef: string | null) {
    return this.threadOf(this.write(`/v1/fleet/threads/${encodeURIComponent(threadRef)}/binding`, { bot_ref: botRef }, 'PATCH'))
  }
  private async threadOf(p: Promise<{ thread?: unknown }>): Promise<FleetThread> {
    const t = normalizeThread((await p).thread)
    if (!t) throw new FleetApiError(502, 'bad_response', '服务器返回的线程信息不完整。')
    return t
  }
  async dispatch(input: DispatchInput) {
    const r = await this.write<{ thread?: unknown; placement?: unknown }>('/v1/fleet/threads', input)
    const thread = normalizeThread(r.thread)
    const placement = normalizePlacement(r.placement)
    if (!thread || !placement) throw new FleetApiError(502, 'bad_response', '服务器返回的派发结果不完整。')
    return { thread, placement }
  }
  prompt(ref: string, text: string) {
    return this.threadOf(this.write(`/v1/fleet/threads/${encodeURIComponent(ref)}/prompt`, { text }))
  }
  stop(ref: string) {
    return this.threadOf(this.write(`/v1/fleet/threads/${encodeURIComponent(ref)}/stop`))
  }
  settle(ref: string) {
    return this.threadOf(this.write(`/v1/fleet/threads/${encodeURIComponent(ref)}/settle`))
  }
  async move(ref: string, targetMachineRef: string) {
    const r = await this.write<{ thread?: unknown; moved_from?: unknown }>(`/v1/fleet/threads/${encodeURIComponent(ref)}/move`, { target_machine_ref: targetMachineRef })
    const thread = normalizeThread(r.thread)
    if (!thread) throw new FleetApiError(502, 'bad_response', '服务器返回的迁移结果不完整。')
    return { thread, moved_from: String(r.moved_from ?? '') }
  }
  async read(ref: string, lines = 200) {
    const r = await this.call<{ text?: unknown }>(`/v1/fleet/threads/${encodeURIComponent(ref)}/read?lines=${lines}`)
    return typeof r.text === 'string' ? r.text : ''
  }
  async readTranscript(ref: string, limit = 120): Promise<FleetTranscriptSnapshot> {
    return normalizeTranscriptSnapshot(await this.call(`/v1/fleet/threads/${encodeURIComponent(ref)}/transcript?limit=${limit}`))
  }
  async toTodo(ref: string, input: { title?: string; priority?: string; project_ref?: string } = {}): Promise<TodoItem> {
    const r = await this.write<{ todo: unknown }>(`/v1/fleet/threads/${encodeURIComponent(ref)}/to-todo`, input)
    return normalizeTodo(r.todo)
  }
  async captureArtifact(ref: string, input: { title?: string; lines?: number; todo_ref?: string; snapshot_text?: string } = {}): Promise<ArtifactItem> {
    const r = await this.write<{ artifact: unknown }>(`/v1/fleet/threads/${encodeURIComponent(ref)}/capture-artifact`, input)
    return normalizeArtifact(r.artifact)
  }
  async placement(q: { runtime?: string; cwd?: string }) {
    const p = new URLSearchParams()
    if (q.runtime) p.set('runtime', q.runtime)
    if (q.cwd) p.set('cwd', q.cwd)
    const r = await this.call<{ candidates?: unknown }>(`/v1/fleet/placement?${p}`)
    return arr(r.candidates).map(normalizePlacement).filter((x): x is FleetPlacement => Boolean(x))
  }
  async quota() {
    return normalizeQuota(await this.call('/v1/fleet/quota'))
  }

  /** SSE：用 fetch 读流（EventSource 看不到 410）；断线带最新 cursor 重连，410 → onReset */
  subscribe(h: FleetSubscriber, cursor = 0): () => void {
    let stopped = false
    let last = cursor
    let abort: AbortController | null = null
    let retry = 1000
    const run = async () => {
      while (!stopped) {
        abort = new AbortController()
        try {
          const res = await fetch(`${this.baseUrl}/v1/fleet/events?cursor=${last}`, { credentials: 'same-origin', headers: this.headers({ Accept: 'text/event-stream' }), signal: abort.signal })
          if (res.status === 410) {
            h.onReset()
            return
          }
          if (!res.ok || !res.body) throw new Error(String(res.status))
          h.onState?.('live')
          retry = 1000
          const reader = res.body.getReader()
          const dec = new TextDecoder()
          let buf = ''
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            buf += dec.decode(value, { stream: true })
            let i = buf.indexOf('\n\n')
            while (i >= 0) {
              const block = buf.slice(0, i)
              buf = buf.slice(i + 2)
              const data = block
                .split('\n')
                .filter((l) => l.startsWith('data:'))
                .map((l) => l.slice(5).trim())
                .join('')
              if (data) {
                try {
                  const e = normalizeFleetEvent(JSON.parse(data))
                  if (e) {
                    last = Math.max(last, e.cursor)
                    h.onEvent(e)
                  }
                } catch {
                  /* 坏帧丢弃 */
                }
              }
              i = buf.indexOf('\n\n')
            }
          }
        } catch {
          if (stopped) return
        }
        if (stopped) return
        h.onState?.('reconnecting')
        await new Promise((r) => setTimeout(r, retry))
        retry = Math.min(retry * 2, 15_000)
      }
    }
    void run()
    return () => {
      stopped = true
      abort?.abort()
    }
  }

  terminalUrl(terminalRef: string, ticket?: string, opts?: TerminalOpenOptions): string {
    const origin = this.baseUrl || (typeof window !== 'undefined' ? window.location.origin : '')
    const base = `${origin.replace(/^http/, 'ws')}/v1/fleet/terminals/${encodeURIComponent(terminalRef)}/stream`
    const params = new URLSearchParams()
    // 首选一次性短期票据（30s）；dev_owner 测试/无票据场景附带 user_ref。
    if (ticket) params.set('ticket', ticket)
    else params.set('user_ref', getDevUserRef())
    if (opts?.mode) params.set('mode', opts.mode)
    if (opts?.cols) params.set('cols', String(opts.cols))
    if (opts?.rows) params.set('rows', String(opts.rows))
    return `${base}?${params.toString()}`
  }

  openTerminal(terminalRef: string, h: TerminalHandlers, opts?: TerminalOpenOptions): TerminalSession {
    let ws: WebSocket | null = null
    let closed = false
    const send = (o: unknown) => {
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o))
    }
    void (async () => {
      let ticket: string | undefined
      try {
        const res = await this.call<{ ticket?: string }>(`/v1/fleet/terminals/${encodeURIComponent(terminalRef)}/ticket`, { method: 'POST', body: {} })
        if (typeof res.ticket === 'string' && res.ticket) ticket = res.ticket
      } catch (err) {
        if (closed) return
        // 403/401/404 重试也不会好（来源、权限或终端不存在），标 fatal 让界面直接说原因
        const e = err instanceof FleetApiError ? err : undefined
        const info = { reason: e?.message ?? (err instanceof Error ? err.message : undefined), code: e?.code, fatal: e ? [401, 403, 404].includes(e.status) : false }
        h.onState?.('error', info)
        h.onState?.('closed', info)
        return
      }
      if (closed) return
      const socket = new WebSocket(this.terminalUrl(terminalRef, ticket, opts))
      ws = socket
      let failure: { reason?: string; code?: string; fatal?: boolean } | undefined
      socket.onopen = () => h.onState?.('open')
      socket.onclose = () => h.onState?.('closed', failure)
      socket.onerror = () => h.onState?.('error', failure)
      socket.onmessage = (ev) => {
        try {
          const m = JSON.parse(String(ev.data)) as {
            type?: string
            seq?: number
            text?: string
            data_b64?: string
            initial?: boolean
            status?: string
            observability?: string
            stream_mode?: 'raw' | 'raster'
            resize_supported?: boolean
            code?: string
            message?: string
          }
          if (m.type === 'history' && typeof m.text === 'string') h.onHistory?.(m.text)
          else if (m.type === 'state') {
            h.onState?.('open', {
              status: m.status,
              observability: m.observability,
              ...(m.stream_mode ? { stream_mode: m.stream_mode } : {}),
              ...(typeof m.resize_supported === 'boolean' ? { resize_supported: m.resize_supported } : {}),
            })
          } else if (m.type === 'data' && typeof m.data_b64 === 'string') {
            h.onData?.({ seq: typeof m.seq === 'number' ? m.seq : 0, data_b64: m.data_b64, ...(m.initial ? { initial: true } : {}) })
          } else if (m.type === 'frame' && typeof m.text === 'string') h.onFrame({ seq: typeof m.seq === 'number' ? m.seq : 0, text: m.text })
          else if (m.type === 'error') failure = { reason: m.message, code: m.code, fatal: ['not_found', 'origin_forbidden', 'fleet_requires_auth', 'feature_disabled'].includes(m.code ?? '') }
        } catch {
          // 坏帧丢弃，不中断终端流
        }
      }
    })()
    return {
      sendText: (text) => send({ type: 'input', text }),
      sendRaw: (data) => {
        if (!data) return
        send({ type: 'raw_input', data_b64: utf8ToBase64(data) })
      },
      sendKeys: (keys) => send({ type: 'keys', keys }),
      resize: (cols, rows) => send({ type: 'resize', cols, rows }),
      close: () => {
        closed = true
        ws?.close()
      },
    }
  }

  async ports(machineRef: string, includeSystem = false): Promise<FleetListeningPort[]> {
    const r = await this.call<{ ports?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/ports${includeSystem ? '?include_system=1' : ''}`)
    return arr(r.ports).map(normalizeListeningPort).filter((x): x is FleetListeningPort => Boolean(x))
  }

  async forwards(filter: { machine?: string; thread?: string } = {}): Promise<FleetForward[]> {
    const q = new URLSearchParams()
    if (filter.machine) q.set('machine', filter.machine)
    if (filter.thread) q.set('thread', filter.thread)
    const r = await this.call<{ forwards?: unknown }>(`/v1/fleet/forwards${q.size ? `?${q}` : ''}`)
    return arr(r.forwards).map(normalizeForward).filter((x): x is FleetForward => Boolean(x))
  }

  async createForward(input: {
    machine_ref: string
    remote_port: number
    remote_host?: string
    label?: string
    protocol?: ForwardProtocol
    exposure?: ForwardExposure
    thread_ref?: string
    local_port_hint?: number
  }): Promise<FleetForward> {
    const r = await this.write<{ forward?: unknown }>('/v1/fleet/forwards', input)
    const fwd = normalizeForward(r.forward)
    if (!fwd) throw new FleetApiError(502, 'bad_response', '服务器返回的端口转发信息不完整。')
    return fwd
  }

  async startForward(ref: string): Promise<FleetForward> {
    const r = await this.write<{ forward?: unknown }>(`/v1/fleet/forwards/${encodeURIComponent(ref)}/start`)
    const fwd = normalizeForward(r.forward)
    if (!fwd) throw new FleetApiError(502, 'bad_response', '服务器返回的端口转发信息不完整。')
    return fwd
  }

  async stopForward(ref: string): Promise<FleetForward> {
    const r = await this.write<{ forward?: unknown }>(`/v1/fleet/forwards/${encodeURIComponent(ref)}/stop`)
    const fwd = normalizeForward(r.forward)
    if (!fwd) throw new FleetApiError(502, 'bad_response', '服务器返回的端口转发信息不完整。')
    return fwd
  }

  async removeForward(ref: string): Promise<void> {
    await this.call(`/v1/fleet/forwards/${encodeURIComponent(ref)}`, { method: 'DELETE', write: true })
  }

  async forwardTicket(ref: string): Promise<ForwardTicket> {
    const r = await this.call<Partial<ForwardTicket>>(`/v1/fleet/forwards/${encodeURIComponent(ref)}/ticket`, { method: 'POST', body: {} })
    return {
      schema: String(r.schema ?? 'lares.fleet.forward_ticket.v1'),
      ticket: String(r.ticket ?? ''),
      expires_at: String(r.expires_at ?? ''),
      ...(r.preview_origin_url ? { preview_origin_url: String(r.preview_origin_url) } : {}),
      path_proxy_url: String(r.path_proxy_url ?? ''),
      tcp_ws_url: String(r.tcp_ws_url ?? ''),
    }
  }

  async fsRoots(machineRef: string, threadCwd?: string): Promise<RemoteFsRoot[]> {
    const q = threadCwd ? `?thread_cwd=${encodeURIComponent(threadCwd)}` : ''
    const r = await this.call<{ roots?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/fs/roots${q}`)
    return arr(r.roots).map(normalizeFsRoot).filter((x): x is RemoteFsRoot => Boolean(x))
  }

  async fsList(machineRef: string, opts: { root: string; path?: string; showHidden?: boolean }) {
    const q = new URLSearchParams({ root: opts.root })
    if (opts.path) q.set('path', opts.path)
    if (opts.showHidden) q.set('show_hidden', '1')
    const r = await this.call<{ root?: unknown; path?: unknown; entries?: unknown; truncated?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/fs/list?${q}`)
    return {
      root: String(r.root ?? opts.root),
      path: String(r.path ?? opts.path ?? ''),
      entries: arr(r.entries).map(normalizeFsEntry).filter((x): x is RemoteFsEntry => Boolean(x)),
      truncated: r.truncated === true,
    }
  }

  async fsSearch(machineRef: string, opts: { root: string; query: string }) {
    const q = new URLSearchParams({ root: opts.root, q: opts.query })
    const r = await this.call<{ root?: unknown; entries?: unknown; truncated?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/fs/search?${q}`)
    return {
      root: String(r.root ?? opts.root),
      entries: arr(r.entries).map(normalizeFsEntry).filter((x): x is RemoteFsEntry => Boolean(x)),
      truncated: r.truncated === true,
    }
  }

  async fsRead(machineRef: string, opts: { root: string; path: string; offset?: number }): Promise<RemoteFsFile> {
    const q = new URLSearchParams({ root: opts.root, path: opts.path })
    if (opts.offset) q.set('offset', String(opts.offset))
    const r = await this.call<{ file?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/fs/read?${q}`)
    const file = normalizeFsFile(r.file)
    if (!file) throw new FleetApiError(502, 'bad_response', '服务器返回的文件内容不完整。')
    return file
  }

  async gitDiff(machineRef: string, opts: { cwd: string; path?: string; staged?: boolean }): Promise<RemoteGitDiff> {
    const q = new URLSearchParams({ cwd: opts.cwd })
    if (opts.path) q.set('path', opts.path)
    if (opts.staged) q.set('staged', '1')
    const r = await this.call<{ diff?: unknown }>(`/v1/fleet/machines/${encodeURIComponent(machineRef)}/git/diff?${q}`)
    const diff = normalizeGitDiff(r.diff)
    if (!diff) throw new FleetApiError(502, 'bad_response', '服务器返回的 Diff 不完整。')
    return diff
  }
}

export function createFleetTransport(opts: { baseUrl?: string } = {}): FleetTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpFleetTransport(baseUrl)
}
