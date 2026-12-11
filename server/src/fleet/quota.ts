import type { QuotaAccount, QuotaWindow } from './types.js';
import {
  AGENT_RUNTIME_IDS,
  NativeAgentQuotaItemSchema,
  NativeAgentQuotaSnapshotSchema,
  supportsNativeSwarm,
  type AgentRuntimeId,
  type NativeAgentQuotaItem,
  type NativeAgentQuotaSnapshot,
  type QuotaMeasurementState,
} from '../../../packages/contracts/src/mira-orchestration.js'

export const ATTENTION_PCT = 80;
export const quotaIntervalMs = (): number => Number(process.env.LARES_FLEET_QUOTA_MS) || 5 * 60_000;

/** Runtimes whose account is tied to one provider; multi-provider CLIs (pi, opencode, hermes) have no quota signal. */
export const RUNTIME_PROVIDER: Record<string, QuotaAccount['provider']> = { codex: 'openai', claude: 'anthropic', gemini: 'google', grok: 'xai' };

/** A window whose reset time has passed no longer says anything about the current budget. */
const live = (w: QuotaWindow, now: number): boolean => typeof w.used_pct === 'number' && (!w.resets_at || Date.parse(w.resets_at) > now);

export type QuotaAttentionItem = { machine_ref: string; provider: QuotaAccount['provider']; account_label: string; kind: QuotaWindow['kind']; used_pct: number; resets_at?: string; source: QuotaWindow['source'] };

/** Live windows at or above the attention threshold, fullest first. */
export function attentionItems(accounts: (QuotaAccount & { machine_ref: string })[], now = Date.now()): QuotaAttentionItem[] {
  const out: QuotaAttentionItem[] = [];
  for (const a of accounts) for (const w of a.windows ?? []) {
    if (!live(w, now) || w.used_pct! < ATTENTION_PCT) continue;
    out.push({ machine_ref: a.machine_ref, provider: a.provider, account_label: a.account_label, kind: w.kind, used_pct: w.used_pct!, ...(w.resets_at ? { resets_at: w.resets_at } : {}), source: w.source });
  }
  return out.sort((x, y) => y.used_pct - x.used_pct);
}
export function attentionCount(accounts: QuotaAccount[], now = Date.now()): number {
  return attentionItems(accounts.map((a) => ({ ...a, machine_ref: '' })), now).length;
}

export type RuntimeQuota = { provider: QuotaAccount['provider']; used_pct: number; resets_at?: string; estimated: boolean };
/** Tightest live window of the runtime's provider on one machine; undefined when the runtime has no single provider or nothing was read. */
export function runtimeQuota(accounts: QuotaAccount[] | undefined, runtime: string, now = Date.now()): RuntimeQuota | undefined {
  const provider = RUNTIME_PROVIDER[runtime];
  if (!provider) return undefined;
  let best: RuntimeQuota | undefined;
  for (const a of accounts ?? []) {
    if (a.provider !== provider) continue;
    for (const w of a.windows ?? []) {
      if (!live(w, now) || (best && w.used_pct! <= best.used_pct)) continue;
      best = { provider, used_pct: w.used_pct!, ...(w.resets_at ? { resets_at: w.resets_at } : {}), estimated: w.source === 'estimated' };
    }
  }
  return best;
}
/** Only provider + display label + window numbers are kept; anything else a node sends is dropped. */
export function sanitizeAccounts(raw: unknown): QuotaAccount[] {
  const list = (raw as { accounts?: unknown })?.accounts;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).map((a: any) => ({
    provider: ['openai', 'anthropic', 'google', 'xai'].includes(a?.provider) ? a.provider : 'other',
    ...(a?.provider === 'pi' && { measured_provider: 'pi' as const }),
    account_label: String(a?.account_label ?? '').slice(0, 80),
    windows: (Array.isArray(a?.windows) ? a.windows : []).slice(0, 8).map((w: any) => ({
      kind: w?.kind, ...(typeof w?.used_pct === 'number' ? { used_pct: w.used_pct } : {}), ...(typeof w?.resets_at === 'string' ? { resets_at: w.resets_at } : {}), source: w?.source ?? 'estimated',
    })),
  }));
}

export function projectQuotaWindows(accounts: (QuotaAccount & { machine_ref: string })[]) {
  return accounts.flatMap(({ machine_ref, provider, measured_provider, account_label, windows }) =>
    windows.map(window => ({ machine_ref, provider: measured_provider ?? provider, account_label, ...window })));
}

// ---------------------------------------------------------------------------
// Pure 7-Agent native quota (Mira v7). Aggregates the node's `quota.agents` probe
// into the frozen `NativeAgentQuotaSnapshotSchema` (schema: lares.agent_quota.v1).
// ZERO Magpie: only the agents' own local session/usage records feed this view.
// ---------------------------------------------------------------------------


export type { NativeAgentQuotaItem, NativeAgentQuotaSnapshot, QuotaMeasurementState }

/** The brief's name for the response; structurally the frozen NativeAgentQuotaSnapshot. */
export type AgentQuotaListResponse = NativeAgentQuotaSnapshot

export const AGENT_QUOTA_SCHEMA = 'lares.agent_quota.v1' as const

/** Runtime ids exactly as the workbench orders them. */
export const NATIVE_AGENT_RUNTIMES: readonly AgentRuntimeId[] = AGENT_RUNTIME_IDS

const DISPLAY_NAME: Record<AgentRuntimeId, string> = {
  agy: 'Antigravity',
  kimi: 'Kimi Code',
  claude_code: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  pi: 'Pi',
  ollama: 'Ollama',
}

/** Raw row as emitted by lares-node `quota.agents` (node/internal/quota). */
export type NodeAgentQuotaRow = {
  runtime?: string
  display_name?: string
  machine_ref?: string
  account_label?: string
  status?: string
  supports_swarm?: boolean
  window_5h_pct?: number | null
  window_7d_pct?: number | null
  reset_at?: string
  tokens_used?: number
  tokens_limit?: number
  primary_window_label?: string
  primary_used_pct?: number
  secondary_summary?: string
  today_tokens?: number
  source?: string
  /** Optional node hint; only trusted when a finite `primary_used_pct` backs it. */
  measurement_state?: string
}

const clampPct = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 0)
const isRuntime = (v: unknown): v is AgentRuntimeId => typeof v === 'string' && (AGENT_RUNTIME_IDS as readonly string[]).includes(v)
const nonNeg = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0)
const isMeasuredPct = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n)

/**
 * Unknown-not-zero: a runtime with no live window reading is `unknown`, never a fake `0%`.
 * A real reading is `measured`; a session-counter derived percentage is only `estimated`.
 * A node's own `measurement_state` is honoured solely when a finite reading backs it, so a
 * `measured` claim without a number fails closed to `unknown`.
 */
export function measurementStateOf(row: NodeAgentQuotaRow | undefined): QuotaMeasurementState {
  if (!row || !isMeasuredPct(row.primary_used_pct)) return 'unknown'
  if (row.source === 'session_counter') return 'estimated'
  return row.measurement_state === 'estimated' ? 'estimated' : 'measured'
}

/**
 * Folds raw node rows into the frozen contract. Always returns exactly 7 items in
 * AGENT_RUNTIME_IDS order, whether or not the node reported that runtime: a missing
 * runtime is reported honestly as `unconfigured` with `measurement_state: 'unknown'`
 * (never dropped, never fabricated as active, never shown as a measured `0%`).
 */
export function projectNativeAgentQuota(rows: unknown, opts: { machineRef?: string; generatedAt?: string } = {}): NativeAgentQuotaSnapshot {
  const list: unknown[] = Array.isArray(rows) ? rows : (((rows as { items?: unknown } | null)?.items as unknown[] | undefined) ?? [])
  const byRuntime = new Map<AgentRuntimeId, NodeAgentQuotaRow>()
  for (const r of list) {
    const row = (r ?? {}) as NodeAgentQuotaRow
    if (isRuntime(row.runtime)) byRuntime.set(row.runtime, row)
  }
  const items = AGENT_RUNTIME_IDS.map((runtime): NativeAgentQuotaItem => {
    const row = byRuntime.get(runtime)
    const primary = clampPct(row?.primary_used_pct)
    return NativeAgentQuotaItemSchema.parse({
      runtime,
      display_name: row?.display_name?.trim() || DISPLAY_NAME[runtime],
      machine_ref: (row?.machine_ref || opts.machineRef || 'local').slice(0, 120),
      account_label: String(row?.account_label ?? '').slice(0, 120),
      supports_swarm: supportsNativeSwarm(runtime),
      primary_window_label: row?.primary_window_label?.trim() || (runtime === 'ollama' ? 'local' : '5h window'),
      primary_used_pct: primary,
      measurement_state: measurementStateOf(row),
      ...(row?.reset_at ? { resets_at: String(row.reset_at) } : {}),
      secondary_summary: secondarySummary(row),
      today_tokens: nonNeg(row?.today_tokens ?? row?.tokens_used),
      source: pickSource(row?.source),
    })
  })
  return NativeAgentQuotaSnapshotSchema.parse({
    schema: AGENT_QUOTA_SCHEMA,
    generated_at: opts.generatedAt ?? new Date().toISOString(),
    items,
  })
}

function secondarySummary(row: NodeAgentQuotaRow | undefined): string {
  if (row?.secondary_summary) return String(row.secondary_summary).slice(0, 200)
  const has5 = row?.window_5h_pct != null
  const has7 = row?.window_7d_pct != null
  if (has5 && has7) return ''
  if (has5) return '7d window not reported'
  if (has7) return '5h window not reported'
  return row?.status === 'unconfigured' ? 'Not configured on this machine' : 'No live window reported'
}

function pickSource(s: string | undefined): NativeAgentQuotaItem['source'] {
  return s === 'session_counter' || s === 'local_runtime' ? s : 'native_probe'
}

/** True when the row indicates a live measured window (used to decide attention). */
export function nativeAgentActive(item: NativeAgentQuotaItem): boolean {
  return item.source === 'native_probe' && item.primary_used_pct > 0
}
