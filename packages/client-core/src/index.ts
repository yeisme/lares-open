import {
  type ActionIntentItem,
  type AgentTeamItem,
  type ApiErrorPayload,
  type AssistantEvent,
  type BotProfileItem,
  type CapabilitiesSummary,
  type ChatAuthorKind,
  type CommitmentLoopItem,
  type NotificationActionSpec,
  type NotificationEnvelopeItem,
  type PartialUiSnapshot,
  type ProductRunItem,
  type ReconcileOutcome,
  type TeamCollaborationMode,
  type TodoItem,
  type TranscriptArchiveItem,
  type UiSnapshot,
  parseKnownStatus,
  ACTION_INTENT_STATUSES,
  AGENT_TEAM_STATES,
  GOAL_STATUSES,
  RUN_STATUSES,
  RUN_STEP_KINDS,
  TEAM_COLLABORATION_MODES,
  UI_SNAPSHOT_SECTION_KEYS,
  normalizeAgentTeam,
  normalizeRunQueueState,
  normalizeTodo,
  COMMITMENT_STATUSES,
  selectArtifactDisplay,
  selectMemoryDisplay,
  selectPromptAppRunDisplay,
  selectVisionExtractDisplay,
  selectAgentQuestionDisplay,
} from '@pa/contracts'

export {
  selectArtifactDisplay,
  selectMemoryDisplay,
  selectPromptAppRunDisplay,
  selectVisionExtractDisplay,
  selectAgentQuestionDisplay,
}
import { SWIMLANE_OPTIONS, type SwimlaneBy } from './todo-board'
import { cleanTaskViews, type TaskViewSpec } from './todo-views'
import { isAutonomyLevel, type AutonomyLevel } from './cockpit-autonomy'
import { isAssetCanvasMode, type AssetCanvasMode } from './asset-library'
import {
  ASSET_GAP_DEFAULT,
  cleanAssetGap,
  isAssetViewMode,
  isAssetCornerPolicy,
  type AssetCornerPolicy,
  type AssetViewMode,
} from './asset-spatial'
import { cleanAssetCardSize, cleanAssetItemInfo, isAssetPocketMode, isAssetPilePolicy, isAssetSortV2, type AssetItemInfoField, type AssetPilePolicy, type AssetPocketMode, type AssetSortV2 } from './asset-library'

export * from './agent-monitor'
export * from './run-replay'
export * from './cockpit-events'
export * from './cockpit-state'
export * from './cockpit-autonomy'
export * from './todo-board'
export * from './todo-views'
export * from './todo-stats'
export * from './command-menu'
export * from './reference'

export type ConnectionPhase = 'probing' | 'synchronized' | 'recovering' | 'unavailable'

export interface RecoveryBanner {
  reason: 'cursor_expired' | 'events_lost' | 'revision_gap' | 'stream_disconnected'
  message: string
  occurredAt: string
}

export type InspectorSelection =
  | { kind: 'goal'; ref: string }
  | { kind: 'intent'; ref: string }
  | { kind: 'commitment'; ref: string }
  | { kind: 'run'; ref: string }
  | { kind: 'bot'; ref: string }
  | { kind: 'herdr'; ref: string }
  | { kind: 'transcript'; ref: string }
  | { kind: 'team'; ref: string }

export interface WorkbenchState {
  connection: ConnectionPhase
  isMockMode: boolean
  mockScenarioId: string
  capabilities: CapabilitiesSummary | null
  snapshot: UiSnapshot | null
  unavailableError: ApiErrorPayload | null
  recoveryBanner: RecoveryBanner | null
  seenEventIds: string[]
  eventLog: AssistantEvent[]
  revisionGapRefs: string[]
  localLockShield: boolean
  selected: InspectorSelection | null
}

const MAX_EVENT_BUFFER = 400

export function createInitialWorkbenchState(isMockMode = false, mockScenarioId = 'normal'): WorkbenchState {
  return {
    connection: 'probing',
    isMockMode,
    mockScenarioId,
    capabilities: null,
    snapshot: null,
    unavailableError: null,
    recoveryBanner: null,
    seenEventIds: [],
    eventLog: [],
    revisionGapRefs: [],
    localLockShield: false,
    selected: null,
  }
}

/**
 * 原子应用最新快照与游标：清空旧事件去重窗口与跳号标记，绝不将陈旧缓冲事件重放到新快照上。
 */
export function applyCapabilitiesAndSnapshot(
  state: WorkbenchState,
  capabilities: CapabilitiesSummary,
  snapshot: UiSnapshot,
): WorkbenchState {
  // 恢复横幅只由「真的发生了恢复」的事件（events_lost / cursor_expired / revision_gap / 断流）设置。
  // 快照里 pane 自带的 events_lost 标记是状态事实（由 Agent 状态芯片展示），不是本客户端的恢复原因。
  return {
    ...state,
    connection: 'synchronized',
    capabilities,
    snapshot,
    unavailableError: null,
    recoveryBanner: null,
    seenEventIds: [],
    revisionGapRefs: [],
  }
}

export function applyUnavailable(state: WorkbenchState, error: ApiErrorPayload): WorkbenchState {
  return {
    ...state,
    connection: 'unavailable',
    unavailableError: error,
  }
}

export function markRecovering(
  state: WorkbenchState,
  reason: RecoveryBanner['reason'],
  message: string,
  occurredAt = new Date().toISOString(),
): WorkbenchState {
  return {
    ...state,
    connection: 'recovering',
    seenEventIds: [],
    recoveryBanner: { reason, message, occurredAt },
  }
}

export interface LaresV4RefreshHint {
  kind: 'media_job' | 'pane_deck'
  ref: string
  recommendedPane?: string
  reconcileRequired?: boolean
}

export interface EventApplyResult {
  state: WorkbenchState
  requiresSnapshotResync: boolean
  refetchAggregateRef?: string
  /** 步骤 / 成果事件：只记事件流并轻量更新步骤摘要；调用方合并成一次去抖的快照刷新 */
  requiresQuietRefresh?: boolean
  /** Lares v4 媒体任务或自适应面板增量事件提示 */
  v4RefreshHint?: LaresV4RefreshHint
}

/**
 * 处理增量事件流：
 * 1. 按 event_id 幂等去重；
 * 2. 遇到 cursor_expired 或 Herdr events_lost 时立即标记 requiresSnapshotResync=true；
 * 3. 校验 aggregate_revision / state_seq 单调性：旧序号丢弃，跳号标记有界重拉；
 * 4. 严格保持会话权威边界：Run/Bot/Herdr 状态变化绝不自动将 Goal 推导为 completed。
 */
/**
 * 合并局部快照切片：只覆写切片中显式载入的分区，未载入分区严格保持 `undefined`（绝不伪造 `[]`）。
 */
export function mergeSnapshotSlice(
  existing: PartialUiSnapshot | UiSnapshot | null,
  slice: PartialUiSnapshot,
): PartialUiSnapshot {
  const merged: PartialUiSnapshot = {
    ...existing,
    schema: slice.schema,
    cursor: slice.cursor,
    generated_at: slice.generated_at,
    device_locked: slice.device_locked,
    grounding_overview: slice.grounding_overview,
    ...(slice.capabilities ? { capabilities: slice.capabilities } : {}),
  }
  const loaded = new Set(existing?.loaded_sections ?? [])
  for (const key of UI_SNAPSHOT_SECTION_KEYS) {
    if (slice[key] !== undefined) {
      ;(merged as Record<string, unknown>)[key] = slice[key]
      loaded.add(key)
    } else if (existing && existing[key] !== undefined) {
      ;(merged as Record<string, unknown>)[key] = existing[key]
      loaded.add(key)
    } else {
      delete (merged as Record<string, unknown>)[key]
    }
  }
  if (loaded.size > 0) {
    merged.loaded_sections = [...loaded]
  }
  return merged
}

function asDeltaRecord(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
}

function patchOrUpsertBotFromEvent(
  bots: BotProfileItem[],
  event: AssistantEvent,
): BotProfileItem[] {
  const payload = asDeltaRecord(event.data.bot) ?? event.data
  const targetRef =
    (typeof payload.bot_ref === 'string' && payload.bot_ref) ||
    event.correlation.bot_ref ||
    event.aggregate_ref
  if (!targetRef) return bots
  const idx = bots.findIndex((b) => b.bot_ref === targetRef)
  if (idx >= 0) {
    const existing = bots[idx]!
    const patched: BotProfileItem = {
      ...existing,
      ...(typeof payload.display_name === 'string' && payload.display_name ? { display_name: payload.display_name } : {}),
      ...(typeof payload.role_summary === 'string' ? { role_summary: payload.role_summary } : {}),
      ...(typeof payload.status_note === 'string' ? { status_note: payload.status_note } : {}),
      ...(typeof payload.runtime_ref === 'string' ? { runtime_ref: payload.runtime_ref } : {}),
      ...(typeof payload.incognito === 'boolean' ? { incognito: payload.incognito } : {}),
      ...(typeof payload.last_delivery_ref === 'string' ? { last_delivery_ref: payload.last_delivery_ref } : {}),
      ...(payload.live_owner_state !== undefined
        ? { live_owner_state: parseBotField(BOT_LIVE_OWNER_STATES, payload.live_owner_state, existing.live_owner_state, 'offline') }
        : {}),
      ...(payload.delivery_state !== undefined
        ? { delivery_state: parseBotField(BOT_DELIVERY_STATES, payload.delivery_state, existing.delivery_state, 'unknown') }
        : {}),
      revision: Math.max(existing.revision ?? 0, event.aggregate_revision),
      updated_at: event.occurred_at,
    }
    const next = bots.slice()
    next[idx] = patched
    return next
  }
  if (event.event_type !== 'bot.created' && !asDeltaRecord(event.data.bot)) {
    return bots
  }
  const created: BotProfileItem = {
    bot_ref: targetRef,
    display_name: typeof payload.display_name === 'string' && payload.display_name ? payload.display_name : targetRef,
    role_summary: typeof payload.role_summary === 'string' ? payload.role_summary : '',
    authority:
      payload.authority === 'gateway_ws_attach' || payload.authority === 'product_run_facade'
        ? payload.authority
        : 'hermes_bot_mode',
    canonical_chat_ref: typeof payload.canonical_chat_ref === 'string' ? payload.canonical_chat_ref : `bot:${targetRef}`,
    live_owner_state: parseBotField(BOT_LIVE_OWNER_STATES, payload.live_owner_state, 'idle', 'offline'),
    delivery_state: parseBotField(BOT_DELIVERY_STATES, payload.delivery_state, 'delivered', 'unknown'),
    status_note: typeof payload.status_note === 'string' ? payload.status_note : '',
    ...(typeof payload.runtime_ref === 'string' ? { runtime_ref: payload.runtime_ref } : {}),
    ...(typeof payload.incognito === 'boolean' ? { incognito: payload.incognito } : {}),
    revision: event.aggregate_revision,
    updated_at: event.occurred_at,
  }
  return [...bots, created]
}

function patchOrUpsertTeamFromEvent(
  teams: AgentTeamItem[],
  event: AssistantEvent,
): AgentTeamItem[] {
  const fullTeam = asDeltaRecord(event.data.team)
  if (fullTeam) {
    const normalized = normalizeAgentTeam(fullTeam)
    if (!normalized.team_ref) return teams
    const idx = teams.findIndex((t) => t.team_ref === normalized.team_ref)
    if (idx >= 0) {
      const next = teams.slice()
      next[idx] = normalized
      return next
    }
    return [...teams, normalized]
  }
  const targetRef = event.correlation.team_ref || event.aggregate_ref
  if (!targetRef) return teams
  const idx = teams.findIndex((t) => t.team_ref === targetRef)
  if (idx >= 0) {
    const existing = teams[idx]!
    const isBoardEvent = event.event_type.startsWith('team.swarm_board.')
    if (!isBoardEvent && event.aggregate_revision < existing.revision) {
      return teams
    }
    const nextUsage = asDeltaRecord(event.data.usage)
    const patched: AgentTeamItem = {
      ...existing,
      ...(event.data.state !== undefined ? { state: parseKnownStatus(AGENT_TEAM_STATES, event.data.state) } : {}),
      ...(typeof event.data.display_name === 'string' && event.data.display_name ? { display_name: event.data.display_name } : {}),
      ...(typeof event.data.purpose === 'string' ? { purpose: event.data.purpose } : {}),
      ...(typeof event.data.group_ref === 'string' && event.data.group_ref ? { group_ref: event.data.group_ref } : {}),
      ...(typeof event.data.playbook_id === 'string' ? { playbook_id: event.data.playbook_id } : {}),
      ...((TEAM_COLLABORATION_MODES as readonly unknown[]).includes(event.data.collaboration_mode)
        ? { collaboration_mode: event.data.collaboration_mode as TeamCollaborationMode }
        : {}),
      ...(nextUsage
        ? {
            usage: {
              active_runs: typeof nextUsage.active_runs === 'number' ? nextUsage.active_runs : existing.usage.active_runs,
              budget_used: typeof nextUsage.budget_used === 'number' ? nextUsage.budget_used : existing.usage.budget_used,
            },
          }
        : {}),
      revision: Math.max(existing.revision, event.aggregate_revision),
      updated_at: event.occurred_at,
    }
    const next = teams.slice()
    next[idx] = patched
    return next
  }
  if (event.event_type === 'team.created') {
    const created = normalizeAgentTeam({
      ...event.data,
      team_ref: targetRef,
      revision: event.aggregate_revision,
      created_at: event.occurred_at,
      updated_at: event.occurred_at,
    })
    return [...teams, created]
  }
  return teams
}

function buildRunFromEvent(event: AssistantEvent, refOverride?: string): ProductRunItem {
  const payload = asDeltaRecord(event.data.run) ?? event.data
  const ref = refOverride ?? (typeof payload.ref === 'string' && payload.ref ? payload.ref : event.aggregate_ref)
  return {
    ref,
    owner_ref: String(payload.owner_ref ?? event.correlation.owner_ref ?? 'owner_redacted'),
    goal_ref: String(payload.goal_ref ?? event.correlation.goal_ref ?? ''),
    role: typeof payload.role === 'string' && payload.role ? payload.role : 'lead',
    status: parseKnownStatus(RUN_STATUSES, payload.status ?? 'accepted'),
    ...(typeof payload.status === 'string' ? { raw_status: payload.status } : {}),
    trigger: typeof payload.trigger === 'string' ? payload.trigger : event.event_type,
    session_authority:
      payload.session_authority === 'external_denied' ? 'external_denied' : 'personal_assistant_api_session',
    idempotency_key: typeof payload.idempotency_key === 'string' ? payload.idempotency_key : event.event_id,
    ...(typeof payload.summary === 'string' ? { summary: payload.summary } : {}),
    revision: event.aggregate_revision,
    ...(typeof payload.correlation_id === 'string' ? { correlation_id: payload.correlation_id } : {}),
    ...(typeof payload.queue_state === 'string' ? { queue_state: normalizeRunQueueState(payload.queue_state) } : {}),
    ...(typeof payload.team_ref === 'string'
      ? { team_ref: payload.team_ref }
      : event.correlation.team_ref
        ? { team_ref: event.correlation.team_ref }
        : {}),
    ...(typeof payload.parent_run_ref === 'string' ? { parent_run_ref: payload.parent_run_ref } : {}),
    ...(typeof payload.bot_ref === 'string'
      ? { bot_ref: payload.bot_ref }
      : event.correlation.bot_ref
        ? { bot_ref: event.correlation.bot_ref }
        : {}),
    ...(typeof payload.runtime_ref === 'string' ? { runtime_ref: payload.runtime_ref } : {}),
    created_at: typeof payload.created_at === 'string' ? payload.created_at : event.occurred_at,
    updated_at: event.occurred_at,
  }
}

function patchOrUpsertTodoFromEvent(todos: TodoItem[], event: AssistantEvent): TodoItem[] {
  const payload = asDeltaRecord(event.data.todo) ?? event.data
  const targetRef =
    (typeof payload.todo_ref === 'string' && payload.todo_ref) ||
    event.correlation.todo_ref ||
    event.aggregate_ref
  if (!targetRef) return todos
  if (event.event_type === 'todo.deleted' || event.event_type === 'todo.removed') {
    return todos.filter((t) => t.todo_ref !== targetRef)
  }
  const idx = todos.findIndex((t) => t.todo_ref === targetRef)
  if (idx >= 0) {
    const existing = todos[idx]!
    const merged = normalizeTodo({
      ...existing,
      ...payload,
      todo_ref: targetRef,
      revision: Math.max(existing.revision, event.aggregate_revision),
      updated_at: event.occurred_at,
    })
    const next = todos.slice()
    next[idx] = merged
    return next
  }
  if (event.event_type === 'todo.created' || asDeltaRecord(event.data.todo)) {
    const created = normalizeTodo({
      ...payload,
      todo_ref: targetRef,
      revision: event.aggregate_revision,
      created_at: typeof payload.created_at === 'string' ? payload.created_at : event.occurred_at,
      updated_at: event.occurred_at,
    })
    return created.todo_ref ? [...todos, created] : todos
  }
  return todos
}

export function applyAssistantEvent(state: WorkbenchState, event: AssistantEvent): EventApplyResult {
  if (!state.snapshot) {
    return { state, requiresSnapshotResync: true }
  }
  if (state.seenEventIds.includes(event.event_id)) {
    return { state, requiresSnapshotResync: false }
  }

  const nextSeen = [...state.seenEventIds, event.event_id].slice(-MAX_EVENT_BUFFER)
  const nextLog = [event, ...state.eventLog].slice(0, MAX_EVENT_BUFFER)

  if (event.event_type === 'stream.recovered' || event.event_type === 'stream.disconnected') {
    return {
      state: { ...markRecovering(state, 'stream_disconnected', '事件连接已中断，正在用快照与新游标恢复；不会重新派发运行。', event.occurred_at), eventLog: nextLog },
      requiresSnapshotResync: true,
    }
  }

  if (
    event.event_type === 'cursor_expired' ||
    event.event_type === 'stream.cursor_expired' ||
    event.data.code === 'cursor_expired'
  ) {
    return {
      state: {
        ...markRecovering(
          state,
          'cursor_expired',
          '产品事件游标已过期（cursor_expired），正在丢弃旧缓存并重新拉取 ui_snapshot。',
          event.occurred_at,
        ),
        eventLog: nextLog,
      },
      requiresSnapshotResync: true,
    }
  }

  if (
    event.event_type === 'herdr.events_lost' ||
    event.data.events_lost === true ||
    event.data.state === 'events_lost'
  ) {
    return {
      state: {
        ...markRecovering(
          state,
          'events_lost',
          'Herdr 事件流报告 events_lost，已使本地缓存失效，正在重新订阅并拉取快照。',
          event.occurred_at,
        ),
        eventLog: nextLog,
      },
      requiresSnapshotResync: true,
    }
  }

  const snap = state.snapshot
  const nextCursor = event.cursor ?? snap.cursor

  // Herdr Pane 单调 seq 更新（独立于 Goal/Run 终态；未载入分区保持 undefined）
  if (event.source === 'herdr' || event.event_type.startsWith('herdr.')) {
    if (!Array.isArray(snap.herdr_panes)) {
      return {
        state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: { ...snap, cursor: nextCursor } },
        requiresSnapshotResync: false,
      }
    }
    const seq = typeof event.data.state_seq === 'number' ? event.data.state_seq : event.aggregate_revision
    let updated = false
    const panes = snap.herdr_panes.map((pane) => {
      if (pane.pane_ref !== event.aggregate_ref) return pane
      if (seq <= pane.state_seq) return pane // 忽略乱序旧 seq
      updated = true
      return {
        ...pane,
        state: parseKnownStatus(
          ['idle', 'working', 'blocked', 'unknown', 'disconnected', 'events_lost'] as const,
          event.data.state ?? pane.state,
        ),
        state_seq: seq,
        last_seen_at: event.occurred_at,
      }
    })
    return {
      state: {
        ...state,
        seenEventIds: nextSeen,
        eventLog: nextLog,
        snapshot: updated ? { ...snap, cursor: nextCursor, herdr_panes: panes } : { ...snap, cursor: nextCursor },
      },
      requiresSnapshotResync: false,
    }
  }

  // Bot 增量更新（bot.state_changed / bot.created / bot.updated / bot.message_queued 等，O(1) 局部修补不触发全量快照重拉）
  if (event.event_type.startsWith('bot.')) {
    const nextSnap = Array.isArray(snap.bots)
      ? { ...snap, cursor: nextCursor, bots: patchOrUpsertBotFromEvent(snap.bots, event) }
      : { ...snap, cursor: nextCursor }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: nextSnap },
      requiresSnapshotResync: false,
    }
  }

  // Chat 增量更新（chat.message_posted / chat.message_edited 等，O(1) 更新 bot/team 最近消息摘要）
  if (event.event_type.startsWith('chat.')) {
    const threadKind =
      typeof event.data.thread_kind === 'string'
        ? event.data.thread_kind
        : event.correlation.team_ref
          ? 'team'
          : event.correlation.bot_ref
            ? 'bot'
            : undefined
    const botRef =
      typeof event.data.bot_ref === 'string'
        ? event.data.bot_ref
        : event.correlation.bot_ref ?? (threadKind === 'bot' ? event.aggregate_ref : undefined)
    const teamRef =
      typeof event.data.team_ref === 'string'
        ? event.data.team_ref
        : event.correlation.team_ref ?? (threadKind === 'team' ? event.aggregate_ref : undefined)
    const preview =
      typeof event.data.preview === 'string'
        ? event.data.preview
        : typeof event.data.body === 'string'
          ? event.data.body.slice(0, 140)
          : undefined
    const rawAuthor = event.data.author_kind
    const authorKind: ChatAuthorKind =
      rawAuthor === 'user' || rawAuthor === 'bot' || rawAuthor === 'system' || rawAuthor === 'external'
        ? rawAuthor
        : 'bot'

    let nextSnap: UiSnapshot = { ...snap, cursor: nextCursor }
    if (botRef && Array.isArray(snap.bots)) {
      const idx = snap.bots.findIndex((b) => b.bot_ref === botRef)
      if (idx >= 0) {
        const nextBots = snap.bots.slice()
        const cur = nextBots[idx]!
        nextBots[idx] = {
          ...cur,
          ...(preview !== undefined ? { last_message: { author_kind: authorKind, preview, at: event.occurred_at } } : {}),
          updated_at: event.occurred_at,
        }
        nextSnap = { ...nextSnap, bots: nextBots }
      }
    }
    if (teamRef && Array.isArray(snap.agent_teams)) {
      const idx = snap.agent_teams.findIndex((t) => t.team_ref === teamRef)
      if (idx >= 0) {
        const nextTeams = snap.agent_teams.slice()
        nextTeams[idx] = { ...nextTeams[idx]!, updated_at: event.occurred_at }
        nextSnap = { ...nextSnap, agent_teams: nextTeams }
      }
    }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: nextSnap },
      requiresSnapshotResync: false,
    }
  }

  // Team 增量更新（team.created / team.updated / team.paused / team.resumed / team.swarm_board.* 等）
  if (event.event_type.startsWith('team.')) {
    const nextSnap = Array.isArray(snap.agent_teams)
      ? { ...snap, cursor: nextCursor, agent_teams: patchOrUpsertTeamFromEvent(snap.agent_teams, event) }
      : { ...snap, cursor: nextCursor }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: nextSnap },
      requiresSnapshotResync: false,
    }
  }

  // Todo 增量更新（todo.created / todo.updated / todo.completed / todo.deleted 等）
  if (event.event_type.startsWith('todo.')) {
    const nextSnap = Array.isArray(snap.todos)
      ? { ...snap, cursor: nextCursor, todos: patchOrUpsertTodoFromEvent(snap.todos, event) }
      : { ...snap, cursor: nextCursor }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: nextSnap },
      requiresSnapshotResync: false,
    }
  }

  // Connector / Runtime 增量事件：推进游标与事件流，必要时同步关联 Bot 状态，不触发全量快照风暴
  if (event.event_type.startsWith('connector.') || event.event_type.startsWith('runtime.')) {
    const botRef = typeof event.data.bot_ref === 'string' ? event.data.bot_ref : event.correlation.bot_ref
    const nextSnap =
      botRef && Array.isArray(snap.bots) && (event.data.live_owner_state !== undefined || event.data.delivery_state !== undefined)
        ? { ...snap, cursor: nextCursor, bots: patchOrUpsertBotFromEvent(snap.bots, event) }
        : { ...snap, cursor: nextCursor }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: nextSnap },
      requiresSnapshotResync: false,
    }
  }

  // Lares v4 媒体任务与自适应面板事件（media.job.updated / pane.deck.updated）：推进游标并触发对应面板轻量刷新，绝不推导完成 Goal
  if (event.event_type === 'media.job.updated' || event.event_type === 'pane.deck.updated') {
    const isMedia = event.event_type === 'media.job.updated'
    const hint: LaresV4RefreshHint = isMedia
      ? {
          kind: 'media_job',
          ref: typeof event.data.job_ref === 'string' ? event.data.job_ref : event.aggregate_ref,
          reconcileRequired: event.data.reconcile_required === true || event.data.status === 'unknown',
        }
      : {
          kind: 'pane_deck',
          ref: typeof event.data.thread_key === 'string' ? event.data.thread_key : event.aggregate_ref,
          ...(typeof event.data.recommended_pane === 'string' ? { recommendedPane: event.data.recommended_pane } : {}),
        }
    return {
      state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: { ...snap, cursor: nextCursor } },
      requiresSnapshotResync: false,
      requiresQuietRefresh: true,
      v4RefreshHint: hint,
    }
  }

  // 步骤与成果（assistant.run_artifacts.v1）：不动 Run 状态与 revision；当前步骤摘要可就地更新，其余等快照
  if (event.event_type.startsWith('run.step_') || event.event_type === 'artifact.created') {
    const runs =
      Array.isArray(snap.runs) && event.event_type === 'run.step_started' && typeof event.data.title === 'string'
        ? snap.runs.map((r) =>
            r.ref === event.aggregate_ref
              ? {
                  ...r,
                  step_summary: {
                    ...(r.step_summary ?? { done: 0, source: 'hermes' as const }),
                    current_kind: parseKnownStatus(RUN_STEP_KINDS, event.data.kind),
                    current_title: String(event.data.title).slice(0, 120),
                  },
                }
              : r,
          )
        : snap.runs
    return {
      state: {
        ...state,
        seenEventIds: nextSeen,
        eventLog: nextLog,
        snapshot: Array.isArray(snap.runs) ? { ...snap, cursor: nextCursor, runs } : { ...snap, cursor: nextCursor },
      },
      requiresSnapshotResync: false,
      requiresQuietRefresh: true,
    }
  }

  // ProductRun 更新（含新派发 Run 与 run.subagent_spawned 增量插槽；即使 Run 变为 completed 也绝不把关联 Goal 置为 completed）
  if (event.event_type.startsWith('run.')) {
    if (!Array.isArray(snap.runs)) {
      return {
        state: { ...state, seenEventIds: nextSeen, eventLog: nextLog, snapshot: { ...snap, cursor: nextCursor } },
        requiresSnapshotResync: false,
      }
    }
    const targetRef =
      event.event_type === 'run.subagent_spawned' && typeof event.data.child_run_ref === 'string'
        ? event.data.child_run_ref
        : event.aggregate_ref
    const target = snap.runs.find((r) => r.ref === targetRef)
    if (target) {
      if (event.aggregate_revision <= target.revision) {
        return { state: { ...state, seenEventIds: nextSeen }, requiresSnapshotResync: false }
      }
      if (event.aggregate_revision > target.revision + 1) {
        return {
          state: {
            ...state,
            seenEventIds: nextSeen,
            eventLog: nextLog,
            revisionGapRefs: Array.from(new Set([...state.revisionGapRefs, target.ref])),
            recoveryBanner: {
              reason: 'revision_gap',
              message: `检测到运行 ${target.ref} 版本跳跃（${target.revision} → ${event.aggregate_revision}），已请求单资源有界重拉。`,
              occurredAt: event.occurred_at,
            },
          },
          requiresSnapshotResync: false,
          refetchAggregateRef: target.ref,
        }
      }
      const nextRuns = snap.runs.map((r) =>
        r.ref === target.ref
          ? {
              ...r,
              revision: event.aggregate_revision,
              status: parseKnownStatus(RUN_STATUSES, event.data.status ?? r.status),
              ...(typeof event.data.queue_state === 'string' ? { queue_state: normalizeRunQueueState(event.data.queue_state) } : {}),
              summary: typeof event.data.summary === 'string' ? event.data.summary : r.summary,
              updated_at: event.occurred_at,
            }
          : r,
      )
      return {
        state: {
          ...state,
          seenEventIds: nextSeen,
          eventLog: nextLog,
          snapshot: { ...snap, cursor: nextCursor, runs: nextRuns },
        },
        requiresSnapshotResync: false,
      }
    }
    const createdRun = buildRunFromEvent(event, targetRef)
    return {
      state: {
        ...state,
        seenEventIds: nextSeen,
        eventLog: nextLog,
        snapshot: { ...snap, cursor: nextCursor, runs: [...snap.runs, createdRun] },
      },
      requiresSnapshotResync: false,
    }
  }

  // ActionIntent 更新（用于实时推动 Tier 2 审批 digest/revision 过期拦截）
  if (event.event_type.startsWith('action_intent.')) {
    const target = Array.isArray(snap.action_intents)
      ? snap.action_intents.find((a) => a.resource_id === event.aggregate_ref)
      : undefined
    if (target) {
      if (event.aggregate_revision <= target.revision) {
        return { state: { ...state, seenEventIds: nextSeen }, requiresSnapshotResync: false }
      }
      if (event.aggregate_revision > target.revision + 1) {
        return {
          state: {
            ...state,
            seenEventIds: nextSeen,
            eventLog: nextLog,
            revisionGapRefs: Array.from(new Set([...state.revisionGapRefs, target.resource_id])),
            recoveryBanner: {
              reason: 'revision_gap',
              message: `检测到动作意图 ${target.resource_id} 版本跳跃，已触发有界刷新。`,
              occurredAt: event.occurred_at,
            },
          },
          requiresSnapshotResync: false,
          refetchAggregateRef: target.resource_id,
        }
      }
      const nextIntents = snap.action_intents.map((a) =>
        a.resource_id === target.resource_id
          ? {
              ...a,
              revision: event.aggregate_revision,
              status: parseKnownStatus(ACTION_INTENT_STATUSES, event.data.status ?? a.status),
              payload_digest:
                typeof event.data.payload_digest === 'string' ? event.data.payload_digest : a.payload_digest,
              preview_summary:
                typeof event.data.preview_summary === 'string' ? event.data.preview_summary : a.preview_summary,
              updated_at: event.occurred_at,
            }
          : a,
      )
      return {
        state: {
          ...state,
          seenEventIds: nextSeen,
          eventLog: nextLog,
          snapshot: { ...snap, cursor: nextCursor, action_intents: nextIntents },
        },
        requiresSnapshotResync: false,
      }
    }
  }

  // Goal 自身明确事件才允许更新 Goal 状态
  if (event.event_type.startsWith('goal.')) {
    const target = Array.isArray(snap.goals) ? snap.goals.find((g) => g.ref === event.aggregate_ref) : undefined
    if (target) {
      if (event.aggregate_revision <= target.revision) {
        return { state: { ...state, seenEventIds: nextSeen }, requiresSnapshotResync: false }
      }
      const nextGoals = snap.goals.map((g) =>
        g.ref === target.ref
          ? {
              ...g,
              revision: event.aggregate_revision,
              status: parseKnownStatus(GOAL_STATUSES, event.data.status ?? g.status),
              updated_at: event.occurred_at,
            }
          : g,
      )
      return {
        state: {
          ...state,
          seenEventIds: nextSeen,
          eventLog: nextLog,
          snapshot: { ...snap, cursor: nextCursor, goals: nextGoals },
        },
        requiresSnapshotResync: false,
      }
    }
  }

  // CommitmentLoop 更新
  if (event.event_type.startsWith('commitment_loop.')) {
    const target = Array.isArray(snap.commitment_loops)
      ? snap.commitment_loops.find((c) => c.loop_id === event.aggregate_ref)
      : undefined
    if (target && event.aggregate_revision > target.revision) {
      const nextLoops = snap.commitment_loops.map((c) =>
        c.loop_id === target.loop_id
          ? {
              ...c,
              revision: event.aggregate_revision,
              status: parseKnownStatus(COMMITMENT_STATUSES, event.data.status ?? c.status),
              updated_at: event.occurred_at,
            }
          : c,
      )
      return {
        state: {
          ...state,
          seenEventIds: nextSeen,
          eventLog: nextLog,
          snapshot: { ...snap, cursor: nextCursor, commitment_loops: nextLoops },
        },
        requiresSnapshotResync: false,
      }
    }
  }

  return {
    state: {
      ...state,
      seenEventIds: nextSeen,
      eventLog: nextLog,
      snapshot: { ...snap, cursor: nextCursor },
    },
    requiresSnapshotResync: false,
  }
}

export interface ApprovalPreviewAnchor {
  intentId: string
  openedRevision: number
  openedDigest: string
}

export type ApprovalGuardResult =
  | { canApprove: true; reason: 'ready' }
  | {
      canApprove: false
      reason:
        | 'tier3_or_unsupported'
        | 'device_locked'
        | 'stale_digest_or_revision'
        | 'not_awaiting_approval'
        | 'writer_killed'
    }

/**
 * Tier 2 审批强绑定校验：任何 revision/digest 漂移、设备锁屏、未知枚举或 writer kill-switch 均立即阻断提交。
 */
export function evaluateApprovalGuard(
  intent: ActionIntentItem,
  anchor: ApprovalPreviewAnchor,
  options: { isLocked: boolean; writerKilled?: boolean },
): ApprovalGuardResult {
  if (intent.risk_tier === 3 || intent.risk_tier === 'unsupported' || intent.status === 'unsupported') {
    return { canApprove: false, reason: 'tier3_or_unsupported' }
  }
  if (options.writerKilled) {
    return { canApprove: false, reason: 'writer_killed' }
  }
  if (options.isLocked && intent.required_authentication === 'device_unlock') {
    return { canApprove: false, reason: 'device_locked' }
  }
  if (intent.revision !== anchor.openedRevision || intent.payload_digest !== anchor.openedDigest) {
    return { canApprove: false, reason: 'stale_digest_or_revision' }
  }
  if (intent.status !== 'awaiting_approval') {
    return { canApprove: false, reason: 'not_awaiting_approval' }
  }
  return { canApprove: true, reason: 'ready' }
}

const BOT_LIVE_OWNER_STATES = ['idle', 'active_gateway', 'busy', 'offline'] as const
const BOT_DELIVERY_STATES = ['queued', 'delivered', 'completed', 'unknown', 'permission_denied'] as const

function parseBotField<T extends string>(allowed: readonly T[], raw: unknown, current: T, failClosed: T): T {
  if (raw === undefined) return current
  // 未知值 fail-closed：按 offline / unknown 处理，不沿用旧的乐观值
  return typeof raw === 'string' && (allowed as readonly string[]).includes(raw) ? (raw as T) : failClosed
}

export interface MutationRecoveryPolicy {
  isUnknownState: boolean
  allowBlindRetry: false
  allowReconcile: boolean
  allowControlledResubmitWithOriginalKey: boolean
  guidanceZh: string
}

/**
 * Unknown / Reconcile 铁律：永远禁止盲目重试；仅当对账证明 confirmed_not_applied 时才允许用原幂等身份受控重提。
 */
export function evaluateMutationRecovery(
  status: string,
  reconcileOutcome?: ReconcileOutcome,
): MutationRecoveryPolicy {
  const isUnknown = status === 'unknown' || status === 'reconcile_required'
  if (!isUnknown) {
    return {
      isUnknownState: false,
      allowBlindRetry: false,
      allowReconcile: false,
      allowControlledResubmitWithOriginalKey: false,
      guidanceZh: '状态明确，无需对账。',
    }
  }
  if (reconcileOutcome === 'confirmed_not_applied') {
    return {
      isUnknownState: true,
      allowBlindRetry: false,
      allowReconcile: true,
      allowControlledResubmitWithOriginalKey: true,
      guidanceZh: 'Owner 对账已证明前次未写入，允许携带原业务幂等键受控重新提交。',
    }
  }
  if (reconcileOutcome === 'manual_resolution_required') {
    return {
      isUnknownState: true,
      allowBlindRetry: false,
      allowReconcile: true,
      allowControlledResubmitWithOriginalKey: false,
      guidanceZh: '对账仍无法自动收敛，请根据 correlation_id 在目标应用人工核实，禁止重发。',
    }
  }
  return {
    isUnknownState: true,
    allowBlindRetry: false,
    allowReconcile: true,
    allowControlledResubmitWithOriginalKey: false,
    guidanceZh: '执行结果未知，严禁重试或复制请求；请先执行单步 Owner 对账。',
  }
}

export function effectiveLocked(state: Pick<WorkbenchState, 'localLockShield' | 'snapshot'>): boolean {
  return Boolean(state.localLockShield || state.snapshot?.device_locked)
}

export function selectIntentDisplaySummary(intent: ActionIntentItem, locked: boolean): {
  title: string
  summary: string
  isRedacted: boolean
} {
  if (locked && intent.sensitivity !== 'public') {
    return {
      title: '已保护的动作预览',
      summary: intent.redacted_preview,
      isRedacted: true,
    }
  }
  return {
    title: intent.preview_title,
    summary: intent.preview_summary,
    isRedacted: false,
  }
}

export function selectCommitmentDisplay(loop: CommitmentLoopItem, locked: boolean): {
  title: string
  summary: string
  isRedacted: boolean
} {
  if (locked && loop.sensitivity !== 'public') {
    return {
      title: '个人承诺事项（锁屏脱敏）',
      summary: loop.redacted_preview,
      isRedacted: true,
    }
  }
  return {
    title: loop.title,
    summary: loop.objective_summary,
    isRedacted: false,
  }
}

export function selectNotificationDisplay(
  notification: NotificationEnvelopeItem,
  locked: boolean,
): {
  title: string
  body: string
  isRedacted: boolean
  visibleActions: NotificationActionSpec[]
} {
  if (locked) {
    const isPublic = notification.sensitivity === 'public'
    return {
      title: isPublic ? notification.title : '锁屏受保护提醒',
      body: isPublic ? notification.full_summary : notification.redacted_preview,
      isRedacted: !isPublic,
      visibleActions: notification.allowed_actions.filter((act) => act.lock_screen_safe),
    }
  }
  return {
    title: notification.title,
    body: notification.full_summary,
    isRedacted: false,
    visibleActions: notification.allowed_actions,
  }
}

export function selectTranscriptDisplay(item: TranscriptArchiveItem, locked: boolean): {
  title: string
  summary: string
  isRedacted: boolean
} {
  if (item.status === 'tombstoned') {
    return {
      title: '已永久删除的对话档案（Tombstone）',
      summary: '正文、搜索索引、衍生向量与媒体引用均已清除，仅保留无正文审计墓碑。',
      isRedacted: false,
    }
  }
  if (locked && item.sensitivity !== 'public') {
    return {
      title: '受保护归档记录',
      summary: item.redacted_preview,
      isRedacted: true,
    }
  }
  return {
    title: item.title,
    summary: item.summary,
    isRedacted: false,
  }
}

export const SAFE_PREFS_STORAGE_KEY = 'pa.ui.prefs.v1'
export * from './pane-tree'

export interface SafeUiPreferences {
  theme: 'light' | 'dark'
  density: 'compact' | 'comfortable'
  sidebarCollapsed: boolean
  inspectorOpen: boolean
  /** 界面提示音（只在你发起的动作上响） */
  sound: boolean
  /** 界面语言：zh-CN（默认）/ en / 跟随系统 */
  locale: 'zh-CN' | 'en' | 'system'
  /** 合成音效（发送/回复/完成/需要你/出错），默认关；与上面 HUD 提示音 sound 相互独立 */
  sounds: boolean
  /** 页面在后台时的系统通知，默认关；只能由设置页里的显式操作打开 */
  notifications: boolean
  /** 减少动效：与系统 prefers-reduced-motion 取或 */
  reduceMotion: boolean
  /** 快捷任务看板浮窗的位置与大小（null = 默认停在顶栏下方右侧） */
  quickBoardRect: { x: number; y: number; w: number; h: number } | null
  /** 快捷任务看板的横向分组 */
  quickBoardSwimlane: SwimlaneBy
  /** 待办页：列表 / 看板、看板分组、卡片密度、「进行中」软上限（0 = 不限；只是提醒） */
  todoView: 'list' | 'board'
  todoSwimlane: SwimlaneBy
  todoDensity: 'compact' | 'standard'
  todoWip: number
  /** 任务页（/tasks）：保存的视图（只存规则：布局/范围/筛选/排序/分组/列，不含任务文字），每个范围当前选中的视图 id，左栏是否收起 */
  taskViews: TaskViewSpec[]
  taskActiveView: Record<string, string>
  taskSidebarCollapsed: boolean
  /** 底部快捷栏槽位（动作 id，最多 9 个） */
  hotbarSlots: string[]
  /** 键位覆盖：动作 id → chord；null 表示明确不绑。缺省用出厂默认。只存键，不存文字。 */
  keymap: { overrides: Record<string, string | null> }
  /** 专注模式：隐藏导航卡与状态栏 */
  focusMode: boolean
  /** 面板宽度（像素）：会话列表 / 会话检查器 / 资产目录 / 资产预览 */
  paneSizes: Partial<Record<PaneKey, number>>
  /** 收起的面板 */
  paneCollapsed: PaneKey[]
  /** 资产库结果视图 */
  assetsView: AssetViewMode
  /** 资产库卡片间隙（0..48px，默认 8；<8px 与圆角连续联动归零） */
  assetsGap?: number
  /** 资产库目录展开的分组 id */
  assetsExpanded: string[]
  assetsCardSize?: number
  assetsCornerPolicy?: AssetCornerPolicy
  assetsPocketMode?: AssetPocketMode
  assetsPocketIncludeChildren?: boolean
  assetsSort?: AssetSortV2
  assetsItemInfo?: AssetItemInfoField[]
  assetsPilePolicy?: AssetPilePolicy
  assetsCanvasMode?: AssetCanvasMode
  assetsActiveBoard?: string
  assetsMinimapOpen?: boolean
  assetsPerfHud?: boolean
  /** 资产预览弹出为浮窗时的位置与尺寸；null = 停靠在右栏 */
  assetsPreviewFloat: { x: number; y: number; w: number; h: number } | null
  /** 附件选择器的「最近使用」：只存成果 ref（最多 20 个，新的在前），不含标题或内容 */
  recentAssetRefs: string[]
  /** `@` 菜单顶部「最近」：发送成功时提到 / 附带 / 对话过的对象（`bot:` `team:` `artifact:` + ref 与时间），最多 20 个，新的在前；不含名字或内容 */
  recentRefs: RecentRef[]
  /** 会话时间线步骤密度：只存枚举值 */
  timelineDensity: 'all' | 'hide_success' | 'hide_all'
  /** 会话列表置顶：只存会话键（bot:/team:/run:/pane:/worktree: + ref），最多 50 个 */
  sessionPins: string[]
  /** 页内助手球：停靠角、面板大小与是否展开（纯布局偏好） */
  agentBubble: AgentBubblePref
  /** 全局浮窗（floats 注册表）：每个预设 id 的位置、大小、是否最小化到托盘；纯布局，不含任何内容 */
  floats: Record<string, FloatPref>
  /** 免打扰时段（本机时间 HH:MM）：开启后后台系统通知在这段时间里不弹 */
  quietHours: QuietHoursPref
  /** Bots 多栏工作区布局（纯布局偏好，不含任何内容） */
  botsDeckMode?: BotsDeckMode
  /** 多栏工作台布局偏好（停靠侧、双栏分屏、页签顺序与分屏比例；不含业务内容） */
  paneLayout?: SafePaneLayoutPref
  workSubmenuOpen?: boolean
  paneTreeV2?: unknown
  /** 驾驶舱自治档位：仅是本机偏好，不会替服务端放行任何审批 */
  cockpitAutonomy?: AutonomyLevel
  /** 驾驶舱微声场静音 */
  cockpitMuted?: boolean
}

export interface SafePaneLayoutPref {
  dock?: 'right' | 'bottom' | 'left'
  splitSecondary?: boolean
  secondaryTab?: string
  splitTab?: string
  tabOrder?: string[]
  splitRatio?: number
}

export type BotsDeckMode = 'chat' | 'split_right' | 'split_bottom' | 'tri_pane'

export interface FloatPref {
  x: number
  y: number
  w: number
  h: number
  min?: boolean
}

export interface QuietHoursPref {
  enabled: boolean
  start: string
  end: string
}

export interface RecentRef {
  key: string
  at: number
}

/** 旧版只能停四个角；读到时迁移成 x/y/edge，不再写回 */
export type AgentBubbleCorner = 'br' | 'bl' | 'tr' | 'tl'
export type AgentBubbleEdge = 'left' | 'right'

export interface AgentBubblePref {
  /** 球心横向位置，0 = 最左可停靠处，1 = 最右；吸附后与 edge 一致（0 / 1） */
  x: number
  /** 球心纵向位置，0 = 顶栏下沿，1 = 底部可停靠处（已扣掉小屏底部导航） */
  y: number
  /** 松手后吸附的那一侧；面板也从这一侧展开 */
  edge: AgentBubbleEdge
  w: number
  h: number
  open: boolean
  /** 输入条上方的最近往返是否展开 */
  history: boolean
}

export const PANE_KEYS = [
  'bots_list', 'bots_inspector', 'bots_workspace_dock', 'bots_bottom_dock', 'assets_tree', 'assets_preview', 'assets_preview_media', 'shell_side',
  // 三栏管理页（ManageLayout）：`<page>_list` / `<page>_inspector`
  'dispatch_list', 'dispatch_inspector', 'tasks_list', 'tasks_inspector', 'quests_list', 'quests_inspector',
  'stats_list', 'stats_inspector', 'market_list', 'market_inspector', 'fleet_list', 'fleet_inspector',
  'system_list', 'system_inspector',
] as const
export type PaneKey = (typeof PANE_KEYS)[number]

/** 默认只放导航和调度台筛选替代不了的动作；其余（新建 Bot、资产库、等你处理、可能卡住）可在「编辑快捷栏」里加回 */
export const DEFAULT_HOTBAR_SLOTS = ['dispatch', 'new_todo', 'quickboard', 'stop_all']

const DEFAULT_PREFS: SafeUiPreferences = {
  theme: 'light',
  density: 'compact',
  sidebarCollapsed: false,
  inspectorOpen: true,
  sound: true,
  locale: 'zh-CN',
  sounds: false,
  notifications: false,
  reduceMotion: false,
  quickBoardRect: null,
  quickBoardSwimlane: 'none',
  todoView: 'list',
  todoSwimlane: 'none',
  todoDensity: 'standard',
  todoWip: 0,
  taskViews: [],
  taskActiveView: {},
  taskSidebarCollapsed: false,
  hotbarSlots: DEFAULT_HOTBAR_SLOTS,
  keymap: { overrides: {} },
  focusMode: false,
  paneSizes: {},
  paneCollapsed: [],
  assetsView: 'grid',
  assetsGap: ASSET_GAP_DEFAULT,
  assetsExpanded: ['type'],
  assetsPreviewFloat: null,
  recentAssetRefs: [],
  recentRefs: [],
  timelineDensity: 'all',
  sessionPins: [],
  agentBubble: { x: 1, y: 1, edge: 'right', w: 400, h: 520, open: false, history: true },
  floats: {},
  quietHours: { enabled: false, start: '22:00', end: '08:00' },
  botsDeckMode: 'chat',
  paneLayout: {
    dock: 'right',
    splitSecondary: false,
    secondaryTab: 'workspace',
    splitTab: 'inspector',
    tabOrder: ['workspace', 'inspector', 'memory', 'ade', 'team'],
    splitRatio: 0.5,
  },
  cockpitAutonomy: 'step_review',
  cockpitMuted: false,
}

const finite = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi

function cleanFloat(v: unknown): SafeUiPreferences['assetsPreviewFloat'] {
  const o = (typeof v === 'object' && v !== null ? v : null) as Record<string, unknown> | null
  if (!o || !finite(o.x, -4000, 8000) || !finite(o.y, -4000, 8000) || !finite(o.w, 240, 4000) || !finite(o.h, 200, 4000)) return null
  return { x: Math.round(o.x as number), y: Math.round(o.y as number), w: Math.round(o.w as number), h: Math.round(o.h as number) }
}

export const MAX_RECENT_ASSET_REFS = 20

export function cleanRecentRefs(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && /^art_[A-Za-z0-9_-]{1,64}$/.test(x)))].slice(0, MAX_RECENT_ASSET_REFS)
}

export const MAX_RECENT_REFS = 20
const RECENT_KEY = /^(bot|team|artifact):[A-Za-z0-9_.:-]{1,96}$/

/** 只留合规的 key 与有限时间；同一个 key 只留最新一次，新的在前 */
export function cleanRecentRefKeys(v: unknown): RecentRef[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<string>()
  return v
    .filter((x): x is RecentRef => typeof x === 'object' && x !== null && typeof (x as RecentRef).key === 'string' && RECENT_KEY.test((x as RecentRef).key) && finite((x as RecentRef).at, 0, 8.64e15))
    .map((x) => ({ key: x.key, at: Math.round(x.at) }))
    .sort((a, b) => b.at - a.at)
    .filter((x) => (seen.has(x.key) ? false : (seen.add(x.key), true)))
    .slice(0, MAX_RECENT_REFS)
}

/** 记一批「刚用过」：放到最前面（同一批按传入顺序），去重后截到上限 */
export function pushRecentRefs(prev: RecentRef[] | undefined, keys: string[], now: number): RecentRef[] {
  const fresh = [...new Set(keys)].filter((k) => RECENT_KEY.test(k)).map((key, i) => ({ key, at: now - i }))
  return cleanRecentRefKeys([...fresh, ...(prev ?? [])])
}

export function cleanSessionPins(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && /^(bot|team|run|pane|worktree):[A-Za-z0-9_.:-]{1,96}$/.test(x)))].slice(0, 50)
}

const KEYMAP_CHORD = /^alt\+(shift\+)?(Digit[0-9]|Key[A-Z])$/

function normalizeKeymapChord(value: string): string | null {
  const parts = value.trim().split('+').map((part) => part.trim().toLowerCase())
  const code = parts.at(-1) ?? ''
  const canonicalCode = /^digit[0-9]$/.test(code) ? `Digit${code.slice(5)}` : /^key[a-z]$/.test(code) ? `Key${code.slice(3).toUpperCase()}` : ''
  if (!canonicalCode) return null
  const modifiers = parts.slice(0, -1)
  if (modifiers.length !== new Set(modifiers).size || !modifiers.includes('alt') || modifiers.some((part) => part !== 'alt' && part !== 'shift')) return null
  const chord = `alt+${modifiers.includes('shift') ? 'shift+' : ''}${canonicalCode}`
  return KEYMAP_CHORD.test(chord) ? chord : null
}

const KEYMAP_COMMANDS = [
  'hotbar.dispatch', 'hotbar.new_todo', 'hotbar.new_bot', 'hotbar.stop_all', 'hotbar.quickboard', 'hotbar.library', 'hotbar.inbox', 'hotbar.stale',
  'bots.tab.action', 'bots.tab.work', 'bots.tab.agents', 'bots.tab.artifacts', 'bots.tab.changes', 'bots.tab.workspace', 'bots.tab.info', 'bots.tab.tools', 'bots.tab.tasks',
  'float.web', 'float.run-monitor', 'float.notifications', 'float.scratch',
] as const

const FLOAT_DEFAULT_CHORDS: Record<string, string> = {
  'float.web': 'alt+shift+KeyW',
  'float.run-monitor': 'alt+shift+KeyR',
  'float.notifications': 'alt+shift+KeyN',
  'float.scratch': 'alt+shift+KeyS',
}

function defaultKeymapChord(id: string): string | null {
  if (id.startsWith('float.')) return FLOAT_DEFAULT_CHORDS[id] ?? null
  const match = /(?:hotbar|bots\.tab)\.[a-z_]+$/.exec(id)
  if (!match) return null
  const index = KEYMAP_COMMANDS.indexOf(id as (typeof KEYMAP_COMMANDS)[number])
  if (index < 0) return null
  const scopeStart = id.startsWith('bots.tab.') ? 8 : 0
  const position = index - scopeStart
  if (position >= 9) return null
  return `${id.startsWith('bots.tab.') ? 'alt+shift' : 'alt'}+Digit${position + 1}`
}

/** Normalize overrides while preserving an effective one-owner invariant in each scope. */
export function cleanKeymap(v: unknown): SafeUiPreferences['keymap'] {
  const raw = (typeof v === 'object' && v !== null ? (v as { overrides?: unknown }).overrides : null)
  if (typeof raw !== 'object' || raw === null) return { overrides: {} }
  const entries = raw as Record<string, unknown>
  const overrides: Record<string, string | null> = {}
  const used = new Map<string, Set<string>>()
  const claim = (id: string, chord: string | null) => {
    if (!chord) return false
    const scope = id.startsWith('bots.tab.') ? 'bots.tab' : id.startsWith('float.') ? 'float' : 'hotbar'
    const taken = used.get(scope) ?? new Set<string>()
    if (taken.has(chord)) return false
    taken.add(chord)
    used.set(scope, taken)
    return true
  }
  for (const id of KEYMAP_COMMANDS) {
    const hasOverride = Object.prototype.hasOwnProperty.call(entries, id)
    if (hasOverride && entries[id] === null) {
      overrides[id] = null
      continue
    }
    const explicit = hasOverride && typeof entries[id] === 'string' ? normalizeKeymapChord(entries[id]) : null
    const fallback = normalizeKeymapChord(defaultKeymapChord(id) ?? '')
    if (explicit && claim(id, explicit)) {
      overrides[id] = explicit
      continue
    }
    if (claim(id, fallback)) continue
    overrides[id] = null
  }
  return { overrides }
}

function cleanSlots(v: unknown): string[] {
  if (!Array.isArray(v)) return DEFAULT_HOTBAR_SLOTS
  // 白板已换成快捷任务看板：旧槽位原地顺延
  return v
    .filter((x): x is string => typeof x === 'string' && /^[a-z_]{1,32}$/.test(x))
    .map((x) => (x === 'whiteboard' ? 'quickboard' : x))
    .slice(0, 9)
}

function cleanPanes(v: unknown): SafeUiPreferences['paneSizes'] {
  if (typeof v !== 'object' || v === null) return {}
  const out: SafeUiPreferences['paneSizes'] = {}
  for (const k of PANE_KEYS) {
    const n = (v as Record<string, unknown>)[k]
    if (finite(n, 120, 1200)) out[k] = Math.round(n as number)
  }
  return out
}

function cleanActiveViews(v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null) return {}
  const out: Record<string, string> = {}
  for (const [k, id] of Object.entries(v as Record<string, unknown>).slice(0, 60)) {
    if (/^(smart|project|tag):[^\s]{1,60}$/.test(k) && typeof id === 'string' && /^[a-z0-9_-]{1,40}$/i.test(id)) out[k] = id
  }
  return out
}

const cleanSwim = (v: unknown): SwimlaneBy => (SWIMLANE_OPTIONS.some((o) => o.id === v) ? (v as SwimlaneBy) : 'none')

const LEGACY_CORNER: Record<AgentBubbleCorner, Pick<AgentBubblePref, 'x' | 'y' | 'edge'>> = {
  br: { x: 1, y: 1, edge: 'right' },
  bl: { x: 0, y: 1, edge: 'left' },
  tr: { x: 1, y: 0, edge: 'right' },
  tl: { x: 0, y: 0, edge: 'left' },
}

/** 助手球偏好：新结构优先；只有旧 corner 时按角迁移；都不认识就回到右下角默认值 */
export function cleanAgentBubble(v: unknown): AgentBubblePref {
  const d: AgentBubblePref = { x: 1, y: 1, edge: 'right', w: 400, h: 520, open: false, history: true }
  if (typeof v !== 'object' || v === null) return d
  const o = v as Record<string, unknown>
  const legacy = typeof o.corner === 'string' && Object.prototype.hasOwnProperty.call(LEGACY_CORNER, o.corner) ? LEGACY_CORNER[o.corner as AgentBubbleCorner] : null
  const base = legacy ?? { x: d.x, y: d.y, edge: d.edge }
  const edge: AgentBubbleEdge = o.edge === 'left' || o.edge === 'right' ? o.edge : finite(o.x, 0, 1) ? ((o.x as number) < 0.5 ? 'left' : 'right') : base.edge
  return {
    x: finite(o.x, 0, 1) ? (o.x as number) : o.edge === 'left' || o.edge === 'right' ? (edge === 'left' ? 0 : 1) : base.x,
    y: finite(o.y, 0, 1) ? (o.y as number) : base.y,
    edge,
    w: finite(o.w, 260, 1200) ? Math.round(o.w as number) : d.w,
    h: finite(o.h, 220, 1200) ? Math.round(o.h as number) : d.h,
    open: o.open === true,
    history: o.history !== false,
  }
}

export const FLOAT_ID = /^[a-z][a-z0-9_-]{0,31}$/

/** 浮窗偏好：预设 id 合规、矩形有限；最多 24 个，其余丢弃 */
export function cleanFloats(v: unknown): Record<string, FloatPref> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return {}
  const out: Record<string, FloatPref> = {}
  for (const [id, raw] of Object.entries(v as Record<string, unknown>).slice(0, 24)) {
    const r = cleanFloat(raw)
    if (!FLOAT_ID.test(id) || !r) continue
    out[id] = (raw as { min?: unknown }).min === true ? { ...r, min: true } : r
  }
  return out
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export function cleanQuietHours(v: unknown): QuietHoursPref {
  const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  return {
    enabled: o.enabled === true,
    start: typeof o.start === 'string' && HHMM.test(o.start) ? o.start : '22:00',
    end: typeof o.end === 'string' && HHMM.test(o.end) ? o.end : '08:00',
  }
}

const PANE_TAB_ID = /^[a-z0-9_-]{1,32}$/i

export function cleanPaneLayout(v: unknown): SafePaneLayoutPref | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const out: SafePaneLayoutPref = {}
  if (o.dock === 'right' || o.dock === 'bottom' || o.dock === 'left') {
    out.dock = o.dock
  }
  if (typeof o.splitSecondary === 'boolean') {
    out.splitSecondary = o.splitSecondary
  }
  if (typeof o.secondaryTab === 'string' && PANE_TAB_ID.test(o.secondaryTab)) {
    out.secondaryTab = o.secondaryTab
  }
  if (typeof o.splitTab === 'string' && PANE_TAB_ID.test(o.splitTab)) {
    out.splitTab = o.splitTab
  }
  if (Array.isArray(o.tabOrder)) {
    const cleanOrder = [...new Set(o.tabOrder.filter((x): x is string => typeof x === 'string' && PANE_TAB_ID.test(x)))].slice(0, 16)
    if (cleanOrder.length > 0) out.tabOrder = cleanOrder
  }
  if (finite(o.splitRatio, 0.05, 0.95)) {
    const clamped = Math.min(0.8, Math.max(0.2, o.splitRatio as number))
    out.splitRatio = Math.round(clamped * 1000) / 1000
  }
  return out
}

export function cleanPrefs(parsed: Record<string, unknown>): SafeUiPreferences {
  const assetsCardSize = cleanAssetCardSize(parsed.assetsCardSize)
  const assetsItemInfo = cleanAssetItemInfo(parsed.assetsItemInfo)
  const paneLayout = parsed.paneLayout !== undefined ? cleanPaneLayout(parsed.paneLayout) : undefined
  return {
    // 默认浅色优先（macOS 原生通透感）；只有明确存过深色的保持深色
    theme: parsed.theme === 'dark' ? 'dark' : 'light',
    density: parsed.density === 'comfortable' ? 'comfortable' : 'compact',
    sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
    inspectorOpen: parsed.inspectorOpen === false ? false : true,
    sound: parsed.sound === false ? false : true,
    locale: parsed.locale === 'en' || parsed.locale === 'system' ? parsed.locale : 'zh-CN',
    sounds: parsed.sounds === true,
    notifications: parsed.notifications === true,
    reduceMotion: parsed.reduceMotion === true,
    quickBoardRect: cleanFloat(parsed.quickBoardRect),
    // 旧的白板泳道偏好顺延给快捷看板
    quickBoardSwimlane: cleanSwim(parsed.quickBoardSwimlane ?? parsed.whiteboardSwimlane),
    todoView: parsed.todoView === 'board' ? 'board' : 'list',
    todoSwimlane: cleanSwim(parsed.todoSwimlane),
    todoDensity: parsed.todoDensity === 'compact' ? 'compact' : 'standard',
    todoWip: Number.isInteger(parsed.todoWip) && finite(parsed.todoWip, 0, 50) ? (parsed.todoWip as number) : 0,
    taskViews: cleanTaskViews(parsed.taskViews),
    taskActiveView: cleanActiveViews(parsed.taskActiveView),
    taskSidebarCollapsed: parsed.taskSidebarCollapsed === true,
    hotbarSlots: cleanSlots(parsed.hotbarSlots),
    keymap: cleanKeymap(parsed.keymap),
    focusMode: parsed.focusMode === true,
    paneSizes: cleanPanes(parsed.paneSizes),
    paneCollapsed: Array.isArray(parsed.paneCollapsed) ? PANE_KEYS.filter((k) => (parsed.paneCollapsed as unknown[]).includes(k)) : [],
    assetsView: isAssetViewMode(parsed.assetsView) ? parsed.assetsView : 'grid',
    assetsGap: cleanAssetGap(parsed.assetsGap),
    assetsExpanded: Array.isArray(parsed.assetsExpanded)
      ? (parsed.assetsExpanded as unknown[]).filter((x): x is string => typeof x === 'string' && /^[a-z_]{1,24}$/.test(x)).slice(0, 12)
      : ['type'],
    assetsPreviewFloat: cleanFloat(parsed.assetsPreviewFloat),
    recentAssetRefs: cleanRecentRefs(parsed.recentAssetRefs),
    recentRefs: cleanRecentRefKeys(parsed.recentRefs),
    timelineDensity: parsed.timelineDensity === 'hide_success' || parsed.timelineDensity === 'hide_all' ? parsed.timelineDensity : 'all',
    sessionPins: cleanSessionPins(parsed.sessionPins),
    agentBubble: cleanAgentBubble(parsed.agentBubble),
    floats: cleanFloats(parsed.floats),
    quietHours: cleanQuietHours(parsed.quietHours),
    botsDeckMode:
      parsed.botsDeckMode === 'split_right' || parsed.botsDeckMode === 'split_bottom' || parsed.botsDeckMode === 'tri_pane'
        ? parsed.botsDeckMode
        : 'chat',
    ...(paneLayout !== undefined ? { paneLayout } : {}),
    ...(Object.prototype.hasOwnProperty.call(parsed, 'workSubmenuOpen') ? { workSubmenuOpen: parsed.workSubmenuOpen === true } : {}),
    ...(parsed.paneTreeV2 !== undefined ? { paneTreeV2: parsed.paneTreeV2 } : {}),
    cockpitAutonomy: isAutonomyLevel(parsed.cockpitAutonomy) ? parsed.cockpitAutonomy : 'step_review',
    cockpitMuted: parsed.cockpitMuted === true,
    ...(assetsCardSize !== undefined ? { assetsCardSize } : {}),
    ...(isAssetCornerPolicy(parsed.assetsCornerPolicy) ? { assetsCornerPolicy: parsed.assetsCornerPolicy } : {}),
    ...(isAssetPocketMode(parsed.assetsPocketMode) ? { assetsPocketMode: parsed.assetsPocketMode } : {}),
    ...(typeof parsed.assetsPocketIncludeChildren === 'boolean' ? { assetsPocketIncludeChildren: parsed.assetsPocketIncludeChildren } : {}),
    ...(isAssetSortV2(parsed.assetsSort) ? { assetsSort: parsed.assetsSort } : {}),
    ...(assetsItemInfo !== undefined ? { assetsItemInfo } : {}),
    ...(isAssetPilePolicy(parsed.assetsPilePolicy) ? { assetsPilePolicy: parsed.assetsPilePolicy } : {}),
    ...(isAssetCanvasMode(parsed.assetsCanvasMode) ? { assetsCanvasMode: parsed.assetsCanvasMode } : {}),
    ...(typeof parsed.assetsActiveBoard === 'string' && /^brd_[A-Za-z0-9_-]{8,40}$/.test(parsed.assetsActiveBoard) ? { assetsActiveBoard: parsed.assetsActiveBoard } : {}),
    ...(typeof parsed.assetsMinimapOpen === 'boolean' ? { assetsMinimapOpen: parsed.assetsMinimapOpen } : {}),
    ...(typeof parsed.assetsPerfHud === 'boolean' ? { assetsPerfHud: parsed.assetsPerfHud } : {}),
  }
}

/** 构造在本地 VS Code / Cursor 打开远端或本机文件的 URI；远端缺少 ssh_target 时返回 null。 */
export function ideUriForFile(
  machine: { is_local?: boolean; ssh_target?: string } | undefined,
  absPath: string,
  line?: number,
  scheme: 'vscode' | 'cursor' = 'vscode',
): string | null {
  if (!machine || !absPath) return null
  const cleanPath = absPath.startsWith('/') ? absPath : `/${absPath}`
  const lineSuffix = typeof line === 'number' && line > 0 ? `:${Math.round(line)}` : ''
  if (machine.is_local) {
    return `${scheme}://file${encodeURI(cleanPath)}${lineSuffix}`
  }
  const target = machine.ssh_target?.trim()
  if (!target) return null
  return `${scheme}://vscode-remote/ssh-remote+${encodeURIComponent(target)}${encodeURI(cleanPath)}${lineSuffix}`
}

/**
 * 严格白名单读取本地偏好，并主动清理任何不合规的 pa.* 键，杜绝业务草稿或凭据驻留 localStorage。
 */
export function loadSafePreferences(storage?: Pick<Storage, 'getItem' | 'removeItem' | 'key' | 'length'>): SafeUiPreferences {
  if (!storage) return DEFAULT_PREFS
  try {
    const toRemove: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (k && k.startsWith('pa.') && k !== SAFE_PREFS_STORAGE_KEY) {
        toRemove.push(k)
      }
    }
    for (const k of toRemove) {
      storage.removeItem(k)
    }
    const raw = storage.getItem(SAFE_PREFS_STORAGE_KEY)
    if (!raw) return DEFAULT_PREFS
    return cleanPrefs(JSON.parse(raw) as Record<string, unknown>)
  } catch {
    return DEFAULT_PREFS
  }
}

export function saveSafePreferences(
  prefs: SafeUiPreferences,
  storage?: Pick<Storage, 'setItem'>,
): void {
  if (!storage) return
  // 严格白名单序列化，杜绝草稿或凭据落入 localStorage
  const clean = cleanPrefs(prefs as unknown as Record<string, unknown>)
  storage.setItem(SAFE_PREFS_STORAGE_KEY, JSON.stringify(clean))
}

export function generateIdempotencyKey(prefix = 'idem'): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replaceAll('-', '')
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}_${rand}`
}
export * from './quests'
export * from './social-workos'
export * from './mobile-outbox'
export * from './mobile-companion'

export * from './asset-domain'
