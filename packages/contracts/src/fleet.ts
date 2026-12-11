/**
 * lares.fleet.v1 的客户端投影（合同：agent/personal-assistant/docs/fleet/contract.md §2）。
 * 规范状态只在 Hub；客户端只做防御式解析：缺字段给保守默认，未知枚举落到 unknown，
 * 绝不把缺失的数字当成 0 展示（last_sample 缺失就是缺失）。
 */

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const str = (v: unknown, max = 200): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const nonNeg = (v: unknown): number | undefined => {
  const n = num(v)
  return n !== undefined && n >= 0 ? n : undefined
}
const bool = (v: unknown): boolean => v === true
const pick = <T extends string>(v: unknown, all: readonly T[], fallback: T): T => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : fallback)
const list = <T>(v: unknown, f: (x: unknown) => T | undefined): T[] => (Array.isArray(v) ? v.map(f).filter((x): x is T => x !== undefined) : [])

export const MACHINE_KINDS = ['server', 'desktop', 'laptop', 'vm', 'container', 'unknown'] as const
export type MachineKind = (typeof MACHINE_KINDS)[number]
export const MACHINE_STATES = ['connecting', 'installing', 'connected', 'degraded', 'offline', 'updating', 'drain_timeout', 'error'] as const
export type MachineState = (typeof MACHINE_STATES)[number]
export const MACHINE_HEATS = ['cool', 'warm', 'burning'] as const
export type MachineHeat = (typeof MACHINE_HEATS)[number]
export const INSTALL_STEPS = ['probe', 'upload', 'verify', 'start', 'done', 'failed'] as const
export type InstallStep = (typeof INSTALL_STEPS)[number]
export const THREAD_STATUSES = ['running', 'needs_you', 'reported', 'settled', 'idle', 'stopped', 'moved', 'unknown'] as const
export type ThreadStatus = (typeof THREAD_STATUSES)[number]
export const THREAD_BINDING_SOURCES = ['dispatched', 'manual', 'unassigned'] as const
export type ThreadBindingSource = (typeof THREAD_BINDING_SOURCES)[number]

export interface FleetSample {
  at: string
  cpu_pct: number
  mem_pct: number
  load1: number
  ncpu: number
  disk_pct?: number
  uptime_s: number
}

export interface FleetMachineCounts {
  running: number
  needs_you: number
  reported: number
  total: number
}

export interface FleetMachine {
  machine_ref: string
  label: string
  hostname?: string
  kind: MachineKind
  is_local: boolean
  is_hub: boolean
  ssh_target?: string
  host_key_fingerprint?: string
  os?: string
  arch?: string
  node_version?: string
  executor: 'herdr' | 'native' | 'hybrid'
  herdr?: { available: boolean; version?: string }
  runtimes: string[]
  state: MachineState
  state_reason?: string
  install?: { step: InstallStep; message?: string }
  heat: MachineHeat
  last_sample?: FleetSample
  counts: FleetMachineCounts
  connected_at?: string
  last_seen_at?: string
}

export interface FleetThread {
  thread_ref: string
  machine_ref: string
  terminal_id: string
  title: string
  runtime: string
  project?: string
  cwd?: string
  branch?: string
  dirty?: number
  bot_ref?: string
  binding_source?: ThreadBindingSource
  bound_at?: string
  has_transcript?: boolean
  pty_passthrough?: boolean
  status: ThreadStatus
  raw_status: 'idle' | 'working' | 'blocked' | 'done' | 'unknown'
  priority: number
  revision?: number
  completion_seq?: number
  state_since?: string
  output_at?: string
  stalled?: boolean
  observability: 'connected' | 'observability_disconnected'
  dispatched_by?: 'user' | 'bot' | 'external'
  moved_to?: string
  created_at: string
  updated_at: string
}

export const TRANSCRIPT_KINDS = ['user', 'assistant', 'thinking', 'tool_call', 'tool_result', 'meta'] as const
export type FleetTranscriptKind = (typeof TRANSCRIPT_KINDS)[number]

export interface FleetTranscriptUsage {
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
}

export interface FleetTranscriptItem {
  id: string
  seq: number
  timestamp?: string
  kind: FleetTranscriptKind
  role?: string
  text?: string
  model?: string
  tool_name?: string
  tool_call_id?: string
  arguments?: string
  is_error?: boolean
  duration_ms?: number
  diff_path?: string
  diff_text?: string
  usage?: FleetTranscriptUsage
}

export interface FleetTranscriptSnapshot {
  runtime: string
  session_id?: string
  model?: string
  items: FleetTranscriptItem[]
  cursor: number
  truncated?: boolean
}

export interface FleetPlacement {
  machine_ref: string
  score: number
  reasons: string[]
  blocked?: string
}

export interface FleetOverview {
  schema: 'lares.fleet.v1'
  enabled?: boolean
  hub: { machine_ref: string; label: string; version: string }
  counts: { running: number; needs_you: number; reported: number; machines: number; machines_connected: number }
  machines: FleetMachine[]
  threads: FleetThread[]
  quota_attention: number
  sampled_at: string
  cursor: number
}

export interface FleetQuotaWindow {
  kind: 'burst_5h' | 'daily' | 'weekly' | 'monthly' | 'credits'
  used_pct?: number
  resets_at?: string
  source: 'measured' | 'header' | 'estimated'
}
export interface FleetQuotaAccount {
  provider: 'openai' | 'anthropic' | 'google' | 'xai' | 'other'
  account_label: string
  machine_ref?: string
  windows: FleetQuotaWindow[]
}
/** 快满的配额窗口（≥80%，未过重置时间），满的在前；调度台「需要你」用 */
export interface FleetQuotaAttentionItem {
  machine_ref?: string
  provider: FleetQuotaAccount['provider']
  account_label: string
  kind: FleetQuotaWindow['kind']
  used_pct: number
  resets_at?: string
  source: FleetQuotaWindow['source']
}
export interface FleetQuota {
  accounts: FleetQuotaAccount[]
  attention: number
  items: FleetQuotaAttentionItem[]
}

export interface FleetTelemetry {
  series: { machine_ref: string; points: FleetSample[] }[]
  throughput: { bucket_start: string; started: number; done: number }[]
}

export const FORWARD_PROTOCOLS = ['http', 'ws', 'tcp'] as const
export type ForwardProtocol = (typeof FORWARD_PROTOCOLS)[number]
export const FORWARD_EXPOSURES = ['preview_origin', 'path_proxy', 'desktop_local'] as const
export type ForwardExposure = (typeof FORWARD_EXPOSURES)[number]
export const FORWARD_STATES = ['active', 'stopped', 'error'] as const
export type ForwardState = (typeof FORWARD_STATES)[number]

export interface FleetListeningPort {
  port: number
  bind_addr: string
  pid?: number
  process_name?: string
  cwd?: string
  protocol_hint: 'http' | 'postgres' | 'redis' | 'mysql' | 'tcp'
  thread_ref?: string
  forward_ref?: string
}

export interface FleetForward {
  forward_ref: string
  machine_ref: string
  thread_ref?: string
  label: string
  remote_host: string
  remote_port: number
  protocol: ForwardProtocol
  exposure: ForwardExposure
  preview_port?: number
  local_port_hint?: number
  state: ForwardState
  error_reason?: string
  preview_url?: string
  path_proxy_url: string
  tcp_ws_path: string
  active_conns: number
  bytes_tx: number
  bytes_rx: number
  created_at: string
  updated_at: string
}

export interface ForwardTicket {
  schema: string
  ticket: string
  expires_at: string
  preview_origin_url?: string
  path_proxy_url: string
  tcp_ws_url: string
}

export interface RemoteFsRoot {
  root: string
  label: string
  kind: 'thread' | 'repo' | 'home' | string
  read_only: boolean
}

export interface RemoteFsEntry {
  name: string
  rel_path: string
  kind: 'dir' | 'file' | 'symlink'
  size_bytes?: number
  mtime?: string
  git_status?: string
  sensitive?: boolean
}

export interface RemoteFsFile {
  root: string
  rel_path: string
  abs_path: string
  encoding: 'utf8' | 'base64' | 'binary'
  binary: boolean
  mime: string
  content: string
  size_bytes: number
  line_count?: number
  truncated: boolean
  sha256?: string
}

export interface RemoteGitDiffFile {
  path: string
  status: string
  additions: number
  deletions: number
  binary?: boolean
}

export interface RemoteGitDiff {
  cwd: string
  branch: string
  staged: boolean
  files: RemoteGitDiffFile[]
  patch: string
  truncated: boolean
}

export interface FleetEvent {
  cursor: number
  at: string
  type: string
  machine?: FleetMachine
  machine_ref?: string
  sample?: FleetSample
  thread?: FleetThread
  thread_ref?: string
  quota?: FleetQuota
  forward?: FleetForward
  forward_ref?: string
}

export const FLEET_PRIORITY: Record<ThreadStatus, number> = { needs_you: 300, running: 200, reported: 100, settled: 0, idle: 0, stopped: 0, moved: 0, unknown: 0 }

/** 机器热度：cpu≥85% 或 load1/ncpu≥1.5 → burning；≥60% / ≥0.9 → warm（合同 §2 同一口径，mock 与测试共用） */
export function heatOfSample(s: FleetSample | undefined): MachineHeat {
  if (!s) return 'cool'
  const load = s.ncpu > 0 ? s.load1 / s.ncpu : 0
  if (s.cpu_pct >= 85 || load >= 1.5) return 'burning'
  if (s.cpu_pct >= 60 || load >= 0.9) return 'warm'
  return 'cool'
}

export function normalizeSample(raw: unknown): FleetSample | undefined {
  const s = rec(raw)
  const at = str(s.at, 40)
  const cpu = nonNeg(s.cpu_pct)
  const mem = nonNeg(s.mem_pct)
  if (!at || cpu === undefined || mem === undefined) return undefined
  const disk = nonNeg(s.disk_pct)
  return {
    at,
    cpu_pct: Math.min(100, cpu),
    mem_pct: Math.min(100, mem),
    load1: nonNeg(s.load1) ?? 0,
    ncpu: Math.max(1, Math.round(nonNeg(s.ncpu) ?? 1)),
    ...(disk !== undefined ? { disk_pct: Math.min(100, disk) } : {}),
    uptime_s: nonNeg(s.uptime_s) ?? 0,
  }
}

function normalizeCounts(raw: unknown): FleetMachineCounts {
  const c = rec(raw)
  const running = Math.round(nonNeg(c.running) ?? 0)
  const needs = Math.round(nonNeg(c.needs_you) ?? 0)
  const reported = Math.round(nonNeg(c.reported) ?? 0)
  return { running, needs_you: needs, reported, total: Math.max(Math.round(nonNeg(c.total) ?? 0), running + needs + reported) }
}

export function normalizeMachine(raw: unknown): FleetMachine | undefined {
  const m = rec(raw)
  const ref = str(m.machine_ref, 80)
  if (!ref) return undefined
  const sample = normalizeSample(m.last_sample)
  const herdr = rec(m.herdr)
  const install = rec(m.install)
  const installStep = pick(install.step, INSTALL_STEPS, 'probe')
  const label = str(m.label, 60) ?? str(m.hostname, 60) ?? ref
  const hostname = str(m.hostname, 120)
  const sshTarget = str(m.ssh_target, 200)
  const fp = str(m.host_key_fingerprint, 120)
  const os = str(m.os, 40)
  const arch = str(m.arch, 20)
  const nodeVersion = str(m.node_version, 40)
  const reason = str(m.state_reason, 200)
  const connectedAt = str(m.connected_at, 40)
  const lastSeen = str(m.last_seen_at, 40)
  const heat = pick(m.heat, MACHINE_HEATS, 'cool')
  return {
    machine_ref: ref,
    label,
    ...(hostname ? { hostname } : {}),
    kind: pick(m.kind, MACHINE_KINDS, 'unknown'),
    is_local: bool(m.is_local),
    is_hub: bool(m.is_hub),
    ...(sshTarget ? { ssh_target: sshTarget } : {}),
    ...(fp ? { host_key_fingerprint: fp } : {}),
    ...(os ? { os } : {}),
    ...(arch ? { arch } : {}),
    ...(nodeVersion ? { node_version: nodeVersion } : {}),
    executor: m.executor === 'herdr' ? 'herdr' : m.executor === 'hybrid' ? 'hybrid' : 'native',
    ...(Object.keys(herdr).length ? { herdr: { available: bool(herdr.available), ...(str(herdr.version, 40) ? { version: str(herdr.version, 40)! } : {}) } } : {}),
    runtimes: list(m.runtimes, (x) => str(x, 40)),
    state: pick(m.state, MACHINE_STATES, 'error'),
    ...(reason ? { state_reason: reason } : {}),
    ...(Object.keys(install).length ? { install: { step: installStep, ...(str(install.message, 200) ? { message: str(install.message, 200)! } : {}) } } : {}),
    heat: m.heat === undefined ? heatOfSample(sample) : heat,
    ...(sample ? { last_sample: sample } : {}),
    counts: normalizeCounts(m.counts),
    ...(connectedAt ? { connected_at: connectedAt } : {}),
    ...(lastSeen ? { last_seen_at: lastSeen } : {}),
  }
}

export function normalizeThread(raw: unknown): FleetThread | undefined {
  const t = rec(raw)
  const ref = str(t.thread_ref, 80)
  const machine = str(t.machine_ref, 80)
  if (!ref || !machine) return undefined
  const status = pick(t.status, THREAD_STATUSES, 'unknown')
  const created = str(t.created_at, 40) ?? str(t.updated_at, 40) ?? new Date(0).toISOString()
  const updated = str(t.updated_at, 40) ?? created
  const by = t.dispatched_by === 'user' || t.dispatched_by === 'bot' || t.dispatched_by === 'external' ? t.dispatched_by : undefined
  const bindingSource =
    t.binding_source === 'dispatched' || t.binding_source === 'manual' || t.binding_source === 'unassigned'
      ? t.binding_source
      : undefined
  const boundAt = str(t.bound_at, 40)
  const optional = {
    project: str(t.project, 80),
    cwd: str(t.cwd, 300),
    branch: str(t.branch, 120),
    bot_ref: str(t.bot_ref, 80),
    moved_to: str(t.moved_to, 80),
  }
  const dirty = nonNeg(t.dirty)
  const revision = nonNeg(t.revision)
  const completionSeq = nonNeg(t.completion_seq)
  const stateSince = str(t.state_since, 40)
  const outputAt = str(t.output_at, 40)
  return {
    thread_ref: ref,
    machine_ref: machine,
    terminal_id: str(t.terminal_id, 120) ?? '',
    title: str(t.title, 160) ?? '未命名线程',
    runtime: str(t.runtime, 40) ?? 'unknown',
    ...(optional.project ? { project: optional.project } : {}),
    ...(optional.cwd ? { cwd: optional.cwd } : {}),
    ...(optional.branch ? { branch: optional.branch } : {}),
    ...(dirty !== undefined ? { dirty: Math.round(dirty) } : {}),
    ...(optional.bot_ref ? { bot_ref: optional.bot_ref } : {}),
    ...(bindingSource ? { binding_source: bindingSource } : {}),
    ...(boundAt ? { bound_at: boundAt } : {}),
    ...(t.has_transcript === true ? { has_transcript: true } : {}),
    ...(t.pty_passthrough === true ? { pty_passthrough: true } : {}),
    status,
    raw_status: pick(t.raw_status, ['idle', 'working', 'blocked', 'done', 'unknown'] as const, 'unknown'),
    priority: nonNeg(t.priority) ?? FLEET_PRIORITY[status],
    ...(revision !== undefined ? { revision: Math.round(revision) } : {}),
    ...(completionSeq !== undefined ? { completion_seq: Math.round(completionSeq) } : {}),
    ...(stateSince ? { state_since: stateSince } : {}),
    ...(outputAt ? { output_at: outputAt } : {}),
    ...(t.stalled === true ? { stalled: true } : {}),
    observability: t.observability === 'observability_disconnected' ? 'observability_disconnected' : 'connected',
    ...(by ? { dispatched_by: by } : {}),
    ...(optional.moved_to ? { moved_to: optional.moved_to } : {}),
    created_at: created,
    updated_at: updated,
  }
}

export function normalizePlacement(raw: unknown): FleetPlacement | undefined {
  const p = rec(raw)
  const ref = str(p.machine_ref, 80)
  if (!ref) return undefined
  const blocked = str(p.blocked, 200)
  return { machine_ref: ref, score: num(p.score) ?? 0, reasons: list(p.reasons, (x) => str(x, 160)), ...(blocked ? { blocked } : {}) }
}

export function normalizeQuotaAccount(raw: unknown): FleetQuotaAccount | undefined {
  const a = rec(raw)
  const label = str(a.account_label, 80)
  if (!label) return undefined
  const machine = str(a.machine_ref, 80)
  return {
    provider: pick(a.provider, ['openai', 'anthropic', 'google', 'xai', 'other'] as const, 'other'),
    account_label: label,
    ...(machine ? { machine_ref: machine } : {}),
    windows: list(a.windows, (x): FleetQuotaWindow | undefined => {
      const w = rec(x)
      const used = nonNeg(w.used_pct)
      const resets = str(w.resets_at, 40)
      return {
        kind: pick(w.kind, ['burst_5h', 'daily', 'weekly', 'monthly', 'credits'] as const, 'daily'),
        ...(used !== undefined ? { used_pct: Math.min(100, used) } : {}),
        ...(resets ? { resets_at: resets } : {}),
        source: pick(w.source, ['measured', 'header', 'estimated'] as const, 'estimated'),
      }
    }),
  }
}

export function normalizeQuota(raw: unknown): FleetQuota {
  const q = rec(raw)
  const accounts = list(q.accounts, normalizeQuotaAccount)
  return { accounts, attention: Math.round(nonNeg(q.attention) ?? accounts.filter((a) => quotaPeak(a) >= 80).length), items: quotaAttentionItems(accounts) }
}

/** 和 Hub `attentionItems` 同一口径：≥80%、重置时间未过，满的在前。客户端从账号重算，不信任服务端列表形状 */
export function quotaAttentionItems(accounts: FleetQuotaAccount[], now = Date.now()): FleetQuotaAttentionItem[] {
  const out: FleetQuotaAttentionItem[] = []
  for (const a of accounts)
    for (const w of a.windows) {
      if (w.used_pct === undefined || w.used_pct < 80) continue
      if (w.resets_at && Date.parse(w.resets_at) <= now) continue
      out.push({ ...(a.machine_ref ? { machine_ref: a.machine_ref } : {}), provider: a.provider, account_label: a.account_label, kind: w.kind, used_pct: w.used_pct, ...(w.resets_at ? { resets_at: w.resets_at } : {}), source: w.source })
    }
  return out.sort((x, y) => y.used_pct - x.used_pct)
}

/** 一个账号里用得最满的窗口；全未知返回 -1（界面写「未知」，不当 0） */
export function quotaPeak(a: FleetQuotaAccount): number {
  const used = a.windows.map((w) => w.used_pct).filter((x): x is number => x !== undefined)
  return used.length ? Math.max(...used) : -1
}

/** 线程列表优先级：needs_you > running > reported，同级按更新时间新的在前 */
export function compareThreads(a: FleetThread, b: FleetThread): number {
  return b.priority - a.priority || b.updated_at.localeCompare(a.updated_at) || a.thread_ref.localeCompare(b.thread_ref)
}

/** 按线程重算机器计数（SSE 只推 thread.updated，不推机器计数时用） */
export function countThreads(threads: readonly FleetThread[]): FleetMachineCounts {
  const live = threads.filter((t) => t.status !== 'moved' && t.status !== 'stopped')
  return {
    running: live.filter((t) => t.status === 'running').length,
    needs_you: live.filter((t) => t.status === 'needs_you').length,
    reported: live.filter((t) => t.status === 'reported').length,
    total: live.length,
  }
}

export function normalizeOverview(raw: unknown): FleetOverview {
  const o = rec(raw)
  const machines = list(o.machines, normalizeMachine)
  const threads = list(o.threads, normalizeThread)
  const hub = rec(o.hub)
  const c = rec(o.counts)
  const mine = countThreads(threads)
  return {
    schema: 'lares.fleet.v1',
    ...(typeof o.enabled === 'boolean' ? { enabled: o.enabled } : {}),
    hub: { machine_ref: str(hub.machine_ref, 80) ?? 'mach_local', label: str(hub.label, 60) ?? 'Hub', version: str(hub.version, 40) ?? '' },
    counts: {
      running: Math.round(nonNeg(c.running) ?? mine.running),
      needs_you: Math.round(nonNeg(c.needs_you) ?? mine.needs_you),
      reported: Math.round(nonNeg(c.reported) ?? mine.reported),
      machines: Math.round(nonNeg(c.machines) ?? machines.length),
      machines_connected: Math.round(nonNeg(c.machines_connected) ?? machines.filter((m) => m.state === 'connected').length),
    },
    machines,
    threads,
    quota_attention: Math.round(nonNeg(o.quota_attention) ?? 0),
    sampled_at: str(o.sampled_at, 40) ?? new Date(0).toISOString(),
    cursor: Math.round(nonNeg(o.cursor) ?? 0),
  }
}

export function normalizeTelemetry(raw: unknown): FleetTelemetry {
  const t = rec(raw)
  return {
    series: list(t.series, (x) => {
      const s = rec(x)
      const ref = str(s.machine_ref, 80)
      return ref ? { machine_ref: ref, points: list(s.points, normalizeSample) } : undefined
    }),
    throughput: list(t.throughput, (x) => {
      const b = rec(x)
      const at = str(b.bucket_start, 40)
      return at ? { bucket_start: at, started: Math.round(nonNeg(b.started) ?? 0), done: Math.round(nonNeg(b.done) ?? 0) } : undefined
    }),
  }
}

export function normalizeListeningPort(raw: unknown): FleetListeningPort | undefined {
  const p = rec(raw)
  const port = Math.round(nonNeg(p.port) ?? 0)
  const bind = str(p.bind_addr, 120) ?? '127.0.0.1'
  if (port < 1 || port > 65535) return undefined
  const pid = nonNeg(p.pid)
  const proc = str(p.process_name, 120)
  const cwd = str(p.cwd, 300)
  const threadRef = str(p.thread_ref, 80)
  const forwardRef = str(p.forward_ref, 80)
  return {
    port,
    bind_addr: bind,
    ...(pid !== undefined && pid > 0 ? { pid: Math.round(pid) } : {}),
    ...(proc ? { process_name: proc } : {}),
    ...(cwd ? { cwd } : {}),
    protocol_hint: pick(p.protocol_hint, ['http', 'postgres', 'redis', 'mysql', 'tcp'] as const, 'tcp'),
    ...(threadRef ? { thread_ref: threadRef } : {}),
    ...(forwardRef ? { forward_ref: forwardRef } : {}),
  }
}

export function normalizeForward(raw: unknown): FleetForward | undefined {
  const f = rec(raw)
  const ref = str(f.forward_ref, 80)
  const machine = str(f.machine_ref, 80)
  const port = Math.round(nonNeg(f.remote_port) ?? 0)
  if (!ref || !machine || port < 1 || port > 65535) return undefined
  const threadRef = str(f.thread_ref, 80)
  const previewPort = nonNeg(f.preview_port)
  const localHint = nonNeg(f.local_port_hint)
  const errReason = str(f.error_reason, 200)
  const previewUrl = str(f.preview_url, 300)
  return {
    forward_ref: ref,
    machine_ref: machine,
    ...(threadRef ? { thread_ref: threadRef } : {}),
    label: str(f.label, 80) ?? `${machine}:${port}`,
    remote_host: str(f.remote_host, 200) ?? '127.0.0.1',
    remote_port: port,
    protocol: pick(f.protocol, FORWARD_PROTOCOLS, 'http'),
    exposure: pick(f.exposure, FORWARD_EXPOSURES, 'preview_origin'),
    ...(previewPort ? { preview_port: Math.round(previewPort) } : {}),
    ...(localHint ? { local_port_hint: Math.round(localHint) } : {}),
    state: pick(f.state, FORWARD_STATES, 'stopped'),
    ...(errReason ? { error_reason: errReason } : {}),
    ...(previewUrl ? { preview_url: previewUrl } : {}),
    path_proxy_url: str(f.path_proxy_url, 300) ?? `/v1/fleet/forwards/${encodeURIComponent(ref)}/proxy/`,
    tcp_ws_path: str(f.tcp_ws_path, 300) ?? `/v1/fleet/forwards/${encodeURIComponent(ref)}/tcp`,
    active_conns: Math.round(nonNeg(f.active_conns) ?? 0),
    bytes_tx: Math.round(nonNeg(f.bytes_tx) ?? 0),
    bytes_rx: Math.round(nonNeg(f.bytes_rx) ?? 0),
    created_at: str(f.created_at, 40) ?? new Date(0).toISOString(),
    updated_at: str(f.updated_at, 40) ?? new Date(0).toISOString(),
  }
}

export function normalizeFsRoot(raw: unknown): RemoteFsRoot | undefined {
  const r = rec(raw)
  const root = str(r.root, 300)
  if (!root) return undefined
  return {
    root,
    label: str(r.label, 120) ?? root,
    kind: str(r.kind, 40) ?? 'repo',
    read_only: r.read_only !== false,
  }
}

export function normalizeFsEntry(raw: unknown): RemoteFsEntry | undefined {
  const e = rec(raw)
  const name = str(e.name, 200)
  const rel = str(e.rel_path, 400)
  if (!name || !rel) return undefined
  const sz = nonNeg(e.size_bytes)
  const mtime = str(e.mtime, 40)
  const gitStatus = str(e.git_status, 10)
  return {
    name,
    rel_path: rel,
    kind: pick(e.kind, ['dir', 'file', 'symlink'] as const, 'file'),
    ...(sz !== undefined ? { size_bytes: Math.round(sz) } : {}),
    ...(mtime ? { mtime } : {}),
    ...(gitStatus ? { git_status: gitStatus } : {}),
    ...(e.sensitive === true ? { sensitive: true } : {}),
  }
}

export function normalizeFsFile(raw: unknown): RemoteFsFile | undefined {
  const f = rec(raw)
  const root = str(f.root, 300)
  const rel = str(f.rel_path, 400)
  if (!root || !rel) return undefined
  const lineCount = nonNeg(f.line_count)
  const sha = str(f.sha256, 128)
  return {
    root,
    rel_path: rel,
    abs_path: str(f.abs_path, 600) ?? `${root}/${rel}`,
    encoding: pick(f.encoding, ['utf8', 'base64', 'binary'] as const, 'utf8'),
    binary: bool(f.binary),
    mime: str(f.mime, 120) ?? 'text/plain',
    content: typeof f.content === 'string' ? f.content : '',
    size_bytes: Math.round(nonNeg(f.size_bytes) ?? 0),
    ...(lineCount !== undefined ? { line_count: Math.round(lineCount) } : {}),
    truncated: bool(f.truncated),
    ...(sha ? { sha256: sha } : {}),
  }
}

export function normalizeGitDiff(raw: unknown): RemoteGitDiff | undefined {
  const d = rec(raw)
  const cwd = str(d.cwd, 300)
  if (!cwd) return undefined
  return {
    cwd,
    branch: str(d.branch, 120) ?? 'HEAD',
    staged: bool(d.staged),
    files: list(d.files, (x) => {
      const f = rec(x)
      const path = str(f.path, 400)
      if (!path) return undefined
      return {
        path,
        status: str(f.status, 8) ?? 'M',
        additions: Math.round(nonNeg(f.additions) ?? 0),
        deletions: Math.round(nonNeg(f.deletions) ?? 0),
        ...(f.binary === true ? { binary: true } : {}),
      }
    }),
    patch: typeof d.patch === 'string' ? d.patch : '',
    truncated: bool(d.truncated),
  }
}

export function normalizeTranscriptItem(raw: unknown): FleetTranscriptItem | undefined {
  const it = rec(raw)
  const id = str(it.id, 120)
  const seq = nonNeg(it.seq)
  if (!id || seq === undefined) return undefined
  const u = rec(it.usage)
  const inTok = nonNeg(u.input_tokens)
  const outTok = nonNeg(u.output_tokens)
  const totTok = nonNeg(u.total_tokens)
  const usage: FleetTranscriptUsage | undefined =
    inTok !== undefined || outTok !== undefined || totTok !== undefined
      ? {
          ...(inTok !== undefined ? { input_tokens: Math.round(inTok) } : {}),
          ...(outTok !== undefined ? { output_tokens: Math.round(outTok) } : {}),
          ...(totTok !== undefined ? { total_tokens: Math.round(totTok) } : {}),
        }
      : undefined
  const ts = str(it.timestamp, 40)
  const role = str(it.role, 32)
  const model = str(it.model, 120)
  const toolName = str(it.tool_name, 80)
  const toolCallId = str(it.tool_call_id, 120)
  const diffPath = str(it.diff_path, 400)
  const dur = nonNeg(it.duration_ms)
  return {
    id,
    seq: Math.round(seq),
    ...(ts ? { timestamp: ts } : {}),
    kind: pick(it.kind, TRANSCRIPT_KINDS, 'meta'),
    ...(role ? { role } : {}),
    ...(typeof it.text === 'string' && it.text ? { text: it.text } : {}),
    ...(model ? { model } : {}),
    ...(toolName ? { tool_name: toolName } : {}),
    ...(toolCallId ? { tool_call_id: toolCallId } : {}),
    ...(typeof it.arguments === 'string' && it.arguments ? { arguments: it.arguments } : {}),
    ...(it.is_error === true ? { is_error: true } : {}),
    ...(dur !== undefined ? { duration_ms: Math.round(dur) } : {}),
    ...(diffPath ? { diff_path: diffPath } : {}),
    ...(typeof it.diff_text === 'string' && it.diff_text ? { diff_text: it.diff_text } : {}),
    ...(usage ? { usage } : {}),
  }
}

export function normalizeTranscriptSnapshot(raw: unknown): FleetTranscriptSnapshot {
  const s = rec(raw)
  const sessionId = str(s.session_id, 120)
  const model = str(s.model, 120)
  return {
    runtime: str(s.runtime, 40) ?? 'unknown',
    ...(sessionId ? { session_id: sessionId } : {}),
    ...(model ? { model } : {}),
    items: list(s.items, normalizeTranscriptItem),
    cursor: Math.round(nonNeg(s.cursor) ?? 0),
    ...(s.truncated === true ? { truncated: true } : {}),
  }
}

export function normalizeFleetEvent(raw: unknown): FleetEvent | undefined {
  const e = rec(raw)
  const type = str(e.type, 40)
  const cursor = nonNeg(e.cursor)
  if (!type || cursor === undefined) return undefined
  const machine = normalizeMachine(e.machine)
  const sample = normalizeSample(e.sample)
  const thread = normalizeThread(e.thread)
  const forward = normalizeForward(e.forward)
  const machineRef = str(e.machine_ref, 80)
  const threadRef = str(e.thread_ref, 80)
  const forwardRef = str(e.forward_ref, 80)
  return {
    cursor: Math.round(cursor),
    at: str(e.at, 40) ?? new Date(0).toISOString(),
    type,
    ...(machine ? { machine } : {}),
    ...(machineRef ? { machine_ref: machineRef } : {}),
    ...(sample ? { sample } : {}),
    ...(thread ? { thread } : {}),
    ...(threadRef ? { thread_ref: threadRef } : {}),
    ...(e.quota !== undefined ? { quota: normalizeQuota(e.quota) } : {}),
    ...(forward ? { forward } : {}),
    ...(forwardRef ? { forward_ref: forwardRef } : {}),
  }
}
