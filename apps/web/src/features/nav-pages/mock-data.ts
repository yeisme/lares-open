import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'

/**
 * Rich, realistic, DETERMINISTIC mock data for the six navigation workspaces.
 * Consumed ONLY when `isExplicitMockMode()` is true. Never used as a live fallback.
 */

export const MOCK_NOW_ISO = '2026-12-11T10:00:00.000Z'

// ────────────────────────────────────────────────────────────────────────────
// Inbox
// ────────────────────────────────────────────────────────────────────────────

export type InboxKind = 'approval' | 'reconcile' | 'notice'
export type InboxSeverity = 'high' | 'normal' | 'low'

export interface InboxEvidence {
  label: string
  value: string
}

export interface InboxItem {
  id: string
  kind: InboxKind
  title: string
  source: string
  detail: string
  received_at: string
  severity: InboxSeverity
  evidence: InboxEvidence[]
}

export const INBOX_TABS: ReadonlyArray<{ id: 'all' | InboxKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'approval', label: '待审批' },
  { id: 'reconcile', label: '未知对账' },
  { id: 'notice', label: '通知' },
]

export const MOCK_INBOX: InboxItem[] = [
  {
    id: 'att-001',
    kind: 'approval',
    title: '部署 MyGo v0.6.3 到 staging 桌面通道',
    source: 'Bot · Atlas 运维值守',
    detail: '产线 desktop/ 构建产物已签名，请求批准发布到 staging 渠道（影响 12 台内测设备）。',
    received_at: '2026-12-11T09:42:00.000Z',
    severity: 'high',
    evidence: [
      { label: '构建产物', value: 'desktop/dist/mygo-darwin-arm64' },
      { label: '签名状态', value: 'codesign · 已验证' },
      { label: 'CompletionEvidence', value: 'temp/integration-test-runs/run-20261211-07/summary.json · passed' },
    ],
  },
  {
    id: 'att-002',
    kind: 'approval',
    title: '删除工作区租约 feat/reboot-w2-be 的 3 个陈旧分支',
    source: 'Goal · 工作区卫生巡检',
    detail: '分支已合并超过 14 天且无未推送提交，请求批准执行破坏性清理。',
    received_at: '2026-12-11T09:10:00.000Z',
    severity: 'normal',
    evidence: [
      { label: '分支数', value: '3' },
      { label: '最后提交', value: '2026-11-26' },
      { label: '未推送提交', value: '0' },
    ],
  },
  {
    id: 'att-003',
    kind: 'reconcile',
    title: '子代理 sub-build-7 状态未知：流中断于 seq 4821',
    source: 'Herdr · 本地会话 sess-main',
    detail: 'SSE 事件流在执行中途断开，无法确认构建是否完成。未知不归零，请显式对账后再决定是否重试。',
    received_at: '2026-12-11T08:55:00.000Z',
    severity: 'high',
    evidence: [
      { label: '最后事件', value: 'seq 4821 · run_kernel.step' },
      { label: '断开原因', value: 'events_lost' },
      { label: '自动重试', value: '未执行（Fail-Closed）' },
    ],
  },
  {
    id: 'att-004',
    kind: 'reconcile',
    title: '多机节点 node-gpu 遥测 10 分钟未上报',
    source: 'Fleet · lares-node',
    detail: '节点仍保持 stdio 隧道连接但遥测心跳缺失，需对账确认是休眠还是离线。',
    received_at: '2026-12-11T08:30:00.000Z',
    severity: 'normal',
    evidence: [
      { label: '最后心跳', value: '2026-12-11 08:20' },
      { label: '隧道状态', value: 'connected' },
      { label: '监听端口', value: '0（零端口）' },
    ],
  },
  {
    id: 'att-005',
    kind: 'notice',
    title: 'Codex 5h 窗口配额已用 82%',
    source: 'Quota · 原生探针',
    detail: '预计 12:30 重置。建议把长任务切换到 Kimi 或等待重置。',
    received_at: '2026-12-11T08:12:00.000Z',
    severity: 'low',
    evidence: [
      { label: 'runtime', value: 'codex' },
      { label: 'measurement_state', value: 'measured' },
      { label: 'resets_at', value: '2026-12-11T12:30:00.000Z' },
    ],
  },
  {
    id: 'att-006',
    kind: 'notice',
    title: '集成测试 run-20261211-07 通过并写入证据',
    source: 'Integration Tester',
    detail: 'summary.json status: passed，证据已自动脱敏并归档到资产保险库。',
    received_at: '2026-12-11T07:48:00.000Z',
    severity: 'low',
    evidence: [
      { label: 'status', value: 'passed' },
      { label: 'duration', value: '4m 12s' },
      { label: '脱敏命中', value: '7 处' },
    ],
  },
  {
    id: 'att-007',
    kind: 'approval',
    title: '允许外部分享：PRD 草稿《Fleet 终端透传视图》',
    source: 'Docs Syncer',
    detail: '外部分享前将强制执行 DLP 脱敏；请求批准生成公开分享链接。',
    received_at: '2026-12-11T07:05:00.000Z',
    severity: 'normal',
    evidence: [
      { label: '文档', value: 'docs/prd/fleet-terminal-passthrough.md' },
      { label: 'DLP 扫描', value: '2 处路径将脱敏' },
      { label: '有效期', value: '72h' },
    ],
  },
]

// ────────────────────────────────────────────────────────────────────────────
// Bots
// ────────────────────────────────────────────────────────────────────────────

export type BotRole = 'coder' | 'reviewer' | 'researcher' | 'operator' | 'writer' | 'data'
export type WorkspaceMode = 'worktree' | 'inplace' | 'sandbox'
export type BotStatus = 'idle' | 'working' | 'blocked' | 'offline'

export interface BotCardModel {
  id: string
  name: string
  role: BotRole
  runtime: AgentRuntimeId
  workspace_mode: WorkspaceMode
  status: BotStatus
  summary: string
  tasks_done: number
}

export const BOT_ROLES: ReadonlyArray<{ id: BotRole; label: string }> = [
  { id: 'coder', label: '代码实现' },
  { id: 'reviewer', label: '审阅把关' },
  { id: 'researcher', label: '资料研究' },
  { id: 'operator', label: '运维值守' },
  { id: 'writer', label: '文案撰写' },
  { id: 'data', label: '数据整理' },
]

export const WORKSPACE_MODES: ReadonlyArray<{ id: WorkspaceMode; label: string; hint: string }> = [
  { id: 'worktree', label: 'Worktree 隔离', hint: '独立分支与租约，合并前不触碰主工作区' },
  { id: 'inplace', label: '原地工作区', hint: '直接在当前工作区执行，适合只读审阅' },
  { id: 'sandbox', label: '沙箱', hint: '受限文件与网络边界，适合不可信任务' },
]

export const BOT_STATUS_LABEL: Record<BotStatus, string> = {
  idle: '待命',
  working: '工作中',
  blocked: '等待批准',
  offline: '离线',
}

export const RUNTIME_DISPLAY_NAME: Record<AgentRuntimeId, string> = {
  agy: 'Antigravity',
  kimi: 'Kimi Code',
  claude_code: 'Claude Code',
  codex: 'Codex',
  pi: 'Pi',
  gemini: 'Gemini CLI',
  ollama: 'Ollama',
}

export function botRoleLabel(role: BotRole): string {
  return BOT_ROLES.find((r) => r.id === role)?.label ?? role
}

const BOT_NAMES = [
  'Atlas', 'Borealis', 'Cygnus', 'Dorado', 'Ember', 'Fjord', 'Garnet', 'Helios', 'Ion', 'Juniper', 'Kestrel',
  'Lumen', 'Meridian', 'Nimbus', 'Orion', 'Pulsar', 'Quill', 'Rigel', 'Sable', 'Tundra', 'Umber', 'Vega',
  'Willow', 'Xenon', 'Yarrow', 'Zenith', 'Aurora', 'Basalt', 'Cinder', 'Delta', 'Eclipse', 'Flint', 'Grove', 'Harbor',
]
const ROLE_POOL: BotRole[] = ['coder', 'reviewer', 'researcher', 'operator', 'writer', 'data']
const MODE_POOL: WorkspaceMode[] = ['worktree', 'worktree', 'inplace', 'sandbox']
const ROLE_SUMMARIES: Record<BotRole, string[]> = {
  coder: ['正在实现 Fleet 端口转发代理的流控回归用例', '重构 quota-store 的对账路径，保持未知不归零', '修复 SSE 游标过期后的空状态渲染'],
  reviewer: ['上一轮审阅拦截了 2 处裸 CSS 选择器', '等待审阅 PR：零端口隧道复用', '已批准 6 个只读审阅任务'],
  researcher: ['整理 Herdr 多窗格配额调度资料', '对比 3 种 PTY 透传方案的延迟数据', '输出 MCP 服务健康巡检清单'],
  operator: ['值守 staging 桌面通道发布', '巡检 14 天未活动的陈旧分支', '对账 node-gpu 遥测心跳'],
  writer: ['撰写 v0.6.3 发布说明草稿', '同步 AGENTS.md 与运行时技能清单', '整理集成证据导出规范'],
  data: ['归档 7 份集成测试 summary.json', '清洗资产库重复标签', '统计 7-Agent 配额周报'],
}

function buildBots(): BotCardModel[] {
  return BOT_NAMES.map((name, index) => {
    const role = ROLE_POOL[index % ROLE_POOL.length] as BotRole
    const runtime = AGENT_RUNTIME_IDS[index % AGENT_RUNTIME_IDS.length] as AgentRuntimeId
    const workspace_mode = MODE_POOL[index % MODE_POOL.length] as WorkspaceMode
    const status: BotStatus = index % 11 === 7 ? 'blocked' : index % 13 === 9 ? 'offline' : index % 3 === 0 ? 'working' : 'idle'
    const summaries = ROLE_SUMMARIES[role]
    return {
      id: `bot-${String(index + 1).padStart(2, '0')}`,
      name,
      role,
      runtime,
      workspace_mode,
      status,
      summary: summaries[index % summaries.length] as string,
      tasks_done: 12 + ((index * 7) % 96),
    }
  })
}

export const MOCK_BOTS: BotCardModel[] = buildBots()

export interface RoutineModel {
  id: string
  bot_id: string
  name: string
  cron: string
  enabled: boolean
  next_run_at: string | null
  last_run_at?: string
  last_result: 'ok' | 'failed' | 'unknown'
}

export const MOCK_ROUTINES: RoutineModel[] = [
  { id: 'rt-01', bot_id: 'bot-01', name: '工作区卫生巡检', cron: '0 9 * * 1-5', enabled: true, next_run_at: '2026-12-11T10:30:00.000Z', last_run_at: '2026-12-10T09:00:00.000Z', last_result: 'ok' },
  { id: 'rt-02', bot_id: 'bot-04', name: 'SSE 对账快照', cron: '*/30 * * * *', enabled: true, next_run_at: '2026-12-11T10:30:00.000Z', last_run_at: '2026-12-11T10:00:00.000Z', last_result: 'ok' },
  { id: 'rt-03', bot_id: 'bot-08', name: '依赖漏洞扫描', cron: '0 3 * * *', enabled: true, next_run_at: '2026-12-12T03:00:00.000Z', last_run_at: '2026-12-11T03:00:00.000Z', last_result: 'failed' },
  { id: 'rt-04', bot_id: 'bot-11', name: '7-Agent 配额周报', cron: '0 18 * * 5', enabled: true, next_run_at: '2026-12-11T18:00:00.000Z', last_run_at: '2026-12-04T18:00:00.000Z', last_result: 'ok' },
  { id: 'rt-05', bot_id: 'bot-15', name: '资产库去重（已暂停）', cron: '15 8 1 * *', enabled: false, next_run_at: null, last_run_at: '2026-12-01T08:15:00.000Z', last_result: 'unknown' },
]

export type MemorySourceKind = 'transcript' | 'file' | 'manual' | 'run'

export interface MemoryModel {
  id: string
  bot_id: string
  content: string
  source: { kind: MemorySourceKind; ref: string; captured_at: string }
  pinned: boolean
}

export const MEMORY_SOURCE_LABEL: Record<MemorySourceKind, string> = {
  transcript: '会话转录',
  file: '工作区文件',
  manual: '主人手动写入',
  run: '运行产物',
}

export const MOCK_MEMORIES: MemoryModel[] = [
  { id: 'mem-01', bot_id: 'bot-01', content: '所有 Web UI 颜色必须走语义令牌，禁止硬编码 hex；门禁脚本为 scripts/check-ui-selectors.mjs。', source: { kind: 'file', ref: 'AGENTS.md · 核心不变量 5', captured_at: '2026-12-10T09:12:00.000Z' }, pinned: true },
  { id: 'mem-02', bot_id: 'bot-01', content: '主人偏好：提交信息使用 feat(web): … 形式，develop 受保护需走 PR。', source: { kind: 'transcript', ref: 'sess-main · seq 4310', captured_at: '2026-12-09T16:40:00.000Z' }, pinned: false },
  { id: 'mem-03', bot_id: 'bot-04', content: 'lares-node 零监听端口：仅 stdio NDJSON；隧道目标默认仅限回环地址。', source: { kind: 'manual', ref: 'Project Memory · 主人', captured_at: '2026-12-08T11:00:00.000Z' }, pinned: true },
  { id: 'mem-04', bot_id: 'bot-04', content: '集成测试 run-20261211-07 证据：7 处脱敏，status passed。', source: { kind: 'run', ref: 'temp/integration-test-runs/run-20261211-07/summary.json', captured_at: '2026-12-11T07:48:00.000Z' }, pinned: false },
  { id: 'mem-05', bot_id: 'bot-08', content: 'Codex 5h 窗口在 12:30 重置；长任务优先切到 Kimi。', source: { kind: 'transcript', ref: 'sess-quota · seq 4790', captured_at: '2026-12-11T08:12:00.000Z' }, pinned: false },
  { id: 'mem-06', bot_id: 'bot-08', content: '（已过期）旧版预览 Origin 策略备忘，已被 AGENTS.md 不变量 4 取代。', source: { kind: 'file', ref: 'docs/legacy/preview-origin.md', captured_at: '2026-11-20T10:00:00.000Z' }, pinned: false },
]

// ────────────────────────────────────────────────────────────────────────────
// Agents
// ────────────────────────────────────────────────────────────────────────────

export type HerdrSessionState = 'working' | 'waiting' | 'idle' | 'offline'

export interface HerdrSessionSummary {
  id: string
  title: string
  node: string
  runtime: AgentRuntimeId
  state: HerdrSessionState
  started_at: string
  turns: number
}

export const MOCK_HDR_SESSIONS: HerdrSessionSummary[] = [
  { id: 'sess-main', title: '主编排 · Fleet 端口转发', node: 'local', runtime: 'codex', state: 'working', started_at: '2026-12-11T08:10:00.000Z', turns: 48 },
  { id: 'sess-quota', title: '配额对账 · 7-Agent 探针', node: 'local', runtime: 'kimi', state: 'working', started_at: '2026-12-11T08:40:00.000Z', turns: 19 },
  { id: 'sess-docs', title: '文档同步 · AGENTS.md', node: 'local', runtime: 'claude_code', state: 'waiting', started_at: '2026-12-11T07:55:00.000Z', turns: 33 },
  { id: 'sess-gpu', title: 'GPU 节点 · 遥测对账', node: 'node-gpu', runtime: 'pi', state: 'offline', started_at: '2026-12-10T22:00:00.000Z', turns: 7 },
  { id: 'sess-media', title: '媒体审阅 · 关键帧标注', node: 'local', runtime: 'agy', state: 'idle', started_at: '2026-12-11T06:30:00.000Z', turns: 61 },
]

export interface SubagentSummaryModel {
  max_depth: number
  total: number
  working: number
  needs_you: number
  done: number
  unknown: number
  roots: Array<{ id: string; role: string; runtime: AgentRuntimeId; children: number }>
}

export const MOCK_SUBAGENT_SUMMARY: SubagentSummaryModel = {
  max_depth: 2,
  total: 12,
  working: 5,
  needs_you: 2,
  done: 4,
  unknown: 1,
  roots: [
    { id: 'sub-root-1', role: 'worker', runtime: 'codex', children: 4 },
    { id: 'sub-root-2', role: 'reviewer', runtime: 'kimi', children: 3 },
    { id: 'sub-root-3', role: 'researcher', runtime: 'claude_code', children: 3 },
  ],
}

// ────────────────────────────────────────────────────────────────────────────
// Connectors
// ────────────────────────────────────────────────────────────────────────────

export type McpHealth = 'ok' | 'degraded' | 'down' | 'unknown'
export type McpServerId = 'eikona' | 'sonora' | 'scaena' | 'editroom' | 'gitea' | 'cloudflare'

export interface McpServerModel {
  id: McpServerId
  name: string
  transport: 'stdio' | 'http'
  endpoint: string
  tool_count: number
  health: McpHealth
  latency_ms: number | null
  last_checked_at: string | null
  summary: string
}

export const MOCK_MCP_SERVERS: McpServerModel[] = [
  { id: 'eikona', name: 'Eikona', transport: 'stdio', endpoint: 'stdio://eikona mcp', tool_count: 24, health: 'ok', latency_ms: 21, last_checked_at: '2026-12-11T09:58:00.000Z', summary: '图像生成 / 编辑 / Visual Library' },
  { id: 'sonora', name: 'Sonora', transport: 'stdio', endpoint: 'stdio://sonora mcp', tool_count: 17, health: 'ok', latency_ms: 18, last_checked_at: '2026-12-11T09:58:00.000Z', summary: '语音与音频资产工作流' },
  { id: 'scaena', name: 'Scaena', transport: 'http', endpoint: 'http://127.0.0.1:8787/mcp/scaena', tool_count: 31, health: 'degraded', latency_ms: 240, last_checked_at: '2026-12-11T09:55:00.000Z', summary: '舞台 / 场景编排，延迟偏高' },
  { id: 'editroom', name: 'Editroom', transport: 'stdio', endpoint: 'stdio://editroom mcp', tool_count: 12, health: 'ok', latency_ms: 27, last_checked_at: '2026-12-11T09:58:00.000Z', summary: '只读审阅与一键拉起本地 IDE' },
  { id: 'gitea', name: 'Gitea MCP（Gateway）', transport: 'http', endpoint: 'http://127.0.0.1:8787/mcp/gitea', tool_count: 42, health: 'ok', latency_ms: 44, last_checked_at: '2026-12-11T09:57:00.000Z', summary: '仓库 / PR / 受保护分支 develop' },
  { id: 'cloudflare', name: 'Cloudflare API Backend', transport: 'http', endpoint: 'http://127.0.0.1:8787/mcp/cloudflare', tool_count: 9, health: 'unknown', latency_ms: null, last_checked_at: null, summary: '尚未探测；需要 BYOK 凭据' },
]

export type AcpStatus = 'ready' | 'unconfigured' | 'error' | 'unknown'

export interface AcpProfileModel {
  runtime: AgentRuntimeId
  kind: 'local_acp' | 'cli'
  version: string
  endpoint: string
  credential_label: string
  credential_preview: string
  status: AcpStatus
  notes: string
}

export const MOCK_ACP_PROFILES: AcpProfileModel[] = [
  { runtime: 'agy', kind: 'local_acp', version: '0.9.4', endpoint: 'acp://127.0.0.1/agy', credential_label: 'Google OAuth · 3P cookie', credential_preview: 'example · owner@yeisme', status: 'ready', notes: 'Native Swarm 能力：支持（仅 agy / kimi）' },
  { runtime: 'kimi', kind: 'local_acp', version: '2.1.0', endpoint: 'acp://127.0.0.1/kimi', credential_label: 'Kimi API Key', credential_preview: 'kimi-…example', status: 'ready', notes: 'Native Swarm 能力：支持（仅 agy / kimi）' },
  { runtime: 'claude_code', kind: 'cli', version: '1.0.83', endpoint: 'cli://claude', credential_label: 'Anthropic OAuth', credential_preview: 'example · claude-pro', status: 'ready', notes: '5h 窗口配额由原生探针测量' },
  { runtime: 'codex', kind: 'cli', version: '0.52.0', endpoint: 'cli://codex', credential_label: 'OpenAI OAuth', credential_preview: 'example · owner@local', status: 'ready', notes: '当前 5h 窗口已用 82%' },
  { runtime: 'pi', kind: 'cli', version: '0.7.1', endpoint: 'cli://pi', credential_label: '本地运行时', credential_preview: 'local · 无需凭据', status: 'ready', notes: 'zero-port，走 stdio' },
  { runtime: 'gemini', kind: 'cli', version: '0.4.2', endpoint: 'cli://gemini', credential_label: 'Google AI Studio Key', credential_preview: '未配置', status: 'unconfigured', notes: 'BYOK 后可用于 Gemini 原生配额探针' },
  { runtime: 'ollama', kind: 'cli', version: '0.12.3', endpoint: 'cli://ollama', credential_label: '本地推理端点', credential_preview: '127.0.0.1:11434', status: 'unknown', notes: '状态未知：需显式对账，不归零' },
]

// ────────────────────────────────────────────────────────────────────────────
// Assets
// ────────────────────────────────────────────────────────────────────────────

export type AssetCategory = 'evidence' | 'artifact' | 'doc' | 'media'
export type EvidenceStatus = 'passed' | 'failed' | 'running'

export interface AssetEntryModel {
  id: string
  category: AssetCategory
  title: string
  path: string
  tags: string[]
  size: string
  updated_at: string
  openIn: 'studio' | 'media' | null
  status?: EvidenceStatus
}

export const ASSET_CATEGORIES: ReadonlyArray<{ id: 'all' | AssetCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'evidence', label: '集成证据' },
  { id: 'artifact', label: '产物' },
  { id: 'doc', label: '规范文档' },
  { id: 'media', label: '媒体' },
]

export const MOCK_ASSETS: AssetEntryModel[] = [
  { id: 'a-01', category: 'evidence', title: 'run-20261211-07 · summary.json', path: 'temp/integration-test-runs/run-20261211-07/summary.json', tags: ['fleet', 'tty', 'passed'], size: '4.2 KB', updated_at: '2026-12-11T07:48:00.000Z', openIn: null, status: 'passed' },
  { id: 'a-02', category: 'evidence', title: 'run-20261211-07 · stdout.log', path: 'temp/integration-test-runs/run-20261211-07/stdout.log', tags: ['fleet', 'tty', 'passed'], size: '38 KB', updated_at: '2026-12-11T07:48:00.000Z', openIn: null, status: 'passed' },
  { id: 'a-03', category: 'evidence', title: 'run-20261211-06 · summary.json', path: 'temp/integration-test-runs/run-20261211-06/summary.json', tags: ['git', 'worktree', 'failed'], size: '3.9 KB', updated_at: '2026-12-11T06:10:00.000Z', openIn: null, status: 'failed' },
  { id: 'a-04', category: 'evidence', title: 'run-20261211-08 · summary.json', path: 'temp/integration-test-runs/run-20261211-08/summary.json', tags: ['studio', 'richtext', 'running'], size: '—', updated_at: '2026-12-11T09:59:00.000Z', openIn: null, status: 'running' },
  { id: 'a-05', category: 'artifact', title: 'terminal-passthrough.png', path: 'temp/integration-test-runs/run-20261211-07/artifacts/terminal-passthrough.png', tags: ['fleet', 'tty', 'screenshot'], size: '212 KB', updated_at: '2026-12-11T07:46:00.000Z', openIn: 'media' },
  { id: 'a-06', category: 'artifact', title: 'quota-table-dark.png', path: 'temp/integration-test-runs/run-20261211-07/artifacts/quota-table-dark.png', tags: ['quota', 'screenshot'], size: '96 KB', updated_at: '2026-12-11T07:47:00.000Z', openIn: 'media' },
  { id: 'a-07', category: 'artifact', title: 'mygo-darwin-arm64', path: 'desktop/dist/mygo-darwin-arm64', tags: ['desktop', 'release'], size: '18.4 MB', updated_at: '2026-12-11T09:40:00.000Z', openIn: null },
  { id: 'a-08', category: 'artifact', title: 'keyframe-041.png', path: 'temp/integration-test-runs/run-20261211-07/artifacts/keyframe-041.png', tags: ['media', 'keyframe'], size: '1.1 MB', updated_at: '2026-12-11T07:45:00.000Z', openIn: 'media' },
  { id: 'a-09', category: 'artifact', title: 'narration-draft.wav', path: 'media/audio/narration-draft.wav', tags: ['media', 'audio'], size: '6.8 MB', updated_at: '2026-12-10T15:20:00.000Z', openIn: 'media' },
  { id: 'a-10', category: 'doc', title: 'AGENTS.md', path: 'AGENTS.md', tags: ['core', 'invariants'], size: '6 KB', updated_at: '2026-12-10T09:12:00.000Z', openIn: 'studio' },
  { id: 'a-11', category: 'doc', title: 'fleet-terminal-passthrough.md', path: 'docs/prd/fleet-terminal-passthrough.md', tags: ['fleet', 'prd'], size: '14 KB', updated_at: '2026-12-11T07:05:00.000Z', openIn: 'studio' },
  { id: 'a-12', category: 'doc', title: 'delivery-phase-contract.md', path: 'docs/skills/delivery-phase-contract.md', tags: ['skill', 'core'], size: '9 KB', updated_at: '2026-12-09T18:30:00.000Z', openIn: 'studio' },
  { id: 'a-13', category: 'doc', title: 'integration-test-evidence.md', path: 'docs/skills/project-integration-test-evidence.md', tags: ['skill', 'evidence'], size: '7 KB', updated_at: '2026-12-08T12:00:00.000Z', openIn: 'studio' },
  { id: 'a-14', category: 'doc', title: 'release-notes-v0.6.3.md', path: 'docs/releases/v0.6.3.md', tags: ['release', 'draft'], size: '3 KB', updated_at: '2026-12-11T08:00:00.000Z', openIn: 'studio' },
  { id: 'a-15', category: 'media', title: 'hero-loop.mp4', path: 'media/video/hero-loop.mp4', tags: ['media', 'video'], size: '24 MB', updated_at: '2026-12-09T14:10:00.000Z', openIn: 'media' },
  { id: 'a-16', category: 'media', title: 'storyboard-12.png', path: 'media/images/storyboard-12.png', tags: ['media', 'storyboard'], size: '840 KB', updated_at: '2026-12-09T14:12:00.000Z', openIn: 'media' },
  { id: 'a-17', category: 'media', title: 'review-notes.pdf', path: 'media/docs/review-notes.pdf', tags: ['media', 'pdf'], size: '2.3 MB', updated_at: '2026-12-08T16:45:00.000Z', openIn: 'media' },
  { id: 'a-18', category: 'doc', title: 'prd-agent-platform.md', path: 'docs/prd/agent-platform.md', tags: ['prd', 'core'], size: '21 KB', updated_at: '2026-12-07T10:00:00.000Z', openIn: 'studio' },
]

// ────────────────────────────────────────────────────────────────────────────
// System
// ────────────────────────────────────────────────────────────────────────────

export interface SecurityChecklistItem {
  id: string
  label: string
  detail: string
  evidence: string
}

export const SECURITY_CHECKLIST: SecurityChecklistItem[] = [
  { id: 'zero-port', label: 'lares-node 零监听端口', detail: '节点只经 stdio NDJSON 通信，不开放任何 TCP 端口。', evidence: 'lsof -nP -iTCP -sTCP:LISTEN → 0 listeners' },
  { id: 'loopback-only', label: '隧道目标仅限回环地址', detail: '远程文件 / 端口转发代理默认只绑定 127.0.0.1。', evidence: 'tunnel.bind=127.0.0.1 · 0 public binds' },
  { id: 'origin-isolation', label: 'Web 预览 Origin 隔离', detail: '预览转发不得暴露 pa_session Cookie 或 localStorage。', evidence: 'preview.origin != hub.origin · enforced' },
  { id: 'dlp-on-export', label: '外发与证据导出强制 DLP 脱敏', detail: '公开分享与集成证据导出时执行 sanitizePackValue。', evidence: 'run-20261211-07 · 7 redactions' },
]

export interface MockDbDiagnostic {
  engine: 'PGlite' | 'PostgreSQL'
  status: 'ready' | 'degraded' | 'unknown'
  tables: number
  path: string
}

export const MOCK_DB: MockDbDiagnostic = { engine: 'PGlite', status: 'ready', tables: 12, path: '/Users/example/lares/.data/lares.db' }

export const DLP_SAMPLE_TEXT = [
  '部署备注：api_key=REPLACE_ME_EXAMPLE_KEY',
  '上游鉴权使用 Bearer REPLACE_ME_EXAMPLE_TOKEN_1234567890',
  '工作区位于：/Users/example/lares/apps/web',
  '证据写入：~/lares/temp/integration-test-runs/',
  '这段普通文本应当原样保留：quota 未知不归零。',
].join('\n')
