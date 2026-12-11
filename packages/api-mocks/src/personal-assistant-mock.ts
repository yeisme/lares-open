import { isMockRequested, mockQueryParams } from '@pa/api-client/mock-mode'
import type { AcpTeamShowcaseMock as Showcase } from './acp-team-showcase-mock'
import { describeView } from '@pa/client-core'
import {
  normalizeAgentPlan,
  validatePlanCreate,
  validatePlanDecisionSubmit,
  validatePlanRevise,
  type AgentPlanListQuery,
  type AgentPlanApproveInput,
  type AgentPlanCreateInput,
  type AgentPlanDecisionSubmitInput,
  type AgentPlanRecord,
  type AgentPlanReviseInput,
} from '@pa/api-client/agent-plan-client'
import { formatPlanEtag } from '@pa/contracts'
import { MockAssetLibrary } from './asset-library-mock'
import { spatialRefFilter, type AssetLibraryTransport } from '@pa/api-client/asset-library'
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
  type ArtifactItem,
  type AssistantEvent,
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
  type CommandStatus,
  type ProductRunItem,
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
  ASSISTANT_CONTRACT_VERSION,
  ASSET_BATCH_MAX_OPS,
  SPEC_VERSION_V01,
  normalizeChatMessage,
  type SideChatAnswer,
  normalizeUiSnapshot,
  normalizeViewProposal,
  validateEntryPoint,
} from '@pa/contracts'
import {
  type ChatCommandResult,
  type ConnectorInboundResult,
  type TodoDraft,
  type TodoProjectDraft,
  threadParam,
} from '@pa/api-client/runtime-api'
import { normalizeCheckpoint, normalizeWorktree } from '@pa/api-client/sessions-api'
import { MockSessionsLedger } from './sessions-mock'
import { auditQueryString } from '@pa/api-client/audit-api'
import { MockAuditLedger, STUDIO_SEED_APPROVALS } from './audit-mock'
import { MockUsageLedger } from './usage-mock'
import { MockToolingLedger } from './tooling-mock'
import { readOfficeCapabilities } from '@pa/api-client/office-evolution'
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
} from '@pa/api-client/office-evolution'
import { MockOfficeLedger } from './office-evolution-mock'
import {
  type HerdrKey,
  type HerdrKeyResult,
  type HerdrTerminalProjection,
  type MemoryDraft,
  type MemoryPatch,
  type PromptAppDraft,
} from '@pa/api-client/office-evolution-api'
import { FAKE_RESULTS, mockConnectors, mockRuntimes, mockThreadCommands } from './mock-runtime'
import { MockTodoLedger, seedTodoBoard } from './mock-todos'
import { type WorkspacePresetId } from '@pa/api-client/todo-types'
import { DEMO_LAUNCH_GOAL, enrichMockBotsWithModelConfig, seedDemoLaunchDagTodos } from './mock'
import { TransportClientError } from '@pa/api-client/errors'
import { onMockMarketInstall, type MockInstalledBot } from './mock-market-bridge'
import { type ChatPage, type ChatThreadRef } from '@pa/api-client/bot-hub'
import { MOCK_BOT_LIMITS, MockBotHub } from './bot-hub-mock'
import { type AgentTeamMutation, type AgentTeamMutationResult, type TeamPlaybookSummary } from '@pa/api-client/agent-teams'
import {
  type MockTeamLedger,
  MOCK_TEAM_LIMITS,
  MOCK_TEAM_PLAYBOOKS,
  applyMockSpawnSubagent,
  applyMockStopRun,
  applyMockTeamMutation,
  buildMockTeamSeed,
  createMockAmbientEvent,
  createMockStudioEvent,
  recomputeTeamUsage,
} from './agent-teams-mock'
import { type ArtifactPage, type ArtifactQuery, type RunStepsPage, type SpatialIndexQuery } from '@pa/api-client/run-artifacts'
import { MockArtifactLedger } from './run-artifacts-mock'
import { MockAssetBoards } from './asset-boards-mock'
import { type AssetBoardsTransport } from '@pa/api-client/asset-boards'
import { SEED_ATTACHMENTS } from './run-artifacts-seed'
import { type WorkspacePresetSummary, type RecordedRequestHeader, type PersonalAssistantTransport } from '@pa/api-client/personal-assistant'

// The contract projects unrecognized BotJob values as custom. Keep the ACP job on
// the adapter, session and ProductRun so clients can resolve the exact role.
export const ACP_SHOWCASE_AGENTS = [
  { bot_ref: 'bot_acp_claude', display_name: 'Claude Code · ACP', runtime_ref: 'rt_claude_code', job: 'architect',
    subject: '把 SSE 回放游标从 HTTP 路由拆到纯函数', path: 'server/src/events/replay.ts', line: 42,
    before: 'const pending = events.filter(event => event.seq >= cursor)',
    after: 'const afterCursor = (event: RunEvent) => event.seq > cursor\nconst pending = events.filter(afterCursor)',
    findings: '游标指向最后一条已送达的事件。重连要从下一条开始，否则首屏会出现两次相同的工具调用。',
    prompts: ['重连以后第一条事件出现了两次，能从路由里拆出回放边界吗？', '保留旧客户端的游标格式，补一个断线恢复用例。'],
    reply: '回放边界已经拆出。游标 41 只返回 42 及之后的事件；空批次和旧游标的回归用例也通过了。',
    plan: ['固定旧游标的回归样本', '抽取 afterCursor 谓词', '接回 SSE 读取路径', '验证断线重连和空批次'],
    test: 'bun test server/tests/replay.test.ts', output: '12 pass · 0 fail · replay cursor boundary', hue: 28 },
  { bot_ref: 'bot_acp_codex', display_name: 'Codex · ACP', runtime_ref: 'rt_codex', job: 'code',
    subject: '按 owner 与 seq 定位事件页', path: 'server/src/events/query.ts', line: 67,
    before: 'return rows.filter(row => row.owner === owner).slice(0, limit)',
    after: 'return db.select().from(events)\n  .where(and(eq(events.owner, owner), gt(events.seq, cursor)))\n  .orderBy(events.seq).limit(limit)',
    findings: '样本库有 24 万条事件，复合索引把一页的扫描行数从 8,140 降到 51。重复键检查返回 0 行。',
    prompts: ['后端回放翻页越来越慢，哪一步在扫全表？', '把查询改成索引范围扫描。迁移单独给我确认。'],
    reply: '查询现在按 owner 和 seq 翻页。已有唯一索引可以直接挂接约束；迁移单独审批，查询验证不需要执行 DDL。',
    plan: ['采集查询计划', '检查复合索引', '改为键集分页', '对比两页交界的事件序号'],
    test: 'bun test server/tests/event-page.test.ts', output: '8 pass · 0 fail · owner isolation and cursor pagination', hue: 208 },
  { bot_ref: 'bot_acp_gemini', display_name: 'Gemini · ACP', runtime_ref: 'rt_gemini', job: 'design',
    subject: '调整 macOS 输入框的焦点环和工具栏间距', path: 'apps/web/src/components/ComposerSurface.tsx', line: 18,
    before: '<section className="rounded-lg bg-card p-2">',
    after: '<section className="rounded-2xl bg-card px-3 py-2 shadow-control focus-within:ring-2 focus-within:ring-ring">',
    findings: '工具栏和正文共享左边线，焦点环留在输入框外侧。窄窗里附件按钮保留完整点击区域。',
    prompts: ['让 macOS 的输入区看起来更轻一点，键盘焦点还要明显。', '顺便看看窄窗和深色模式。'],
    reply: '正文和工具栏共用 12px 内边距；深色模式用语义描边。把窗口收窄到 390px，发送按钮仍在同一行。',
    plan: ['对齐文本基线', '收拢工具栏', '补上键盘焦点环', '检查窄窗和深色模式'],
    test: 'bun test apps/web/tests/composer-layout.test.tsx', output: '6 pass · 0 fail · keyboard focus and compact layout', hue: 275 },
] as const

type DevHostMocks = typeof import('./acp-team-showcase-mock')
let loadedDevHostMocks: DevHostMocks | undefined

export async function loadDevHostMocks(): Promise<DevHostMocks> {
  return loadedDevHostMocks ??= await import('./acp-team-showcase-mock')
}

// Synchronous compatibility for direct Bun callers. Native ESM can import the
// concrete constructor from loadDevHostMocks(); transports always use import().
function legacyShowcaseConstructor(): typeof Showcase {
  const meta = import.meta as ImportMeta & { require?: (id: string) => DevHostMocks }
  const module = loadedDevHostMocks ??= meta.require?.('./acp-team-showcase-mock')
  if (!module) throw new Error('Await loadDevHostMocks() before constructing AcpTeamShowcaseMock in native ESM.')
  return module.AcpTeamShowcaseMock
}

export type AcpTeamShowcaseMock = Showcase
export const AcpTeamShowcaseMock = new Proxy(function AcpTeamShowcaseMock() {}, {
  construct(_target, args, newTarget) {
    const ctor = legacyShowcaseConstructor()
    return Reflect.construct(ctor, args, newTarget === AcpTeamShowcaseMock ? ctor : newTarget)
  },
  get(_target, key) {
    return Reflect.get(legacyShowcaseConstructor(), key)
  },
}) as unknown as typeof Showcase

export const MOCK_SCENARIO_OPTIONS = [
  { id: 'acp_team_showcase', label: 'ACP 会话、Herdr 终端与团队协作' },
  { id: 'plan_v1', label: 'Agent Plan 与自由 Pane 契约场景' },
  { id: 'normal', label: '正常闭环（全量投影）' },
  { id: 'empty', label: '空态工作台（无待办/审批）' },
  { id: 'locked', label: '锁屏隐私保护态（敏感正文遮蔽）' },
  { id: 'unknown_reconcile', label: 'Unknown 待对账（禁盲重试）' },
  { id: 'revision_conflict', label: '版本冲突（409 Revision Conflict）' },
  { id: 'events_lost', label: 'Herdr events_lost 快照恢复态' },
  { id: 'cursor_expired', label: '游标过期（410 Cursor Expired）' },
  { id: 'tier3_blocked', label: 'Tier 3 禁用与 Kill-Switch 阻断' },
  { id: 'ungrounded', label: 'Pinax Ungrounded 降级态' },
  { id: 'offline', label: '控制面不可达（Fail-Closed）' },
  { id: 'agent_team_ops', label: '编队满载与 subagent 运行' },
  { id: 'agent_team_empty', label: '尚无编队' },
  { id: 'agent_team_legacy', label: '旧控制面未声明编队能力' },
  { id: 'todo_board', label: '白板：待办泳道、依赖与连接器入站' },
  { id: 'base_stress_30', label: '调度压测：30 个 Bot、两支编队' },
  { id: 'content_studio', label: '内容工作室：编剧 / 分镜 / 配音 / 审校实时协作' },
  { id: 'spatial_10k', label: '空间画布压测：10,000 条资产（Overview LOD）' },
  { id: 'asset_v2', label: '资产库 v2：口袋、评分与撤销' },
  { id: 'asset_v2_10k', label: '资产库 v2：10,000 条资产' },
] as const

const MOCK_MAX_MESSAGE_ATTACHMENTS = 12

export type MockScenarioId = (typeof MOCK_SCENARIO_OPTIONS)[number]['id']

function buildSeedSnapshot(scenario: MockScenarioId): { capabilities: CapabilitiesSummary; snapshot: UiSnapshot } {
  const libraryV2 = scenario === 'asset_v2' || scenario === 'asset_v2_10k'
  const baseCaps: CapabilitiesSummary = {
    schema: 'assistant.capabilities.v1',
    contract_version: ASSISTANT_CONTRACT_VERSION,
    spec_version: SPEC_VERSION_V01,
    web_entry_enabled: scenario !== 'tier3_blocked',
    features: {
      goals: true,
      observations: true,
      runs: true,
      approvals: true,
      commitments: true,
      archive: true,
      herdr_projection: true,
      events: true,
      agent_teams: scenario !== 'agent_team_legacy',
      subagents: scenario !== 'agent_team_legacy',
      bot_chat_history: scenario !== 'agent_team_legacy',
      bot_create: scenario !== 'agent_team_legacy',
      bot_appearance: scenario !== 'agent_team_legacy',
      artifact_upload: scenario !== 'agent_team_legacy',
      chat_attachments: scenario !== 'agent_team_legacy',
      bot_model_asset: scenario !== 'agent_team_legacy',
      run_steps: scenario !== 'agent_team_legacy',
      artifacts: scenario !== 'agent_team_legacy',
      runtimes: scenario !== 'agent_team_legacy',
      slash_commands: scenario !== 'agent_team_legacy',
      todos: scenario !== 'agent_team_legacy',
      connectors: scenario !== 'agent_team_legacy',
      herdr_core: scenario !== 'agent_team_legacy',
      fleet_terminal_v2: scenario !== 'agent_team_legacy',
      worktrees: scenario !== 'agent_team_legacy',
      checkpoints: scenario !== 'agent_team_legacy',
      attention_triage: scenario !== 'agent_team_legacy',
      run_attribution: scenario !== 'agent_team_legacy',
      proposals: scenario !== 'agent_team_legacy',
      audit_log: scenario !== 'agent_team_legacy',
      todo_tags: scenario !== 'agent_team_legacy',
      todo_projects: scenario !== 'agent_team_legacy',
      todo_subtasks: scenario !== 'agent_team_legacy',
      todo_schedule: scenario !== 'agent_team_legacy',
      todo_props: scenario !== 'agent_team_legacy',
      todo_breakdown: scenario !== 'agent_team_legacy',
      todo_view_describe: scenario !== 'agent_team_legacy',
      usage_ledger: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      route_policies: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      stats_rollup: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      skills_registry: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      mcp_servers: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      bot_tools: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      connector_setup: scenario === 'agent_team_ops' || scenario === 'normal' || scenario === 'content_studio' || scenario === 'base_stress_30',
      native_harness: scenario !== 'agent_team_legacy',
      memory_vault: scenario !== 'agent_team_legacy',
      prompt_apps: scenario !== 'agent_team_legacy',
      plugins_v1: scenario !== 'agent_team_legacy',
      chrome_relay: scenario !== 'agent_team_legacy',
      realtime_multimodal: scenario !== 'agent_team_legacy',
      mobile_pairing: scenario !== 'agent_team_legacy',
      interactive_artifacts: scenario !== 'agent_team_legacy',
      lares_bot_v1: scenario !== 'agent_team_legacy',
      multi_bubble_delivery: scenario !== 'agent_team_legacy',
      memory_tombstones: scenario !== 'agent_team_legacy',
      steward_readiness_v1: scenario !== 'agent_team_legacy',
      resident_inbox_v1: scenario !== 'agent_team_legacy',
      agent_panes_v1: scenario !== 'agent_team_legacy',
      queue_lanes_v1: scenario !== 'agent_team_legacy',
      proactive_drafts_v1: scenario !== 'agent_team_legacy',
      playbook_skillify_v1: scenario !== 'agent_team_legacy',
      multimodal_media_v1: scenario !== 'agent_team_legacy',
      scenario_crews_v1: scenario !== 'agent_team_legacy',
      adaptive_pane_deck_v1: scenario !== 'agent_team_legacy',
      ecosystem_jobs_v1: scenario !== 'agent_team_legacy',
      routines_v1: scenario !== 'agent_team_legacy',
      staged_playbook_v1: scenario !== 'agent_team_legacy',
      run_budgets_v1: scenario !== 'agent_team_legacy',
      commerce_entitlements_v1: scenario !== 'agent_team_legacy',
      notification_channels: scenario !== 'agent_team_legacy',
      message_edit_v1: scenario !== 'agent_team_legacy',
      message_regenerate_v1: scenario !== 'agent_team_legacy',
      thread_fork_v1: scenario !== 'agent_team_legacy',
      side_chat_v1: scenario !== 'agent_team_legacy',
      goal_control_v1: scenario !== 'agent_team_legacy',
      team_playbook_mode_v1: scenario !== 'agent_team_legacy',
      feishu_outbound: scenario !== 'agent_team_legacy',
      spatial_canvas_v1: scenario !== 'agent_team_legacy',
      agent_asset_uri_v1: scenario !== 'agent_team_legacy',
      asset_preview_plugins_v1: scenario !== 'agent_team_legacy',
      asset_library_v2: libraryV2,
      asset_library_v2_piles: libraryV2,
      asset_library_v2_dedupe: libraryV2,
      asset_library_v2_boards: libraryV2,
      agent_plan_v1: scenario === 'plan_v1',
      work_submenu_v1: scenario === 'plan_v1',
      freeform_panes_v1: scenario === 'plan_v1',
    },
    limits:
      scenario === 'agent_team_legacy'
        ? { max_subagent_depth: 0, max_team_members: 0, max_bots: 0, max_message_chars: 0, max_artifact_bytes: 0 }
        : { ...MOCK_TEAM_LIMITS, ...MOCK_BOT_LIMITS, max_artifact_bytes: 8388608, max_message_attachments: MOCK_MAX_MESSAGE_ATTACHMENTS, ...(libraryV2 ? { max_asset_batch_ops: ASSET_BATCH_MAX_OPS } : {}) },
    kill_switches: {
      wake: false,
      runtime: false,
      writer: scenario === 'tier3_blocked',
      notification: false,
      surface: false,
    },
  }

  if (scenario === 'empty') {
    return {
      capabilities: baseCaps,
      snapshot: normalizeUiSnapshot({
        schema: 'assistant.ui_snapshot.v1',
        cursor: 'cur_empty_0',
        generated_at: '2026-11-08T02:00:00Z',
        device_locked: false,
        grounding_overview: {
          state: 'grounded',
          active_source_count: 0,
          filtered_invalid_count: 0,
          note: '当前无活跃待办或待确认动作。',
        },
        goals: [],
        observations: [],
        action_intents: [],
        commitment_loops: [],
        runs: [],
        bots: [],
        herdr_panes: [],
        notifications: [],
        transcripts: [],
        devices: [
          {
            device_id: 'dev_win_01',
            surface: 'windows',
            device_label: 'Windows 桌面伴侣端',
            trust_tier: 'trusted_primary',
            status: 'online',
            capabilities: ['local_wake', 'global_hotkey', 'notification_actions'],
            revision: 1,
            last_seen_at: '2026-11-08T02:00:00Z',
          },
        ],
        wake_records: [],
      }),
    }
  }

  const isLocked = scenario === 'locked'
  const isUngrounded = scenario === 'ungrounded'
  const opsLike = scenario === 'agent_team_ops' || scenario === 'base_stress_30'
  const isEventsLost = scenario === 'events_lost' || opsLike
  const teamSeed = buildMockTeamSeed({ opsHeavy: opsLike, stress: scenario === 'base_stress_30' })
  const withTeams = scenario !== 'agent_team_legacy'

  const snapshot = normalizeUiSnapshot({
    schema: 'assistant.ui_snapshot.v1',
    cursor: 'cur_snapshot_42',
    generated_at: '2026-11-08T02:10:00Z',
    device_locked: isLocked,
    grounding_overview: isUngrounded
      ? {
          state: 'grounding_unavailable',
          active_source_count: 0,
          filtered_invalid_count: 1,
          note: 'Pinax 只读上下文暂不可达，已显式降级为 ungrounded 模式，不伪造来源引用。',
        }
      : {
          state: 'grounded',
          active_source_count: 4,
          filtered_invalid_count: 1,
          note: 'ContextPack 已绑定 4 条有效 Pinax 笔记来源；1 条已删除转录的派生摘要已过滤。',
        },
    goals: [
      {
        ref: 'goal_weekly_ops_01',
        owner_ref: 'yeisme',
        revision: 4,
        digest: 'sha256:4a91f0c2',
        title: '推进个人助理四周 Canary 准备度与日常周报闭环',
        success_criteria: '完成至少 30 个真实 CommitmentLoop 收敛，0 未授权写入，双端唤醒唯一响应 100%。',
        status: 'active',
        next_check_at: '2026-11-08T06:00:00Z',
        cooldown_until: '2026-11-08T03:00:00Z',
        budget_remaining: 36,
        created_at: '2026-11-01T08:00:00Z',
        updated_at: '2026-11-08T02:05:00Z',
      },
      {
        ref: 'goal_pinax_review_02',
        owner_ref: 'yeisme',
        revision: 2,
        digest: 'sha256:7b32e8d1',
        title: '整理架构评审纪要并同步飞书日程与后续跟进项',
        success_criteria: '纪要发送经 Tier 2 预览确认，参会人日程回执对齐。',
        status: 'waiting_approval',
        next_check_at: '2026-11-08T08:00:00Z',
        budget_remaining: 42,
        created_at: '2026-11-05T10:00:00Z',
        updated_at: '2026-11-08T02:08:00Z',
      },
      {
        ref: 'goal_schedule_sync_03',
        owner_ref: 'yeisme',
        revision: 5,
        digest: 'sha256:9c14a6f3',
        title: '跨端日历提醒对账与超时恢复验证',
        success_criteria: '超时未知写入全部通过 Action Bridge reconcile 收敛，零重复副作用。',
        status: 'blocked',
        next_check_at: '2026-11-08T04:00:00Z',
        budget_remaining: 28,
        created_at: '2026-11-06T09:30:00Z',
        updated_at: '2026-11-08T02:09:00Z',
      },
      ...(withTeams ? [DEMO_LAUNCH_GOAL] : []),
    ],
    observations: [
      {
        ref: 'obs_pinax_note_11',
        owner_ref: 'yeisme',
        goal_ref: 'goal_weekly_ops_01',
        source_event_id: 'evt_src_101',
        kind: 'pinax.context_pack',
        summary: 'Pinax 检索到本周 3 条已完成承诺与 1 条待改期周报任务。',
        status: 'consumed',
        created_at: '2026-11-08T01:45:00Z',
      },
      {
        ref: 'obs_research_brief_12',
        owner_ref: 'yeisme',
        goal_ref: 'goal_pinax_review_02',
        source_event_id: 'evt_src_102',
        kind: 'researcher.finding',
        summary: 'Researcher 汇总了双 owner 边界评审结论，等待 Lead 生成飞书纪要草稿预览。',
        status: 'new',
        created_at: '2026-11-08T02:04:00Z',
      },
    ],
    action_intents: [
      {
        resource_id: 'pai_tier2_msg_01',
        assistant_session_id: 'session_01HPA901',
        goal_ref: 'goal_pinax_review_02',
        revision: 3,
        status: 'awaiting_approval',
        origin: 'voice_explicit',
        effect: 'message.send',
        explicitness: 'explicit',
        target_owner: 'lark.im',
        risk_tier: 2,
        sensitivity: 'sensitive',
        payload_digest: 'sha256:8f94e2c17a09b311',
        preview_title: '向架构评审群发送《Personal Assistant 双仓边界纪要》',
        preview_summary: '收件方：架构评审沟通群（6人）· 正文摘要：确认 agent/personal-assistant 与 client/personal-assistant 职责边界及三周验证门。',
        redacted_preview: '待确认跨人员消息发送（Tier 2 · 锁屏已隐藏收件方与正文摘要）',
        preview_before: '各位好，双仓边界纪要初稿见附件，请周五前反馈。',
        preview_after: '各位好，双仓边界纪要定稿见附件，请周四前反馈，有分歧直接回复本条。',
        required_authentication: 'device_unlock',
        approval_expires_at: '2026-11-08T04:00:00Z',
        grounding_state: isUngrounded ? 'ungrounded' : 'grounded',
        source_refs: isUngrounded ? [] : ['pinax://note/pa-boundary-review', 'pinax://handoff/h_45d448d9'],
        idempotency_key: 'idem_msg_send_01',
        correlation_id: 'corr_01HPA_MSG01',
        created_at: '2026-11-08T02:01:00Z',
        updated_at: '2026-11-08T02:06:00Z',
      },
      {
        resource_id: 'pai_unknown_cal_02',
        assistant_session_id: 'session_01HPA901',
        goal_ref: 'goal_schedule_sync_03',
        revision: 2,
        status: 'unknown',
        origin: 'typed_explicit',
        effect: 'calendar.update',
        explicitness: 'explicit',
        target_owner: 'lark.calendar',
        risk_tier: 1,
        sensitivity: 'personal',
        payload_digest: 'sha256:3c71b09e4412d8a0',
        preview_title: '更新明日 15:00「Canary 指标走查」日历时段',
        preview_summary: 'Action Bridge 调用飞书日历接口在 5000ms 时连接中断，结果未知（provider_unknown），需执行 Owner 对账。',
        redacted_preview: '个人日程变更状态未知（锁屏已隐藏日程标题）',
        required_authentication: 'session_authenticated',
        grounding_state: 'partially_grounded',
        source_refs: ['pinax://memory/canary-gate-checklist'],
        idempotency_key: 'idem_cal_upd_02',
        correlation_id: 'corr_01HPA_CAL02',
        created_at: '2026-11-08T01:50:00Z',
        updated_at: '2026-11-08T01:55:00Z',
      },
      {
        resource_id: 'pai_tier1_task_03',
        assistant_session_id: 'session_01HPA900',
        goal_ref: 'goal_weekly_ops_01',
        revision: 2,
        status: 'succeeded',
        origin: 'global_hotkey',
        effect: 'task.create',
        explicitness: 'explicit',
        target_owner: 'lark.task',
        risk_tier: 1,
        sensitivity: 'public',
        payload_digest: 'sha256:1d22a8f09123e77c',
        preview_title: '创建个人任务：核对 Android 8 小时待机耗电报告',
        preview_summary: '已在可信已解锁设备按 Tier 1 直接执行并取得飞书任务回执。',
        redacted_preview: '已创建个人任务回执',
        required_authentication: 'session_authenticated',
        grounding_state: 'grounded',
        source_refs: ['pinax://context/android-8h-baseline'],
        idempotency_key: 'idem_task_create_03',
        correlation_id: 'corr_01HPA_TSK03',
        receipt_ref: 'rcpt_lark_task_9921',
        created_at: '2026-11-08T01:20:00Z',
        updated_at: '2026-11-08T01:20:03Z',
      },
      {
        resource_id: 'pai_tier3_cred_04',
        assistant_session_id: 'session_01HPA901',
        revision: 1,
        status: 'tier3_disabled',
        origin: 'remote_chat',
        effect: 'credential.rotate_and_export',
        explicitness: 'explicit',
        target_owner: 'credentialctl',
        risk_tier: 3,
        sensitivity: 'secret',
        payload_digest: 'sha256:ff009911aa22bb33',
        preview_title: '导出并轮换网关访问密钥（Tier 3 默认禁用）',
        preview_summary: '高危凭据与不可逆删除属于 Tier 3，V1 确定性策略永久拦截自动执行。',
        redacted_preview: '已拦截的 Tier 3 安全操作',
        safe_manual_alternative: '请在本机受控终端显式运行 credentialctl status 并按安全手册操作。',
        required_authentication: 'device_unlock',
        grounding_state: 'ungrounded',
        source_refs: [],
        idempotency_key: 'idem_tier3_04',
        correlation_id: 'corr_01HPA_T304',
        created_at: '2026-11-08T01:10:00Z',
        updated_at: '2026-11-08T01:10:00Z',
      },
    ],
    commitment_loops: [
      {
        loop_id: 'loop_weekly_report_01',
        goal_ref: 'goal_weekly_ops_01',
        owner_ref: 'lark://task/tsk_88412',
        target_owner: 'lark.task',
        revision: 5,
        status: 'at_risk',
        title: '提交本周个人助理 Canary 运行复盘周报',
        objective_summary: '需附上唤醒仲裁唯一响应率与未知状态对账统计表，距截止不足 4 小时。',
        redacted_preview: '高优先级个人承诺即将到期（锁屏已隐藏详情）',
        sensitivity: 'personal',
        due_at: '2026-11-08T10:00:00Z',
        at_risk_reasons: ['rescheduled_twice', 'due_within_4h'],
        last_receipt_ref: 'rcpt_lark_task_88412_v5',
        source_refs: ['pinax://note/weekly-canary-template'],
        updated_at: '2026-11-08T02:00:00Z',
      },
      {
        loop_id: 'loop_calendar_reconcile_02',
        goal_ref: 'goal_schedule_sync_03',
        owner_ref: 'lark://calendar/cal_55109',
        target_owner: 'lark.calendar',
        revision: 2,
        status: 'unknown',
        title: '确认明日 15:00 Canary 指标走查会议室与提醒',
        objective_summary: '上一次改期调用返回 provider_unknown，正在等待 Action Bridge 对账结果收敛。',
        redacted_preview: '待对账日程承诺（锁屏已隐藏）',
        sensitivity: 'personal',
        due_at: '2026-11-09T07:00:00Z',
        at_risk_reasons: ['owner_state_unknown'],
        source_refs: ['pinax://memory/canary-gate-checklist'],
        updated_at: '2026-11-08T01:55:00Z',
      },
      {
        loop_id: 'loop_android_check_03',
        goal_ref: 'goal_weekly_ops_01',
        owner_ref: 'lark://task/tsk_99210',
        target_owner: 'lark.task',
        revision: 3,
        status: 'due',
        title: '归档 Android 工具链与前景服务验证清单',
        objective_summary: '核对 SDK Platform 36 与 Build Tools 36.1.0 预检记录。',
        redacted_preview: '今日到期工程清单事项',
        sensitivity: 'public',
        due_at: '2026-11-08T12:00:00Z',
        at_risk_reasons: [],
        last_receipt_ref: 'rcpt_lark_task_99210_v3',
        source_refs: ['pinax://context/android-8h-baseline'],
        updated_at: '2026-11-08T01:30:00Z',
      },
    ],
    runs: [
      {
        ref: 'run_lead_01',
        owner_ref: 'yeisme',
        goal_ref: 'goal_weekly_ops_01',
        role: 'researcher',
        status: 'completed',
        trigger: 'observation',
        session_authority: 'personal_assistant_api_session',
        hermes_run_id: 'hermes_run_771a',
        idempotency_key: 'yeisme:goal_weekly_ops_01:evt_src_101',
        summary: '已完成 Pinax 上下文聚合与周报指标核对（注意：单次 Run 完成不代表长期 Goal 已完成）。',
        revision: 3,
        correlation_id: 'corr_run_771a',
        created_at: '2026-11-08T01:46:00Z',
        updated_at: '2026-11-08T01:49:00Z',
      },
      {
        ref: 'run_unknown_02',
        owner_ref: 'yeisme',
        goal_ref: 'goal_schedule_sync_03',
        role: 'lead',
        status: 'unknown',
        trigger: 'schedule',
        session_authority: 'personal_assistant_api_session',
        hermes_run_id: 'hermes_run_882b',
        idempotency_key: 'yeisme:goal_schedule_sync_03:2026-11-08T01:50:00Z',
        summary: 'Hermes /v1/runs 响应流读取中断，处于 unknown 状态，禁止重试或切换模型，需对账。',
        revision: 2,
        correlation_id: 'corr_run_882b',
        created_at: '2026-11-08T01:50:00Z',
        updated_at: '2026-11-08T01:52:00Z',
      },
      {
        ref: 'run_ext_denied_03',
        owner_ref: 'yeisme',
        goal_ref: 'goal_pinax_review_02',
        role: 'lead',
        status: 'permission_denied',
        trigger: 'user',
        session_authority: 'external_denied',
        idempotency_key: 'yeisme:goal_pinax_review_02:ext_session_attempt',
        summary: '尝试通过 /v1/runs 接管外部拥有的 Bot Chat Session 被 409 permission_denied 拦截，未创建幂等占位。',
        revision: 1,
        correlation_id: 'corr_run_ext_409',
        created_at: '2026-11-08T01:15:00Z',
        updated_at: '2026-11-08T01:15:01Z',
      },
      ...(withTeams && scenario !== 'agent_team_empty' ? teamSeed.runs : []),
    ],
    bots: [
      {
        bot_ref: 'bot_hermes_steward',
        display_name: 'Hermes 个人事务总管 (Bot Mode)',
        role_summary: 'Canonical Bot Chat 永久会话入口，支持 message_agent 异步投递。',
        authority: 'hermes_bot_mode',
        canonical_chat_ref: 'chat_canonical_steward_01',
        live_owner_state: 'active_gateway',
        delivery_state: 'queued',
        last_delivery_ref: 'dlv_01HPA_9081',
        status_note: 'message_agent 已返回 queued 投递回执（排队中 ≠ 执行完成，不推导为 Goal 完成）。',
        updated_at: '2026-11-08T02:07:00Z',
      },
      {
        bot_ref: 'bot_pinax_archivist',
        display_name: 'Pinax 记忆归档助手 (Gateway Attach)',
        role_summary: '负责 CommitmentLoop 收敛后的记忆提案整理。',
        authority: 'gateway_ws_attach',
        canonical_chat_ref: 'chat_canonical_archivist_02',
        live_owner_state: 'idle',
        delivery_state: 'completed',
        last_delivery_ref: 'dlv_01HPA_8810',
        status_note: '上一轮 Gateway WebSocket prompt.submit 已在原 session authority 内完成。',
        updated_at: '2026-11-08T01:40:00Z',
      },
      {
        bot_ref: 'bot_external_cli_guard',
        display_name: '本地 CLI 独立调试会话 (External Authority)',
        role_summary: '由终端直接持有的 Hermes 会话，禁止产品控制面 /v1/runs 抢占。',
        authority: 'hermes_bot_mode',
        canonical_chat_ref: 'chat_cli_owned_03',
        live_owner_state: 'busy',
        delivery_state: 'permission_denied',
        status_note: '活跃外部控制者持有中；跨入口接管必须经过 Gateway WebSocket 显式授权。',
        updated_at: '2026-11-08T01:15:00Z',
      },
      ...(withTeams ? teamSeed.bots : []),
    ],
    herdr_panes: [
      {
        pane_ref: 'pane_pa_lead_01',
        terminal_id: 'term_pa_lead_01',
        workspace_ref: 'ws_personal_assistant',
        agent_ref: 'agent_pa_lead',
        agent_session_ref: 'sess_herdr_01',
        state: isEventsLost ? 'events_lost' : 'working',
        state_seq: 42,
        source: 'personal-assistant',
        resume_capability: 'available',
        controller_owner: 'controller_primary_tui',
        events_lost: isEventsLost,
        last_seen_at: '2026-11-08T02:09:30Z',
      },
      {
        pane_ref: 'pane_pa_research_02',
        terminal_id: 'term_pa_research_02',
        workspace_ref: 'ws_personal_assistant',
        agent_ref: 'agent_pa_researcher',
        agent_session_ref: 'sess_herdr_02',
        state: 'idle',
        state_seq: 19,
        source: 'personal-assistant',
        resume_capability: 'available',
        controller_owner: 'none',
        events_lost: false,
        last_seen_at: '2026-11-08T01:58:00Z',
      },
      ...(withTeams ? teamSeed.panes : []),
    ],
    agent_teams: withTeams && scenario !== 'agent_team_empty' ? teamSeed.teams : [],
    notifications: [
      {
        notification_id: 'notif_commit_01',
        category: 'commitment_due',
        sensitivity: 'personal',
        title: '周报承诺即将到期（已连续改期 2 次）',
        full_summary: '《提交本周个人助理 Canary 运行复盘周报》将于 10:00 到期，当前标记为 at_risk。',
        redacted_preview: '有 1 项个人承诺即将到期，解锁后查看详情或改期。',
        commitment_loop_id: 'loop_weekly_report_01',
        allowed_actions: [
          {
            action_id: 'act_snooze_30m',
            label: '稍后提醒 (30m)',
            kind: 'snooze',
            risk_tier: 1,
            authentication_requirement: 'none',
            lock_screen_safe: true,
            expires_at: '2026-11-08T10:00:00Z',
          },
          {
            action_id: 'act_complete_loop',
            label: '标记已完成',
            kind: 'reminder_complete',
            risk_tier: 1,
            authentication_requirement: 'device_unlock',
            lock_screen_safe: false,
            expires_at: '2026-11-08T10:00:00Z',
          },
        ],
        revision: 3,
        updated_at: '2026-11-08T02:02:00Z',
      },
      {
        notification_id: 'notif_approval_02',
        category: 'approval_pending',
        sensitivity: 'sensitive',
        title: '待确认 Tier 2 群消息发送预览',
        full_summary: '向架构评审沟通群发送《Personal Assistant 双仓边界纪要》需设备解锁并核对摘要。',
        redacted_preview: '有 1 项高敏动作等待解锁审批（锁屏保护中）。',
        action_intent_id: 'pai_tier2_msg_01',
        allowed_actions: [
          {
            action_id: 'act_open_approval',
            label: '解锁并核对预览',
            kind: 'open_preview',
            risk_tier: 2,
            authentication_requirement: 'device_unlock',
            lock_screen_safe: false,
            expires_at: '2026-11-08T04:00:00Z',
          },
        ],
        revision: 1,
        updated_at: '2026-11-08T02:06:00Z',
      },
      {
        notification_id: 'notif_quiet_03',
        category: 'quiet_hours_deferred',
        sensitivity: 'public',
        title: '静默时段顺延提醒（22:00–08:00）',
        full_summary: '1 条非紧急日常归档提醒已按当地时间静默策略顺延至 08:00 投递，未丢弃。',
        redacted_preview: '1 条非紧急提醒已按静默时段顺延至 08:00。',
        quiet_hours_deferred_until: '2026-11-08T08:00:00Z',
        allowed_actions: [],
        revision: 1,
        updated_at: '2026-11-08T00:05:00Z',
      },
    ],
    transcripts: [
      {
        transcript_id: 'tr_session_901',
        assistant_session_id: 'session_01HPA901',
        sensitivity: 'personal',
        title: '早间架构评审纪要与日程调整会话',
        summary: '讨论了双仓边界、Hermes /v1/runs 权限隔离以及明日 15:00 Canary 走查日程安排（原始语音未留存）。',
        redacted_preview: '加密对话档案摘要（锁屏已隐藏正文）',
        grounding_state: isUngrounded ? 'ungrounded' : 'grounded',
        source_refs: ['pinax://note/pa-boundary-review'],
        receipt_refs: ['rcpt_lark_task_9921'],
        status: 'active',
        created_at: '2026-11-08T01:45:00Z',
      },
      {
        transcript_id: 'tr_session_880_deleted',
        assistant_session_id: 'session_01HPA880',
        sensitivity: 'sensitive',
        title: '已删除的历史测试转录',
        summary: '',
        redacted_preview: '',
        grounding_state: 'ungrounded',
        source_refs: [],
        receipt_refs: [],
        status: 'tombstoned',
        created_at: '2026-11-04T11:20:00Z',
        tombstone: {
          deleted_at: '2026-11-07T19:30:00Z',
          reason_code: 'user_verified_privacy_purge',
          digest: 'sha256:tombstone_09a8f31c77e2',
        },
      },
    ],
    devices: [
      {
        device_id: 'dev_win_01',
        surface: 'windows',
        device_label: 'Windows 桌面端 (Hermes Canary)',
        trust_tier: 'trusted_primary',
        status: isLocked ? 'locked' : 'online',
        capabilities: ['local_wake', 'global_hotkey', 'tray', 'notification_actions', 'lock_state_bridge'],
        revision: 6,
        last_seen_at: '2026-11-08T02:09:50Z',
      },
      {
        device_id: 'dev_android_02',
        surface: 'android',
        device_label: 'Android 随身伴侣端 (Pixel)',
        trust_tier: 'companion_verified',
        status: 'online',
        capabilities: ['local_wake', 'microphone_foreground_service', 'quick_settings_tile', 'device_unlock_auth'],
        revision: 4,
        last_seen_at: '2026-11-08T02:09:40Z',
      },
      {
        device_id: 'dev_web_03',
        surface: 'web',
        device_label: '当前浏览器工作台 (BFF Consumer)',
        trust_tier: 'readonly_browser',
        status: isLocked ? 'locked' : 'online',
        capabilities: ['ui_snapshot_projection', 'typed_intent_handoff', 'sse_cursor_recovery'],
        revision: 1,
        last_seen_at: '2026-11-08T02:10:00Z',
      },
    ],
    wake_records: [
      {
        wake_claim_id: 'wake_01HPA_SIMUL_01',
        assistant_session_id: 'session_01HPA901',
        winning_device_id: 'dev_win_01',
        decision: isLocked ? 'paused_locked' : 'granted',
        reason_code: isLocked ? 'os_session_locked_microphone_paused' : 'trusted_foreground_preferred',
        suppressed_devices: ['dev_android_02'],
        detected_at: '2026-11-08T02:00:12Z',
      },
    ],
  })

  return { capabilities: baseCaps, snapshot: recomputeTeamUsage(snapshot) }
}

function seedPlans(): AgentPlanRecord[] {
  const now = new Date().toISOString()
  const make = (ref: string, title: string, status: AgentPlanRecord['status'], mode: AgentPlanRecord['mode'], policy: AgentPlanRecord['execution_policy']): AgentPlanRecord => ({
    schema: 'assistant.agent_plan.v1', plan_ref: ref, thread_key: 'bot:bot_research_lead', owner_ref: 'yeisme', title, status, mode, execution_policy: policy,
    cli_adapter: { runtime_ref: 'rt_pa_native', kind: 'pa_native', plan_support: 'native', read_only: status !== 'executing' }, decisions: [],
    steps: [{ step_id: ref + '_step_1', title: '确认执行范围', status: status === 'executing' ? 'running' : 'pending' }], markdown: '# ' + title,
    revision: 1, etag: formatPlanEtag(ref, 1), created_at: now, updated_at: now,
  })
  const awaiting = make('plan_mock_guided', '重构控制面契约', 'awaiting_decision', 'guided', 'approve_then_auto')
  awaiting.decisions = [{ decision_id: 'decision_runtime', question: '选择默认运行时', multi_select: false, options: [{ id: 'native', label: '原生运行时', recommended: true }, { id: 'mcp', label: 'MCP 引导' }] }]
  return [awaiting, make('plan_mock_review', '工坊导航升级', 'proposed', 'autonomous', 'approve_then_auto'), make('plan_mock_exec', '批量校验工作树', 'executing', 'autonomous', 'full_auto')]
}

const asyncFunctionPrototype = Object.getPrototypeOf(async () => {})

export class MockPersonalAssistantTransport implements PersonalAssistantTransport {
  readonly mode = 'mock' as const
  readonly lastRequests: RecordedRequestHeader[] = []
  private scenario: MockScenarioId
  private capabilities: CapabilitiesSummary
  private snapshot: UiSnapshot
  private idempotencyLedger = new Map<string, { digest: string; intent?: ActionIntentItem }>()
  private teamLedger: MockTeamLedger = { runs: new Map(), teams: new Map() }
  private ambientTick = 0
  private hub: MockBotHub
  private hubListeners = new Set<(event: AssistantEvent) => void>()
  private ledger: MockArtifactLedger
  private assetLibrary: MockAssetLibrary
  private assetBoards: MockAssetBoards
  private todoLedger: MockTodoLedger
  private sessions: MockSessionsLedger
  private audit: MockAuditLedger
  private usage: MockUsageLedger
  private tooling: MockToolingLedger
  private office: MockOfficeLedger
  private steerKeys = new Map<string, boolean>()
  private commandLedger = new Map<string, { digest: string; result: ChatCommandResult }>()
  private connectorMessages: ChatMessageItem[] = []
  private connectorKeys = new Map<string, { message: ChatMessageItem; todo?: TodoItem }>()
  private plans: AgentPlanRecord[] = []

  private showcase?: Showcase
  private loadingShowcase?: Promise<boolean>

  private selectShowcase(scenario: MockScenarioId) {
    this.loadingShowcase = undefined
    this.showcase = undefined
    if (scenario !== 'acp_team_showcase') return
    if (loadedDevHostMocks) {
      this.showcase = new loadedDevHostMocks.AcpTeamShowcaseMock()
      return
    }
    const ready = loadDevHostMocks().then(module => {
      if (this.loadingShowcase !== ready) return false
      const anchor = this.snapshot.generated_at
      this.showcase = new module.AcpTeamShowcaseMock()
      this.audit = this.createAudit()
      this.usage = this.createUsage(anchor)
      this.tooling = this.createTooling(anchor)
      this.showcase.seed(this.snapshot, this.sessions)
      this.snapshot = this.audit.decorate(this.sessions.decorate(this.snapshot))
      this.loadingShowcase = undefined
      return true
    })
    this.loadingShowcase = ready
  }

  constructor(initialScenario?: MockScenarioId, search?: string) {
    const mockMode = isMockRequested(search)
    const requested = mockMode ? mockQueryParams(search).get('scenario') : null
    // Both web providers pass normal when an explicit mock URL omits scenario.
    const selected = initialScenario ?? MOCK_SCENARIO_OPTIONS.find(option => option.id === requested)?.id
    this.scenario = mockMode && (!selected || (selected === 'normal' && requested === null))
      ? 'agent_team_ops' : selected ?? 'acp_team_showcase'
    const seed = buildSeedSnapshot(this.scenario === 'acp_team_showcase' ? 'normal' : this.scenario)
    this.selectShowcase(this.scenario)
    this.capabilities = seed.capabilities
    this.hub = this.createHub()
    this.ledger = new MockArtifactLedger(this.capabilities.features.artifacts, this.capabilities.features.asset_library_v2)
    this.assetLibrary = this.createAssetLibrary()
    this.assetBoards = new MockAssetBoards({ locked: () => this.snapshot.device_locked })
    this.todoLedger = this.createTodoLedger()
    this.sessions = this.createSessions()
    this.audit = this.createAudit()
    this.usage = this.createUsage(seed.snapshot.generated_at)
    this.tooling = this.createTooling(seed.snapshot.generated_at)
    this.office = this.createOffice(seed.snapshot.device_locked)
    this.snapshot = this.seedWorld(seed.snapshot)
    this.plans = initialScenario === 'plan_v1' ? seedPlans() : []
    onMockMarketInstall((bots) => this.adoptMarketBots(bots))
    // setScenario and construction stay synchronous. API requests made during
    // the first showcase import must see a fully seeded, per-transport world.
    return new Proxy(this, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver)
        const ready = target.loadingShowcase
        if (ready && typeof value === 'function' && Object.getPrototypeOf(value) === asyncFunctionPrototype) {
          return (...args: unknown[]) => ready.then(active => {
            if (!active) throw new TransportClientError({
              code: 'revision_conflict', message: 'Mock scenario changed before this request started.',
              retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_scenario',
            })
            return Reflect.apply(value, receiver, args)
          })
        }
        return value
      },
    })
  }

  async listPlans(query: AgentPlanListQuery = {}): Promise<AgentPlanRecord[]> { this.lastRequests.push({ method: 'GET', path: '/v1/plans' }); return structuredClone(this.plans.filter((p) => (!query.thread_key || p.thread_key === query.thread_key) && (!query.status || p.status === query.status))) }
  async createPlan(input: AgentPlanCreateInput): Promise<AgentPlanRecord> { const value = validatePlanCreate(input); const now = new Date().toISOString(); const plan = normalizeAgentPlan({ schema: 'assistant.agent_plan.v1', plan_ref: 'plan_mock_' + (this.plans.length + 1), ...value, status: value.decisions.some((d) => !d.answer) ? 'awaiting_decision' : 'proposed', revision: 1, etag: formatPlanEtag('plan_mock_' + (this.plans.length + 1), 1), created_at: now, updated_at: now }); this.plans = this.plans.concat(plan); this.lastRequests.push({ method: 'POST', path: '/v1/plans' }); return structuredClone(plan) }
  async getPlan(planRef: string): Promise<AgentPlanRecord> { const plan = this.plans.find((p) => p.plan_ref === planRef); if (!plan) throw new TransportClientError({ code: 'not_found', message: 'Plan not found.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_plan_not_found' }); return structuredClone(plan) }
  async submitPlanDecisions(planRef: string, input: AgentPlanDecisionSubmitInput): Promise<AgentPlanRecord> { const value = validatePlanDecisionSubmit(input); const plan = this.plans.find((p) => p.plan_ref === planRef); if (!plan) return this.getPlan(planRef); const now = new Date().toISOString(); const decisions = plan.decisions.map((d) => { const answer = value.decisions.find((x) => x.decision_id === d.decision_id); return answer ? { ...d, answer: { selected_ids: answer.selected_ids, ...(answer.note ? { note: answer.note } : {}), answered_at: now } } : d }); const next = { ...plan, decisions, status: decisions.every((d) => d.answer) ? 'proposed' as const : 'awaiting_decision' as const, revision: plan.revision + 1, etag: formatPlanEtag(plan.plan_ref, plan.revision + 1), updated_at: now }; this.plans = this.plans.map((p) => p.plan_ref === planRef ? next : p); return structuredClone(next) }
  async approvePlan(planRef: string, input: AgentPlanApproveInput = {}): Promise<AgentPlanRecord> { const plan = await this.getPlan(planRef); const now = new Date().toISOString(); const next = { ...plan, execution_policy: input.execution_policy ?? plan.execution_policy, status: 'executing' as const, revision: plan.revision + 1, etag: formatPlanEtag(plan.plan_ref, plan.revision + 1), updated_at: now }; this.plans = this.plans.map((p) => p.plan_ref === planRef ? next : p); return next }
  async revisePlan(planRef: string, input: AgentPlanReviseInput): Promise<AgentPlanRecord> { const value = validatePlanRevise(input); const plan = await this.getPlan(planRef); const now = new Date().toISOString(); const next = { ...plan, ...(value.markdown ? { markdown: value.markdown } : {}), status: 'drafting' as const, revision: plan.revision + 1, etag: formatPlanEtag(plan.plan_ref, plan.revision + 1), updated_at: now }; this.plans = this.plans.map((p) => p.plan_ref === planRef ? next : p); return next }
  async cancelPlan(planRef: string): Promise<AgentPlanRecord> { const plan = await this.getPlan(planRef); const now = new Date().toISOString(); const next = { ...plan, status: 'cancelled' as const, revision: plan.revision + 1, etag: formatPlanEtag(plan.plan_ref, plan.revision + 1), updated_at: now }; this.plans = this.plans.map((p) => p.plan_ref === planRef ? next : p); return next }

  /** 模板市场（mock）装好的 Bot：进 Bot 列表；指定群时同时进同 ref 的群成员 */
  private adoptMarketBots(bots: MockInstalledBot[]) {
    const at = this.snapshot.generated_at
    let next = this.snapshot
    for (const b of bots) {
      if (!next.bots.some((x) => x.bot_ref === b.bot_ref)) {
        const bot: BotProfileItem = {
          bot_ref: b.bot_ref, display_name: b.display_name, role_summary: b.role_title,
          authority: 'product_run_facade', canonical_chat_ref: `chat_${b.bot_ref}`,
          live_owner_state: 'idle', delivery_state: 'completed', status_note: '来自模板', updated_at: at,
          job: b.job, avatar_hue: b.avatar_hue, ...(b.appearance ? { appearance: b.appearance } : {}), revision: 1, editable: true,
        }
        next = { ...next, bots: [...next.bots, bot] }
      }
      const team = b.target_group_ref ? next.agent_teams?.find((t) => t.team_ref === b.target_group_ref) : undefined
      if (team && !team.members.some((m) => m.member_ref === b.bot_ref)) {
        next = { ...next, agent_teams: next.agent_teams!.map((t) => (t === team ? { ...t, members: [...t.members, { member_ref: b.bot_ref, kind: 'bot' as const, role: 'member' as const, joined_at: at }] } : t)) }
      }
    }
    this.snapshot = next
  }

  private createAudit(): MockAuditLedger {
    const f = this.capabilities.features
    return new MockAuditLedger({ proposals: f.proposals, audit: f.audit_log, attribution: f.run_attribution }, this.scenario !== 'empty', this.scenario === 'content_studio' ? STUDIO_SEED_APPROVALS : this.showcase ? [this.showcase.migrationApproval] : [])
  }

  private createUsage(anchor: string): MockUsageLedger {
    const f = this.capabilities.features
    // 账本锚定快照时钟；审计时间戳接在种子审计之后按分钟递增，都不读墙钟
    return new MockUsageLedger({ usage: f.usage_ledger, routes: f.route_policies }, anchor, this.audit, () => new Date(Date.parse('2026-11-09T12:00:00Z') + 60_000 * this.audit.size()).toISOString())
  }

  private createTooling(anchor: string): MockToolingLedger {
    const f = this.capabilities.features
    return new MockToolingLedger(
      { stats: f.stats_rollup, skills: f.skills_registry, mcp: f.mcp_servers, botTools: f.bot_tools, connectorSetup: f.connector_setup },
      anchor,
      this.audit,
    )
  }

  private createSessions(): MockSessionsLedger {
    return new MockSessionsLedger(this.capabilities.features.worktrees && this.scenario !== 'empty', this.scenario === 'agent_team_ops' || this.scenario === 'base_stress_30')
  }

  private createOffice(locked: boolean): MockOfficeLedger {
    const legacy = this.scenario === 'agent_team_legacy'
    return new MockOfficeLedger({
      capabilities: readOfficeCapabilities(this.capabilities),
      herdrCore: this.capabilities.features.herdr_core === true,
      writerKilled: this.capabilities.kill_switches.writer,
      locked,
      legacy,
      minimal: this.scenario === 'empty',
    })
  }

  private createTodoLedger(): MockTodoLedger {
    const ledger = new MockTodoLedger(this.capabilities.features.todos && this.scenario !== 'empty')
    if (this.capabilities.features.todos && this.scenario !== 'empty' && this.scenario !== 'agent_team_legacy') {
      seedDemoLaunchDagTodos(ledger)
    }
    if (this.scenario === 'todo_board') seedTodoBoard(ledger)
    this.connectorMessages = []
    this.connectorKeys.clear()
    if (this.capabilities.features.connectors) {
      this.postConnectorMessage({ kind: 'external', ref: '小林' }, '周会纪要我放群文件了，大家看一下。')
      this.postConnectorMessage({ kind: 'external', ref: '阿哲' }, '待办：周五前把评审意见汇总一下')
    }
    return ledger
  }

  /** 测试可调：脚本每步时长（ms） */
  setStepDelayMs(ms: number): void {
    this.ledger.stepDelayMs = ms
  }

  private createHub(): MockBotHub {
    const hub = new MockBotHub(this.capabilities.features.bot_chat_history)
    hub.subscribe((event) => {
      for (const l of this.hubListeners) l(event)
    })
    hub.replyAttachment = (text, thread, botRef) =>
      this.ledger?.attachmentFor(text, thread.kind === 'team' ? { bot_ref: botRef, team_ref: thread.ref } : { bot_ref: botRef })
    return hub
  }

  private seedWorld(snapshot: UiSnapshot): UiSnapshot {
    let withArts = this.ledger.seed(snapshot)
    if (this.capabilities.features.asset_library_v2) this.ledger.seedAssetLibrary()
    if (this.scenario === 'spatial_10k' || this.scenario === 'asset_v2_10k') {
      this.ledger.seedSpatialStress10k(10_000)
    }
    if (this.scenario === 'spatial_10k' || this.capabilities.features.asset_library_v2) {
      withArts = this.ledger.decorate(withArts)
    }
    const attachments = SEED_ATTACHMENTS.map((a) => ({ ...a, refs: a.refs.filter((r) => this.ledger.hasArtifact(r)) })).filter(
      (a) => a.refs.length > 0,
    )
    const seeded = this.hub.seed(withArts, this.ledger.enabled ? attachments : [])
    const enrichedSeeded =
      this.scenario !== 'empty' && this.scenario !== 'agent_team_legacy'
        ? { ...seeded, bots: enrichMockBotsWithModelConfig(seeded.bots) }
        : seeded
    this.showcase?.seed(enrichedSeeded, this.sessions)
    return this.audit.decorate(this.sessions.decorate({ ...enrichedSeeded, todos: this.todoLedger.snapshotTodos(enrichedSeeded.device_locked) }))
  }

  /** 步骤 / 成果事件：先把快照重新装饰，再推给订阅方（订阅方会重拉快照） */
  private emitArtifactEvent = (event: AssistantEvent) => {
    this.snapshot = this.ledger.decorate(this.snapshot)
    if (event.event_type === 'run.status_changed') this.noteRunStatus(event.aggregate_ref)
    for (const l of this.hubListeners) l(event)
  }

  /** Run 状态 → 待办（从不自动 done） */
  private noteRunStatus(runRef: string) {
    const run = this.snapshot.runs.find((r) => r.ref === runRef)
    if (!run || !this.todoLedger) return
    if (this.todoLedger.onRunStatus(runRef, run.status).length) this.syncTodos()
  }

  private startRunScript(runRef: string | undefined) {
    if (!runRef) return
    const run = this.snapshot.runs.find((r) => r.ref === runRef)
    if (!run) return
    this.ledger.startScript(
      run,
      () => this.snapshot.runs.find((r) => r.ref === runRef),
      (r) => (r.team_ref ? this.snapshot.agent_teams?.find((t) => t.team_ref === r.team_ref)?.lead_bot_ref : undefined),
      this.emitArtifactEvent,
      (r, produced) => this.finishScriptedRun(r.ref, produced),
    )
    this.snapshot = this.ledger.decorate(this.snapshot)
  }

  /** 与控制面 finishScriptedRun 同形：Run 记为「本次结束」（completed），Goal 不变；成果贴回编队会话 */
  private finishScriptedRun(runRef: string, produced: string[]) {
    const run = this.snapshot.runs.find((r) => r.ref === runRef)
    if (!run) return
    const now = new Date().toISOString()
    const next = {
      ...run,
      status: 'completed' as const,
      summary: '本次结束：步骤已走完，成果已交付（Goal 状态保持独立权威）。',
      revision: run.revision + 1,
      updated_at: now,
    }
    this.snapshot = this.ledger.decorate({ ...this.snapshot, runs: this.snapshot.runs.map((r) => (r.ref === runRef ? next : r)) })
    this.emitArtifactEvent({
      schema: 'assistant.event.v1',
      event_id: `evt_end_${runRef}_${Date.now().toString(36)}`,
      event_type: 'run.status_changed',
      aggregate_ref: runRef,
      aggregate_revision: next.revision,
      source: 'product',
      occurred_at: now,
      cursor: `cur_end_${runRef}`,
      correlation: { run_ref: runRef, goal_ref: run.goal_ref, ...(run.team_ref ? { team_ref: run.team_ref } : {}) },
      data: { status: next.status, summary: next.summary },
    })
    const team = run.team_ref ? this.snapshot.agent_teams?.find((t) => t.team_ref === run.team_ref) : undefined
    if (!team) return
    const thread = { kind: 'team' as const, ref: team.team_ref }
    if (run.parent_run_ref) {
      const lead = this.snapshot.bots.find((b) => b.bot_ref === team.lead_bot_ref)?.display_name ?? '组长'
      this.hub.postAttachments(thread, { kind: 'system' }, `子 Agent 本次结束，交回 ${produced.length} 份成果给 ${lead}。`, produced, {
        type: 'run_finished',
        refs: { run_ref: runRef, team_ref: team.team_ref, goal_ref: run.goal_ref },
      })
      return
    }
    this.hub.postAttachments(
      thread,
      { kind: 'bot', ref: team.lead_bot_ref },
      `这次的成果整理好了，共 ${produced.length} 份。本次结束不代表目标完成，目标要等你确认。`,
      produced,
    )
  }

  /** mock 下会话事件（模拟回复、联动消息）的推送口；live 走 SSE。 */
  subscribeMockEvents(listener: (event: AssistantEvent) => void): () => void {
    this.hubListeners.add(listener)
    return () => this.hubListeners.delete(listener)
  }

  setScenario(scenario: MockScenarioId): void {
    this.scenario = scenario
    this.selectShowcase(scenario)
    const seed = buildSeedSnapshot(scenario === 'acp_team_showcase' ? 'normal' : scenario)
    this.capabilities = seed.capabilities
    this.hub.dispose()
    this.ledger.dispose()
    this.hub = this.createHub()
    this.ledger = new MockArtifactLedger(this.capabilities.features.artifacts, this.capabilities.features.asset_library_v2)
    this.assetLibrary = this.createAssetLibrary()
    this.todoLedger = this.createTodoLedger()
    this.sessions = this.createSessions()
    this.audit = this.createAudit()
    this.usage = this.createUsage(seed.snapshot.generated_at)
    this.tooling = this.createTooling(seed.snapshot.generated_at)
    this.office = this.createOffice(seed.snapshot.device_locked)
    this.steerKeys.clear()
    this.commandLedger.clear()
    this.snapshot = this.seedWorld(seed.snapshot)
    this.idempotencyLedger.clear()
    this.teamLedger = { runs: new Map(), teams: new Map() }
    this.ambientTick = 0
  }

  /** 只有监控室满载场景会自动推进，其它场景保持静态，保证既有测试可复现。 */
  supportsAmbientEvents(): boolean {
    return this.scenario === 'agent_team_ops' || this.scenario === 'base_stress_30' || this.scenario === 'content_studio'
  }

  nextAmbientEvent(): AssistantEvent | null {
    const next = this.scenario === 'content_studio' ? createMockStudioEvent(this.snapshot, this.ambientTick) : createMockAmbientEvent(this.snapshot, this.ambientTick)
    this.ambientTick += 1
    if (!next) return null
    this.snapshot = next.snapshot
    return next.event
  }

  private get writerKilled(): boolean {
    return this.capabilities.kill_switches.writer
  }

  // ---------- Office 体验面（mock） ----------

  async listMemories(query?: string, tag?: string): Promise<MemoryPage> {
    this.lastRequests.push({ method: 'GET', path: '/v1/office/memories' })
    return this.office.listMemories(query, tag)
  }

  async createMemory(input: MemoryDraft & { idempotencyKey: string }): Promise<MemoryItem> {
    this.lastRequests.push({ method: 'POST', path: '/v1/office/memories', idempotencyKey: input.idempotencyKey })
    return this.office.createMemory(input)
  }

  async updateMemory(input: { memoryRef: string; expectedRevision: number; patch: MemoryPatch; idempotencyKey: string }): Promise<MemoryItem> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/office/memories/${input.memoryRef}`, idempotencyKey: input.idempotencyKey, ifMatch: String(input.expectedRevision) })
    return this.office.updateMemory(input)
  }

  async forgetMemory(input: { memoryRef: string; expectedRevision: number; idempotencyKey: string }): Promise<MemoryItem> {
    this.lastRequests.push({ method: 'POST', path: `/v1/office/memories/${input.memoryRef}/forget`, idempotencyKey: input.idempotencyKey, ifMatch: String(input.expectedRevision) })
    return this.office.forgetMemory(input)
  }

  async listPromptApps(): Promise<PromptAppItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/office/prompt-apps' })
    return this.office.listPromptApps()
  }

  async listPromptAppRuns(appRef?: string): Promise<PromptAppRun[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/office/prompt-app-runs' })
    return this.office.listPromptAppRuns(appRef)
  }

  async createPromptApp(input: { draft: PromptAppDraft; idempotencyKey: string }): Promise<PromptAppItem> {
    this.lastRequests.push({ method: 'POST', path: '/v1/office/prompt-apps', idempotencyKey: input.idempotencyKey })
    return this.office.createPromptApp(input.draft, input.idempotencyKey)
  }

  async runPromptApp(input: { appRef: string; inputs: Record<string, string>; incognito?: boolean; idempotencyKey: string }): Promise<PromptAppRun> {
    this.lastRequests.push({ method: 'POST', path: `/v1/office/prompt-apps/${input.appRef}/runs`, idempotencyKey: input.idempotencyKey })
    return this.office.runPromptApp(input, input.idempotencyKey)
  }

  async exportPromptAppJson(appRef: string): Promise<unknown> {
    this.lastRequests.push({ method: 'GET', path: `/v1/office/prompt-apps/${appRef}/export` })
    return this.office.exportPromptAppJson(appRef)
  }

  async importPromptAppJson(input: { json: unknown; idempotencyKey: string }): Promise<PromptAppImportResult> {
    this.lastRequests.push({ method: 'POST', path: '/v1/office/prompt-apps/import', idempotencyKey: input.idempotencyKey })
    return this.office.importPromptAppJson(input.json, input.idempotencyKey)
  }

  async listPlugins(): Promise<PluginItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/office/plugins' })
    return this.office.listPlugins()
  }

  async togglePlugin(input: { pluginRef: string; enabled: boolean; expectedRevision: number; idempotencyKey: string }): Promise<PluginItem> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/office/plugins/${input.pluginRef}`, idempotencyKey: input.idempotencyKey, ifMatch: String(input.expectedRevision) })
    return this.office.togglePlugin(input)
  }

  async listOfficeArtifacts(): Promise<OfficeArtifactItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/office/artifacts' })
    return this.office.listOfficeArtifacts()
  }

  async getOfficeArtifactSource(artifactRef: string): Promise<string> {
    this.lastRequests.push({ method: 'GET', path: `/v1/office/artifacts/${artifactRef}/source` })
    return this.office.getOfficeArtifactSource(artifactRef)
  }

  async submitOfficeWriteback(input: { artifactRef: string; expectedRevision: number; idempotencyKey: string }): Promise<OfficeWritebackPreview> {
    this.lastRequests.push({ method: 'POST', path: `/v1/office/artifacts/${input.artifactRef}/writeback`, idempotencyKey: input.idempotencyKey, ifMatch: String(input.expectedRevision) })
    return this.office.submitOfficeWriteback(input)
  }

  async startRealtimeVoiceSession(input: { modality: VoiceModality; idempotencyKey: string }): Promise<RealtimeVoiceSession> {
    this.lastRequests.push({ method: 'POST', path: '/v1/office/voice-sessions', idempotencyKey: input.idempotencyKey })
    return this.office.startRealtimeVoiceSession(input.modality, input.idempotencyKey)
  }

  async interruptRealtimeVoiceSession(sessionId: string): Promise<RealtimeVoiceSession> {
    this.lastRequests.push({ method: 'POST', path: `/v1/office/voice-sessions/${sessionId}/interrupt` })
    return this.office.interruptRealtimeVoiceSession(sessionId)
  }

  async listAgentQuestions(thread: ChatThreadRef): Promise<AgentQuestionPrompt[]> {
    this.lastRequests.push({ method: 'GET', path: `/v1/office/agent-questions?thread=${threadParam(thread)}` })
    return this.office.listAgentQuestions(thread)
  }

  async answerAgentQuestion(input: { thread: ChatThreadRef; questionId: string; optionId: string; idempotencyKey: string }): Promise<AgentQuestionPrompt> {
    this.lastRequests.push({ method: 'POST', path: `/v1/office/agent-questions/${input.questionId}/answer`, idempotencyKey: input.idempotencyKey })
    return this.office.answerAgentQuestion(input)
  }

  async getHerdrTerminalProjection(paneRef: string): Promise<HerdrTerminalProjection> {
    this.lastRequests.push({ method: 'GET', path: `/v1/herdr/panes/${paneRef}/screen` })
    return this.showcase?.screen(paneRef) ?? this.office.getHerdrTerminalProjection(paneRef)
  }

  async sendHerdrKey(input: { paneRef: string; key: HerdrKey; idempotencyKey: string }): Promise<HerdrKeyResult> {
    this.lastRequests.push({ method: 'POST', path: `/v1/herdr/panes/${input.paneRef}/keys`, idempotencyKey: input.idempotencyKey })
    return this.showcase?.sendKey(this.snapshot, input.paneRef, input.key, input.idempotencyKey) ?? this.office.sendHerdrKey(input.paneRef, input.key)
  }

  async mutateAgentTeam(mutation: AgentTeamMutation, idempotencyKey: string): Promise<AgentTeamMutationResult> {
    this.lastRequests.push({
      method: mutation.op === 'update' ? 'PATCH' : mutation.op === 'remove_member' ? 'DELETE' : 'POST',
      path: mutation.op === 'create' ? '/v1/agent-teams' : `/v1/agent-teams/${mutation.teamRef}/${mutation.op}`,
      idempotencyKey,
      ifMatch: mutation.op === 'update' ? String(mutation.expectedRevision) : undefined,
    })
    if (!this.capabilities.features.agent_teams) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: 'Control plane does not declare agent_teams.',
        retryable: false,
        recovery: 'upgrade_control_plane',
        correlation_id: 'corr_mock_no_teams',
      })
    }
    const result = applyMockTeamMutation(this.snapshot, mutation, idempotencyKey, this.teamLedger, this.writerKilled)
    this.snapshot = result.snapshot
    if (!result.replayed && 'teamRef' in mutation) this.linkTeamMutation(mutation, result)
    if (!result.replayed && mutation.op === 'dispatch') this.startRunScript(result.runRef)
    return { ...result, snapshot: structuredClone(this.snapshot) }
  }

  /** 与后端联动一致：派发 / 暂停 / 恢复 / 成员变动写进群聊事件行。 */
  private linkTeamMutation(mutation: AgentTeamMutation, result: AgentTeamMutationResult) {
    if (!('teamRef' in mutation)) return
    const thread = { kind: 'team' as const, ref: mutation.teamRef }
    const team = this.snapshot.agent_teams?.find((t) => t.team_ref === mutation.teamRef)
    if (mutation.op === 'dispatch' && result.runRef) {
      const refs = { run_ref: result.runRef, team_ref: mutation.teamRef, bot_ref: team?.lead_bot_ref ?? '' }
      this.hub.postEvent(thread, 'dispatched', `已派给组长：「${mutation.brief?.trim() || '编队派发'}」`, refs)
      if (team?.lead_bot_ref) {
        this.hub.postEvent({ kind: 'bot', ref: team.lead_bot_ref }, 'run_started', '开始处理编队派发的任务。', refs)
      }
    } else if (mutation.op === 'pause') {
      this.hub.postEvent(thread, 'paused', '编队已暂停，新的派发会被拒绝。', { team_ref: mutation.teamRef })
    } else if (mutation.op === 'resume') {
      this.hub.postEvent(thread, 'resumed', '编队已恢复。', { team_ref: mutation.teamRef })
    } else if (mutation.op === 'add_member') {
      this.hub.postEvent(thread, 'member_added', `${mutation.memberRef} 加入了编队。`, { team_ref: mutation.teamRef, bot_ref: mutation.memberRef })
    } else if (mutation.op === 'remove_member') {
      this.hub.postEvent(thread, 'member_removed', `${mutation.memberRef} 离开了编队。`, { team_ref: mutation.teamRef, bot_ref: mutation.memberRef })
    }
  }

  private assertHub(feature: 'bot_chat_history' | 'bot_create') {
    if (!this.capabilities.features[feature]) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: `Control plane does not declare ${feature}.`,
        retryable: false,
        recovery: 'upgrade_control_plane',
        correlation_id: 'corr_mock_no_bot_hub',
      })
    }
    if (this.writerKilled && feature === 'bot_create') {
      throw new TransportClientError({
        code: 'writer_unavailable',
        message: 'Writer kill-switch is active.',
        retryable: false,
        recovery: 'wait_for_operator',
        correlation_id: 'corr_mock_writer_killed',
      })
    }
  }

  private chatPath(thread: ChatThreadRef) {
    return thread.kind === 'bot' ? `/v1/bot-chats/${thread.ref}/messages` : `/v1/agent-teams/${thread.ref}/messages`
  }

  async listChatMessages(thread: ChatThreadRef, afterSeq = 0): Promise<ChatPage> {
    this.lastRequests.push({ method: 'GET', path: this.chatPath(thread) })
    this.assertHub('bot_chat_history')
    return this.showcase?.listMessages(thread, afterSeq) ?? this.hub.list(thread, afterSeq, 200)
  }

  private assertControl(feature: 'message_edit_v1' | 'message_regenerate_v1' | 'thread_fork_v1' | 'side_chat_v1' | 'goal_control_v1') {
    if (this.capabilities.features[feature] !== true) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: `Control plane does not declare ${feature}.`,
        retryable: false,
        recovery: 'upgrade_control_plane',
        correlation_id: `corr_mock_no_${feature}`,
      })
    }
    if (this.writerKilled && feature !== 'side_chat_v1') {
      throw new TransportClientError({
        code: 'writer_unavailable',
        message: 'Writer kill-switch is active.',
        retryable: false,
        recovery: 'wait_for_operator',
        correlation_id: 'corr_mock_writer_killed',
      })
    }
  }

  private controlPath(thread: ChatThreadRef) {
    return `/v1/bot-chats/${thread.kind}:${thread.ref}`
  }

  async editMessage(input: {
    thread: ChatThreadRef
    messageRef: string
    body: string
    expectedSeq?: number
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `${this.controlPath(input.thread)}/messages/${input.messageRef}/edit`, idempotencyKey: input.idempotencyKey })
    this.assertControl('message_edit_v1')
    const res = this.hub.editUser(this.snapshot, input.thread, input, (next) => {
      this.snapshot = next
    })
    this.snapshot = res.snapshot
    return { message: res.message, snapshot: structuredClone(this.snapshot), replayed: res.replayed }
  }

  async regenerateMessage(input: {
    thread: ChatThreadRef
    messageRef: string
    idempotencyKey: string
  }): Promise<{ turnRef: string; retractedMessageRef: string; snapshot: UiSnapshot; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `${this.controlPath(input.thread)}/messages/${input.messageRef}/regenerate`, idempotencyKey: input.idempotencyKey })
    this.assertControl('message_regenerate_v1')
    const res = this.hub.regenerate(this.snapshot, input.thread, input, (next) => {
      this.snapshot = next
    })
    this.snapshot = res.snapshot
    return { ...res, snapshot: structuredClone(this.snapshot) }
  }

  async forkThread(input: {
    botRef: string
    fromMessageRef: string
    displayName?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'POST', path: `${this.controlPath({ kind: 'bot', ref: input.botRef })}/fork`, idempotencyKey: input.idempotencyKey })
    this.assertControl('thread_fork_v1')
    const res = this.hub.fork(this.snapshot, input)
    this.snapshot = res.snapshot
    return { bot: res.bot, snapshot: structuredClone(this.snapshot) }
  }

  /** 演示旁问：只在内存里，答案标 source: 'mock' */
  private sideAnswers = new Map<string, SideChatAnswer>()

  async sideChat(input: { thread: ChatThreadRef; question: string; idempotencyKey: string }): Promise<SideChatAnswer> {
    this.lastRequests.push({ method: 'POST', path: `${this.controlPath(input.thread)}/side-chat`, idempotencyKey: input.idempotencyKey })
    this.assertControl('side_chat_v1')
    const question = input.question.trim()
    if (!question || question.length > MOCK_BOT_LIMITS.max_message_chars) {
      throw new TransportClientError({ code: 'invalid_argument', message: 'Question is empty or too long.', retryable: false, recovery: 'inspect_status', correlation_id: 'corr_mock_side_invalid' })
    }
    const old = this.sideAnswers.get(input.idempotencyKey)
    if (old) {
      if (old.question !== question) {
        throw new TransportClientError({ code: 'idempotency_conflict', message: 'Same key with a different question.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_side_conflict' })
      }
      return { ...old }
    }
    const snippet = question.length > 20 ? `${question.slice(0, 20)}…` : question
    const answer: SideChatAnswer = {
      side_ref: `side_${this.sideAnswers.size + 1}_${Date.now().toString(36)}`,
      question,
      answer: `（演示数据）关于「${snippet}」：这是旁问的示例答复，不会写进主对话。`,
      status: 'done',
      source: 'mock',
      created_at: new Date().toISOString(),
    }
    this.sideAnswers.set(input.idempotencyKey, answer)
    return { ...answer }
  }

  async updateGoal(input: {
    goalRef: string
    expectedRevision: number
    status?: 'paused' | 'active'
    successCriteria?: string
  }): Promise<{ snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/goals/${input.goalRef}`, ifMatch: String(input.expectedRevision) })
    this.assertControl('goal_control_v1')
    const fail = (code: string, message: string, recovery = 'refresh_snapshot'): never => {
      throw new TransportClientError({ code: code as never, message, retryable: code === 'revision_conflict', recovery, correlation_id: `corr_mock_goal_${code}` })
    }
    const goal = this.snapshot.goals.find((g) => g.ref === input.goalRef)
    if (!goal) fail('not_found', 'Goal not found.')
    if (goal!.revision !== input.expectedRevision) fail('revision_conflict', 'Goal revision changed on another surface; refresh before retrying.', 'fetch_latest_and_repreview')
    const criteria = input.successCriteria?.trim()
    if (input.successCriteria !== undefined && (!criteria || criteria.length > 500)) fail('invalid_argument', 'success_criteria is required (1-500 characters).', 'inspect_status')
    if (input.status && (goal!.status === 'completed' || goal!.status === 'cancelled')) fail('goal_closed', 'A completed or cancelled goal cannot be paused or resumed.', 'inspect_status')
    const at = new Date().toISOString()
    const next: GoalItem = { ...goal!, revision: goal!.revision + 1, updated_at: at }
    if (input.status === 'paused' && !next.paused_at) {
      next.paused_at = at
      next.status = 'waiting'
    } else if (input.status === 'active' && next.paused_at) {
      delete next.paused_at
      next.status = 'active'
      next.next_check_at = at
    }
    if (criteria) next.success_criteria = criteria
    this.snapshot = { ...this.snapshot, goals: this.snapshot.goals.map((g) => (g.ref === next.ref ? next : g)) }
    return { snapshot: structuredClone(this.snapshot) }
  }

  async listTeamPlaybooks(): Promise<TeamPlaybookSummary[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/agent-teams/playbooks' })
    return MOCK_TEAM_PLAYBOOKS.map((p) => ({ ...p }))
  }

  async postChatMessage(input: {
    thread: ChatThreadRef
    body: string
    attachments?: string[]
    idempotencyKey: string
  }): Promise<{ message: ChatMessageItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'POST', path: this.chatPath(input.thread), idempotencyKey: input.idempotencyKey, ...(input.attachments?.length ? { attachments: input.attachments } : {}) })
    this.assertHub('bot_chat_history')
    const attachments = [...new Set(input.attachments ?? [])]
    if (attachments.length) {
      this.assertArtifacts('chat_attachments')
      if (attachments.length > MOCK_MAX_MESSAGE_ATTACHMENTS) {
        throw new TransportClientError({ code: 'invalid_argument', message: `一条消息最多带 ${MOCK_MAX_MESSAGE_ATTACHMENTS} 份成果。`, retryable: false, recovery: 'inspect_status', correlation_id: 'corr_mock_attach_many' })
      }
      for (const ref of attachments) if (!this.ledger.hasArtifact(ref)) this.ledger.get(ref, false)
    }
    if (this.writerKilled) {
      throw new TransportClientError({
        code: 'writer_unavailable',
        message: 'Writer kill-switch is active.',
        retryable: false,
        recovery: 'wait_for_operator',
        correlation_id: 'corr_mock_writer_killed',
      })
    }
    if (input.thread.kind === 'bot') {
      const bot = this.snapshot.bots.find((b) => b.bot_ref === input.thread.ref)
      if (bot?.live_owner_state === 'busy') {
        throw new TransportClientError({
          code: 'permission_denied',
          message: 'Target session has an active external CLI owner; competitive takeover is blocked.',
          retryable: false,
          recovery: 'use_gateway_ws_attach',
          correlation_id: 'corr_bot_busy_409',
        })
      }
    } else {
      const team = this.snapshot.agent_teams?.find((t) => t.team_ref === input.thread.ref)
      if (team && team.state !== 'active') {
        throw new TransportClientError({
          code: 'team_paused',
          message: 'Team is paused; messages are not stored.',
          retryable: false,
          recovery: 'resume_team',
          correlation_id: 'corr_mock_team_paused',
        })
      }
    }
    const reply = this.showcase?.post(this.snapshot, input.thread, input.body, attachments, input.idempotencyKey, event => {
      for (const listener of this.hubListeners) listener(event)
    })
    if (reply) return { message: reply, snapshot: structuredClone(this.snapshot) }
    const res = this.hub.postUser(
      this.snapshot,
      input.thread,
      input.body,
      input.idempotencyKey,
      (next) => {
        this.snapshot = next
      },
      { attachments, titleOf: (ref) => this.ledger.title(ref) },
    )
    this.snapshot = res.snapshot
    return { message: res.message, snapshot: structuredClone(this.snapshot) }
  }

  async createBot(input: {
    displayName: string
    job: BotJob
    roleSummary?: string
    idempotencyKey: string
  }): Promise<{ bot: BotProfileItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/bots', idempotencyKey: input.idempotencyKey })
    this.assertHub('bot_create')
    const res = this.hub.createBot(this.snapshot, input)
    this.snapshot = res.snapshot
    return { bot: res.bot, snapshot: structuredClone(this.snapshot) }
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
    this.lastRequests.push({
      method: 'PATCH',
      path: `/v1/bots/${input.botRef}`,
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
    })
    this.assertHub('bot_create')
    const modelRef = input.appearance?.model_ref
    if (modelRef) {
      this.assertArtifacts('artifacts')
      // 与控制面一致：别人的或不存在的 → 404，不是模型 → 400
      if (this.ledger.kindOf(modelRef) !== 'model') {
        if (!this.ledger.hasArtifact(modelRef)) this.ledger.get(modelRef, false)
        throw new TransportClientError({ code: 'invalid_argument', message: 'appearance: model_ref must reference a kind=model artifact.', retryable: false, recovery: 'inspect_status', correlation_id: 'corr_mock_model_kind' })
      }
    }
    const res = this.hub.updateBot(this.snapshot, input)
    this.snapshot = res.snapshot
    return { bot: res.bot, snapshot: structuredClone(this.snapshot) }
  }

  async spawnSubagent(input: {
    parentRunRef: string
    brief?: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot; runRef: string; replayed: boolean }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/v1/runs/${input.parentRunRef}/subagents`,
      idempotencyKey: input.idempotencyKey,
    })
    const result = applyMockSpawnSubagent(
      this.snapshot,
      input.parentRunRef,
      input.brief,
      input.idempotencyKey,
      this.teamLedger,
      this.writerKilled,
    )
    // 从界面派的子 Agent：调度者是你（不是父 Run 的 Bot）
    this.snapshot = result.replayed
      ? result.snapshot
      : { ...result.snapshot, runs: result.snapshot.runs.map((r) => (r.ref === result.runRef ? { ...r, dispatched_by: { kind: 'user' as const } } : r)) }
    const parent = this.snapshot.runs.find((r) => r.ref === input.parentRunRef)
    if (!result.replayed && parent?.team_ref) {
      const refs = { run_ref: result.runRef, team_ref: parent.team_ref }
      this.hub.postEvent({ kind: 'team', ref: parent.team_ref }, 'handoff', `正在询问 subagent：${input.brief?.trim() || '拆出的子任务'}…`, refs)
      this.hub.postEvent({ kind: 'team', ref: parent.team_ref }, 'subagent_spawned', '派生了一个子任务。', refs)
    }
    if (!result.replayed) this.startRunScript(result.runRef)
    return { ...result, snapshot: structuredClone(this.snapshot) }
  }

  async stopRun(input: { runRef: string; idempotencyKey: string }): Promise<{ snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'POST', path: `/v1/runs/${input.runRef}/stop`, idempotencyKey: input.idempotencyKey })
    this.snapshot = applyMockStopRun(this.snapshot, input.runRef, this.writerKilled)
    const run = this.snapshot.runs.find((r) => r.ref === input.runRef)
    if (run) this.ledger.halt(input.runRef, run, this.emitArtifactEvent)
    this.snapshot = this.ledger.decorate(this.snapshot)
    this.noteRunStatus(input.runRef)
    return { snapshot: structuredClone(this.snapshot) }
  }

  // ---------- assistant.runtime.v1 / todo.v1 / connector.v1（mock） ----------

  private assertFeature(feature: 'runtimes' | 'slash_commands' | 'todos' | 'connectors' | 'todo_tags' | 'todo_projects' | 'todo_subtasks' | 'todo_schedule' | 'todo_props' | 'todo_breakdown' | 'todo_view_describe', write = false) {
    if (!this.capabilities.features[feature]) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: `Control plane does not declare ${feature}.`,
        retryable: false,
        recovery: 'upgrade_control_plane',
        correlation_id: `corr_mock_no_${feature}`,
      })
    }
    if (write && this.writerKilled) {
      throw new TransportClientError({
        code: 'writer_unavailable',
        message: 'Writer kill-switch is active.',
        retryable: false,
        recovery: 'wait_for_operator',
        correlation_id: 'corr_mock_writer_killed',
      })
    }
  }

  /** 待办写入后同步到快照（未结束全部 + 最近 50 条已结束） */
  private syncTodos() {
    this.snapshot = { ...this.snapshot, todos: this.todoLedger.snapshotTodos(this.snapshot.device_locked) }
  }

  private emitTodo(type: 'todo.created' | 'todo.updated' | 'todo.deleted', todo: { todo_ref: string; revision?: number; run_ref?: string }) {
    this.syncTodos()
    const event = {
      schema: 'assistant.event.v1',
      event_id: `evt_todo_${todo.todo_ref}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      event_type: type,
      aggregate_ref: todo.todo_ref,
      aggregate_revision: todo.revision ?? 0,
      source: 'product',
      occurred_at: new Date().toISOString(),
      cursor: `cur_todo_${todo.todo_ref}`,
      correlation: { todo_ref: todo.todo_ref, owner_ref: 'yeisme', ...(todo.run_ref ? { run_ref: todo.run_ref } : {}) },
      data: {},
    } as unknown as AssistantEvent
    for (const l of this.hubListeners) l(event)
  }

  private runtimeOf(thread: ChatThreadRef): string {
    if (thread.kind === 'bot') return this.snapshot.bots.find((b) => b.bot_ref === thread.ref)?.runtime_ref ?? 'rt_fake'
    return 'rt_fake'
  }

  private assertThread(thread: ChatThreadRef) {
    const exists =
      thread.kind === 'bot'
        ? this.snapshot.bots.some((b) => b.bot_ref === thread.ref)
        : (this.snapshot.agent_teams ?? []).some((t) => t.team_ref === thread.ref)
    if (!exists) {
      throw new TransportClientError({ code: 'not_found' as never, message: 'Thread not found.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_thread' })
    }
  }

  async listRuntimes(): Promise<RuntimeItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/runtimes' })
    this.assertFeature('runtimes')
    const runtimes = mockRuntimes()
    if (!this.showcase) return runtimes
    return [...runtimes.filter(r => !ACP_SHOWCASE_AGENTS.some(a => a.runtime_ref === r.runtime_ref)), ...ACP_SHOWCASE_AGENTS.map(a => ({
      schema: 'assistant.runtime.v1' as const, runtime_ref: a.runtime_ref, display_name: a.display_name, kind: runtimes.find(r => r.runtime_ref === a.runtime_ref)?.kind ?? 'unsupported' as const,
      state: 'ready' as const, detail: 'ACP · 模拟会话', available_commands: [], updated_at: this.snapshot.generated_at,
    }))]
  }

  async listThreadCommands(thread: ChatThreadRef): Promise<ThreadCommandsItem> {
    this.lastRequests.push({ method: 'GET', path: `/v1/bot-chats/${threadParam(thread)}/commands` })
    this.assertFeature('slash_commands')
    this.assertThread(thread)
    return mockThreadCommands(thread, this.runtimeOf(thread))
  }

  private activeRunsOf(thread: ChatThreadRef | null) {
    const live = new Set(['accepted', 'running', 'waiting_approval'])
    const todoRuns = new Set(this.todoLedger.list({}, false).filter((t) => thread && t.assignee?.kind === thread.kind && t.assignee.ref === thread.ref).map((t) => t.run_ref))
    return this.snapshot.runs.filter(
      (r) => live.has(r.status) && (!thread || (thread.kind === 'team' ? r.team_ref === thread.ref : todoRuns.has(r.ref))),
    )
  }

  async runChatCommand(input: { thread: ChatThreadRef; name: string; args?: string; confirmDigest?: string; idempotencyKey: string }): Promise<ChatCommandResult> {
    const path = `/v1/bot-chats/${threadParam(input.thread)}/commands`
    this.lastRequests.push({ method: 'POST', path, idempotencyKey: input.idempotencyKey })
    this.assertFeature('slash_commands', true)
    this.assertThread(input.thread)
    const name = input.name.replace(/^\//, '').trim()
    const args = (input.args ?? '').trim()
    const digest = JSON.stringify([threadParam(input.thread), name, args])
    const prev = this.commandLedger.get(input.idempotencyKey)
    if (prev) {
      if (prev.digest !== digest) {
        throw new TransportClientError({ code: 'idempotency_conflict' as never, message: 'Idempotency-Key reused with different payload.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_cmd_conflict' })
      }
      return { ...prev.result, replayed: true } as ChatCommandResult
    }
    const cmd = mockThreadCommands(input.thread, this.runtimeOf(input.thread)).commands.find((c) => c.name === name)
    const expected = `cfd_${name}_${input.thread.ref}`
    if (cmd?.danger && input.confirmDigest !== expected) {
      return { status: 'needs_confirmation', confirmDigest: expected, notice: '这会停止你名下所有正在跑的任务，逐条给结果。确认后再执行。' }
    }
    let status: CommandStatus = 'done'
    let text = ''
    let runRef: string | undefined
    const assignee = { kind: input.thread.kind, ref: input.thread.ref }
    if (!cmd) [status, text] = ['rejected', `没有 /${name} 这个命令。`]
    else if (cmd.scope === 'client') [status, text] = ['rejected', `/${name} 只在输入框里生效。`]
    else if (name === 'status') {
      const runs = this.activeRunsOf(input.thread)
      text = `运行时：${this.runtimeOf(input.thread)}；正在跑 ${runs.length} 个任务；未结束待办 ${this.todoLedger.list({}, false).filter((t) => t.status !== 'done' && t.status !== 'cancelled').length} 条。`
    } else if (name === 'todo' || name === 'dispatch') {
      if (!args) [status, text] = ['rejected', name === 'todo' ? '要写待办标题，例如 /todo 周五交周报' : '要写要做的事，例如 /dispatch 整理纪要']
      else {
        const { todo } = this.todoLedger.create({ title: args, assignee }, `cmd:${input.idempotencyKey}`, { source: 'bot' })
        this.emitTodo('todo.created', todo)
        if (name === 'todo') text = `已新建待办「${todo.title}」。`
        else {
          const res = this.dispatchTodoNow(todo.todo_ref, `cmd:${input.idempotencyKey}`)
          ;[status, text, runRef] = ['accepted', `已开工「${todo.title}」：开工 ≠ 完成，结束后等你确认。`, res.runRef]
        }
      }
    } else if (name === 'goal') {
      if (!args) [status, text] = ['rejected', '要写目标标题。']
      else {
        await this.createGoal({ title: args, successCriteria: '由你确认完成', idempotencyKey: `cmd:${input.idempotencyKey}` })
        text = `已新建目标「${args}」。`
      }
    } else if (name === 'artifacts') {
      text = `最近有 ${this.snapshot.artifacts_recent.length} 份成果。`
    } else if (name === 'stop' || name === 'stop-all') {
      const runs = this.activeRunsOf(name === 'stop' ? input.thread : null)
      for (const r of runs) await this.stopRun({ runRef: r.ref, idempotencyKey: `cmd:${input.idempotencyKey}:${r.ref}` })
      text = runs.length ? `已停止 ${runs.length} 个任务：${runs.map((r) => r.ref).join('、')}。` : '没有正在跑的任务。'
    } else {
      const fn = FAKE_RESULTS[name]
      const out = fn ? fn(args) : { status: 'rejected' as const, text: `运行时不支持 /${name}。` }
      ;[status, text] = [out.status, out.text]
    }
    const message = this.hub.postCommand(input.thread, { name, ...(args ? { args } : {}), status, ...(runRef ? { run_ref: runRef } : {}) }, text)
    const result: ChatCommandResult = { status, text, runRef, message, replayed: false }
    this.commandLedger.set(input.idempotencyKey, { digest, result })
    return structuredClone(result)
  }

  async listTodos(query: { status?: string; assignee?: string; tag?: string } = {}): Promise<TodoItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/todos' })
    if (query.tag) this.assertFeature('todo_tags')
    this.assertFeature('todos')
    return this.todoLedger.list(query, this.snapshot.device_locked)
  }

  async createTodo(input: { draft: TodoDraft; idempotencyKey: string }): Promise<TodoItem> {
    this.lastRequests.push({ method: 'POST', path: '/v1/todos', idempotencyKey: input.idempotencyKey })
    this.assertFeature('todos', true)
    if (input.draft.tags?.length) this.assertFeature('todo_tags', true)
    this.assertV2Fields(input.draft)
    const { todo, replayed } = this.todoLedger.create(input.draft, input.idempotencyKey)
    if (!replayed) this.emitTodo('todo.created', todo)
    return todo
  }

  async updateTodo(input: { todoRef: string; expectedRevision: number; patch: TodoDraft }): Promise<TodoItem> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/todos/${input.todoRef}`, ifMatch: String(input.expectedRevision) })
    this.assertFeature('todos', true)
    if (input.patch.tags !== undefined) this.assertFeature('todo_tags', true)
    this.assertV2Fields(input.patch)
    const todo = this.todoLedger.update(input.todoRef, input.patch, String(input.expectedRevision))
    this.emitTodo('todo.updated', todo)
    return this.todoLedger.get(todo.todo_ref, this.snapshot.device_locked)
  }

  async deleteTodo(input: { todoRef: string; expectedRevision: number }): Promise<void> {
    this.lastRequests.push({ method: 'DELETE', path: `/v1/todos/${input.todoRef}`, ifMatch: String(input.expectedRevision) })
    this.assertFeature('todos', true)
    this.todoLedger.remove(input.todoRef, String(input.expectedRevision))
    this.emitTodo('todo.deleted', { todo_ref: input.todoRef })
  }

  async actOnTodo(input: { todoRef: string; action: TodoAction; expectedRevision?: number }): Promise<TodoItem> {
    const ifMatch = input.expectedRevision === undefined ? undefined : String(input.expectedRevision)
    this.lastRequests.push({ method: 'POST', path: `/v1/todos/${input.todoRef}/${input.action}`, ifMatch })
    this.assertFeature('todos', true)
    const todo = this.todoLedger.act(input.todoRef, input.action, ifMatch)
    this.emitTodo('todo.updated', todo)
    return this.todoLedger.get(todo.todo_ref, this.snapshot.device_locked)
  }

  /** 与控制面一致：编队走编队派发；Bot 新建一条 todo_dispatch Run；Goal 只取待办或编队自带的 */
  private dispatchTodoNow(todoRef: string, key: string) {
    const res = this.todoLedger.dispatch(todoRef, key, (t, k) => {
      if (t.assignee?.kind === 'team') {
        const mutation = { op: 'dispatch' as const, teamRef: t.assignee.ref ?? '', brief: t.title, goalRef: t.goal_ref }
        const out = applyMockTeamMutation(this.snapshot, mutation, `todo:${k}`, this.teamLedger, this.writerKilled)
        this.snapshot = out.snapshot
        if (!out.replayed) this.linkTeamMutation(mutation, out)
        const run = this.snapshot.runs.find((r) => r.ref === out.runRef)
        this.startRunScript(out.runRef)
        return { runRef: out.runRef ?? '', goalRef: run?.goal_ref ?? '' }
      }
      const goalRef = t.goal_ref ?? this.snapshot.goals[0]?.ref ?? ''
      const nowIso = new Date().toISOString()
      const run: ProductRunItem = {
        ref: `run_todo_${k.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`,
        owner_ref: 'yeisme',
        goal_ref: goalRef,
        role: 'lead',
        status: 'accepted',
        trigger: 'todo_dispatch',
        spawned_by: 'todo_dispatch',
        ...(t.assignee?.kind === 'bot' && t.assignee.ref ? { bot_ref: t.assignee.ref } : {}),
        dispatched_by: { kind: 'todo', ref: t.todo_ref },
        session_authority: 'personal_assistant_api_session',
        idempotency_key: k,
        summary: `${t.title} · 已交给 ${t.assignee?.ref}（开工 ≠ 完成）。`,
        revision: 1,
        depth: 0,
        created_at: nowIso,
        updated_at: nowIso,
      }
      this.snapshot = { ...this.snapshot, runs: [...this.snapshot.runs, run] }
      if (t.assignee?.ref) this.hub.postEvent({ kind: 'bot', ref: t.assignee.ref }, 'run_started', `开始处理待办「${t.title}」。`, { run_ref: run.ref, goal_ref: goalRef })
      this.startRunScript(run.ref)
      return { runRef: run.ref, goalRef }
    })
    if (!res.replayed) this.emitTodo('todo.updated', { ...res.todo, run_ref: res.runRef })
    return res
  }

  async dispatchTodo(input: { todoRef: string; idempotencyKey: string }): Promise<{ todo: TodoItem; runRef: string; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `/v1/todos/${input.todoRef}/dispatch`, idempotencyKey: input.idempotencyKey })
    this.assertFeature('todos', true)
    const res = this.dispatchTodoNow(input.todoRef, input.idempotencyKey)
    return { ...res, todo: this.todoLedger.get(res.todo.todo_ref, this.snapshot.device_locked) }
  }

  private assertV2Fields(d: TodoDraft) {
    if (d.project_ref !== undefined || d.section_ref !== undefined) this.assertFeature('todo_projects', true)
    if (d.parent_ref !== undefined) this.assertFeature('todo_subtasks', true)
    if (d.start_at !== undefined) this.assertFeature('todo_schedule', true)
    if (d.props !== undefined) this.assertFeature('todo_props', true)
  }

  async listTodoProjects(): Promise<TodoProject[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/todo-projects' })
    this.assertFeature('todo_projects')
    return this.todoLedger.listProjects()
  }

  async createTodoProject(input: { draft: TodoProjectDraft; idempotencyKey: string }): Promise<TodoProject> {
    this.lastRequests.push({ method: 'POST', path: '/v1/todo-projects', idempotencyKey: input.idempotencyKey })
    this.assertFeature('todo_projects', true)
    const p = this.todoLedger.createProject(input.draft, input.idempotencyKey)
    return p
  }

  async updateTodoProject(input: { projectRef: string; expectedRevision: number; patch: TodoProjectDraft }): Promise<TodoProject> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/todo-projects/${input.projectRef}`, ifMatch: String(input.expectedRevision) })
    this.assertFeature('todo_projects', true)
    return this.todoLedger.updateProject(input.projectRef, input.patch, String(input.expectedRevision))
  }

  async deleteTodoProject(input: { projectRef: string; expectedRevision: number }): Promise<void> {
    this.lastRequests.push({ method: 'DELETE', path: `/v1/todo-projects/${input.projectRef}`, ifMatch: String(input.expectedRevision) })
    this.assertFeature('todo_projects', true)
    const moved = this.todoLedger.removeProject(input.projectRef, String(input.expectedRevision))
    for (const t of moved) this.emitTodo('todo.updated', t)
  }

  async breakdownTodo(input: { todoRef: string; hint?: string }): Promise<TodoBreakdownProposal> {
    this.lastRequests.push({ method: 'POST', path: `/v1/todos/${input.todoRef}/breakdown` })
    this.assertFeature('todo_breakdown')
    return this.todoLedger.breakdown(input.todoRef, input.hint)
  }

  async describeTaskView(input: { text: string }): Promise<TodoViewProposal> {
    this.lastRequests.push({ method: 'POST', path: '/v1/todo-views:describe' })
    this.assertFeature('todo_view_describe')
    const todos = this.todoLedger.snapshotTodos(false)
    // 模拟助手：与客户端本机理解同一套关键词规则，但能认出 Bot / 小组名字
    return normalizeViewProposal(
      describeView(input.text, {
        assignees: [
          ...this.snapshot.bots.map((b) => ({ key: `bot:${b.bot_ref}`, name: b.display_name.replace(/\s*\(.*\)$/, '') })),
          ...(this.snapshot.agent_teams ?? []).map((t) => ({ key: `team:${t.team_ref}`, name: t.display_name })),
        ],
        projects: this.todoLedger.listProjects().map((p) => ({ ref: p.project_ref, name: p.name })),
        tags: [...new Set(todos.flatMap((t) => t.tags))],
      }),
    )
  }

  // ---------- 决策项 / 审计（mock） ----------

  async listProposals(query: { status?: string } = {}): Promise<ProposalItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/proposals' })
    return this.audit.listProposals(query.status)
  }

  async decideProposal(input: { proposalRef: string; kind: DecisionKind; optionId?: string; reason?: string; expectedRevision: number; idempotencyKey: string }): Promise<{ proposal: ProposalItem; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `/v1/proposals/${input.proposalRef}/decision`, idempotencyKey: input.idempotencyKey, ifMatch: String(input.expectedRevision) })
    if (this.writerKilled) throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    const res = this.audit.decide(input)
    this.snapshot = this.audit.decorate(this.snapshot)
    return res
  }

  async decideRunApproval(input: { approvalRef: string; decision: 'approve' | 'deny'; feedback?: string; idempotencyKey: string }): Promise<RunApprovalItem> {
    this.lastRequests.push({ method: 'POST', path: `/v1/approvals/${input.approvalRef}`, idempotencyKey: input.idempotencyKey })
    if (this.writerKilled) throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    const res = this.audit.decideApproval(input)
    if (this.showcase && input.approvalRef === this.showcase.migrationApproval.approval_ref) {
      this.showcase.settleMigration(this.snapshot, input.decision === 'approve', res.updated_at)
    }
    this.snapshot = this.audit.decorate(this.snapshot)
    return res
  }

  async listAudit(query: AuditQuery = {}): Promise<AuditPage> {
    this.lastRequests.push({ method: 'GET', path: `/v1/audit${auditQueryString(query)}` })
    return this.audit.query(query)
  }

  // ---------- 用量账本与路由规则（mock） ----------

  async listUsage(query: { since?: string } = {}): Promise<{ entries: UsageEntry[] }> {
    this.lastRequests.push({ method: 'GET', path: `/v1/usage${query.since ? `?since=${query.since}` : ''}` })
    return { entries: this.usage.list(query.since) }
  }

  async listRoutePolicies(): Promise<{ policies: RoutePolicy[] }> {
    this.lastRequests.push({ method: 'GET', path: '/v1/route-policies' })
    return { policies: this.usage.listPolicies() }
  }

  async updateRoutePolicy(ref: string, patch: RoutePolicyPatch, opts: { expectedRevision: number }): Promise<RoutePolicy> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/route-policies/${ref}`, ifMatch: String(opts.expectedRevision) })
    if (this.writerKilled) throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    return this.usage.update(ref, patch, opts.expectedRevision)
  }

  async reorderRoutePolicies(order: { ref: string; expectedRevision: number }[]): Promise<{ policies: RoutePolicy[] }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/route-policies/reorder' })
    if (this.writerKilled) throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    return { policies: this.usage.reorder(order) }
  }

  // ---------- 统计、Skills、MCP、Bot 工具、连接器接入（mock） ----------

  private assertWritable() {
    if (this.writerKilled) throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
  }

  async getStatsRollup(): Promise<StatsRollup> {
    this.lastRequests.push({ method: 'GET', path: '/v1/stats/rollup' })
    const connectors = this.capabilities.features.connectors ? await this.listConnectors() : []
    return this.tooling.rollup(this.snapshot, connectors)
  }

  async listSkills(): Promise<{ skills: SkillItem[] }> {
    this.lastRequests.push({ method: 'GET', path: '/v1/skills' })
    return { skills: this.tooling.listSkills() }
  }

  async setSkillState(ref: string, state: 'enabled' | 'disabled', opts: { expectedRevision: number }): Promise<SkillItem> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/skills/${ref}`, ifMatch: String(opts.expectedRevision) })
    this.assertWritable()
    return this.tooling.setSkillState(ref, state, opts.expectedRevision)
  }

  async listMcpServers(): Promise<{ servers: McpServerItem[] }> {
    this.lastRequests.push({ method: 'GET', path: '/v1/mcp-servers' })
    return { servers: this.tooling.listServers() }
  }

  async setMcpServerEnabled(ref: string, enabled: boolean, opts: { expectedRevision: number }): Promise<McpServerItem> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/mcp-servers/${ref}`, ifMatch: String(opts.expectedRevision) })
    this.assertWritable()
    return this.tooling.setServerEnabled(ref, enabled, opts.expectedRevision)
  }

  async probeMcpServer(ref: string): Promise<McpServerItem> {
    this.lastRequests.push({ method: 'POST', path: `/v1/mcp-servers/${ref}/probe` })
    return this.tooling.probeServer(ref)
  }

  async addMcpServer(draft: McpServerDraft, opts: { idempotencyKey: string }): Promise<McpServerItem> {
    this.lastRequests.push({ method: 'POST', path: '/v1/mcp-servers', idempotencyKey: opts.idempotencyKey })
    this.assertWritable()
    return this.tooling.addServer(draft)
  }

  async getBotToolPolicy(botRef: string): Promise<BotToolPolicy> {
    this.lastRequests.push({ method: 'GET', path: `/v1/bots/${botRef}/tools` })
    return this.tooling.policyFor(this.snapshot, botRef)
  }

  async updateBotToolPolicy(botRef: string, patch: BotToolPolicyPatch, opts: { expectedRevision: number; by?: 'user' | 'agent' }): Promise<BotToolPolicy> {
    this.lastRequests.push({ method: 'PATCH', path: `/v1/bots/${botRef}/tools`, ifMatch: String(opts.expectedRevision) })
    this.assertWritable()
    return this.tooling.updatePolicy(this.snapshot, botRef, patch, opts.expectedRevision, opts.by)
  }

  async suggestBotToolPolicy(botRef: string): Promise<BotToolPolicyPatch> {
    this.lastRequests.push({ method: 'POST', path: `/v1/bots/${botRef}/tools/suggest` })
    this.tooling.policyFor(this.snapshot, botRef)
    return this.tooling.agentSuggest(this.snapshot, botRef)
  }

  async listConnectorFrameworks(): Promise<{ frameworks: ConnectorFramework[] }> {
    this.lastRequests.push({ method: 'GET', path: '/v1/connector-frameworks' })
    return { frameworks: this.tooling.listFrameworks() }
  }

  async createConnector(draft: ConnectorDraft, opts: { idempotencyKey: string }): Promise<ConnectorItem> {
    this.lastRequests.push({ method: 'POST', path: '/v1/connectors', idempotencyKey: opts.idempotencyKey })
    this.assertWritable()
    return this.tooling.createConnector(draft)
  }

  async removeConnector(ref: string): Promise<void> {
    this.lastRequests.push({ method: 'DELETE', path: `/v1/connectors/${ref}` })
    this.assertWritable()
    this.tooling.removeConnector(ref)
  }

  // ---------- herdr / worktree / checkpoint / triage（mock） ----------

  private assertSessionsFeature(feature: 'attention_triage' | 'worktrees' | 'checkpoints' | 'herdr_core', write = false) {
    if (!this.capabilities.features[feature]) {
      throw new TransportClientError({ code: 'capability_missing' as never, message: `Capability ${feature} is not declared.`, retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_capability' })
    }
    if (write && this.writerKilled) {
      throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    }
  }

  private notFound(what: string): never {
    throw new TransportClientError({ code: 'not_found' as never, message: `${what} not found.`, retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_not_found' })
  }

  async settleTriage(input: { kind: TriageTargetKind; ref: string; settled: boolean }): Promise<TriageState> {
    this.lastRequests.push({ method: 'POST', path: `/v1/triage/${input.kind}/${input.ref}/settle` })
    this.assertSessionsFeature('attention_triage', true)
    if (!this.sessions.has(this.snapshot, input.kind, input.ref)) this.notFound('Triage target')
    const st = this.sessions.settle(this.snapshot, input.kind, input.ref, input.settled)
    this.snapshot = this.sessions.decorate(this.snapshot)
    return st
  }

  async snoozeTriage(input: { kind: TriageTargetKind; ref: string; minutes?: number; until?: string | null }): Promise<TriageState> {
    this.lastRequests.push({ method: 'POST', path: `/v1/triage/${input.kind}/${input.ref}/snooze` })
    this.assertSessionsFeature('attention_triage', true)
    if (!this.sessions.has(this.snapshot, input.kind, input.ref)) this.notFound('Triage target')
    const until = input.until ? new Date(input.until).toISOString() : input.minutes && input.minutes > 0 ? new Date(Date.now() + input.minutes * 60_000).toISOString() : undefined
    const st = this.sessions.snooze(this.snapshot, input.kind, input.ref, until)
    this.snapshot = this.sessions.decorate(this.snapshot)
    return st
  }

  async steerRun(input: { runRef: string; message: string; idempotencyKey: string }): Promise<{ replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `/v1/runs/${input.runRef}/steer`, idempotencyKey: input.idempotencyKey })
    this.assertSessionsFeature('herdr_core', true)
    if (this.steerKeys.has(input.idempotencyKey)) return { replayed: true }
    const run = this.snapshot.runs.find((r) => r.ref === input.runRef)
    if (!run) this.notFound('Run')
    if (run.status === 'reconcile_required' || run.status === 'unknown') {
      throw new TransportClientError({ code: 'reconcile_required' as never, message: 'Run is in unknown state; reconcile before steering.', retryable: false, recovery: 'reconcile', correlation_id: 'corr_mock_steer' })
    }
    if (!['accepted', 'running', 'waiting_approval'].includes(run.status)) {
      throw new TransportClientError({ code: 'run_not_active' as never, message: 'Cannot steer a terminal run.', retryable: false, recovery: 'refresh_snapshot', correlation_id: 'corr_mock_steer' })
    }
    this.steerKeys.set(input.idempotencyKey, true)
    const turn = (run.turn_seq ?? 1) + 1
    this.snapshot = {
      ...this.snapshot,
      runs: this.snapshot.runs.map((r) =>
        r.ref === run.ref ? { ...r, turn_seq: turn, status: 'running', revision: r.revision + 1, summary: `已接收引导 (#${turn})：${input.message.trim().slice(0, 100)}`, updated_at: new Date().toISOString() } : r,
      ),
    }
    return { replayed: false }
  }

  async waitRun(input: { runRef: string; mode?: 'self' | 'children_any' | 'children_all' }): Promise<Record<string, unknown>> {
    this.lastRequests.push({ method: 'POST', path: `/v1/runs/${input.runRef}/wait` })
    this.assertSessionsFeature('herdr_core')
    const run = this.snapshot.runs.find((r) => r.ref === input.runRef)
    if (!run) this.notFound('Run')
    return { run_ref: run.ref, mode: input.mode ?? 'self', status: run.status }
  }

  async listWorktrees(): Promise<WorktreeLeaseItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/worktrees' })
    this.assertSessionsFeature('worktrees')
    return this.sessions.listWorktrees()
  }

  async createWorktree(input: { branch: string; workspaceRef?: string; baseBranch?: string; writerRunRef?: string; teamRef?: string; idempotencyKey: string }): Promise<{ worktree: WorktreeLeaseItem; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/worktrees', idempotencyKey: input.idempotencyKey })
    this.assertSessionsFeature('worktrees', true)
    if (!/^[a-zA-Z0-9._/-]{1,120}$/.test(input.branch) || input.branch.includes('..')) {
      throw new TransportClientError({ code: 'invalid_argument', message: 'Valid branch name is required.', retryable: false, recovery: 'check_input', correlation_id: 'corr_mock_wt' })
    }
    const ref = `wt_mock_${input.idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`
    const existing = this.sessions.listWorktrees().find((w) => w.worktree_ref === ref)
    if (existing) return { worktree: existing, replayed: true }
    const worktree = normalizeWorktree({
      worktree_ref: ref,
      workspace_ref: input.workspaceRef ?? 'ws_personal_assistant',
      repo_name: 'personal-assistant',
      branch: input.branch,
      base_branch: input.baseBranch ?? 'develop',
      worktree_path_label: `~/.herdr/worktrees/personal-assistant/${input.branch}`,
      lease_status: 'active',
      active_writer_run_ref: input.writerRunRef,
      readonly_run_refs: [],
      team_ref: input.teamRef,
      revision: 1,
      updated_at: new Date().toISOString(),
    })
    this.sessions.addWorktree(worktree)
    this.snapshot = this.sessions.decorate(this.snapshot)
    return { worktree, replayed: false }
  }

  async listAcpSessions() {
    this.lastRequests.push({ method: 'GET', path: '/v1/runtimes/acp/sessions' })
    return this.showcase?.listAcpSessions() ?? []
  }

  async restartAcpSession(sessionId: string) {
    this.lastRequests.push({ method: 'POST', path: '/v1/runtimes/acp/sessions/' + encodeURIComponent(sessionId) + '/restart' })
    if (!this.showcase) this.notFound('ACP session')
    return this.showcase.restartAcpSession(sessionId)
  }

  async listKernelRuns() {
    this.lastRequests.push({ method: 'GET', path: '/v1/kernel/runs' })
    return this.showcase?.listKernelRuns() ?? []
  }

  async listRunCheckpoints(runRef: string): Promise<RunCheckpointList> {
    this.lastRequests.push({ method: 'GET', path: `/v1/runs/${runRef}/checkpoints` })
    this.assertSessionsFeature('checkpoints')
    const run = this.snapshot.runs.find((r) => r.ref === runRef)
    if (!run) this.notFound('Run')
    return { run_ref: runRef, worktree_ref: run.worktree_ref, checkpoints: structuredClone(this.sessions.checkpointsFor(runRef)) }
  }

  async createRunCheckpoint(input: { runRef: string; label?: string; changedFiles?: string[]; insertions?: number; deletions?: number; idempotencyKey: string }): Promise<{ checkpoint: CheckpointItemView; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: `/v1/runs/${input.runRef}/checkpoints`, idempotencyKey: input.idempotencyKey })
    this.assertSessionsFeature('checkpoints', true)
    const run = this.snapshot.runs.find((r) => r.ref === input.runRef)
    if (!run || !run.worktree_ref) this.notFound('Run worktree')
    const ref = `chk_mock_${input.idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`
    const existing = this.sessions.findCheckpoint(ref)
    if (existing) return { checkpoint: existing, replayed: true }
    const seq = this.sessions.checkpointsFor(run.ref).length + 1
    const files = input.changedFiles ?? []
    const ins = input.insertions ?? 0
    const del = input.deletions ?? 0
    const checkpoint = normalizeCheckpoint({
      checkpoint_ref: ref,
      run_ref: run.ref,
      worktree_ref: run.worktree_ref,
      seq,
      git_ref: `refs/pa/checkpoints/${run.ref}/${seq}`,
      label: input.label ?? `Turn #${seq} checkpoint`,
      diff_summary: { changed_files: files, insertions: ins, deletions: del, summary_text: `${files.length} file(s) changed (+${ins} -${del})` },
      created_at: new Date().toISOString(),
    })
    this.sessions.addCheckpoint(checkpoint)
    this.snapshot = this.sessions.decorate(this.snapshot)
    return { checkpoint, replayed: false }
  }

  async restoreCheckpoint(input: { checkpointRef: string; confirmDigest?: string; idempotencyKey: string }): Promise<RestoreCheckpointResult> {
    this.lastRequests.push({ method: 'POST', path: `/v1/checkpoints/${input.checkpointRef}/restore`, idempotencyKey: input.idempotencyKey })
    this.assertSessionsFeature('checkpoints', true)
    const chk = this.sessions.findCheckpoint(input.checkpointRef)
    if (!chk) this.notFound('Checkpoint')
    const digest = `dg_restore_${chk.checkpoint_ref}`
    if (input.confirmDigest !== digest) {
      return { status: 'needs_confirmation', confirmDigest: digest, notice: `恢复 Checkpoint (${chk.git_ref}) 会重置工作区未提交文件，请携带 confirm_digest 确认。` }
    }
    const worktree = this.sessions.restore(chk.checkpoint_ref)
    this.snapshot = this.sessions.decorate(this.snapshot)
    return { status: 'restored', checkpoint: chk, worktree }
  }

  async listConnectors(): Promise<ConnectorItem[]> {
    this.lastRequests.push({ method: 'GET', path: '/v1/connectors' })
    this.assertFeature('connectors')
    return [...mockConnectors(this.connectorMessages.at(-1)?.created_at), ...this.tooling.createdConnectors()]
  }

  async probeConnector(connectorRef: string): Promise<ConnectorItem> {
    this.lastRequests.push({ method: 'POST', path: `/v1/connectors/${connectorRef}/probe` })
    const found = (await this.listConnectors()).find((c) => c.connector_ref === connectorRef)
    if (!found) {
      throw new TransportClientError({ code: 'not_found' as never, message: 'Connector not found.', retryable: false, recovery: 'inspect_status', correlation_id: 'corr_mock_connector' })
    }
    return found
  }

  private postConnectorMessage(author: { kind: 'user' | 'external'; ref?: string }, body: string): ChatMessageItem {
    const message = normalizeChatMessage({
      schema: 'assistant.chat_message.v1',
      message_ref: `msg_cn_${this.connectorMessages.length + 1}_${Date.now().toString(36)}`,
      seq: this.connectorMessages.length + 1,
      thread: { kind: 'connector', ref: 'cn_fake_feishu' },
      author,
      kind: 'text',
      body,
      delivery_state: 'delivered',
      created_at: new Date().toISOString(),
    })
    this.connectorMessages.push(message)
    return message
  }

  async connectorTestMessage(input: { connectorRef: string; body: string; idempotencyKey: string }): Promise<ChatMessageItem> {
    this.lastRequests.push({ method: 'POST', path: `/v1/connectors/${input.connectorRef}/test-message`, idempotencyKey: input.idempotencyKey })
    const c = await this.probeConnector(input.connectorRef)
    if (c.driver !== 'fake') {
      throw new TransportClientError({ code: 'permission_denied' as never, message: 'Real connectors never send on your behalf here.', retryable: false, recovery: 'owner_authorization_required', correlation_id: 'corr_mock_connector_send' })
    }
    const prev = this.connectorKeys.get(`test:${input.idempotencyKey}`)
    if (prev) return prev.message
    const message = this.postConnectorMessage({ kind: 'user' }, input.body.trim() || '（测试消息）')
    this.connectorKeys.set(`test:${input.idempotencyKey}`, { message })
    return message
  }

  async simulateConnectorInbound(input: { connectorRef: string; body: string; author?: string; idempotencyKey: string }): Promise<ConnectorInboundResult> {
    this.lastRequests.push({ method: 'POST', path: `/v1/connectors/${input.connectorRef}/simulate-inbound`, idempotencyKey: input.idempotencyKey })
    const c = await this.probeConnector(input.connectorRef)
    if (c.driver !== 'fake') {
      throw new TransportClientError({ code: 'permission_denied' as never, message: 'Only the fake connector can simulate inbound.', retryable: false, recovery: 'owner_authorization_required', correlation_id: 'corr_mock_connector_inbound' })
    }
    const prev = this.connectorKeys.get(`in:${input.idempotencyKey}`)
    if (prev) return { message: prev.message, todo: prev.todo, replayed: true }
    const message = this.postConnectorMessage({ kind: 'external', ref: input.author || '群成员' }, input.body)
    const title = input.body.trim().match(/^(?:待办|todo)[:：]\s*(.+)$/i)?.[1]?.trim().slice(0, 200)
    let todo: TodoItem | undefined
    if (title && this.capabilities.features.todos) {
      todo = this.todoLedger.create({ title }, `in:${input.idempotencyKey}`, { source: 'connector', connector_ref: c.connector_ref }).todo
      this.emitTodo('todo.created', todo)
    }
    this.connectorKeys.set(`in:${input.idempotencyKey}`, { message, todo })
    return { message, todo, replayed: false }
  }

  async listConnectorMessages(connectorRef: string, afterSeq = 0): Promise<{ messages: ChatMessageItem[]; nextAfterSeq: number }> {
    this.lastRequests.push({ method: 'GET', path: `/v1/connectors/${connectorRef}/messages` })
    await this.probeConnector(connectorRef)
    const messages = connectorRef === 'cn_fake_feishu' ? this.connectorMessages.filter((m) => m.seq > afterSeq) : []
    return { messages: structuredClone(messages), nextAfterSeq: messages.at(-1)?.seq ?? afterSeq }
  }

  async listRunEvents(runRef: string): Promise<AssistantEvent[]> {
    this.lastRequests.push({ method: 'GET', path: `/v1/runs/${runRef}/events` })
    return []
  }

  private assertArtifacts(feature: 'run_steps' | 'artifacts' | 'artifact_upload' | 'chat_attachments') {
    if (!this.capabilities.features[feature]) {
      throw new TransportClientError({
        code: 'unsupported_contract',
        message: `Control plane does not declare ${feature}.`,
        retryable: false,
        recovery: 'upgrade_control_plane',
        correlation_id: 'corr_mock_no_artifacts',
      })
    }
  }

  async listRunSteps(runRef: string): Promise<RunStepsPage> {
    this.lastRequests.push({ method: 'GET', path: `/v1/runs/${runRef}/steps` })
    this.assertArtifacts('run_steps')
    const steps = this.showcase?.listSteps(runRef)
    if (steps) return { runRef, steps, stepSummary: structuredClone(this.snapshot.runs.find(r => r.ref === runRef)?.step_summary) }
    return this.ledger.listSteps(runRef, this.snapshot)
  }

  async listArtifacts(query: ArtifactQuery = {}): Promise<ArtifactPage> {
    this.lastRequests.push({ method: 'GET', path: '/v1/artifacts' })
    this.assertArtifacts('artifacts')
    return this.ledger.list(query, this.snapshot.device_locked)
  }

  async getArtifact(artifactRef: string): Promise<ArtifactItem> {
    this.lastRequests.push({ method: 'GET', path: `/v1/artifacts/${artifactRef}` })
    this.assertArtifacts('artifacts')
    return this.ledger.get(artifactRef, this.snapshot.device_locked)
  }

  artifactContentUrl(artifact: ArtifactItem, locked: boolean): string | null {
    return this.ledger.contentUrl(artifact, locked)
  }

  async uploadArtifact(input: { file: Blob; mime: string; title?: string; idempotencyKey: string }): Promise<{ artifact: ArtifactItem; replayed: boolean }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/artifacts', idempotencyKey: input.idempotencyKey, contentType: input.mime })
    this.assertArtifacts('artifact_upload')
    if (this.writerKilled) {
      throw new TransportClientError({ code: 'writer_unavailable', message: 'Writer kill-switch is active.', retryable: false, recovery: 'wait_for_operator', correlation_id: 'corr_mock_writer_killed' })
    }
    const res = await this.ledger.upload(input, this.capabilities.limits.max_artifact_bytes)
    if (!res.replayed) {
      const n = Date.now().toString(36)
      this.emitArtifactEvent({
        schema: 'assistant.event.v1',
        event_id: `evt_upload_${n}`,
        event_type: 'artifact.created',
        aggregate_ref: res.artifact.artifact_ref,
        aggregate_revision: 1,
        source: 'product',
        occurred_at: new Date().toISOString(),
        cursor: `cur_upload_${n}`,
        correlation: { artifact_ref: res.artifact.artifact_ref },
        data: { kind: res.artifact.kind, title: res.artifact.title },
      })
    }
    return { artifact: this.ledger.get(res.artifact.artifact_ref, this.snapshot.device_locked), replayed: res.replayed }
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
    this.lastRequests.push({ method: 'PATCH', path: `/v1/artifacts/${input.artifactRef}`, ifMatch: String(input.expectedRevision) })
    return this.ledger.patch(
      input.artifactRef,
      {
        tags: input.tags,
        collection: input.collection,
        note: input.note,
        todo_ref: input.todoRef,
        thread_ref: input.threadRef,
      },
      input.expectedRevision,
      this.snapshot.device_locked,
    )
  }

  private createAssetLibrary(): MockAssetLibrary {
    return new MockAssetLibrary({
      get: (ref) => this.ledger.libraryItem(ref),
      all: () => this.ledger.libraryItems(),
      put: (item) => this.ledger.updateLibraryItem(item),
      card: (item) => this.ledger.spatialCard(item, this.snapshot.device_locked),
      access: () => ({ enabled: this.capabilities.features.asset_library_v2 === true, locked: this.snapshot.device_locked, writerKilled: this.writerKilled }),
      emit: (event) => this.emitArtifactEvent(event),
    })
  }

  async listAssetBoards(...args: Parameters<NonNullable<AssetBoardsTransport['listAssetBoards']>>) { this.lastRequests.push({ method: 'GET', path: '/v1/asset-boards' }); if (!this.capabilities.features.asset_library_v2_boards) throw new TransportClientError({ code: 'unsupported_contract', message: 'Control plane does not declare asset_library_v2_boards.', retryable: false, recovery: 'upgrade_control_plane', correlation_id: 'corr_mock_no_boards' }); return this.assetBoards.listAssetBoards!(...args) }
  private assertAssetBoardsFeature(): void { if (!this.capabilities.features.asset_library_v2_boards) throw new TransportClientError({ code: 'unsupported_contract', message: 'Control plane does not declare asset_library_v2_boards.', retryable: false, recovery: 'upgrade_control_plane', correlation_id: 'corr_mock_no_boards' }) }
  async getAssetBoard(boardRef: string) { this.assertAssetBoardsFeature(); this.lastRequests.push({ method: 'GET', path: '/v1/asset-boards/' + boardRef }); return this.assetBoards.getAssetBoard!(boardRef) }
  async createAssetBoard(...args: Parameters<NonNullable<AssetBoardsTransport['createAssetBoard']>>) { this.assertAssetBoardsFeature(); this.lastRequests.push({ method: 'POST', path: '/v1/asset-boards', idempotencyKey: args[1]?.idempotencyKey }); return this.assetBoards.createAssetBoard!(...args) }
  async patchAssetBoard(...args: Parameters<NonNullable<AssetBoardsTransport['patchAssetBoard']>>) { this.assertAssetBoardsFeature(); this.lastRequests.push({ method: 'PATCH', path: '/v1/asset-boards/' + args[0], idempotencyKey: args[2]?.idempotencyKey, ifMatch: String(args[2]?.ifMatch) }); return this.assetBoards.patchAssetBoard!(...args) }
  async patchAssetBoardItems(...args: Parameters<NonNullable<AssetBoardsTransport['patchAssetBoardItems']>>) { this.assertAssetBoardsFeature(); this.lastRequests.push({ method: 'PATCH', path: '/v1/asset-boards/' + args[0] + '/items', idempotencyKey: args[2]?.idempotencyKey, ifMatch: String(args[2]?.ifMatch) }); return this.assetBoards.patchAssetBoardItems!(...args) }

  setAssetLibraryLocked(locked: boolean): void {
    this.snapshot = this.ledger.decorate({ ...this.snapshot, device_locked: locked })
  }

  failNextAssetLibraryBatch(fault: 'conflict' | 'network_unknown'): void {
    this.assetLibrary.nextFailure = fault
  }

  async batchUpdateArtifacts(...args: Parameters<AssetLibraryTransport['batchUpdateArtifacts']>) {
    this.lastRequests.push({ method: 'POST', path: '/v1/artifacts/batch', idempotencyKey: args[1]?.idempotencyKey })
    return this.assetLibrary.batchUpdateArtifacts(...args)
  }

  async submitDerivedPalettes(...args: Parameters<AssetLibraryTransport['submitDerivedPalettes']>) {
    this.lastRequests.push({ method: 'POST', path: '/v1/artifacts/derived', idempotencyKey: args[1]?.idempotencyKey })
    return this.assetLibrary.submitDerivedPalettes(...args)
  }

  async getTagSuggestions(...args: Parameters<AssetLibraryTransport['getTagSuggestions']>) {
    return this.assetLibrary.getTagSuggestions(...args)
  }

  async proposeDuplicateCleanup(...args: Parameters<NonNullable<AssetLibraryTransport['proposeDuplicateCleanup']>>) {
    this.lastRequests.push({ method: 'POST', path: '/v1/artifacts/duplicate-groups/proposals', idempotencyKey: args[1]?.idempotencyKey })
    return this.assetLibrary.proposeDuplicateCleanup!(...args)
  }

  async listSpatialIndex(query: SpatialIndexQuery = {}): Promise<SpatialAssetIndexResponse> {
    spatialRefFilter(query.refs)
    const params = query.refs === undefined ? '' : '?' + new URLSearchParams({ refs: query.refs.join(',') })
    this.lastRequests.push({ method: 'GET', path: '/v1/artifacts/spatial-index' + params })
    this.assertArtifacts('artifacts')
    return this.ledger.listSpatialIndex(query, this.snapshot.device_locked)
  }

  async resolveAssetUris(uris: string[]): Promise<AssetResolveResponse> {
    this.lastRequests.push({ method: 'POST', path: '/v1/assets/resolve' })
    return this.ledger.resolveUris(uris, this.snapshot.device_locked)
  }

  async listAssetPreviewSlots(): Promise<AssetPreviewSlotList> {
    this.lastRequests.push({ method: 'GET', path: '/v1/asset-preview-slots' })
    return this.ledger.listPreviewSlots()
  }

  async listPresets(): Promise<WorkspacePresetSummary[]> {
    return [
      { id: 'herdr_workspace', title: 'Herdr 多终端研发工作区', description: '包含 Herdr 多终端协作项目与分支/线程任务。', projects_count: 1, todos_count: 2, includes_artifacts: false },
      { id: 'demo_starter', title: '完整演示工作区（含资产与 Bots）', description: '补齐默认演示项目、任务与样本。', projects_count: 4, todos_count: 12, includes_artifacts: true },
    ]
  }

  async applyPreset(input: { preset: WorkspacePresetId; idempotencyKey: string }): Promise<{ applied: boolean; added_projects: number; added_todos: number; added_artifacts: number }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/presets/apply', idempotencyKey: input.idempotencyKey })
    const r = this.todoLedger.applyPreset(input.preset)
    return { applied: true, ...r, added_artifacts: 0 }
  }

  async syncTodosFromHerdr(input: { idempotencyKey: string }): Promise<{ source: string; projects: TodoProject[]; todos: TodoItem[] }> {
    this.lastRequests.push({ method: 'POST', path: '/v1/todos/from-herdr', idempotencyKey: input.idempotencyKey })
    this.todoLedger.applyPreset('herdr_workspace')
    return {
      source: 'herdr_template',
      projects: this.todoLedger.listProjects().filter((p) => p.project_ref.startsWith('prj_herdr')),
      todos: this.todoLedger.snapshotTodos(false).filter((t) => t.project_ref === 'prj_herdr_core'),
    }
  }

  getScenario(): MockScenarioId {
    return this.scenario
  }

  async probeAndLoad(): Promise<{ capabilities: CapabilitiesSummary; snapshot: UiSnapshot }> {
    this.lastRequests.push({ method: 'GET', path: '/v1/ui/snapshot' })
    if (this.scenario === 'offline') {
      throw new TransportClientError({
        code: 'network_unavailable',
        message: 'Simulated control plane offline state (Fail-Closed).',
        retryable: true,
        recovery: 'verify_control_plane',
        correlation_id: 'corr_mock_offline',
      })
    }
    this.snapshot = this.audit.decorate(this.sessions.decorate(this.ledger.decorate(this.snapshot)))
    return {
      capabilities: structuredClone(this.capabilities),
      snapshot: structuredClone(this.snapshot),
    }
  }

  async submitQuickIntent(input: {
    text: string
    entryPoint: EntryPointMetadata
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: '/api/v1/action-intents',
      idempotencyKey: input.idempotencyKey,
    })

    const epValidation = validateEntryPoint(input.entryPoint)
    if (!epValidation.ok) {
      throw new TransportClientError({
        code: 'unsupported_entry_point',
        message: 'Unknown entry_point enum rejected fail-closed.',
        retryable: false,
        recovery: 'check_entry_point',
        correlation_id: 'corr_mock_ep_err',
      })
    }

    if (this.capabilities.kill_switches.writer || !this.capabilities.web_entry_enabled) {
      throw new TransportClientError({
        code: 'writer_unavailable',
        message: 'Writer kill-switch is active or Web entry is disabled.',
        retryable: false,
        recovery: 'inspect_kill_switches',
        correlation_id: 'corr_mock_writer_disabled',
      })
    }

    const digest = `sha256:${input.text.trim().length.toString(16).padStart(8, '0')}`
    const existing = this.idempotencyLedger.get(input.idempotencyKey)
    if (existing) {
      if (existing.digest !== digest) {
        throw new TransportClientError({
          code: 'idempotency_conflict',
          message: 'Same Idempotency-Key submitted with different payload digest.',
          retryable: false,
          recovery: 'inspect_original_request',
          correlation_id: 'corr_mock_idem_conflict',
        })
      }
      if (existing.intent) {
        return { intent: structuredClone(existing.intent), snapshot: structuredClone(this.snapshot) }
      }
    }

    const isCrossPersonOrMessage = /发消息|发送|群|邀请|邮件/i.test(input.text)
    const isTier3 = /删除全部|导出密钥|密码|付款|转账/i.test(input.text)
    const nowIso = new Date().toISOString()

    const newIntent: ActionIntentItem = {
      resource_id: `pai_new_${this.snapshot.action_intents.length + 1}`,
      assistant_session_id: 'session_01HPA901',
      goal_ref: this.snapshot.goals[0]?.ref,
      revision: 1,
      status: isTier3 ? 'tier3_disabled' : isCrossPersonOrMessage ? 'awaiting_approval' : 'succeeded',
      origin: `${input.entryPoint.surface}_${input.entryPoint.mechanism}`,
      effect: isTier3 ? 'security.restricted' : isCrossPersonOrMessage ? 'message.send' : 'task.create',
      explicitness: 'explicit',
      target_owner: isCrossPersonOrMessage ? 'lark.im' : 'lark.task',
      risk_tier: isTier3 ? 3 : isCrossPersonOrMessage ? 2 : 1,
      sensitivity: isCrossPersonOrMessage ? 'sensitive' : 'personal',
      payload_digest: digest,
      preview_title: input.text.trim(),
      preview_summary: isTier3
        ? '涉及凭据/不可逆动作，已被确定性策略归类为 Tier 3 并拒绝自动执行。'
        : isCrossPersonOrMessage
          ? '涉及跨人员发送动作（Tier 2），需设备解锁并核对预览摘要后执行。'
          : '明确个人可逆任务（Tier 1），已按策略生成飞书任务并关联承诺闭环。',
      redacted_preview: '新提交的个人事务意图（锁屏已遮蔽正文）',
      safe_manual_alternative: isTier3 ? '请通过受控 CLI 手动执行，个人助理 V1 不开放 Tier 3 通道。' : undefined,
      required_authentication: isCrossPersonOrMessage || isTier3 ? 'device_unlock' : 'session_authenticated',
      approval_expires_at: isCrossPersonOrMessage ? '2026-11-08T05:00:00Z' : undefined,
      grounding_state: this.snapshot.grounding_overview.state,
      source_refs: this.snapshot.grounding_overview.state === 'grounded' ? ['pinax://context/live-session'] : [],
      idempotency_key: input.idempotencyKey,
      correlation_id: `corr_${input.idempotencyKey.slice(0, 10)}`,
      receipt_ref: !isTier3 && !isCrossPersonOrMessage ? `rcpt_${Date.now().toString(36)}` : undefined,
      created_at: nowIso,
      updated_at: nowIso,
    }

    this.snapshot = {
      ...this.snapshot,
      cursor: `cur_${Date.now()}`,
      action_intents: [newIntent, ...this.snapshot.action_intents],
    }
    this.idempotencyLedger.set(input.idempotencyKey, { digest, intent: newIntent })
    return { intent: structuredClone(newIntent), snapshot: structuredClone(this.snapshot) }
  }

  async createGoal(input: {
    title: string
    successCriteria: string
    idempotencyKey: string
  }): Promise<{ goal: GoalItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: '/v1/goals',
      idempotencyKey: input.idempotencyKey,
    })
    const nowIso = new Date().toISOString()
    const goal: GoalItem = {
      ref: `goal_${this.snapshot.goals.length + 10}`,
      owner_ref: 'yeisme',
      revision: 1,
      digest: `sha256:goal_${this.snapshot.goals.length + 10}`,
      title: input.title.trim(),
      success_criteria: input.successCriteria.trim(),
      status: 'active',
      next_check_at: '2026-11-08T08:00:00Z',
      budget_remaining: 48,
      created_at: nowIso,
      updated_at: nowIso,
    }
    this.snapshot = {
      ...this.snapshot,
      cursor: `cur_goal_${goal.ref}`,
      goals: [goal, ...this.snapshot.goals],
    }
    return { goal: structuredClone(goal), snapshot: structuredClone(this.snapshot) }
  }

  async approveIntent(input: {
    intentId: string
    intentRevision: number
    payloadDigest: string
    decision: 'approve' | 'reject'
    proofRef: string
    idempotencyKey: string
  }): Promise<{ intent: ActionIntentItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/api/v1/action-intents/${input.intentId}/approve`,
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.intentRevision),
      payloadDigest: input.payloadDigest,
    })

    const target = this.snapshot.action_intents.find((a) => a.resource_id === input.intentId)
    if (!target) {
      throw new TransportClientError({
        code: 'invalid_argument',
        message: 'ActionIntent not found.',
        retryable: false,
        recovery: 'refresh_snapshot',
        correlation_id: 'corr_approve_404',
      })
    }

    if (target.revision !== input.intentRevision || target.payload_digest !== input.payloadDigest) {
      throw new TransportClientError({
        code: 'approval_digest_mismatch',
        message: 'Approval payload_digest or revision does not match current ActionIntent.',
        retryable: false,
        recovery: 're_preview_changed_payload',
        correlation_id: 'corr_digest_mismatch',
      })
    }

    if (this.showcase && input.intentId === this.showcase.migrationApproval.approval_ref) {
      await this.decideRunApproval({ approvalRef: input.intentId, decision: input.decision === 'approve' ? 'approve' : 'deny',
        feedback: input.decision === 'reject' ? '用户取消迁移' : undefined, idempotencyKey: input.idempotencyKey })
      return { intent: structuredClone(target), snapshot: structuredClone(this.snapshot) }
    }
    const updated: ActionIntentItem = {
      ...target,
      revision: target.revision + 1,
      status: input.decision === 'approve' ? 'succeeded' : 'cancelled',
      receipt_ref: input.decision === 'approve' ? `rcpt_approved_${target.revision + 1}` : undefined,
      updated_at: new Date().toISOString(),
    }

    this.snapshot = {
      ...this.snapshot,
      cursor: `cur_approve_${updated.revision}`,
      action_intents: this.snapshot.action_intents.map((a) => (a.resource_id === updated.resource_id ? updated : a)),
      notifications: this.snapshot.notifications.filter((n) => n.action_intent_id !== updated.resource_id),
    }

    return { intent: structuredClone(updated), snapshot: structuredClone(this.snapshot) }
  }

  async reconcileResource(input: {
    kind: 'intent' | 'run' | 'commitment'
    ref: string
    idempotencyKey: string
  }): Promise<{ outcome: ReconcileOutcome; snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/api/v1/reconcile/${input.kind}/${input.ref}`,
      idempotencyKey: input.idempotencyKey,
    })

    // 在 unknown_reconcile 场景下演示 confirmed_not_applied（解锁原 key 重提），默认场景演示 confirmed_succeeded
    const outcome: ReconcileOutcome =
      this.scenario === 'unknown_reconcile' ? 'confirmed_not_applied' : 'confirmed_succeeded'
    const nowIso = new Date().toISOString()

    if (input.kind === 'intent') {
      this.snapshot = {
        ...this.snapshot,
        action_intents: this.snapshot.action_intents.map((item) =>
          item.resource_id === input.ref
            ? {
                ...item,
                revision: item.revision + 1,
                status: outcome === 'confirmed_succeeded' ? 'succeeded' : 'reconcile_required',
                reconcile_outcome: outcome,
                receipt_ref: outcome === 'confirmed_succeeded' ? 'rcpt_reconciled_ok' : undefined,
                updated_at: nowIso,
              }
            : item,
        ),
      }
    } else if (input.kind === 'run') {
      this.snapshot = {
        ...this.snapshot,
        runs: this.snapshot.runs.map((item) =>
          item.ref === input.ref
            ? {
                ...item,
                revision: item.revision + 1,
                status: outcome === 'confirmed_succeeded' ? 'completed' : 'reconcile_required',
                reconcile_outcome: outcome,
                summary:
                  outcome === 'confirmed_succeeded'
                    ? '经 Owner 对账确认原 Hermes Run 已完成收敛。'
                    : '对账确认原请求未生效（confirmed_not_applied），允许使用原幂等键受控重提。',
                updated_at: nowIso,
              }
            : item,
        ),
      }
    } else {
      this.snapshot = {
        ...this.snapshot,
        commitment_loops: this.snapshot.commitment_loops.map((item) =>
          item.loop_id === input.ref
            ? {
                ...item,
                revision: item.revision + 1,
                status: outcome === 'confirmed_succeeded' ? 'active' : 'unknown',
                reconcile_outcome: outcome,
                last_receipt_ref: outcome === 'confirmed_succeeded' ? 'rcpt_cal_reconciled' : item.last_receipt_ref,
                updated_at: nowIso,
              }
            : item,
        ),
      }
    }

    return { outcome, snapshot: structuredClone(this.snapshot) }
  }

  async mutateCommitment(input: {
    loopId: string
    action: CommitmentActionKind
    expectedRevision: number
    newDueAt?: string
    idempotencyKey: string
  }): Promise<{ loop: CommitmentLoopItem; snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/api/v1/commitment-loops/${input.loopId}/actions`,
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
    })

    const target = this.snapshot.commitment_loops.find((c) => c.loop_id === input.loopId)
    if (!target) {
      throw new TransportClientError({
        code: 'invalid_argument',
        message: 'CommitmentLoop not found.',
        retryable: false,
        recovery: 'refresh_snapshot',
        correlation_id: 'corr_loop_404',
      })
    }

    if (this.scenario === 'revision_conflict' || target.revision !== input.expectedRevision) {
      // 模拟另一台设备先行修改了 revision
      const bumped: CommitmentLoopItem = {
        ...target,
        revision: target.revision + 1,
        updated_at: new Date().toISOString(),
      }
      this.snapshot = {
        ...this.snapshot,
        commitment_loops: this.snapshot.commitment_loops.map((c) => (c.loop_id === bumped.loop_id ? bumped : c)),
      }
      throw new TransportClientError({
        code: 'revision_conflict',
        message: 'Another device updated this CommitmentLoop revision; please refresh before retrying.',
        retryable: true,
        recovery: 'fetch_latest_and_repreview',
        correlation_id: 'corr_rev_conflict_409',
      })
    }

    const updated: CommitmentLoopItem = {
      ...target,
      revision: target.revision + 1,
      status:
        input.action === 'complete'
          ? 'completed'
          : input.action === 'cancel'
            ? 'cancelled'
            : input.action === 'reschedule' || input.action === 'snooze'
              ? 'rescheduled'
              : 'active',
      due_at: input.newDueAt ?? target.due_at,
      at_risk_reasons: input.action === 'complete' ? [] : target.at_risk_reasons,
      last_receipt_ref: `rcpt_loop_${input.action}_${target.revision + 1}`,
      updated_at: new Date().toISOString(),
    }

    this.snapshot = {
      ...this.snapshot,
      commitment_loops: this.snapshot.commitment_loops.map((c) => (c.loop_id === updated.loop_id ? updated : c)),
      notifications:
        input.action === 'complete'
          ? this.snapshot.notifications.filter((n) => n.commitment_loop_id !== updated.loop_id)
          : this.snapshot.notifications,
    }

    return { loop: structuredClone(updated), snapshot: structuredClone(this.snapshot) }
  }

  async actOnNotification(input: {
    notificationId: string
    actionId: string
    expectedRevision: number
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/api/v1/notifications/${input.notificationId}/actions`,
      idempotencyKey: input.idempotencyKey,
      ifMatch: String(input.expectedRevision),
    })

    const notif = this.snapshot.notifications.find((n) => n.notification_id === input.notificationId)
    if (notif && notif.revision !== input.expectedRevision) {
      throw new TransportClientError({
        code: 'revision_conflict',
        message: 'Notification was already acted on by another device.',
        retryable: true,
        recovery: 'refresh_snapshot',
        correlation_id: 'corr_notif_conflict',
      })
    }

    this.snapshot = {
      ...this.snapshot,
      notifications: this.snapshot.notifications.filter((n) => n.notification_id !== input.notificationId),
    }
    return { snapshot: structuredClone(this.snapshot) }
  }

  async deleteTranscript(input: {
    transcriptId: string
    proofRef: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/api/v1/transcripts/${input.transcriptId}/delete`,
      idempotencyKey: input.idempotencyKey,
    })
    const nowIso = new Date().toISOString()
    this.snapshot = {
      ...this.snapshot,
      transcripts: this.snapshot.transcripts.map((t) =>
        t.transcript_id === input.transcriptId
          ? {
              ...t,
              title: '已永久删除的对话档案（Tombstone）',
              summary: '',
              redacted_preview: '',
              source_refs: [],
              receipt_refs: [],
              status: 'tombstoned',
              tombstone: {
                deleted_at: nowIso,
                reason_code: 'user_verified_privacy_purge',
                digest: `sha256:tombstone_${input.transcriptId}`,
              },
            }
          : t,
      ),
    }
    return { snapshot: structuredClone(this.snapshot) }
  }

  async sendBotMessage(input: {
    botRef: string
    messageSummary: string
    idempotencyKey: string
  }): Promise<{ snapshot: UiSnapshot }> {
    this.lastRequests.push({
      method: 'POST',
      path: `/v1/bot-chats/${input.botRef}/messages`,
      idempotencyKey: input.idempotencyKey,
    })
    const bot = this.snapshot.bots.find((b) => b.bot_ref === input.botRef)
    if (bot?.live_owner_state === 'busy') {
      throw new TransportClientError({
        code: ' permission_denied'.trim() as 'permission_denied',
        message: 'Target session has an active external CLI owner; competitive takeover is blocked.',
        retryable: false,
        recovery: 'use_gateway_ws_attach',
        correlation_id: 'corr_bot_busy_409',
      })
    }
    this.snapshot = {
      ...this.snapshot,
      bots: this.snapshot.bots.map((b) =>
        b.bot_ref === input.botRef
          ? {
              ...b,
              delivery_state: 'queued',
              last_delivery_ref: `dlv_${input.idempotencyKey.slice(0, 8)}`,
              status_note: `已向 ${b.display_name} 投递消息并收到 queued 回执（等待目标轮次处理，不等于执行完成）。`,
              updated_at: new Date().toISOString(),
            }
          : b,
      ),
    }
    return { snapshot: structuredClone(this.snapshot) }
  }

  /**
   * 生成模拟 SSE 事件以验证前端状态机的 digest 漂移拦截、events_lost 恢复与游标过期重同步。
   */
  createSimulatedEvent(
    kind: 'digest_drift' | 'herdr_events_lost' | 'cursor_expired' | 'run_completed_goal_active',
  ): AssistantEvent {
    const nowIso = new Date().toISOString()
    if (kind === 'digest_drift') {
      const target = this.snapshot.action_intents.find((a) => a.status === 'awaiting_approval')
      const nextRev = (target?.revision ?? 3) + 1
      const nextDigest = 'sha256:drifted_998877665544'
      if (target) {
        target.revision = nextRev
        target.payload_digest = nextDigest
        target.preview_summary = `${target.preview_summary} [后台修订：新增 1 位抄送人]`
      }
      return {
        schema: 'assistant.event.v1',
        event_id: `evt_drift_${Date.now()}`,
        aggregate_ref: target?.resource_id ?? 'pai_tier2_msg_01',
        aggregate_revision: nextRev,
        event_type: 'action_intent.updated',
        source: 'product',
        occurred_at: nowIso,
        cursor: `cur_drift_${nextRev}`,
        correlation: { intent_ref: target?.resource_id ?? 'pai_tier2_msg_01' },
        data: {
          status: 'awaiting_approval',
          payload_digest: nextDigest,
          preview_summary: target?.preview_summary ?? '预览内容已变更',
        },
      }
    }
    if (kind === 'herdr_events_lost') {
      return {
        schema: 'assistant.event.v1',
        event_id: `evt_herdr_lost_${Date.now()}`,
        aggregate_ref: 'pane_pa_lead_01',
        aggregate_revision: 43,
        event_type: 'herdr.events_lost',
        source: 'herdr',
        occurred_at: nowIso,
        correlation: { pane_ref: 'pane_pa_lead_01' },
        data: { events_lost: true, state: 'events_lost' },
      }
    }
    if (kind === 'cursor_expired') {
      return {
        schema: 'assistant.event.v1',
        event_id: `evt_cursor_exp_${Date.now()}`,
        aggregate_ref: 'stream',
        aggregate_revision: 1,
        event_type: 'stream.cursor_expired',
        source: 'product',
        occurred_at: nowIso,
        correlation: {},
        data: { code: 'cursor_expired' },
      }
    }
    return {
      schema: 'assistant.event.v1',
      event_id: `evt_run_done_${Date.now()}`,
      aggregate_ref: 'run_lead_01',
      aggregate_revision: 4,
      event_type: 'run.status_changed',
      source: 'product',
      occurred_at: nowIso,
      cursor: 'cur_run_done_4',
      correlation: { goal_ref: 'goal_weekly_ops_01', run_ref: 'run_lead_01' },
      data: {
        status: 'completed',
        summary: 'Researcher 子运行已完成，等待下一次 Goal Tick 评估。',
      },
    }
  }
}

/** Delegate only these mock HTTP routes. Unrelated requests stay with the caller's transport. */
export async function handleAcpShowcaseRequest(
  transport: Pick<MockPersonalAssistantTransport, 'listAcpSessions' | 'restartAcpSession' | 'listRunCheckpoints' | 'listKernelRuns'>,
  input: RequestInfo | URL, init?: RequestInit,
): Promise<Response | undefined> {
  const path = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost').pathname
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const restart = /^[/]v1[/]runtimes[/]acp[/]sessions[/]([^/]+)[/]restart$/.exec(path)
  const list = /^[/]v1[/]runs[/]([^/]+)[/]checkpoints$/.exec(path)
  if (!restart && !list && path !== '/v1/runtimes/acp/sessions' && path !== '/v1/kernel/runs') return undefined
  if (method !== (restart ? 'POST' : 'GET')) return Response.json({ error: { code: 'method_not_allowed' } }, { status: 405 })
  try {
    if (restart) return Response.json(await transport.restartAcpSession(decodeURIComponent(restart[1])))
    if (list) {
      const result = await transport.listRunCheckpoints(decodeURIComponent(list[1]))
      const kernel = (await transport.listKernelRuns()).find(r => r.run_id === result.run_ref)
      const step_checkpoints = (kernel?.checkpoints ?? []).toReversed().map(c => ({ checkpoint_ref: c.checkpoint_ref, run_ref: c.run_ref, step: c.step_index,
        created_at: c.created_at, token_usage: c.compaction_applied ? { before: c.tokens_before_compact, after: c.tokens_after_compact } : {} }))
      return Response.json({ ...result, step_checkpoints })
    }
    if (path === '/v1/kernel/runs') return Response.json({ runs: await transport.listKernelRuns() })
    return Response.json({ sessions: await transport.listAcpSessions() })
  } catch (error) {
    if (error instanceof URIError) return Response.json({ error: { code: 'invalid_argument' } }, { status: 400 })
    if (error instanceof TransportClientError) return Response.json({ error: error.payload }, { status: error.code === 'not_found' ? 404 : 400 })
    throw error
  }
}
