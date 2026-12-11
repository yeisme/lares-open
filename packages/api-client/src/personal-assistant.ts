import {
  AGENT_PLAN_ROUTES,
  normalizeAgentPlan,
  planPath,
  validatePlanApprove,
  validatePlanCreate,
  validatePlanDecisionSubmit,
  validatePlanRevise,
  type AgentPlanListQuery,
  type AgentPlanApproveInput,
  type AgentPlanCreateInput,
  type AgentPlanDecisionSubmitInput,
  type AgentPlanRecord,
  type AgentPlanReviseInput,
  type AgentPlanTransport,
} from './agent-plan-client'
import { createHttpAssetLibrary, spatialRefFilter, type AssetLibraryTransport } from './asset-library'
import { getDevUserRef } from './dev-user'
import {
  type ActionIntentItem,
  type AssetPreviewSlotList,
  type AssetResolveResponse,
  type AuditPage,
  type AuditQuery,
  type DecisionKind,
  type ProposalItem,
  type RoutePolicy,
  type RoutePolicyPatch,
  type RunApprovalItem,
  type SpatialAssetIndexResponse,
  type ApiErrorPayload,
  type ArtifactItem,
  type AssistantEvent,
  type AsyncAdmissionResponse,
  type BotAppearance,
  type BotFallbackPolicy,
  type BotFallbackStep,
  type BotJob,
  type BotModelTier,
  type BotProfileItem,
  type CapabilitiesSummary,
  type CheckpointItemView,
  type RestoreCheckpointResult,
  type RunCheckpointList,
  type TriageState,
  type TriageTargetKind,
  type WorktreeLeaseItem,
  type ChatMessageItem,
  type CommitmentActionKind,
  type ConnectorItem,
  type RuntimeItem,
  type ThreadCommandsItem,
  type TodoAction,
  type TodoItem,
  type TodoProject,
  type TodoBreakdownProposal,
  type TodoViewProposal,
  type CommitmentLoopItem,
  type EntryPointMetadata,
  type GoalItem,
  type ReconcileOutcome,
  type UiSnapshot,
  type UsageEntry,
  type BotToolPolicy,
  type BotToolPolicyPatch,
  type ConnectorDraft,
  type ConnectorFramework,
  type McpServerDraft,
  type McpServerItem,
  type SkillItem,
  type StatsRollup,
  LARES_ASSET_RESOLVE_MAX_BATCH,
  SPATIAL_INDEX_SCHEMA,
  normalizeBotToolPolicy,
  normalizeFrameworkList,
  normalizeMcpServer,
  normalizeMcpServerList,
  normalizeSkill,
  normalizeSkillList,
  normalizeSpatialAssetCard,
  normalizeStatsRollup,
  parseAssetPreviewSlotList,
  parseAssetResolveResponse,
  normalizeAgentTeam,
  normalizeAsyncAdmission,
  normalizeArtifact,
  normalizeCapabilities,
  normalizeRunStep,
  normalizeStepSummary,
  normalizeChatMessage,
  normalizeSideChatAnswer,
  type SideChatAnswer,
  normalizeUiSnapshot,
  normalizeConnector,
  normalizeRuntime,
  normalizeThreadCommands,
  normalizeTodo,
  normalizeTodoProject,
  normalizeBreakdown,
  normalizeViewProposal,
  validateEntryPoint,
} from '@pa/contracts'
import {
  type ChatCommandResult,
  type ConnectorInboundResult,
  type RuntimeTodoTransport,
  type TodoDraft,
  type TodoProjectDraft,
  normalizeChatCommandResult,
  normalizeInbound,
  threadParam,
} from './runtime-api'
import {
  type SessionsTransport,
  normalizeCheckpoint,
  normalizeRestoreResult,
  normalizeRunCheckpoints,
  normalizeTriageState,
  normalizeWorktree,
} from './sessions-api'
import {
  type AuditTransport,
  auditQueryString,
  normalizeAuditPage,
  normalizeProposal,
  normalizeRunApproval,
} from './audit-api'
import { type UsageTransport, normalizeRoutePolicies, normalizeRoutePolicy, normalizeUsageList } from './usage-api'
import type { ToolingTransport } from './tooling-api'
import { normalizeAgentQuestion, normalizeMemory, normalizePromptAppRun } from './office-evolution'
import type {
  AgentQuestionPrompt,
  MemoryItem,
  MemoryPage,
  OfficeArtifactItem,
  OfficeWritebackPreview,
  PluginItem,
  PromptAppImportResult,
  PromptAppItem,
  PromptAppRun,
  RealtimeVoiceSession,
  VoiceModality,
} from './office-evolution'
import {
  type HerdrKey,
  type HerdrKeyResult,
  type HerdrTerminalProjection,
  type MemoryDraft,
  type MemoryPatch,
  type OfficeEvolutionTransport,
  type PromptAppDraft,
  normalizeAgentQuestionList,
  normalizeHerdrKeyResult,
  normalizeHerdrTerminalProjection,
  normalizeMemoryPage,
  normalizeOfficeArtifactList,
  normalizePlugin,
  normalizePluginList,
  normalizePromptApp,
  normalizePromptAppList,
  normalizePromptAppRunList,
  normalizeRealtimeVoiceSession,
  normalizeWritebackPreview,
} from './office-evolution-api'
import { type WorkspacePresetId } from './todo-types'
import { TransportClientError } from './errors'
import { type ChatPage, type ChatThreadRef } from './bot-hub'
import { type AgentTeamMutation, type AgentTeamMutationResult, type TeamPlaybookSummary, normalizeTeamPlaybooks } from './agent-teams'
import { type ArtifactPage, type ArtifactQuery, type RunStepsPage, type SpatialIndexQuery } from './run-artifacts'
import { createHttpAssetBoards, type AssetBoardsTransport } from './asset-boards'

/** 写接口回了看不懂的东西：不猜，按失败处理 */
function malformed(what: string): never {
  throw new TransportClientError({ code: 'internal_error', message: `Malformed ${what} response.`, retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_client_malformed' })
}
export type WorkspacePresetSummary = {
  id: WorkspacePresetId
  title: string
  description: string
  projects_count: number
  todos_count: number
  includes_artifacts: boolean
}

export interface EventSubscriptionCallbacks {
  onError?: (error: TransportClientError) => void
  onDisconnect?: (error: TransportClientError) => void
  /** An authoritative replacement snapshot; never retries a mutation. */
  onRecovery?: (result: { capabilities: CapabilitiesSummary; snapshot: UiSnapshot }) => void
}

export interface RecordedRequestHeader {
  method: string
  path: string
  idempotencyKey?: string
  ifMatch?: string
  ifNoneMatch?: string
  payloadDigest?: string
  /** 会话消息带的成果引用（assistant.asset_upload.v1） */
  attachments?: string[]
  contentType?: string
}

export interface PersonalAssistantTransport
  extends RuntimeTodoTransport, SessionsTransport, AuditTransport, UsageTransport, ToolingTransport, OfficeEvolutionTransport, AssetLibraryTransport, AssetBoardsTransport, AgentPlanTransport {
  readonly mode: 'live' | 'mock'
  readonly lastRequests: RecordedRequestHeader[]
  probeAndLoad(): Promise<{ capabilities: CapabilitiesSummary; snapshot: UiSnapshot }>
  submitQuickIntent(input: {
    text: string
    entryPoint: EntryPointMetadata
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }>
  createGoal(input: {
    title: string
    successCriteria: string
    idempotencyKey: string
  }): Promise<{ goal: GoalItem; snapshot: UiSnapshot }>
  approveIntent(input: {
    intentId: string
    intentRevision: number
    payloadDigest: string
    decision: 'approve' | 'reject'
    proofRef: string
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }>
  reconcileResource(input: {
    kind: 'intent' | 'run' | 'commitment'
    ref: string
    idempotencyKey: string
  }): Promise<{ outcome: ReconcileOutcome; snapshot: UiSnapshot }>
  mutateCommitment(input: {
    loopId: string
    action: CommitmentActionKind
    expectedRevision: number
    newDueAt?: string
    idempotencyKey: string
  }): Promise<{ loop: CommitmentLoopItem; snapshot: UiSnapshot }>
  actOnNotification(input: {
    notificationId: string
    actionId: string
    expectedRevision: number
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }>
  deleteTranscript(input: {
    transcriptId: string
    proofRef: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }>
  sendBotMessage(input: {
    botRef: string
    messageSummary: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }>
  /** Bot 会话中心（assistant.bot_hub.v1）：只读会话，写入后返回整份快照，不做乐观更新。 */
  listChatMessages(thread: ChatThreadRef, afterSeq?: number): Promise<ChatPage>
  postChatMessage(input: {
    thread: ChatThreadRef
    body: string
    /** 只能是自己的 artifact_ref，≤ limits.max_message_attachments；需 features.chat_attachments */
    attachments?: string[]
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot }>
  createBot(input: {
    displayName: string
    job: BotJob
    roleSummary?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }>
  updateBot(input: {
    botRef: string
    expectedRevision: number
    displayName?: string
    roleSummary?: string
    job?: BotJob
    /** 换这个 Bot 的运行时（后端校验存在性，未知则回退默认） */
    runtimeRef?: string
    modelTier?: BotModelTier
    modelOverride?: { provider_id?: string; model: string } | null
    fallbackChain?: BotFallbackStep[] | null
    fallbackPolicy?: BotFallbackPolicy | null
    /** assistant.bot_appearance.v1；null 表示清除回默认外观 */
    avatarHue?: number
    appearance?: BotAppearance | null
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }>
  /** 编队写入：每次写入后返回整份快照，调用方不做乐观更新。 */
  mutateAgentTeam(mutation: AgentTeamMutation, idempotencyKey: string): Promise<AgentTeamMutationResult>
  spawnSubagent(input: {
    parentRunRef: string
    brief?: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot; runRef: string; admission?: AsyncAdmissionResponse; replayed: boolean }>
  stopRun(input: { runRef: string; idempotencyKey: string }): Promise<{ snapshot: UiSnapshot }>
  listRunEvents(runRef: string): Promise<AssistantEvent[]>
  /** assistant.run_artifacts.v1：步骤是安全摘要，成果只读；内容地址锁屏下对 private 返回 null */
  listRunSteps(runRef: string): Promise<RunStepsPage>
  listArtifacts(query?: ArtifactQuery): Promise<ArtifactPage>
  getArtifact(artifactRef: string): Promise<ArtifactItem>
  artifactContentUrl(artifact: ArtifactItem, locked: boolean): string | null
  /** 上传原始字节为私密成果（需 features.artifact_upload）；同 key 同内容重放返回原成果 */
  uploadArtifact(input: { file: Blob; mime: string; title?: string; idempotencyKey: string }): Promise<{ artifact: ArtifactItem; replayed: boolean }>
  patchArtifact?(input: {
    artifactRef: string
    expectedRevision: number
    tags?: string[]
    collection?: string | null
    note?: string | null
    todoRef?: string | null
    threadRef?: string | null
  }): Promise<ArtifactItem>
  /** lares-spatial-asset-canvas-v1：轻量万级空间索引、不透明 Agent URI 解析与预览插件槽位 */
  listSpatialIndex?(query?: SpatialIndexQuery): Promise<SpatialAssetIndexResponse>
  resolveAssetUris?(uris: string[], opts?: { includeExcerpt?: boolean }): Promise<AssetResolveResponse>
  listAssetPreviewSlots?(): Promise<AssetPreviewSlotList>
  /** lares-conversation-control-v1：改写最后一条还在排队的用户消息（features.message_edit_v1） */
  editMessage?(input: {
    thread: ChatThreadRef
    messageRef: string
    body: string
    expectedSeq?: number
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot; replayed: boolean }>
  /** 线程空闲时重答一条 Bot 回复（features.message_regenerate_v1） */
  regenerateMessage?(input: {
    thread: ChatThreadRef
    messageRef: string
    idempotencyKey: string
  }): Promise<{ turnRef: string; retractedMessageRef: string; snapshot: UiSnapshot; replayed: boolean }>
  /** 从某条消息分叉出新 Bot，v1 只支持 Bot 线程（features.thread_fork_v1） */
  forkThread?(input: {
    botRef: string
    fromMessageRef: string
    displayName?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }>
  /** 旁问：答案不写入主对话（features.side_chat_v1） */
  sideChat?(input: { thread: ChatThreadRef; question: string; idempotencyKey: string }): Promise<SideChatAnswer>
  /** 暂停 / 继续目标或改成功标准（features.goal_control_v1） */
  updateGoal?(input: {
    goalRef: string
    expectedRevision: number
    status?: 'paused' | 'active'
    successCriteria?: string
  }): Promise<{ snapshot: UiSnapshot }>
  /** 编队可选剧本（GET /v1/agent-teams/playbooks） */
  listTeamPlaybooks?(): Promise<TeamPlaybookSummary[]>
  listPresets?(): Promise<WorkspacePresetSummary[]>
  applyPreset?(input: { preset: WorkspacePresetId; idempotencyKey: string }): Promise<{ applied: boolean; added_projects: number; added_todos: number; added_artifacts: number }>
  syncTodosFromHerdr?(input: { idempotencyKey: string }): Promise<{ source: string; projects: TodoProject[]; todos: TodoItem[] }>
  subscribeEvents?(cursor: string, onEvent: (event: AssistantEvent) => void, callbacks?: EventSubscriptionCallbacks): () => void
  simulateControlEvent?(
    kind: 'digest_drift' | 'herdr_events_lost' | 'cursor_expired' | 'run_completed_goal_active',
  ): Promise<{ event: AssistantEvent; snapshot: UiSnapshot }>
}

export class HttpPersonalAssistantTransport {
  readonly mode = 'live' as const
  readonly lastRequests: RecordedRequestHeader[] = []
  private readonly projectionCache = new Map<string, { etag: string; body: unknown }>()
  constructor(private readonly baseUrl = '') {}

  async listPlans(query: AgentPlanListQuery = {}): Promise<AgentPlanRecord[]> { const p = new URLSearchParams(); if (query.thread_key) p.set('thread_key', query.thread_key); if (query.status) p.set('status', query.status); const raw = await this.requestJson<unknown>(AGENT_PLAN_ROUTES.list + (p.size ? '?' + p.toString() : '')); return Array.isArray(raw) ? raw.map(normalizeAgentPlan) : (raw && typeof raw === 'object' && Array.isArray((raw as { plans?: unknown[] }).plans) ? (raw as { plans: unknown[] }).plans.map(normalizeAgentPlan) : []) }
  async createPlan(input: AgentPlanCreateInput): Promise<AgentPlanRecord> { return normalizeAgentPlan(await this.requestJson<unknown>(AGENT_PLAN_ROUTES.create, { method: 'POST', body: JSON.stringify(validatePlanCreate(input)), idempotencyKey: 'plan_' + Date.now() })) }
  async getPlan(planRef: string): Promise<AgentPlanRecord> { return normalizeAgentPlan(await this.requestJson<unknown>(planPath(AGENT_PLAN_ROUTES.get, planRef))) }
  async submitPlanDecisions(planRef: string, input: AgentPlanDecisionSubmitInput): Promise<AgentPlanRecord> { const body = validatePlanDecisionSubmit(input); return normalizeAgentPlan(await this.requestJson<unknown>(planPath(AGENT_PLAN_ROUTES.decisions, planRef), { method: 'POST', body: JSON.stringify(body), ifMatch: body.if_match })) }
  async approvePlan(planRef: string, input: AgentPlanApproveInput = {}): Promise<AgentPlanRecord> { const body = validatePlanApprove(input); return normalizeAgentPlan(await this.requestJson<unknown>(planPath(AGENT_PLAN_ROUTES.approve, planRef), { method: 'POST', body: JSON.stringify(body), ifMatch: body.if_match })) }
  async revisePlan(planRef: string, input: AgentPlanReviseInput): Promise<AgentPlanRecord> { const body = validatePlanRevise(input); return normalizeAgentPlan(await this.requestJson<unknown>(planPath(AGENT_PLAN_ROUTES.revise, planRef), { method: 'POST', body: JSON.stringify(body), ifMatch: body.if_match })) }
  async cancelPlan(planRef: string, ifMatch?: string): Promise<AgentPlanRecord> { return normalizeAgentPlan(await this.requestJson<unknown>(planPath(AGENT_PLAN_ROUTES.cancel, planRef), { method: 'POST', body: JSON.stringify({ if_match: ifMatch }), ifMatch })) }

  private async requestJson<T>(
    path: string,
    init: RequestInit & { idempotencyKey?: string; ifMatch?: string; payloadDigest?: string; contentType?: string; attachments?: string[]; extraHeaders?: Record<string, string> } = {},
  ): Promise<T> {
    const { contentType, attachments, extraHeaders, idempotencyKey, ifMatch, payloadDigest, ...rest } = init
    const isRead = (rest.method ?? 'GET') === 'GET'
    const cached = isRead ? this.projectionCache.get(path) : undefined
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-User-Ref': getDevUserRef(),
      ...(rest.body ? { 'Content-Type': contentType ?? 'application/json' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      ...(ifMatch ? { 'If-Match': ifMatch } : {}),
      ...(cached ? { 'If-None-Match': cached.etag } : {}),
      ...extraHeaders,
    }
    this.lastRequests.push({
      method: rest.method ?? 'GET',
      path,
      idempotencyKey,
      ifMatch,
      ...(cached ? { ifNoneMatch: cached.etag } : {}),
      payloadDigest,
      ...(attachments ? { attachments } : {}),
      ...(contentType ? { contentType } : {}),
    })

    const reqStart = typeof performance !== 'undefined' ? performance.now() : 0
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...rest,
        headers,
      })
    } catch {
      if (typeof window !== 'undefined' && typeof performance !== 'undefined') {
        window.dispatchEvent(new CustomEvent('pa:api-metric', { detail: { path, durationMs: performance.now() - reqStart } }))
      }
      throw new TransportClientError({
        code: 'network_unavailable',
        message: 'Personal Assistant control plane is unreachable.',
        retryable: true,
        recovery: 'verify_control_plane',
        correlation_id: 'corr_live_unreachable',
      })
    }

    if (typeof window !== 'undefined' && typeof performance !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('pa:api-metric', {
          detail: { path, durationMs: performance.now() - reqStart, status: response.status },
        }),
      )
    }

    if (response.status === 304) {
      if (cached) {
        if (/\bno-store\b/i.test(response.headers.get('Cache-Control') ?? '')) this.projectionCache.delete(path)
        else this.projectionCache.set(path, { ...cached, etag: response.headers.get('ETag') ?? cached.etag })
        return structuredClone(cached.body) as T
      }
      throw new TransportClientError({ code: 'unsupported_contract', status: 304, message: 'Received 304 without a local projection.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_cache_miss' })
    }

    if (!response.ok) {
      // Never serve a cached projection after authorization or other read failures.
      if (isRead) this.projectionCache.delete(path)
      let body: Record<string, unknown> = {}
      try {
        body = (await response.json()) as Record<string, unknown>
      } catch {
        // ignore JSON parse failure
      }
      const errObj = (body.error && typeof body.error === 'object' ? body.error : body) as Record<string, unknown>
      throw new TransportClientError({
        code: (typeof errObj.code === 'string' ? errObj.code : 'internal_error') as ApiErrorPayload['code'],
        message:
          typeof errObj.message === 'string'
            ? errObj.message
            : `Control plane returned HTTP ${response.status}`,
        status: typeof errObj.status === 'number' ? errObj.status : response.status,
        retryable: errObj.retryable === true,
        recovery: typeof errObj.recovery === 'string' ? errObj.recovery : 'inspect_status',
        correlation_id: typeof errObj.correlation_id === 'string' ? errObj.correlation_id : `corr_http_${response.status}`,
        ...(errObj.details && typeof errObj.details === 'object' ? { details: errObj.details as Record<string, unknown> } : {}),
      })
    }

    const body = (await response.json()) as T
    if (isRead) {
      const etag = response.headers.get('ETag')
      if (etag && !/\bno-store\b/i.test(response.headers.get('Cache-Control') ?? '')) {
        this.projectionCache.delete(path)
        this.projectionCache.set(path, { etag, body: structuredClone(body) })
        // Bounded, memory-only cache; query parameters are part of the key.
        if (this.projectionCache.size > 128) this.projectionCache.delete(this.projectionCache.keys().next().value!)
      } else this.projectionCache.delete(path)
    }
    return body
  }

  async getCapabilities(): Promise<CapabilitiesSummary> {
    return normalizeCapabilities(await this.requestJson<unknown>('/v1/capabilities'))
  }

  async submitQuickIntent(input: {
    text: string
    entryPoint: EntryPointMetadata
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }> {
    const check = validateEntryPoint(input.entryPoint)
    if (!check.ok) {
      throw new TransportClientError({
        code: check.code,
        message: 'Unsupported entry_point enum rejected fail-closed.',
        retryable: false,
        recovery: 'check_entry_point',
        correlation_id: 'corr_entry_invalid',
      })
    }
    const res = await this.requestJson<{ intent: ActionIntentItem; snapshot: unknown }>('/api/v1/action-intents', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({
        origin: 'typed_explicit',
        effect: 'task.create',
        explicitness: 'explicit',
        target_owner: 'lark.task',
        entry_point: input.entryPoint,
        payload: { schema: 'personal-task.v1', summary: input.text },
      }),
    })
    return { intent: res.intent, snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  async postGoal(input: {
    title: string
    successCriteria: string
    idempotencyKey: string
  }): Promise<GoalItem> {
    return this.requestJson<GoalItem>('/v1/goals', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ title: input.title, success_criteria: input.successCriteria }),
    })
  }

  async approveIntent(input: {
    intentId: string
    intentRevision: number
    payloadDigest: string
    decision: 'approve' | 'reject'
    proofRef: string
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ intent: ActionIntentItem; snapshot: unknown }>(
      `/api/v1/action-intents/${encodeURIComponent(input.intentId)}/approve`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        ifMatch: String(input.intentRevision),
        payloadDigest: input.payloadDigest,
        body: JSON.stringify({
          intent_revision: input.intentRevision,
          payload_digest: input.payloadDigest,
          decision: input.decision,
          authentication: { method: 'device_unlock', proof_ref: input.proofRef },
        }),
      },
    )
    return { intent: res.intent, snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  async reconcile(input: {
    kind: 'intent' | 'run' | 'commitment'
    ref: string
    idempotencyKey: string
  }): Promise<{ outcome: ReconcileOutcome; snapshot?: UiSnapshot }> {
    const path =
      input.kind === 'run'
        ? `/v1/runs/${encodeURIComponent(input.ref)}/reconcile`
        : `/api/v1/reconcile/${encodeURIComponent(input.kind)}/${encodeURIComponent(input.ref)}`
    const res = await this.requestJson<{ outcome?: ReconcileOutcome; snapshot?: unknown }>(path, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
    })
    return {
      outcome: res.outcome ?? 'still_unknown',
      snapshot: res.snapshot == null ? undefined : normalizeUiSnapshot(res.snapshot),
    }
  }

  async mutateCommitment(input: {
    loopId: string
    action: CommitmentActionKind
    expectedRevision: number
    newDueAt?: string
    idempotencyKey: string
  }): Promise<{ loop: CommitmentLoopItem; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ loop: CommitmentLoopItem; snapshot: unknown }>(
      `/api/v1/commitment-loops/${encodeURIComponent(input.loopId)}/actions`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        ifMatch: String(input.expectedRevision),
        body: JSON.stringify({
          action: input.action,
          expected_revision: input.expectedRevision,
          new_due_at: input.newDueAt,
          reason_code: 'user_requested',
        }),
      },
    )
    return { loop: res.loop, snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  async actOnNotification(input: {
    notificationId: string
    actionId: string
    expectedRevision: number
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ snapshot: unknown }>(
      `/api/v1/notifications/${encodeURIComponent(input.notificationId)}/actions`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        ifMatch: String(input.expectedRevision),
        body: JSON.stringify({ action_id: input.actionId, expected_revision: input.expectedRevision }),
      },
    )
    return { snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  async deleteTranscript(input: {
    transcriptId: string
    proofRef: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ snapshot: unknown }>(
      `/api/v1/transcripts/${encodeURIComponent(input.transcriptId)}/delete`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        body: JSON.stringify({ authentication: { method: 'device_unlock', proof_ref: input.proofRef } }),
      },
    )
    return { snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  async sendBotMessage(input: {
    botRef: string
    messageSummary: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ snapshot: unknown }>(
      `/v1/bot-chats/${encodeURIComponent(input.botRef)}/messages`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        body: JSON.stringify({
          bot_ref: input.botRef,
          target_bot_ref: input.botRef,
          message_ref: `sealed_${input.idempotencyKey}`,
          expects_reply: true,
          idempotency_key: input.idempotencyKey,
          body: input.messageSummary,
        }),
      },
    )
    return { snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  private chatPath(thread: ChatThreadRef): string {
    return thread.kind === 'bot'
      ? `/v1/bot-chats/${encodeURIComponent(thread.ref)}/messages`
      : `/v1/agent-teams/${encodeURIComponent(thread.ref)}/messages`
  }

  async listChatMessages(thread: ChatThreadRef, afterSeq = 0): Promise<ChatPage> {
    const res = await this.requestJson<{ messages?: unknown[]; next_after_seq?: number; has_more?: boolean }>(
      `${this.chatPath(thread)}?after_seq=${afterSeq}&limit=200`,
    )
    const messages = (res.messages ?? []).map(normalizeChatMessage)
    return { messages, nextAfterSeq: Number(res.next_after_seq ?? afterSeq), hasMore: res.has_more === true }
  }

  async postChatMessage(input: {
    thread: ChatThreadRef
    body: string
    attachments?: string[]
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ message: unknown; snapshot: unknown }>(this.chatPath(input.thread), {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      body: JSON.stringify(input.attachments?.length ? { body: input.body, attachments: input.attachments } : { body: input.body }),
    })
    return { message: normalizeChatMessage(res.message), snapshot: normalizeUiSnapshot(res.snapshot) }
  }

  private controlPath(thread: ChatThreadRef): string {
    return `/v1/bot-chats/${encodeURIComponent(`${thread.kind}:${thread.ref}`)}`
  }

  async editMessage(input: {
    thread: ChatThreadRef
    messageRef: string
    body: string
    expectedSeq?: number
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot; replayed: boolean }> {
    const res = await this.requestJson<{ message: unknown; snapshot: unknown; replayed?: boolean }>(
      `${this.controlPath(input.thread)}/messages/${encodeURIComponent(input.messageRef)}/edit`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        body: JSON.stringify(input.expectedSeq === undefined ? { body: input.body } : { body: input.body, expected_seq: input.expectedSeq }),
      },
    )
    return { message: normalizeChatMessage(res.message), snapshot: normalizeUiSnapshot(res.snapshot), replayed: res.replayed === true }
  }

  async regenerateMessage(input: {
    thread: ChatThreadRef
    messageRef: string
    idempotencyKey: string
  }): Promise<{ turnRef: string; retractedMessageRef: string; snapshot: UiSnapshot; replayed: boolean }> {
    const res = await this.requestJson<{ turn_ref?: string; retracted_message_ref?: string; snapshot: unknown; replayed?: boolean }>(
      `${this.controlPath(input.thread)}/messages/${encodeURIComponent(input.messageRef)}/regenerate`,
      { method: 'POST', idempotencyKey: input.idempotencyKey, body: '{}' },
    )
    return {
      turnRef: String(res.turn_ref ?? ''),
      retractedMessageRef: String(res.retracted_message_ref ?? input.messageRef),
      snapshot: normalizeUiSnapshot(res.snapshot),
      replayed: res.replayed === true,
    }
  }

  async forkThread(input: {
    botRef: string
    fromMessageRef: string
    displayName?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ bot: { bot_ref?: string }; snapshot: unknown }>(
      `${this.controlPath({ kind: 'bot', ref: input.botRef })}/fork`,
      {
        method: 'POST',
        idempotencyKey: input.idempotencyKey,
        body: JSON.stringify({ from_message_ref: input.fromMessageRef, ...(input.displayName ? { display_name: input.displayName } : {}) }),
      },
    )
    return this.botResult(res)
  }

  async sideChat(input: { thread: ChatThreadRef; question: string; idempotencyKey: string }): Promise<SideChatAnswer> {
    const res = await this.requestJson<unknown>(`${this.controlPath(input.thread)}/side-chat`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ question: input.question }),
    })
    return normalizeSideChatAnswer(res)
  }

  async patchGoal(input: {
    goalRef: string
    expectedRevision: number
    status?: 'paused' | 'active'
    successCriteria?: string
  }): Promise<void> {
    await this.requestJson<unknown>(`/v1/goals/${encodeURIComponent(input.goalRef)}`, {
      method: 'PATCH',
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({
        ...(input.status ? { status: input.status } : {}),
        ...(input.successCriteria !== undefined ? { success_criteria: input.successCriteria } : {}),
      }),
    })
  }

  async listTeamPlaybooks(): Promise<TeamPlaybookSummary[]> {
    return normalizeTeamPlaybooks(await this.requestJson<unknown>('/v1/agent-teams/playbooks'))
  }

  async createBot(input: {
    displayName: string
    job: BotJob
    roleSummary?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ bot: { bot_ref?: string }; snapshot: unknown }>('/v1/bots', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ display_name: input.displayName, job: input.job, role_summary: input.roleSummary }),
    })
    return this.botResult(res)
  }

  async updateBot(input: {
    botRef: string
    expectedRevision: number
    displayName?: string
    roleSummary?: string
    job?: BotJob
    runtimeRef?: string
    modelTier?: BotModelTier
    modelOverride?: { provider_id?: string; model: string } | null
    fallbackChain?: BotFallbackStep[] | null
    fallbackPolicy?: BotFallbackPolicy | null
    avatarHue?: number
    appearance?: BotAppearance | null
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }> {
    const payload: Record<string, unknown> = {}
    if (input.displayName !== undefined) payload.display_name = input.displayName
    if (input.roleSummary !== undefined) payload.role_summary = input.roleSummary
    if (input.job !== undefined) payload.job = input.job
    if (input.runtimeRef !== undefined) payload.runtime_ref = input.runtimeRef
    if (input.modelTier !== undefined) payload.model_tier = input.modelTier
    if (input.modelOverride !== undefined) payload.model_override = input.modelOverride
    if (input.fallbackChain !== undefined) payload.fallback_chain = input.fallbackChain
    if (input.fallbackPolicy !== undefined) payload.fallback_policy = input.fallbackPolicy
    if (input.avatarHue !== undefined) payload.avatar_hue = input.avatarHue
    if (input.appearance !== undefined) payload.appearance = input.appearance
    const res = await this.requestJson<{ bot: { bot_ref?: string }; snapshot: unknown }>(
      `/v1/bots/${encodeURIComponent(input.botRef)}`,
      {
        method: 'PATCH',
        idempotencyKey: input.idempotencyKey,
        ifMatch: String(input.expectedRevision),
        body: JSON.stringify(payload),
      },
    )
    return this.botResult(res)
  }

  /** Bot 以快照里的规范化投影为准，不信任单独返回的原始字段。 */
  private botResult(res: { bot: { bot_ref?: string }; snapshot: unknown }) {
    const snapshot = normalizeUiSnapshot(res.snapshot)
    const bot = snapshot.bots.find((b) => b.bot_ref === res.bot?.bot_ref)
    if (!bot) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: 'Bot write response did not include the bot in its snapshot.',
        retryable: false,
        recovery: 'refresh_snapshot',
        correlation_id: 'corr_bot_missing',
      })
    }
    return { bot, snapshot }
  }

  async getSnapshot(): Promise<UiSnapshot> {
    return normalizeUiSnapshot(await this.requestJson<unknown>('/v1/ui/snapshot'))
  }

  async writeAgentTeam(mutation: AgentTeamMutation, idempotencyKey: string): Promise<Omit<AgentTeamMutationResult, 'snapshot'>> {
    const base = '/v1/agent-teams'
    let team: unknown
    let runRef: string | undefined
    let admission: AsyncAdmissionResponse | undefined
    let replayed: boolean | undefined
    if (mutation.op === 'create') {
      team = await this.requestJson<unknown>(base, {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify({
          display_name: mutation.displayName,
          purpose: mutation.purpose,
          lead_bot_ref: mutation.leadBotRef,
          goal_ref: mutation.goalRef,
          members: mutation.members,
          policy: mutation.policy,
        }),
      })
    } else {
      const teamPath = `${base}/${encodeURIComponent(mutation.teamRef)}`
      if (mutation.op === 'update') {
        team = await this.requestJson<unknown>(teamPath, {
          method: 'PATCH',
          idempotencyKey,
          ifMatch: String(mutation.expectedRevision),
          body: JSON.stringify(mutation.patch),
        })
      } else if (mutation.op === 'add_member') {
        team = await this.requestJson<unknown>(`${teamPath}/members`, {
          method: 'POST',
          idempotencyKey,
          body: JSON.stringify({ member_ref: mutation.memberRef, kind: mutation.kind, role: mutation.role }),
        })
      } else if (mutation.op === 'remove_member') {
        team = await this.requestJson<unknown>(`${teamPath}/members/${encodeURIComponent(mutation.memberRef)}`, {
          method: 'DELETE',
          idempotencyKey,
        })
      } else if (mutation.op === 'pause' || mutation.op === 'resume') {
        team = await this.requestJson<unknown>(`${teamPath}/${mutation.op}`, { method: 'POST', idempotencyKey })
      } else {
        const res = await this.requestJson<Partial<AsyncAdmissionResponse> & { replayed?: boolean; run?: { ref?: string }; team?: unknown }>(
          `${teamPath}/dispatch`,
          {
            method: 'POST',
            idempotencyKey,
            body: JSON.stringify({
              brief: mutation.brief,
              goal_ref: mutation.goalRef,
              approval_tier: mutation.approvalTier,
              ...(mutation.staged ? { staged: true } : {}),
            }),
          },
        )
        team = res.team
        admission = normalizeAsyncAdmission(res)
        runRef = admission?.run_ref ?? res.run_ref ?? res.run?.ref
        replayed = Boolean(res.replayed)
      }
    }
    return {
      team: team ? normalizeAgentTeam(team) : undefined,
      runRef,
      admission,
      replayed,
    }
  }

  async requestSubagent(input: {
    parentRunRef: string
    brief?: string
    idempotencyKey: string
  }): Promise<{ runRef: string; admission?: AsyncAdmissionResponse; replayed: boolean }> {
    const res = await this.requestJson<Partial<AsyncAdmissionResponse> & { replayed?: boolean; run?: { ref?: string } }>(
      `/v1/runs/${encodeURIComponent(input.parentRunRef)}/subagents`,
      { method: 'POST', idempotencyKey: input.idempotencyKey, body: JSON.stringify({ brief: input.brief }) },
    )
    const admission = normalizeAsyncAdmission(res)
    return { runRef: String(admission?.run_ref ?? res.run_ref ?? res.run?.ref ?? ''), admission, replayed: Boolean(res.replayed) }
  }

  async requestRunStop(input: { runRef: string; idempotencyKey: string }): Promise<void> {
    await this.requestJson<unknown>(`/v1/runs/${encodeURIComponent(input.runRef)}/stop`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
    })
  }

  async listRunEvents(runRef: string): Promise<AssistantEvent[]> {
    const res = await this.requestJson<{ events?: AssistantEvent[] }>(`/v1/runs/${encodeURIComponent(runRef)}/events`)
    return Array.isArray(res.events) ? res.events : []
  }

  async listRunSteps(runRef: string): Promise<RunStepsPage> {
    const res = await this.requestJson<{ steps?: unknown[]; step_summary?: unknown }>(`/v1/runs/${encodeURIComponent(runRef)}/steps`)
    const steps = (Array.isArray(res.steps) ? res.steps : []).map(normalizeRunStep).filter((s) => s.step_ref)
    return { runRef, steps, stepSummary: normalizeStepSummary(res.step_summary) }
  }

  async listArtifacts(query: ArtifactQuery = {}): Promise<ArtifactPage> {
    const params = new URLSearchParams()
    if (query.runRef) params.set('run_ref', query.runRef)
    if (query.botRef) params.set('bot_ref', query.botRef)
    if (query.teamRef) params.set('team_ref', query.teamRef)
    if (query.threadRef) params.set('thread_ref', query.threadRef)
    if (query.todoRef) params.set('todo_ref', query.todoRef)
    if (query.tag) params.set('tag', query.tag)
    if (query.collection) params.set('collection', query.collection)
    if (query.kind) params.set('kind', query.kind)
    if (query.cursor) params.set('cursor', query.cursor)
    if (query.limit) params.set('limit', String(query.limit))
    const qs = params.toString()
    const res = await this.requestJson<{ artifacts?: unknown[]; next_cursor?: unknown }>(`/v1/artifacts${qs ? `?${qs}` : ''}`)
    return {
      artifacts: (Array.isArray(res.artifacts) ? res.artifacts : []).map(normalizeArtifact).filter((a) => a.artifact_ref),
      nextCursor: typeof res.next_cursor === 'string' ? res.next_cursor : null,
    }
  }

  async getArtifact(artifactRef: string): Promise<ArtifactItem> {
    return normalizeArtifact(await this.requestJson<unknown>(`/v1/artifacts/${encodeURIComponent(artifactRef)}`))
  }

  /** 内容地址直接给 img / audio / video 用：身份走 user_ref 查询参数（与 SSE 一致） */
  artifactContentUrl(artifact: ArtifactItem, locked: boolean): string | null {
    if (!artifact.content_path || artifact.kind === 'web_link') return null
    if (locked && artifact.sensitivity !== 'public') return null
    return `${this.baseUrl}${artifact.content_path}?user_ref=${encodeURIComponent(getDevUserRef())}`
  }

  async uploadArtifact(input: { file: Blob; mime: string; title?: string; idempotencyKey: string }): Promise<{ artifact: ArtifactItem; replayed: boolean }> {
    const res = await this.requestJson<{ artifact: unknown; replayed?: boolean }>('/v1/artifacts', {
      method: 'POST',
      body: input.file,
      contentType: input.mime,
      idempotencyKey: input.idempotencyKey,
      ...(input.title ? { extraHeaders: { 'X-Artifact-Title': encodeURIComponent(input.title) } } : {}),
    })
    return { artifact: normalizeArtifact(res.artifact), replayed: res.replayed === true }
  }

  async patchArtifact(input: {
    artifactRef: string
    expectedRevision: number
    tags?: string[]
    collection?: string | null
    note?: string | null
    todoRef?: string | null
    threadRef?: string | null
  }): Promise<ArtifactItem> {
    const res = await this.requestJson<{ artifact: unknown }>(`/v1/artifacts/${encodeURIComponent(input.artifactRef)}`, {
      method: 'PATCH',
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
        ...(input.collection !== undefined ? { collection: input.collection } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.todoRef !== undefined ? { todo_ref: input.todoRef } : {}),
        ...(input.threadRef !== undefined ? { thread_ref: input.threadRef } : {}),
      }),
    })
    return normalizeArtifact(res.artifact)
  }

  private readonly assetLibrary = createHttpAssetLibrary((path, init) => this.requestJson(path, init))
  private readonly assetBoards = createHttpAssetBoards((path, init) => this.requestJson(path, init))
  batchUpdateArtifacts = this.assetLibrary.batchUpdateArtifacts
  submitDerivedPalettes = this.assetLibrary.submitDerivedPalettes
  getTagSuggestions = this.assetLibrary.getTagSuggestions
  proposeDuplicateCleanup = this.assetLibrary.proposeDuplicateCleanup
  listAssetBoards = this.assetBoards.listAssetBoards
  getAssetBoard = this.assetBoards.getAssetBoard
  createAssetBoard = this.assetBoards.createAssetBoard
  patchAssetBoard = this.assetBoards.patchAssetBoard
  patchAssetBoardItems = this.assetBoards.patchAssetBoardItems

  async listSpatialIndex(query: SpatialIndexQuery = {}): Promise<SpatialAssetIndexResponse> {
    const params = new URLSearchParams()
    if (query.limit) params.set('limit', String(query.limit))
    if (query.cursor) params.set('cursor', query.cursor)
    if (query.kind) params.set('kind', query.kind)
    if (query.botRef) params.set('bot_ref', query.botRef)
    if (query.collection) params.set('collection', query.collection)
    if (query.tag) params.set('tag', query.tag)
    if (query.refs !== undefined) {
      spatialRefFilter(query.refs)
      params.set('refs', query.refs.join(','))
    }
    const qs = params.toString()
    const raw = await this.requestJson<Record<string, unknown>>(`/v1/artifacts/spatial-index${qs ? `?${qs}` : ''}`)
    const rawItems = Array.isArray(raw.items) ? raw.items : []
    const items = rawItems
      .map((item) => normalizeSpatialAssetCard(item))
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
    const total = typeof raw.total === 'number' && Number.isFinite(raw.total) && raw.total >= 0 ? Math.floor(raw.total) : items.length
    return {
      schema: SPATIAL_INDEX_SCHEMA,
      items,
      total,
      cursor: typeof raw.cursor === 'string' ? raw.cursor : null,
      next_cursor: typeof raw.next_cursor === 'string' ? raw.next_cursor : null,
      has_more: raw.has_more === true,
      ...(typeof raw.device_locked === 'boolean' ? { device_locked: raw.device_locked } : {}),
    }
  }

  async resolveAssetUris(uris: string[], opts?: { includeExcerpt?: boolean }): Promise<AssetResolveResponse> {
    const clean = uris.filter((u) => typeof u === 'string' && u.length > 0).slice(0, LARES_ASSET_RESOLVE_MAX_BATCH)
    if (clean.length === 0) {
      return { schema: 'lares.asset_uri.v1', items: [], total: 0 }
    }
    const raw = await this.requestJson<unknown>('/v1/assets/resolve', {
      method: 'POST',
      body: JSON.stringify({
        uris: clean,
        ...(opts?.includeExcerpt !== undefined ? { include_excerpt: opts.includeExcerpt } : {}),
      }),
    })
    const parsed = parseAssetResolveResponse(raw)
    if (!parsed.ok) malformed('asset_resolve')
    return parsed.value
  }

  async listAssetPreviewSlots(): Promise<AssetPreviewSlotList> {
    const raw = await this.requestJson<unknown>('/v1/asset-preview-slots')
    const parsed = parseAssetPreviewSlotList(raw)
    if (!parsed.ok) malformed('asset_preview_slots')
    return parsed.value
  }

  async listPresets(): Promise<WorkspacePresetSummary[]> {
    const res = await this.requestJson<{ presets?: WorkspacePresetSummary[] }>('/v1/presets')
    return Array.isArray(res.presets) ? res.presets : []
  }

  async applyPreset(input: { preset: WorkspacePresetId; idempotencyKey: string }): Promise<{ applied: boolean; added_projects: number; added_todos: number; added_artifacts: number }> {
    const res = await this.requestJson<{ applied?: boolean; added_projects?: number; added_todos?: number; added_artifacts?: number }>('/v1/presets/apply', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ preset: input.preset }),
    })
    return {
      applied: res.applied !== false,
      added_projects: Number(res.added_projects ?? 0),
      added_todos: Number(res.added_todos ?? 0),
      added_artifacts: Number(res.added_artifacts ?? 0),
    }
  }

  async syncTodosFromHerdr(input: { idempotencyKey: string }): Promise<{ source: string; projects: TodoProject[]; todos: TodoItem[] }> {
    const res = await this.requestJson<{ source?: string; projects?: unknown[]; todos?: unknown[] }>('/v1/todos/from-herdr', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({}),
    })
    return {
      source: String(res.source ?? 'herdr_template'),
      projects: (Array.isArray(res.projects) ? res.projects : []).map(normalizeTodoProject),
      todos: (Array.isArray(res.todos) ? res.todos : []).map(normalizeTodo),
    }
  }

  // ---------- assistant.runtime.v1 / todo.v1 / connector.v1 ----------

  async listRuntimes(): Promise<RuntimeItem[]> {
    const res = await this.requestJson<{ runtimes?: unknown[] }>('/v1/runtimes')
    return (Array.isArray(res.runtimes) ? res.runtimes : []).map(normalizeRuntime).filter((r) => r.runtime_ref)
  }

  async listThreadCommands(thread: ChatThreadRef): Promise<ThreadCommandsItem> {
    return normalizeThreadCommands(await this.requestJson<unknown>(`/v1/bot-chats/${encodeURIComponent(threadParam(thread))}/commands`))
  }

  async runChatCommand(input: { thread: ChatThreadRef; name: string; args?: string; confirmDigest?: string; idempotencyKey: string }): Promise<ChatCommandResult> {
    const res = await this.requestJson<unknown>(`/v1/bot-chats/${encodeURIComponent(threadParam(input.thread))}/commands`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ name: input.name, args: input.args, confirm_digest: input.confirmDigest }),
    })
    return normalizeChatCommandResult(res)
  }

  async listTodos(query: { status?: string; assignee?: string; tag?: string } = {}): Promise<TodoItem[]> {
    const params = new URLSearchParams()
    if (query.status) params.set('status', query.status)
    if (query.assignee) params.set('assignee', query.assignee)
    if (query.tag) params.set('tag', query.tag)
    const qs = params.toString()
    const res = await this.requestJson<{ todos?: unknown[] }>(`/v1/todos${qs ? `?${qs}` : ''}`)
    return (Array.isArray(res.todos) ? res.todos : []).map(normalizeTodo).filter((t) => t.todo_ref)
  }

  async createTodo(input: { draft: TodoDraft; idempotencyKey: string }): Promise<TodoItem> {
    const res = await this.requestJson<{ todo: unknown }>('/v1/todos', { method: 'POST', idempotencyKey: input.idempotencyKey, body: JSON.stringify(input.draft) })
    return normalizeTodo(res.todo)
  }

  async updateTodo(input: { todoRef: string; expectedRevision: number; patch: TodoDraft }): Promise<TodoItem> {
    const res = await this.requestJson<{ todo: unknown }>(`/v1/todos/${encodeURIComponent(input.todoRef)}`, {
      method: 'PATCH',
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify(input.patch),
    })
    return normalizeTodo(res.todo)
  }

  async deleteTodo(input: { todoRef: string; expectedRevision: number }): Promise<void> {
    await this.requestJson<unknown>(`/v1/todos/${encodeURIComponent(input.todoRef)}`, { method: 'DELETE', ifMatch: String(input.expectedRevision) })
  }

  async actOnTodo(input: { todoRef: string; action: TodoAction; expectedRevision?: number }): Promise<TodoItem> {
    const res = await this.requestJson<{ todo: unknown }>(`/v1/todos/${encodeURIComponent(input.todoRef)}/${input.action}`, {
      method: 'POST',
      ifMatch: input.expectedRevision === undefined ? undefined : String(input.expectedRevision),
    })
    return normalizeTodo(res.todo)
  }

  async dispatchTodo(input: { todoRef: string; idempotencyKey: string }): Promise<{ todo: TodoItem; runRef: string; admission?: AsyncAdmissionResponse; replayed: boolean }> {
    const res = await this.requestJson<Partial<AsyncAdmissionResponse> & { todo: unknown; replayed?: boolean }>(`/v1/todos/${encodeURIComponent(input.todoRef)}/dispatch`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
    })
    return { todo: normalizeTodo(res.todo), runRef: String(res.run_ref ?? ''), admission: normalizeAsyncAdmission(res), replayed: res.replayed === true }
  }

  async listTodoProjects(): Promise<TodoProject[]> {
    const res = await this.requestJson<{ projects?: unknown[] }>('/v1/todo-projects')
    return (Array.isArray(res.projects) ? res.projects : []).map(normalizeTodoProject).filter((p) => p.project_ref)
  }

  async createTodoProject(input: { draft: TodoProjectDraft; idempotencyKey: string }): Promise<TodoProject> {
    const res = await this.requestJson<{ project: unknown }>('/v1/todo-projects', { method: 'POST', idempotencyKey: input.idempotencyKey, body: JSON.stringify(input.draft) })
    return normalizeTodoProject(res.project)
  }

  async updateTodoProject(input: { projectRef: string; expectedRevision: number; patch: TodoProjectDraft }): Promise<TodoProject> {
    const res = await this.requestJson<{ project: unknown }>(`/v1/todo-projects/${encodeURIComponent(input.projectRef)}`, {
      method: 'PATCH',
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify(input.patch),
    })
    return normalizeTodoProject(res.project)
  }

  async deleteTodoProject(input: { projectRef: string; expectedRevision: number }): Promise<void> {
    await this.requestJson<unknown>(`/v1/todo-projects/${encodeURIComponent(input.projectRef)}`, { method: 'DELETE', ifMatch: String(input.expectedRevision) })
  }

  async breakdownTodo(input: { todoRef: string; hint?: string }): Promise<TodoBreakdownProposal> {
    const res = await this.requestJson<unknown>(`/v1/todos/${encodeURIComponent(input.todoRef)}/breakdown`, { method: 'POST', body: JSON.stringify({ hint: input.hint }) })
    return normalizeBreakdown(res)
  }

  async describeTaskView(input: { text: string }): Promise<TodoViewProposal> {
    const res = await this.requestJson<unknown>('/v1/todo-views:describe', { method: 'POST', body: JSON.stringify({ text: input.text }) })
    return normalizeViewProposal(res)
  }

  // ---------- 决策项 / 审计（assistant.agents_audit.v1） ----------

  async listProposals(query: { status?: string } = {}): Promise<ProposalItem[]> {
    const res = await this.requestJson<{ proposals?: unknown[] }>(`/v1/proposals${query.status ? `?status=${encodeURIComponent(query.status)}` : ''}`)
    return (Array.isArray(res.proposals) ? res.proposals : []).map(normalizeProposal).filter((p): p is ProposalItem => Boolean(p))
  }

  async decideProposal(input: { proposalRef: string; kind: DecisionKind; optionId?: string; reason?: string; expectedRevision: number; idempotencyKey: string }): Promise<{ proposal: ProposalItem; replayed: boolean }> {
    const res = await this.requestJson<{ proposal: unknown; replayed?: boolean }>(`/v1/proposals/${encodeURIComponent(input.proposalRef)}/decision`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({ kind: input.kind, ...(input.optionId ? { option_id: input.optionId } : {}), ...(input.reason ? { reason: input.reason } : {}) }),
    })
    const proposal = normalizeProposal(res.proposal)
    if (!proposal) throw new TransportClientError({ code: 'internal_error', message: 'Malformed proposal response.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_live_bad_proposal' })
    return { proposal, replayed: res.replayed === true }
  }

  async decideRunApproval(input: { approvalRef: string; decision: 'approve' | 'deny'; feedback?: string; idempotencyKey: string }): Promise<RunApprovalItem> {
    const res = await this.requestJson<{ approval?: unknown }>(`/v1/approvals/${encodeURIComponent(input.approvalRef)}`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      // 现有后端路由的取值是 approved / denied
      body: JSON.stringify({ decision: input.decision === 'approve' ? 'approved' : 'denied', ...(input.feedback ? { feedback: input.feedback } : {}) }),
    })
    const a = normalizeRunApproval(res.approval ?? res)
    if (!a) throw new TransportClientError({ code: 'internal_error', message: 'Malformed approval response.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_live_bad_approval' })
    return a
  }

  async listAudit(query: AuditQuery = {}): Promise<AuditPage> {
    return normalizeAuditPage(await this.requestJson<unknown>(`/v1/audit${auditQueryString(query)}`))
  }

  // ---------- 用量账本与路由规则（assistant.usage_routing.v1） ----------

  async listUsage(query: { since?: string } = {}): Promise<{ entries: UsageEntry[] }> {
    return { entries: normalizeUsageList(await this.requestJson<unknown>(`/v1/usage${query.since ? `?since=${encodeURIComponent(query.since)}` : ''}`)) }
  }

  async listRoutePolicies(): Promise<{ policies: RoutePolicy[] }> {
    return { policies: normalizeRoutePolicies(await this.requestJson<unknown>('/v1/route-policies')) }
  }

  async updateRoutePolicy(ref: string, patch: RoutePolicyPatch, opts: { expectedRevision: number }): Promise<RoutePolicy> {
    const res = await this.requestJson<{ policy?: unknown }>(`/v1/route-policies/${encodeURIComponent(ref)}`, {
      method: 'PATCH',
      ifMatch: String(opts.expectedRevision),
      body: JSON.stringify(patch),
    })
    const policy = normalizeRoutePolicy(res.policy ?? res)
    if (!policy) throw new TransportClientError({ code: 'internal_error', message: 'Malformed route policy response.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_live_bad_route_policy' })
    return policy
  }

  async reorderRoutePolicies(order: { ref: string; expectedRevision: number }[]): Promise<{ policies: RoutePolicy[] }> {
    const res = await this.requestJson<unknown>('/v1/route-policies/reorder', {
      method: 'POST',
      body: JSON.stringify({ order: order.map((o) => ({ ref: o.ref, revision: o.expectedRevision })) }),
    })
    return { policies: normalizeRoutePolicies(res) }
  }

  // ---------- 统计、Skills、MCP、Bot 工具、连接器接入（assistant.tooling.v1） ----------

  async getStatsRollup(): Promise<StatsRollup> {
    return normalizeStatsRollup(await this.requestJson<unknown>('/v1/stats/rollup'))
  }

  async listSkills(): Promise<{ skills: SkillItem[] }> {
    return { skills: normalizeSkillList(await this.requestJson<unknown>('/v1/skills')) }
  }

  async setSkillState(ref: string, state: 'enabled' | 'disabled', opts: { expectedRevision: number }): Promise<SkillItem> {
    const res = await this.requestJson<{ skill?: unknown }>(`/v1/skills/${encodeURIComponent(ref)}`, { method: 'PATCH', ifMatch: String(opts.expectedRevision), body: JSON.stringify({ state }) })
    return normalizeSkill(res.skill ?? res) ?? malformed('skill')
  }

  async listMcpServers(): Promise<{ servers: McpServerItem[] }> {
    return { servers: normalizeMcpServerList(await this.requestJson<unknown>('/v1/mcp-servers')) }
  }

  async setMcpServerEnabled(ref: string, enabled: boolean, opts: { expectedRevision: number }): Promise<McpServerItem> {
    const res = await this.requestJson<{ server?: unknown }>(`/v1/mcp-servers/${encodeURIComponent(ref)}`, { method: 'PATCH', ifMatch: String(opts.expectedRevision), body: JSON.stringify({ enabled }) })
    return normalizeMcpServer(res.server ?? res) ?? malformed('mcp_server')
  }

  async probeMcpServer(ref: string): Promise<McpServerItem> {
    const res = await this.requestJson<{ server?: unknown }>(`/v1/mcp-servers/${encodeURIComponent(ref)}/probe`, { method: 'POST' })
    return normalizeMcpServer(res.server ?? res) ?? malformed('mcp_server')
  }

  async addMcpServer(draft: McpServerDraft, opts: { idempotencyKey: string }): Promise<McpServerItem> {
    const res = await this.requestJson<{ server?: unknown }>('/v1/mcp-servers', { method: 'POST', idempotencyKey: opts.idempotencyKey, body: JSON.stringify(draft) })
    return normalizeMcpServer(res.server ?? res) ?? malformed('mcp_server')
  }

  async getBotToolPolicy(botRef: string): Promise<BotToolPolicy> {
    const res = await this.requestJson<{ policy?: unknown }>(`/v1/bots/${encodeURIComponent(botRef)}/tools`)
    return normalizeBotToolPolicy(res.policy ?? res) ?? malformed('bot_tools')
  }

  async updateBotToolPolicy(botRef: string, patch: BotToolPolicyPatch, opts: { expectedRevision: number; by?: 'user' | 'agent' }): Promise<BotToolPolicy> {
    const res = await this.requestJson<{ policy?: unknown }>(`/v1/bots/${encodeURIComponent(botRef)}/tools`, { method: 'PATCH', ifMatch: String(opts.expectedRevision), body: JSON.stringify({ ...patch, ...(opts.by ? { configured_by: opts.by } : {}) }) })
    return normalizeBotToolPolicy(res.policy ?? res) ?? malformed('bot_tools')
  }

  async suggestBotToolPolicy(botRef: string): Promise<BotToolPolicyPatch> {
    const res = await this.requestJson<{ suggestion?: unknown }>(`/v1/bots/${encodeURIComponent(botRef)}/tools/suggest`, { method: 'POST' })
    const p = normalizeBotToolPolicy({ bot_ref: botRef, ...((res.suggestion ?? res) as object) })
    return p ? { builtin: p.builtin, skills: p.skills, mcp: p.mcp, approval: p.approval } : {}
  }

  async listConnectorFrameworks(): Promise<{ frameworks: ConnectorFramework[] }> {
    return { frameworks: normalizeFrameworkList(await this.requestJson<unknown>('/v1/connector-frameworks')) }
  }

  async createConnector(draft: ConnectorDraft, opts: { idempotencyKey: string }): Promise<ConnectorItem> {
    const res = await this.requestJson<{ connector?: unknown }>('/v1/connectors', { method: 'POST', idempotencyKey: opts.idempotencyKey, body: JSON.stringify(draft) })
    const c = normalizeConnector(res.connector ?? res)
    return c.connector_ref ? c : malformed('connector')
  }

  async removeConnector(ref: string): Promise<void> {
    await this.requestJson<unknown>(`/v1/connectors/${encodeURIComponent(ref)}`, { method: 'DELETE' })
  }

  // ---------- herdr / worktree / checkpoint / triage ----------

  async settleTriage(input: { kind: TriageTargetKind; ref: string; settled: boolean }): Promise<TriageState> {
    const res = await this.requestJson<unknown>(`/v1/triage/${input.kind}/${encodeURIComponent(input.ref)}/settle`, { method: 'POST', body: JSON.stringify({ settled: input.settled }) })
    return normalizeTriageState(res)
  }

  async snoozeTriage(input: { kind: TriageTargetKind; ref: string; minutes?: number; until?: string | null }): Promise<TriageState> {
    const res = await this.requestJson<unknown>(`/v1/triage/${input.kind}/${encodeURIComponent(input.ref)}/snooze`, {
      method: 'POST',
      body: JSON.stringify({ ...(input.until !== undefined ? { until: input.until } : {}), ...(input.minutes ? { minutes: input.minutes } : {}) }),
    })
    return normalizeTriageState(res)
  }

  async steerRun(input: { runRef: string; message: string; idempotencyKey: string }): Promise<{ replayed: boolean }> {
    const res = await this.requestJson<{ replayed?: boolean }>(`/v1/runs/${encodeURIComponent(input.runRef)}/steer`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ message: input.message }),
    })
    return { replayed: res.replayed === true }
  }

  async waitRun(input: { runRef: string; mode?: 'self' | 'children_any' | 'children_all' }): Promise<Record<string, unknown>> {
    const res = await this.requestJson<unknown>(`/v1/runs/${encodeURIComponent(input.runRef)}/wait`, { method: 'POST', body: JSON.stringify({ mode: input.mode ?? 'self' }) })
    return typeof res === 'object' && res !== null ? (res as Record<string, unknown>) : {}
  }

  async listWorktrees(): Promise<WorktreeLeaseItem[]> {
    const res = await this.requestJson<{ worktrees?: unknown[] }>('/v1/worktrees')
    return (Array.isArray(res.worktrees) ? res.worktrees : []).map(normalizeWorktree).filter((w) => w.worktree_ref)
  }

  async createWorktree(input: { branch: string; workspaceRef?: string; baseBranch?: string; writerRunRef?: string; teamRef?: string; idempotencyKey: string }): Promise<{ worktree: WorktreeLeaseItem; replayed: boolean }> {
    const res = await this.requestJson<{ worktree: unknown; replayed?: boolean }>('/v1/worktrees', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ branch: input.branch, workspace_ref: input.workspaceRef, base_branch: input.baseBranch, writer_run_ref: input.writerRunRef, team_ref: input.teamRef }),
    })
    return { worktree: normalizeWorktree(res.worktree), replayed: res.replayed === true }
  }

  async listRunCheckpoints(runRef: string): Promise<RunCheckpointList> {
    return normalizeRunCheckpoints(await this.requestJson<unknown>(`/v1/runs/${encodeURIComponent(runRef)}/checkpoints`))
  }

  async createRunCheckpoint(input: { runRef: string; label?: string; changedFiles?: string[]; insertions?: number; deletions?: number; idempotencyKey: string }): Promise<{ checkpoint: CheckpointItemView; replayed: boolean }> {
    const res = await this.requestJson<{ checkpoint: unknown; replayed?: boolean }>(`/v1/runs/${encodeURIComponent(input.runRef)}/checkpoints`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ label: input.label, changed_files: input.changedFiles, insertions: input.insertions, deletions: input.deletions }),
    })
    return { checkpoint: normalizeCheckpoint(res.checkpoint), replayed: res.replayed === true }
  }

  async restoreCheckpoint(input: { checkpointRef: string; confirmDigest?: string; idempotencyKey: string }): Promise<RestoreCheckpointResult> {
    const res = await this.requestJson<unknown>(`/v1/checkpoints/${encodeURIComponent(input.checkpointRef)}/restore`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ confirm_digest: input.confirmDigest }),
    })
    return normalizeRestoreResult(res)
  }

  async listConnectors(): Promise<ConnectorItem[]> {
    const res = await this.requestJson<{ connectors?: unknown[]; items?: unknown[] }>('/v1/connectors')
    const raw = Array.isArray(res.items) ? res.items : Array.isArray(res.connectors) ? res.connectors : []
    return raw.map(normalizeConnector).filter((c) => c.connector_ref)
  }

  async probeConnector(connectorRef: string): Promise<ConnectorItem> {
    const res = await this.requestJson<{ connector: unknown }>(`/v1/connectors/${encodeURIComponent(connectorRef)}/probe`, { method: 'POST' })
    return normalizeConnector(res.connector)
  }

  async connectorTestMessage(input: { connectorRef: string; body: string; idempotencyKey: string }): Promise<ChatMessageItem> {
    const res = await this.requestJson<{ message: unknown }>(`/v1/connectors/${encodeURIComponent(input.connectorRef)}/test-message`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ body: input.body }),
    })
    return normalizeChatMessage(res.message)
  }

  async simulateConnectorInbound(input: { connectorRef: string; body: string; author?: string; idempotencyKey: string }): Promise<ConnectorInboundResult> {
    const res = await this.requestJson<unknown>(`/v1/connectors/${encodeURIComponent(input.connectorRef)}/simulate-inbound`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ body: input.body, author: input.author }),
    })
    return normalizeInbound(res)
  }

  async listConnectorMessages(connectorRef: string, afterSeq = 0): Promise<{ messages: ChatMessageItem[]; nextAfterSeq: number }> {
    const res = await this.requestJson<{ messages?: unknown[]; next_after_seq?: number }>(
      `/v1/connectors/${encodeURIComponent(connectorRef)}/messages?after_seq=${afterSeq}`,
    )
    return { messages: (res.messages ?? []).map(normalizeChatMessage), nextAfterSeq: Number(res.next_after_seq ?? afterSeq) }
  }

  openUiEventSource(cursor: string): EventSource {
    return new window.EventSource(`${this.baseUrl}/v1/ui/events?cursor=${encodeURIComponent(cursor)}&user_ref=${encodeURIComponent(getDevUserRef())}`)
  }

  async simulateControlEvent(
    kind: 'digest_drift' | 'herdr_events_lost' | 'cursor_expired' | 'run_completed_goal_active',
  ): Promise<{ event: AssistantEvent; snapshot: UiSnapshot }> {
    const res = await this.requestJson<{ event: AssistantEvent; snapshot: unknown }>('/api/v1/debug/simulate-event', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    })
    return {
      event: res.event,
      snapshot: normalizeUiSnapshot(res.snapshot),
    }
  }

  // ---------- Office 体验面（assistant.office_evolution.v1） ----------

  async listMemories(query?: string, tag?: string): Promise<MemoryPage> {
    const params = new URLSearchParams()
    if (query) params.set('query', query)
    if (tag) params.set('tag', tag)
    const qs = params.toString()
    return normalizeMemoryPage(await this.requestJson<unknown>(`/v1/office/memories${qs ? `?${qs}` : ''}`))
  }

  async createMemory(input: MemoryDraft & { idempotencyKey: string }): Promise<MemoryItem> {
    const { idempotencyKey, ...draft } = input
    const res = await this.requestJson<{ memory?: unknown }>('/v1/office/memories', {
      method: 'POST',
      idempotencyKey,
      body: JSON.stringify(draft),
    })
    return normalizeMemory(res.memory ?? res) ?? malformed('memory')
  }

  async updateMemory(input: { memoryRef: string; expectedRevision: number; patch: MemoryPatch; idempotencyKey: string }): Promise<MemoryItem> {
    const res = await this.requestJson<{ memory?: unknown }>(`/v1/office/memories/${encodeURIComponent(input.memoryRef)}`, {
      method: 'PATCH',
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify(input.patch),
    })
    return normalizeMemory(res.memory ?? res) ?? malformed('memory')
  }

  async forgetMemory(input: { memoryRef: string; expectedRevision: number; idempotencyKey: string }): Promise<MemoryItem> {
    const res = await this.requestJson<{ memory?: unknown }>(`/v1/office/memories/${encodeURIComponent(input.memoryRef)}/forget`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({ state: 'forgotten' }),
    })
    return normalizeMemory(res.memory ?? res) ?? malformed('memory')
  }

  async listPromptApps(): Promise<PromptAppItem[]> {
    return normalizePromptAppList(await this.requestJson<unknown>('/v1/office/prompt-apps'))
  }

  async listPromptAppRuns(appRef?: string): Promise<PromptAppRun[]> {
    const qs = appRef ? `?app_ref=${encodeURIComponent(appRef)}` : ''
    return normalizePromptAppRunList(await this.requestJson<unknown>(`/v1/office/prompt-app-runs${qs}`))
  }

  async createPromptApp(input: { draft: PromptAppDraft; idempotencyKey: string }): Promise<PromptAppItem> {
    const res = await this.requestJson<{ app?: unknown }>('/v1/office/prompt-apps', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify(input.draft),
    })
    return normalizePromptApp(res.app ?? res) ?? malformed('prompt_app')
  }

  async runPromptApp(input: { appRef: string; inputs: Record<string, string>; incognito?: boolean; idempotencyKey: string }): Promise<PromptAppRun> {
    const res = await this.requestJson<{ run?: unknown }>(`/v1/office/prompt-apps/${encodeURIComponent(input.appRef)}/runs`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ inputs: input.inputs, incognito: input.incognito }),
    })
    return normalizePromptAppRun(res.run ?? res) ?? malformed('prompt_app_run')
  }

  async exportPromptAppJson(appRef: string): Promise<unknown> {
    return this.requestJson<unknown>(`/v1/office/prompt-apps/${encodeURIComponent(appRef)}/export`)
  }

  async importPromptAppJson(input: { json: unknown; idempotencyKey: string }): Promise<PromptAppImportResult> {
    const res = await this.requestJson<{ apps?: unknown[]; rejected?: unknown[] }>('/v1/office/prompt-apps/import', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify(input.json),
    })
    const apps = (res.apps ?? []).map(normalizePromptApp).filter((a): a is PromptAppItem => a !== null)
    return { apps, rejected: (res.rejected ?? []).filter((r): r is string => typeof r === 'string') }
  }

  async listPlugins(): Promise<PluginItem[]> {
    return normalizePluginList(await this.requestJson<unknown>('/v1/office/plugins'))
  }

  async togglePlugin(input: { pluginRef: string; enabled: boolean; expectedRevision: number; idempotencyKey: string }): Promise<PluginItem> {
    const res = await this.requestJson<{ plugin?: unknown }>(`/v1/office/plugins/${encodeURIComponent(input.pluginRef)}`, {
      method: 'PATCH',
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({ enabled: input.enabled }),
    })
    return normalizePlugin(res.plugin ?? res) ?? malformed('plugin')
  }

  async listOfficeArtifacts(): Promise<OfficeArtifactItem[]> {
    return normalizeOfficeArtifactList(await this.requestJson<unknown>('/v1/office/artifacts'))
  }

  async getOfficeArtifactSource(artifactRef: string): Promise<string> {
    const res = await this.requestJson<{ source?: unknown }>(`/v1/office/artifacts/${encodeURIComponent(artifactRef)}/source`)
    if (typeof res.source !== 'string') return malformed('office_artifact_source')
    return res.source
  }

  async submitOfficeWriteback(input: { artifactRef: string; expectedRevision: number; idempotencyKey: string }): Promise<OfficeWritebackPreview> {
    const res = await this.requestJson<{ preview?: unknown }>(`/v1/office/artifacts/${encodeURIComponent(input.artifactRef)}/writeback`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
      body: JSON.stringify({ expected_revision: input.expectedRevision }),
    })
    return normalizeWritebackPreview(res.preview ?? res) ?? malformed('office_writeback_preview')
  }

  async startRealtimeVoiceSession(input: { modality: VoiceModality; idempotencyKey: string }): Promise<RealtimeVoiceSession> {
    const res = await this.requestJson<{ session?: unknown }>('/v1/office/voice-sessions', {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ modality: input.modality }),
    })
    return normalizeRealtimeVoiceSession(res.session ?? res) ?? malformed('realtime_voice_session')
  }

  async interruptRealtimeVoiceSession(sessionId: string): Promise<RealtimeVoiceSession> {
    const res = await this.requestJson<{ session?: unknown }>(`/v1/office/voice-sessions/${encodeURIComponent(sessionId)}/interrupt`, { method: 'POST' })
    return normalizeRealtimeVoiceSession(res.session ?? res) ?? malformed('realtime_voice_session')
  }

  async listAgentQuestions(thread: ChatThreadRef): Promise<AgentQuestionPrompt[]> {
    return normalizeAgentQuestionList(await this.requestJson<unknown>(`/v1/office/agent-questions?thread=${encodeURIComponent(threadParam(thread))}`))
  }

  async answerAgentQuestion(input: { thread: ChatThreadRef; questionId: string; optionId: string; idempotencyKey: string }): Promise<AgentQuestionPrompt> {
    const res = await this.requestJson<{ question?: unknown }>(`/v1/office/agent-questions/${encodeURIComponent(input.questionId)}/answer`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ thread: threadParam(input.thread), option_id: input.optionId }),
    })
    return normalizeAgentQuestion(res.question ?? res) ?? malformed('agent_question')
  }

  async getHerdrTerminalProjection(paneRef: string): Promise<HerdrTerminalProjection> {
    return normalizeHerdrTerminalProjection(await this.requestJson<unknown>(`/v1/herdr/panes/${encodeURIComponent(paneRef)}/screen`))
  }

  async sendHerdrKey(input: { paneRef: string; key: HerdrKey; idempotencyKey: string }): Promise<HerdrKeyResult> {
    const res = await this.requestJson<unknown>(`/v1/herdr/panes/${encodeURIComponent(input.paneRef)}/keys`, {
      method: 'POST',
      idempotencyKey: input.idempotencyKey,
      body: JSON.stringify({ key: input.key }),
    })
    return normalizeHerdrKeyResult(res)
  }
}
