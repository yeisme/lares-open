import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'

export type FleetNodeStatus = 'online' | 'degraded' | 'offline' | 'unknown'

export interface FleetNodeInfo {
  node_id: string
  hostname: string
  os: 'macos' | 'linux'
  arch: string
  transport: 'stdio_ndjson'
  listening_ports: 0
  status: FleetNodeStatus
  latency_ms: number | null
  active_ptys: number | null
  last_heartbeat_at: string | null
  version: string
  cpu_series: readonly (number | null)[]
  mem_series: readonly (number | null)[]
  disk_series: readonly (number | null)[]
  pty_series: readonly (number | null)[]
  cpu_pct: number | null
  mem_pct: number | null
  disk_pct: number | null
  telemetry_stale?: boolean
}

export interface PortForwardTunnel {
  id: string
  node_id: string
  bind_host: string
  local_port: number
  target_port: number
  process_label: string
  protocol: 'http' | 'tcp'
  origin_isolated: boolean
  active: boolean
  bytes_tx_kb: number | null
}

export type TokenWindow = '7d' | '30d'

export interface AgentTokenUsage {
  runtime: AgentRuntimeId
  display_name: string
  window: TokenWindow
  measurement_state: 'measured' | 'unknown'
  input_tokens: number | null
  output_tokens: number | null
  cache_read_tokens: number | null
}

export type ReplayEventKind = 'tool_call' | 'file_edit' | 'state_transition' | 'gate_check'

export interface SessionReplayEvent {
  seq: number
  timestamp: string
  runtime: AgentRuntimeId
  kind: ReplayEventKind
  title: string
  target: string
  outcome: 'ok' | 'warn' | 'error' | 'unknown'
  duration_ms: number | null
  detail: Record<string, unknown>
}

export type AuditOutcome = 'ok' | 'denied' | 'locked' | 'unknown'

export interface AuditEventRecord {
  seq: number
  timestamp: string
  event_type: string
  actor: string
  correlation_id: string
  outcome: AuditOutcome
  payload: Record<string, unknown>
}

export interface WorktreeDiskEntry {
  id: string
  path: string
  branch: string
  dirty_files: number
  lease_owner: string | null
  disk_mb: number | null
  merged_into_main: boolean
  archived: boolean
}

export interface SshConfigHostEntry {
  host: string
  hostname: string
  user: string
  port: number
  identity_file: string | null
  proxy_jump: string | null
}

export interface AgentRateLimitWindow {
  runtime: AgentRuntimeId
  display_name: string
  measurement_state: 'measured' | 'unknown'
  used_pct: number | null
  reset_at: string | null
  window_label: string
  bottleneck: boolean
  note: string
}

export type IncidentKind = 'device_locked_423' | 'sse_cursor_expired' | 'node_heartbeat_stale'

export interface TelemetryIncident {
  id: string
  kind: IncidentKind
  title: string
  summary: string
  severity: 'critical' | 'warning'
  occurred_at: string
  recovery_steps: readonly string[]
  auto_retry_allowed: false
}

export type HygieneGateStatus = 'pass' | 'warn' | 'unknown'

export interface WorkspaceHygieneGate {
  id: string
  label: string
  category: 'Docs' | 'OpenSpec' | 'UI Selectors' | 'Go No-Race Tests' | 'Web Suites' | 'Bundle Budget'
  status: HygieneGateStatus
  metric_label: string
  evidence_path: string
}

export interface TelemetrySnapshot {
  schema: 'lares.telemetry_hub.v2'
  generated_at: string
  hub_id: string
  hub_status: 'healthy' | 'degraded'
  nodes: readonly FleetNodeInfo[]
  tunnels: readonly PortForwardTunnel[]
  token_usage_7d: readonly AgentTokenUsage[]
  token_usage_30d: readonly AgentTokenUsage[]
  replay_events: readonly SessionReplayEvent[]
  audit_events: readonly AuditEventRecord[]
  worktrees: readonly WorktreeDiskEntry[]
  ssh_config_raw: string
  rate_limits: readonly AgentRateLimitWindow[]
  incidents: readonly TelemetryIncident[]
  hygiene_gates: readonly WorkspaceHygieneGate[]
}

export interface WorktreePruneEvaluation {
  eligible: boolean
  gates: {
    clean_tree: boolean
    no_active_lease: boolean
    merged_or_archived: boolean
  }
  blocking_reasons: readonly string[]
}

/** Evaluates 3-gate safe-prune eligibility for a Git worktree. */
export function evaluateWorktreePrune(entry: WorktreeDiskEntry): WorktreePruneEvaluation {
  const clean_tree = entry.dirty_files === 0
  const no_active_lease = !entry.lease_owner
  const merged_or_archived = entry.merged_into_main || entry.archived
  const blocking_reasons: string[] = []
  if (!clean_tree) blocking_reasons.push(`存在 ${entry.dirty_files} 个未提交变更`)
  if (!no_active_lease) blocking_reasons.push(`租约持有中: ${entry.lease_owner}`)
  if (!merged_or_archived) blocking_reasons.push('分支尚未合入主干或归档')
  return {
    eligible: clean_tree && no_active_lease && merged_or_archived,
    gates: { clean_tree, no_active_lease, merged_or_archived },
    blocking_reasons,
  }
}

/** Validates that a tunnel bind host is strictly loopback (127.0.0.1 or ::1). */
export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost'
}

/** Builds a safe loopback URL for a port-forward tunnel; returns null for non-loopback hosts. */
export function buildLoopbackTunnelUrl(tunnel: Pick<PortForwardTunnel, 'bind_host' | 'local_port' | 'protocol'>): string | null {
  if (!isLoopbackBindHost(tunnel.bind_host)) return null
  const scheme = tunnel.protocol === 'http' ? 'http' : 'tcp'
  const host = tunnel.bind_host.trim() === '::1' ? '[::1]' : '127.0.0.1'
  return `${scheme}://${host}:${tunnel.local_port}`
}

/** Parses read-only ~/.ssh/config text into structured host entries. */
export function parseSshConfig(raw: string): SshConfigHostEntry[] {
  const entries: SshConfigHostEntry[] = []
  let current: SshConfigHostEntry | null = null

  for (const rawLine of raw.split('\n')) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^([A-Za-z0-9_-]+)\s+(.+)$/)
    if (!match) continue
    const key = match[1].toLowerCase()
    const value = match[2].trim()

    if (key === 'host') {
      if (current) entries.push(current)
      current = {
        host: value,
        hostname: value,
        user: 'owner',
        port: 22,
        identity_file: null,
        proxy_jump: null,
      }
      continue
    }

    if (!current) continue
    if (key === 'hostname') current.hostname = value
    else if (key === 'user') current.user = value
    else if (key === 'port') {
      const parsed = Number.parseInt(value, 10)
      if (Number.isFinite(parsed) && parsed > 0) current.port = parsed
    } else if (key === 'identityfile') current.identity_file = value
    else if (key === 'proxyjump') current.proxy_jump = value
  }

  if (current) entries.push(current)
  return entries
}

/** Redacts bearer tokens, API keys, SSH private key paths, and home directory paths for safe export. */
export function redactTelemetryText(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|lares_pat_[A-Za-z0-9_-]{6,})\b/g, '[REDACTED_SECRET]')
    .replace(/\/Users\/[A-Za-z0-9._-]+/g, '/Users/[REDACTED_USER]')
    .replace(/\/home\/[A-Za-z0-9._-]+/g, '/home/[REDACTED_USER]')
    .replace(/~\/\.ssh\/[A-Za-z0-9._-]+/g, '~/.ssh/[REDACTED_KEY]')
    .replace(/([A-Za-z0-9._-]+(?:token|secret|password|api_key|authorization)[A-Za-z0-9._-]*\s*[:=]\s*["']?)([^\s"',}]+)/gi, '$1[REDACTED]')
}

/** Projects token usage strictly in AGENT_RUNTIME_IDS order; missing entries become explicit unknown. */
export function projectSevenAgentTokenUsage(
  items: readonly AgentTokenUsage[],
  window: TokenWindow,
): AgentTokenUsage[] {
  const byRuntime = new Map<AgentRuntimeId, AgentTokenUsage>()
  for (const item of items) {
    if ((AGENT_RUNTIME_IDS as readonly string[]).includes(item.runtime)) {
      byRuntime.set(item.runtime, item)
    }
  }
  return AGENT_RUNTIME_IDS.map((runtime) => {
    const existing = byRuntime.get(runtime)
    if (existing) return existing
    return {
      runtime,
      display_name: RUNTIME_DISPLAY_NAMES[runtime],
      window,
      measurement_state: 'unknown',
      input_tokens: null,
      output_tokens: null,
      cache_read_tokens: null,
    }
  })
}

/** Projects rate-limit rows strictly in AGENT_RUNTIME_IDS order; missing entries become explicit unknown. */
export function projectSevenAgentRateLimits(
  items: readonly AgentRateLimitWindow[],
): AgentRateLimitWindow[] {
  const byRuntime = new Map<AgentRuntimeId, AgentRateLimitWindow>()
  for (const item of items) {
    if ((AGENT_RUNTIME_IDS as readonly string[]).includes(item.runtime)) {
      byRuntime.set(item.runtime, item)
    }
  }
  return AGENT_RUNTIME_IDS.map((runtime) => {
    const existing = byRuntime.get(runtime)
    if (existing) return existing
    return {
      runtime,
      display_name: RUNTIME_DISPLAY_NAMES[runtime],
      measurement_state: 'unknown',
      used_pct: null,
      reset_at: null,
      window_label: '未知窗口',
      bottleneck: false,
      note: '未上报配额窗口，保持未知',
    }
  })
}

export const RUNTIME_DISPLAY_NAMES: Record<AgentRuntimeId, string> = {
  agy: 'Antigravity',
  kimi: 'Kimi CLI',
  claude_code: 'Claude Code',
  codex: 'Codex CLI',
  pi: 'Pi Agent',
  gemini: 'Gemini CLI',
  ollama: 'Ollama Local',
}
