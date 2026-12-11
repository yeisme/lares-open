import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import {
  InteractiveCliPromptSchema,
  TranscriptStepDisclosureSchema,
  type InteractiveCliPrompt,
} from '@pa/contracts'
import {
  apiRequest,
  isExplicitMockMode,
  toApiErrorView,
  type ApiErrorView,
  type TransportResult,
} from '../../app/api-transport'

export type HerdrAgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown'
export type MiraSessionAttention = 'needs_you' | 'working' | 'settled'
export type HerdrUnavailableReason = 'not_installed' | 'unavailable' | 'invalid_output'

/** Runtime filter pills for the Herdr session list. `all` keeps every runtime visible. */
export const HERDR_RUNTIME_FILTERS = ['all', 'claude', 'codex', 'agy', 'pi', 'kimi'] as const
export type HerdrRuntimeFilter = (typeof HERDR_RUNTIME_FILTERS)[number]

const RUNTIME_FILTER_LABELS: Record<HerdrRuntimeFilter, string> = {
  all: 'All',
  claude: 'Claude',
  codex: 'Codex',
  agy: 'AGY',
  pi: 'Pi',
  kimi: 'Kimi',
}

/** Canonical runtime key derived from a session's `agent` id (falls back to display label). */
export function herdrRuntimeKeyOf(session: Pick<MiraHerdrSession, 'agent' | 'display_agent'>): string {
  return (session.agent ?? session.display_agent ?? '').trim().toLowerCase()
}

/**
 * Resolves a session to one of the runtime filter buckets, or `null` when it matches none
 * (such sessions stay visible only under the `All` pill — never silently dropped).
 */
export function herdrRuntimeBucketOf(
  session: Pick<MiraHerdrSession, 'agent' | 'display_agent'>,
): Exclude<HerdrRuntimeFilter, 'all'> | null {
  const key = herdrRuntimeKeyOf(session)
  if (!key) return null
  for (const filter of HERDR_RUNTIME_FILTERS) {
    if (filter === 'all') continue
    if (key === filter || key.startsWith(`${filter}_`) || key.includes(filter)) return filter
  }
  return null
}

export const MiraHerdrSessionSchema = z.object({
  schema: z.literal('lares.mira_session.v1'),
  id: z.string().min(1),
  terminal_id: z.string().optional(),
  agent: z.string().optional(),
  display_agent: z.string().default('agent'),
  title: z.string().min(1),
  workspace_label: z.string().optional(),
  cwd_label: z.string().optional(),
  status: z.enum(['idle', 'working', 'blocked', 'done', 'unknown']).default('unknown'),
  attention: z.enum(['needs_you', 'working', 'settled']),
  focused: z.boolean().default(false),
  interactive_ready: z.boolean().default(false),
  revision: z.number().default(0),
  state_change_seq: z.number().default(0),
  completion_seq: z.number().optional(),
  named: z.boolean().default(false),
})
export type MiraHerdrSession = z.infer<typeof MiraHerdrSessionSchema>

export const HerdrDiscoverySchema = z.object({
  schema: z.literal('lares.herdr_sessions.v1'),
  available: z.boolean(),
  reason: z.enum(['not_installed', 'unavailable', 'invalid_output']).optional(),
  machine_ref: z.string().default('local'),
  generated_at: z.string(),
  counts: z.object({
    needs_you: z.number().int().nonnegative(),
    working: z.number().int().nonnegative(),
    settled: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  sessions: z.array(MiraHerdrSessionSchema),
})
export type HerdrDiscovery = z.infer<typeof HerdrDiscoverySchema>

export const TranscriptStepKindSchema = z.enum([
  'read_files',
  'edited_files',
  'command',
  'cli_prompt',
  'message',
])
export type TranscriptStepKind = z.infer<typeof TranscriptStepKindSchema>

export const TranscriptStepSchema = TranscriptStepDisclosureSchema.extend({
  kind: TranscriptStepKindSchema,
  span: z
    .object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative(),
    })
    .optional(),
  files: z.array(z.string()).optional(),
  command: z.string().optional(),
  exit_code: z.number().int().nullable().optional(),
  prompt: InteractiveCliPromptSchema.optional(),
})
export type TranscriptStep = z.infer<typeof TranscriptStepSchema>

export const MiraTranscriptSchema = z.object({
  schema: z.literal('lares.mira_transcript.v1'),
  session_id: z.string().min(1),
  attention: z.enum(['needs_you', 'working', 'settled']),
  steps: z.array(TranscriptStepSchema),
  folded: z
    .array(
      z.object({
        kind: TranscriptStepKindSchema,
        label: z.string(),
        count: z.number().int().positive(),
        step_ids: z.array(z.string()),
      }),
    )
    .default([]),
  prompt_cards: z.array(InteractiveCliPromptSchema).default([]),
  active_prompt: InteractiveCliPromptSchema.optional(),
  awaiting_input: z.boolean().default(false),
  raw_truncated: z.boolean().default(false),
  raw_bytes: z.number().int().nonnegative().default(0),
  raw: z.string().optional(),
  pty_available: z.boolean().optional(),
})
export type MiraTranscript = z.infer<typeof MiraTranscriptSchema>

export const MiraReplyResultSchema = z.object({
  schema: z.literal('lares.mira_reply.v1'),
  session_id: z.string().min(1),
  ok: z.boolean(),
  mode: z.enum(['choice', 'text']),
  sent: z.string(),
  herdr_code: z.string().optional(),
})
export type MiraReplyResult = z.infer<typeof MiraReplyResultSchema>

export type MiraReplyChoice = 1 | 2 | 3 | 'esc'

export interface HerdrMachineOption {
  id: string
  label: string
  kind: 'local' | 'ssh' | 'sleeping'
  subtitle?: string
}

export interface ReplyGuardNotice {
  code: 'prompt_not_open' | 'agent_blocked' | 'send_failed' | string
  message: string
  recovery: string
  correlation_id?: string
}

export interface HerdrState {
  selectedMachineId: string
  workspaceFilter: string
  available: boolean | null
  unavailableReason: HerdrUnavailableReason | null
  generatedAt: string | null
  sessions: readonly MiraHerdrSession[]
  sessionsLoading: boolean
  sessionsError: ApiErrorView | null
  selectedSessionId: string | null
  transcriptBySession: Readonly<Record<string, MiraTranscript>>
  transcriptLoading: boolean
  transcriptError: ApiErrorView | null
  replyPending: boolean
  replyGuardNotice: ReplyGuardNotice | null
  lastReply: MiraReplyResult | null
  terminalFlipped: boolean
  /** Free-text search across title / workspace / cwd / id / agent. */
  searchQuery: string
  /** Active runtime filter pill. */
  runtimeFilter: HerdrRuntimeFilter
  /** Session ids pinned to the top of the list (most recently pinned first). */
  pinnedSessionIds: readonly string[]
}

const ATTENTION_RANK: Record<MiraSessionAttention, number> = {
  needs_you: 0,
  working: 1,
  settled: 2,
}

/**
 * Strict attention sort: Needs you -> Working -> Settled;
 * then focused desc, state_change_seq desc, revision desc, id asc.
 */
export function sortHerdrSessions(list: readonly MiraHerdrSession[]): MiraHerdrSession[] {
  return [...list].sort(
    (x, y) =>
      ATTENTION_RANK[x.attention] - ATTENTION_RANK[y.attention] ||
      Number(y.focused) - Number(x.focused) ||
      y.state_change_seq - x.state_change_seq ||
      y.revision - x.revision ||
      x.id.localeCompare(y.id),
  )
}

/**
 * Pinned-first ordering on top of the strict attention sort. Pinned sessions keep their
 * relative recency (most recently pinned first); unpinned sessions follow in strict order.
 */
export function applyHerdrPinnedFirst(
  sorted: readonly MiraHerdrSession[],
  pinnedSessionIds: readonly string[],
): MiraHerdrSession[] {
  if (pinnedSessionIds.length === 0) return [...sorted]
  const rankOf = new Map<string, number>()
  pinnedSessionIds.forEach((id, idx) => {
    // Lower index = pinned more recently = shown first
    rankOf.set(id, pinnedSessionIds.length - idx)
  })
  const pinned: MiraHerdrSession[] = []
  const rest: MiraHerdrSession[] = []
  for (const session of sorted) {
    if (rankOf.has(session.id)) pinned.push(session)
    else rest.push(session)
  }
  pinned.sort((x, y) => (rankOf.get(y.id) ?? 0) - (rankOf.get(x.id) ?? 0))
  return [...pinned, ...rest]
}

/** Case-insensitive substring search across the session fields users actually scan. */
export function matchesHerdrSearch(
  session: MiraHerdrSession,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const haystack = [
    session.title,
    session.workspace_label ?? '',
    session.cwd_label ?? '',
    session.id,
    session.display_agent,
    session.agent ?? '',
  ]
    .join('\n')
    .toLowerCase()
  return haystack.includes(needle)
}

export function herdrRuntimeFilterLabel(filter: HerdrRuntimeFilter): string {
  return RUNTIME_FILTER_LABELS[filter]
}

export function workspaceKeyOf(session: MiraHerdrSession): string {
  return session.workspace_label || session.cwd_label || 'default'
}

function buildMockDiscovery(): HerdrDiscovery {
  const sessions = sortHerdrSessions([
    {
      schema: 'lares.mira_session.v1',
      id: 'w1:p1',
      agent: 'claude_code',
      display_agent: 'Claude Code',
      title: 'refactor-auth-middleware',
      workspace_label: 'lares',
      cwd_label: 'lares',
      status: 'blocked',
      attention: 'needs_you',
      focused: true,
      interactive_ready: true,
      revision: 4,
      state_change_seq: 42,
      named: true,
    },
    {
      schema: 'lares.mira_session.v1',
      id: 'w1:p2',
      agent: 'codex',
      display_agent: 'Codex',
      title: 'write-unit-tests',
      workspace_label: 'lares',
      cwd_label: 'lares',
      status: 'working',
      attention: 'working',
      focused: false,
      interactive_ready: false,
      revision: 2,
      state_change_seq: 30,
      named: true,
    },
    {
      schema: 'lares.mira_session.v1',
      id: 'w2:p1',
      agent: 'pi',
      display_agent: 'Pi',
      title: 'docs-sync',
      workspace_label: 'docs',
      cwd_label: 'docs',
      status: 'working',
      attention: 'working',
      focused: false,
      interactive_ready: false,
      revision: 3,
      state_change_seq: 24,
      named: true,
    },
    {
      schema: 'lares.mira_session.v1',
      id: 'w3:p1',
      agent: 'agy',
      display_agent: 'Antigravity',
      title: 'quota-table-polish',
      workspace_label: 'lares',
      cwd_label: 'apps/web',
      status: 'working',
      attention: 'working',
      focused: false,
      interactive_ready: false,
      revision: 5,
      state_change_seq: 20,
      named: true,
    },
    {
      schema: 'lares.mira_session.v1',
      id: 'w4:p1',
      agent: 'kimi',
      display_agent: 'Kimi Code',
      title: 'translate-release-notes',
      workspace_label: 'docs',
      cwd_label: 'docs',
      status: 'done',
      attention: 'settled',
      focused: false,
      interactive_ready: false,
      revision: 2,
      state_change_seq: 18,
      completion_seq: 18,
      named: true,
    },
    {
      schema: 'lares.mira_session.v1',
      id: 'w2:p2',
      agent: 'pi',
      display_agent: 'Pi',
      title: 'fix-flaky-workspace-test',
      workspace_label: 'docs',
      cwd_label: 'docs',
      status: 'done',
      attention: 'settled',
      focused: false,
      interactive_ready: false,
      revision: 1,
      state_change_seq: 8,
      completion_seq: 8,
      named: true,
    },
  ])
  return {
    schema: 'lares.herdr_sessions.v1',
    available: true,
    machine_ref: 'local',
    generated_at: new Date().toISOString(),
    counts: {
      needs_you: sessions.filter((s) => s.attention === 'needs_you').length,
      working: sessions.filter((s) => s.attention === 'working').length,
      settled: sessions.filter((s) => s.attention === 'settled').length,
      total: sessions.length,
    },
    sessions,
  }
}

function buildMockTranscript(sessionId: string): MiraTranscript {
  const prompt: InteractiveCliPrompt = {
    prompt_id: `prompt_${sessionId}_mock`,
    pane_ref: sessionId,
    title: 'Allow running test suite in workspace?',
    kind: 'Bash command',
    command: 'bun test apps/web/src/__tests__/herdr.test.tsx',
    options: ['Yes, run once', 'Yes, always allow in this session', 'No, skip'],
    default_index: 0,
  }
  const steps: TranscriptStep[] = [
    {
      id: 'step_1',
      kind: 'read_files',
      label: 'Read 1 file',
      detail: 'apps/web/src/app/api-transport.ts',
      elapsed_ms: 18,
      files: ['apps/web/src/app/api-transport.ts'],
    },
    {
      id: 'step_2',
      kind: 'read_files',
      label: 'Read 1 file',
      detail: 'apps/web/src/primitives/index.ts',
      elapsed_ms: 24,
      files: ['apps/web/src/primitives/index.ts'],
    },
    {
      id: 'step_3',
      kind: 'edited_files',
      label: 'Edited herdr-store.ts',
      detail: 'Updated session discovery and live guard',
      elapsed_ms: 95,
      files: ['apps/web/src/features/herdr/herdr-store.ts'],
    },
    {
      id: 'step_4',
      kind: 'cli_prompt',
      label: prompt.title,
      detail: prompt.options.map((o, i) => `${i + 1}. ${o}`).join('\n'),
      prompt,
    },
  ]
  return {
    schema: 'lares.mira_transcript.v1',
    session_id: sessionId,
    attention: sessionId === 'w1:p1' ? 'needs_you' : 'working',
    steps,
    folded: [
      { kind: 'read_files', label: 'Read 1 file', count: 2, step_ids: ['step_1', 'step_2'] },
      { kind: 'edited_files', label: 'Edited herdr-store.ts', count: 1, step_ids: ['step_3'] },
      { kind: 'cli_prompt', label: prompt.title, count: 1, step_ids: ['step_4'] },
    ],
    prompt_cards: [prompt],
    active_prompt: sessionId === 'w1:p1' ? prompt : undefined,
    awaiting_input: sessionId === 'w1:p1',
    raw_truncated: false,
    raw_bytes: 512,
    pty_available: false,
  }
}

function createInitialState(): HerdrState {
  return {
    selectedMachineId: 'local',
    workspaceFilter: 'all',
    available: null,
    unavailableReason: null,
    generatedAt: null,
    sessions: [],
    sessionsLoading: false,
    sessionsError: null,
    selectedSessionId: null,
    transcriptBySession: {},
    transcriptLoading: false,
    transcriptError: null,
    replyPending: false,
    replyGuardNotice: null,
    lastReply: null,
    terminalFlipped: false,
    searchQuery: '',
    runtimeFilter: 'all',
    pinnedSessionIds: [],
  }
}

export interface HerdrRequestOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  search?: string
}

function toReplyGuardNotice(err: ApiErrorView): ReplyGuardNotice {
  if (err.code === 'prompt_not_open') {
    return {
      code: 'prompt_not_open',
      message: '当前 CLI 选择提示已关闭或未就绪（prompt_not_open）。',
      recovery: '请先点击「刷新转录」确认最新会话状态，系统未自动重发按键。',
      correlation_id: err.correlation_id,
    }
  }
  if (err.code === 'agent_blocked') {
    return {
      code: 'agent_blocked',
      message: 'Agent 当前阻塞在交互选择（agent_blocked），无法接收自由文本。',
      recovery: '请使用 1 / 2 / 3 / Esc 选项回应当前提示，切勿盲目重试文本输入。',
      correlation_id: err.correlation_id,
    }
  }
  return {
    code: err.code,
    message: err.message,
    recovery: err.recovery,
    correlation_id: err.correlation_id,
  }
}

class HerdrStore {
  private state: HerdrState = createInitialState()
  private listeners = new Set<() => void>()

  getSnapshot = (): HerdrState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private setState(updater: (prev: HerdrState) => HerdrState): void {
    const next = updater(this.state)
    if (Object.is(next, this.state)) return
    this.state = next
    for (const listener of this.listeners) {
      listener()
    }
  }

  setSelectedMachine(machineId: string): void {
    this.setState((prev) => ({
      ...prev,
      selectedMachineId: machineId,
      workspaceFilter: 'all',
      terminalFlipped: false,
      replyGuardNotice: null,
    }))
  }

  setWorkspaceFilter(workspace: string): void {
    this.setState((prev) => ({ ...prev, workspaceFilter: workspace }))
  }

  setSearchQuery(query: string): void {
    this.setState((prev) => (prev.searchQuery === query ? prev : { ...prev, searchQuery: query }))
  }

  setRuntimeFilter(filter: HerdrRuntimeFilter): void {
    this.setState((prev) =>
      prev.runtimeFilter === filter ? prev : { ...prev, runtimeFilter: filter },
    )
  }

  /** Pin/unpin a session. Pinned sessions float to the very top across all attention buckets. */
  togglePinnedSession(sessionId: string): void {
    this.setState((prev) => {
      const pinned = prev.pinnedSessionIds.includes(sessionId)
        ? prev.pinnedSessionIds.filter((id) => id !== sessionId)
        : [sessionId, ...prev.pinnedSessionIds]
      return { ...prev, pinnedSessionIds: pinned }
    })
  }

  selectSession(sessionId: string | null): void {
    this.setState((prev) => ({
      ...prev,
      selectedSessionId: sessionId,
      terminalFlipped: false,
      replyGuardNotice: null,
      transcriptError: null,
    }))
  }

  setTerminalFlipped(flipped: boolean): void {
    this.setState((prev) => ({ ...prev, terminalFlipped: flipped }))
  }

  toggleTerminalFlipped(): void {
    this.setState((prev) => ({ ...prev, terminalFlipped: !prev.terminalFlipped }))
  }

  clearReplyNotice(): void {
    this.setState((prev) => (prev.replyGuardNotice ? { ...prev, replyGuardNotice: null } : prev))
  }

  async loadSessions(options: HerdrRequestOptions = {}): Promise<TransportResult<HerdrDiscovery>> {
    this.setState((prev) => ({ ...prev, sessionsLoading: true, sessionsError: null }))

    const res = await apiRequest<HerdrDiscovery>('/api/v1/mira/sessions', {
      method: 'GET',
      schema: HerdrDiscoverySchema,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    })

    if (res.ok) {
      const sorted = sortHerdrSessions(res.data.sessions)
      this.setState((prev) => {
        const hasCurrent =
          prev.selectedSessionId !== null && sorted.some((s) => s.id === prev.selectedSessionId)
        // Drop pins whose session no longer exists so stale ids never linger in state.
        const liveIds = new Set(sorted.map((s) => s.id))
        const pinnedSessionIds = prev.pinnedSessionIds.filter((id) => liveIds.has(id))
        return {
          ...prev,
          available: res.data.available,
          unavailableReason: res.data.reason ?? null,
          generatedAt: res.data.generated_at,
          sessions: sorted,
          sessionsLoading: false,
          sessionsError: null,
          selectedSessionId: hasCurrent ? prev.selectedSessionId : (sorted[0]?.id ?? null),
          pinnedSessionIds,
        }
      })
      return { ok: true, data: { ...res.data, sessions: sorted }, status: res.status }
    }

    if (!isExplicitMockMode(options.search)) {
      this.setState((prev) => ({
        ...prev,
        available: false,
        unavailableReason: 'unavailable',
        sessions: [],
        sessionsLoading: false,
        sessionsError: res.error,
        selectedSessionId: null,
      }))
      return res
    }

    const mock = buildMockDiscovery()
    this.setState((prev) => ({
      ...prev,
      available: mock.available,
      unavailableReason: null,
      generatedAt: mock.generated_at,
      sessions: mock.sessions,
      sessionsLoading: false,
      sessionsError: null,
      selectedSessionId: prev.selectedSessionId ?? mock.sessions[0]?.id ?? null,
    }))
    return { ok: true, data: mock, status: 200 }
  }

  async loadTranscript(
    sessionId: string,
    options: HerdrRequestOptions = {},
  ): Promise<TransportResult<MiraTranscript>> {
    this.setState((prev) => ({
      ...prev,
      transcriptLoading: true,
      transcriptError: null,
      replyGuardNotice: null,
    }))

    const encodedId = encodeURIComponent(sessionId)
    const res = await apiRequest<MiraTranscript>(`/api/v1/mira/sessions/${encodedId}/transcript`, {
      method: 'GET',
      schema: MiraTranscriptSchema,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    })

    if (res.ok) {
      this.setState((prev) => ({
        ...prev,
        transcriptLoading: false,
        transcriptError: null,
        transcriptBySession: {
          ...prev.transcriptBySession,
          [sessionId]: res.data,
        },
      }))
      return res
    }

    if (!isExplicitMockMode(options.search)) {
      this.setState((prev) => ({
        ...prev,
        transcriptLoading: false,
        transcriptError: res.error,
      }))
      return res
    }

    const mock = buildMockTranscript(sessionId)
    this.setState((prev) => ({
      ...prev,
      transcriptLoading: false,
      transcriptError: null,
      transcriptBySession: {
        ...prev.transcriptBySession,
        [sessionId]: mock,
      },
    }))
    return { ok: true, data: mock, status: 200 }
  }

  async sendReply(
    sessionId: string,
    payload: { choice?: MiraReplyChoice; text?: string },
    options: HerdrRequestOptions = {},
  ): Promise<TransportResult<MiraReplyResult>> {
    const transcript = this.state.transcriptBySession[sessionId]
    const session = this.state.sessions.find((s) => s.id === sessionId)

    // Client-side live guard: never blindly send choice if transcript explicitly says prompt is not open
    if (
      payload.choice !== undefined &&
      transcript &&
      !transcript.awaiting_input &&
      session?.status !== 'blocked'
    ) {
      const err = toApiErrorView({
        status: 409,
        payload: {
          code: 'prompt_not_open',
          message: '当前会话未处于等待选项状态，拒绝发送按键。',
        },
      })
      this.setState((prev) => ({
        ...prev,
        replyPending: false,
        replyGuardNotice: toReplyGuardNotice(err),
      }))
      return { ok: false, error: err }
    }

    // Client-side live guard: never blindly send free text while agent is blocked on a choice
    if (
      typeof payload.text === 'string' &&
      payload.text.trim().length > 0 &&
      (session?.status === 'blocked' || transcript?.awaiting_input)
    ) {
      const err = toApiErrorView({
        status: 409,
        payload: {
          code: 'agent_blocked',
          message: 'Agent 当前阻塞在交互选择，请使用 1 / 2 / 3 / Esc 回复。',
        },
      })
      this.setState((prev) => ({
        ...prev,
        replyPending: false,
        replyGuardNotice: toReplyGuardNotice(err),
      }))
      return { ok: false, error: err }
    }

    this.setState((prev) => ({
      ...prev,
      replyPending: true,
      replyGuardNotice: null,
    }))

    const encodedId = encodeURIComponent(sessionId)
    const res = await apiRequest<MiraReplyResult>(`/api/v1/mira/sessions/${encodedId}/reply`, {
      method: 'POST',
      body: payload,
      schema: MiraReplyResultSchema,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
    })

    if (res.ok) {
      this.setState((prev) => ({
        ...prev,
        replyPending: false,
        replyGuardNotice: null,
        lastReply: res.data,
      }))
      return res
    }

    // NEVER auto-retry on prompt_not_open, agent_blocked, or any failure
    this.setState((prev) => ({
      ...prev,
      replyPending: false,
      replyGuardNotice: toReplyGuardNotice(res.error),
    }))
    return res
  }

  /** Test helper for hydrating state deterministically without mutating external globals. */
  hydrateForTests(partial: Partial<HerdrState>): void {
    this.setState((prev) => ({ ...prev, ...partial }))
  }

  resetForTests(): void {
    this.state = createInitialState()
    for (const listener of this.listeners) {
      listener()
    }
  }
}

export const herdrStore = new HerdrStore()

export function useHerdrState<T>(selector: (state: HerdrState) => T): T {
  const snapshot = useSyncExternalStore(
    herdrStore.subscribe,
    herdrStore.getSnapshot,
    herdrStore.getSnapshot,
  )
  return selector(snapshot)
}
