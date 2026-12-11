import {
  BUILTIN_TOOLS,
  type BotToolPolicy,
  type BotToolPolicyPatch,
  type BuiltinTool,
  type ConnectorDraft,
  type ConnectorFramework,
  type ConnectorItem,
  type McpServerDraft,
  type McpServerItem,
  type SkillItem,
  type StatsRollup,
  type UiSnapshot,
  normalizeBotToolPolicy,
  normalizeConnector,
  normalizeConnectorFramework,
  normalizeMcpServer,
  normalizeSkill,
  normalizeStatsRollup,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import type { MockAuditLedger } from './audit-mock'
import { MIRRORED_FRAMEWORKS, PRESET_FRAMEWORKS } from './tooling-presets-mock'

/**
 * Mock 的统计汇总、Skills、MCP、Bot 工具策略与连接器接入（assistant.tooling.v1）。
 * 汇总锚定快照 generated_at（不读墙钟），30 天确定性种子；写入都带 revision，写完记一条审计。
 * 演示：MCP「浏览器自动化」探测必然失败（error）；OpenClaw 未安装，新建它的连接器会被拒绝。
 */

export interface ToolingFeatures {
  stats: boolean
  skills: boolean
  mcp: boolean
  botTools: boolean
  connectorSetup: boolean
}

function fail(code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({ code: code as never, message, retryable: false, recovery, correlation_id: `corr_mock_${code}` })
}

const DAY = 86_400_000
const at = '2026-11-08T09:00:00Z'

const SEED_SKILLS: Record<string, unknown>[] = [
  { skill_ref: 'sk_internet_access', name: 'internet-access', display_name: '联网查资料', description: '搜索、抓取网页、核对来源；需要时才开浏览器。', source: 'yeisme', version: '1.4.0', state: 'enabled', used_by: ['bot_research_lead', 'bot_hermes_steward'] },
  { skill_ref: 'sk_meeting_minutes', name: 'meeting-minutes', display_name: '会议纪要', description: '把会话整理成纪要：决定、待办、悬而未决的问题。', source: 'agent_made', version: '0.2.0', state: 'enabled', used_by: ['bot_hermes_steward'] },
  { skill_ref: 'sk_weekly_report', name: 'weekly-report', display_name: '周报', description: '汇总一周完成的待办与成果，按项目分段。', source: 'local', state: 'disabled', used_by: [] },
  { skill_ref: 'sk_pdf', name: 'pdf', display_name: 'PDF 读写', description: '提取 PDF 文字与表格，合并或拆分页面。', source: 'imported', version: '1.0.3', state: 'enabled', used_by: ['bot_pinax_archivist'] },
  { skill_ref: 'sk_xlsx', name: 'xlsx', display_name: '表格', description: '读写 xlsx：公式、格式、图表。', source: 'imported', version: '1.0.1', state: 'enabled', used_by: [] },
  { skill_ref: 'sk_broken_draft', name: 'trip-planner', display_name: '出行规划', description: '', source: 'agent_made', state: 'invalid', detail: 'SKILL.md 缺少 description，Agent 不会加载它', used_by: [] },
]

const SEED_MCP: Record<string, unknown>[] = [
  {
    server_ref: 'mcp_gateway',
    display_name: 'MCP 网关',
    transport: 'http',
    endpoint_label: 'mcp-gateway',
    state: 'connected',
    auth: 'set',
    used_by: ['bot_research_lead', 'bot_hermes_steward'],
    tools: [
      { name: 'search', description: '跨服务检索', risk: 'read' },
      { name: 'cloudflare_api_search', description: '查 Cloudflare API 文档', risk: 'read' },
      { name: 'cloudflare_api_execute', description: '调用 Cloudflare API', risk: 'external' },
    ],
  },
  {
    server_ref: 'mcp_gitea',
    display_name: 'Gitea',
    transport: 'stdio',
    endpoint_label: 'gitea-mcp',
    state: 'connected',
    auth: 'set',
    used_by: ['bot_research_lead'],
    tools: [
      { name: 'list_issues', description: '列出议题', risk: 'read' },
      { name: 'create_issue', description: '新建议题', risk: 'external' },
      { name: 'get_file', description: '读取仓库文件', risk: 'read' },
    ],
  },
  { server_ref: 'mcp_files', display_name: '本机文件', transport: 'stdio', endpoint_label: 'mcp-server-filesystem', state: 'disabled', auth: 'none', used_by: [], tools: [{ name: 'read_file', risk: 'read' }, { name: 'write_file', risk: 'write' }] },
  { server_ref: 'mcp_browser', display_name: '浏览器自动化', transport: 'stdio', endpoint_label: 'playwright-mcp', state: 'error', detail: '启动后 5 秒内没有握手', auth: 'none', used_by: [], tools: [] },
  { server_ref: 'mcp_calendar', display_name: '日历', transport: 'http', endpoint_label: 'calendar.example', state: 'disconnected', detail: '还没设置凭据', auth: 'missing', used_by: [], tools: [{ name: 'list_events', risk: 'read' }, { name: 'create_event', risk: 'external' }] },
]

const SEED_FRAMEWORKS: Record<string, unknown>[] = [
  {
    framework_ref: 'fw_webhook',
    kind: 'webhook',
    display_name: 'Webhook（原生）',
    summary: '控制面自带：外部平台把消息推到一个回调地址，回复走平台的机器人接口。最简单，适合飞书 / 企业微信 / 钉钉自建应用。',
    origin: 'native',
    platforms: ['feishu', 'wecom', 'dingtalk', 'slack', 'custom'],
    state: 'ready',
    setup_steps: ['选平台、起个名字', '控制面生成回调地址，填到平台的事件订阅里', '在控制面的凭据入口填签名密钥（这里不收）', '平台发一条测试消息，状态变成「已连接」'],
    fields: [
      { key: 'platform', label: '平台', kind: 'select', options: ['feishu', 'wecom', 'dingtalk', 'slack', 'custom'], required: true },
      { key: 'chat_label', label: '群或频道', kind: 'text', placeholder: '例如：小组周会' },
      { key: 'signing_secret', label: '签名密钥', kind: 'secret' },
    ],
  },
  {
    framework_ref: 'fw_hermes_gateway',
    kind: 'hermes_gateway',
    display_name: 'Hermes 网关（复用）',
    summary: '复用 Hermes Agent 的消息网关：一个进程接多个平台，消息进来交给控制面。已经在跑 Hermes 时首选。',
    origin: 'reuse',
    license: 'MIT',
    homepage: 'https://github.com/NousResearch/hermes-agent',
    platforms: ['feishu', 'telegram', 'discord', 'slack', 'wecom'],
    state: 'needs_setup',
    detail: '网关在跑，平台凭据还没配',
    install_hint: 'hermes gateway setup',
    setup_steps: ['在本机运行 hermes gateway setup，按提示选平台', '在网关里填平台凭据（不经过本页）', '回到这里新建连接器，选同一个平台', '点「探测」确认状态'],
    fields: [
      { key: 'platform', label: '平台', kind: 'select', options: ['feishu', 'telegram', 'discord', 'slack', 'wecom'], required: true },
      { key: 'gateway_profile', label: '网关配置名', kind: 'text', placeholder: 'default' },
    ],
  },
  {
    framework_ref: 'fw_openclaw',
    kind: 'openclaw',
    display_name: 'OpenClaw（复用）',
    summary: '复用 OpenClaw 的多平台网关与配对机制；它自己也能跑 Agent，这里只用它收发消息。',
    origin: 'reuse',
    license: 'MIT',
    homepage: 'https://github.com/openclaw/openclaw',
    platforms: ['whatsapp', 'telegram', 'discord', 'slack', 'signal', 'imessage'],
    state: 'not_installed',
    detail: '本机没有找到 openclaw 命令',
    install_hint: 'npm install -g openclaw',
    setup_steps: ['安装：npm install -g openclaw', '运行 openclaw onboard 完成配对', '回到这里新建连接器'],
    fields: [{ key: 'platform', label: '平台', kind: 'select', options: ['whatsapp', 'telegram', 'discord', 'slack', 'signal', 'imessage'], required: true }],
  },
  {
    framework_ref: 'fw_fake',
    kind: 'native',
    display_name: '模拟连接器',
    summary: '本地演示：消息不会离开本机，用来试收发与「转为待办」。',
    origin: 'native',
    platforms: ['feishu', 'custom'],
    state: 'ready',
    setup_steps: ['起个名字就能用'],
    fields: [{ key: 'platform', label: '平台', kind: 'select', options: ['feishu', 'custom'], required: true }],
  },
]

/** 不同岗位的默认工具；没有策略的 Bot 用这一份 */
function defaultBuiltin(job: string | undefined): BuiltinTool[] {
  if (job === 'research') return ['web_search', 'web_fetch', 'files_read', 'artifacts']
  if (job === 'archivist') return ['files_read', 'artifacts', 'todos']
  if (job === 'inbox' || job === 'scheduler') return ['todos', 'send_message']
  if (job === 'expenses') return ['files_read', 'todos']
  return ['web_search', 'todos', 'artifacts']
}

export class MockToolingLedger {
  private skills = new Map<string, SkillItem>()
  private servers = new Map<string, McpServerItem>()
  private policies = new Map<string, BotToolPolicy>()
  private frameworks: ConnectorFramework[] = []
  private created: ConnectorItem[] = []
  private seq = 0

  constructor(
    readonly features: ToolingFeatures,
    private readonly anchorIso: string,
    private readonly audit: MockAuditLedger,
  ) {
    if (features.skills) for (const raw of SEED_SKILLS) this.put(this.skills, normalizeSkill({ ...raw, updated_at: at, revision: 1 }), 'skill_ref')
    if (features.mcp) for (const raw of SEED_MCP) this.put(this.servers, normalizeMcpServer({ ...raw, last_checked_at: at, revision: 1 }), 'server_ref')
    if (features.connectorSetup) this.frameworks = [...SEED_FRAMEWORKS, ...MIRRORED_FRAMEWORKS, ...PRESET_FRAMEWORKS].map(normalizeConnectorFramework).filter((f): f is ConnectorFramework => Boolean(f))
  }

  private put<T extends Record<K, string>, K extends keyof T>(map: Map<string, T>, item: T | undefined, key: K) {
    if (item) map.set(item[key], item)
  }

  private note(event_type: string, aggregate_kind: string, aggregate_ref: string, summary: string, detail: Record<string, unknown> = {}) {
    this.audit.record({ actor: { kind: 'user', ref: 'yeisme', label: '你' }, event_type, aggregate_kind, aggregate_ref, summary, outcome: 'ok', detail })
  }

  private need(flag: keyof ToolingFeatures, name: string) {
    if (!this.features[flag]) fail('capability_missing', `Capability ${name} is not declared.`)
  }

  // ---------- 统计 ----------

  rollup(snapshot: UiSnapshot, connectors: ConnectorItem[]): StatsRollup {
    this.need('stats', 'stats_rollup')
    const anchor = Date.parse(this.anchorIso)
    let s = 20261110
    const rnd = () => {
      s = (s * 1103515245 + 12345) % 2147483648
      return s / 2147483648
    }
    const days = []
    for (let d = 29; d >= 0; d--) {
      const t = new Date(anchor - d * DAY)
      const day = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
      const weekend = t.getDay() === 0 || t.getDay() === 6
      const base = weekend ? 2 : 6
      days.push({
        day,
        completed: Math.round(base + rnd() * 6),
        failed: Math.round(rnd() * 2),
        cancelled: rnd() > 0.8 ? 1 : 0,
        unknown: d % 9 === 3 ? 1 : 0,
        todos_created: Math.round(base / 2 + rnd() * 4),
        todos_done: Math.round(base / 2 + rnd() * 3),
        decisions: Math.round(rnd() * 3),
      })
    }
    // 工具与批准的数字用另一条随机序列，不改动上面已有的种子结果；8、9 天前那两天没统计（演示「—」与覆盖）
    let s2 = 4401
    const rnd2 = () => {
      s2 = (s2 * 1103515245 + 12345) % 2147483648
      return s2 / 2147483648
    }
    days.forEach((d, i) => {
      if (i === 20 || i === 21) return
      const runs = d.completed + d.failed
      Object.assign(d, { tool_calls: Math.round(runs * (5 + rnd2() * 6)), approvals: Math.round(rnd2() * 4), approval_wait_p50_ms: Math.round((40 + rnd2() * 600) * 1000) })
    })
    const breakdown: Record<string, unknown>[] = []
    snapshot.bots.forEach((b, i) => {
      const done = 30 + ((i * 17) % 40)
      breakdown.push({ dimension: 'bot', key: b.bot_ref, label: b.display_name, completed: done, failed: i % 3, unknown: i === 1 ? 2 : 0, median_run_ms: (4 + i * 3) * 60_000, todos_done: 8 + i * 3, tool_calls: done * (4 + (i % 4)), ...(i % 3 === 2 ? {} : { approval_wait_p50_ms: (90 + i * 70) * 1000 }), last_active_at: new Date(anchor - (i + 1) * 3_600_000).toISOString() })
    })
    const rts: [string, string, number][] = [
      ['hermes', 'Hermes', 96],
      ['codex', 'Codex', 41],
      ['claude_code', 'Claude Code', 28],
      ['herdr_core', 'Herdr Core', 12],
      ['fake', '模拟运行时', 30],
    ]
    rts.forEach(([key, label, n], i) => breakdown.push({ dimension: 'runtime', key, label, completed: n, failed: Math.round(n / 18), unknown: i === 2 ? 1 : 0, median_run_ms: [6, 14, 18, 3, 1][i]! * 60_000, todos_done: Math.round(n / 3) }))
    connectors.forEach((c, i) =>
      breakdown.push({
        dimension: 'connector',
        key: c.connector_ref,
        label: c.display_name,
        completed: c.state === 'connected' ? 12 - i : 0,
        failed: 0,
        unknown: 0,
        todos_done: c.state === 'connected' ? 6 : 0,
        messages_in: c.state === 'connected' ? 84 - i * 10 : 0,
        ...(c.last_seen_at ? { last_active_at: c.last_seen_at } : {}),
      }),
    )
    for (const [i, t] of (snapshot.agent_teams ?? []).entries()) breakdown.push({ dimension: 'team', key: t.team_ref, label: t.display_name, completed: 40 - i * 12, failed: 2 - i, unknown: i, median_run_ms: (9 + i * 4) * 60_000, todos_done: 14 - i * 3 })
    const heatmap = Array.from({ length: 7 }, (_, w) => Array.from({ length: 24 }, (_, h) => (w >= 5 ? (h >= 10 && h <= 16 ? Math.round(rnd() * 2) : 0) : h >= 9 && h <= 19 ? Math.round(1 + rnd() * (h === 10 || h === 15 ? 6 : 3)) : h === 2 ? 2 : 0)))
    const ago = (h: number) => new Date(anchor - h * 3_600_000).toISOString()
    const tools = [
      { kind: 'builtin', name: 'web_search', label: '联网搜索', calls: 612, failed: 9, bots: 4, last_used_at: ago(1) },
      { kind: 'builtin', name: 'files_read', label: '读文件', calls: 540, failed: 2, bots: 5, last_used_at: ago(0.5) },
      { kind: 'skill', name: 'internet-access', label: '联网查资料', calls: 318, failed: 6, bots: 2, last_used_at: ago(2) },
      { kind: 'builtin', name: 'todos', label: '管理待办', calls: 287, failed: 0, bots: 5, last_used_at: ago(3) },
      { kind: 'builtin', name: 'web_fetch', label: '读网页', calls: 254, failed: 14, bots: 3, last_used_at: ago(1.5) },
      { kind: 'mcp', name: 'MCP 网关/search', label: 'MCP 网关 · 跨服务检索', calls: 176, failed: 3, bots: 2, last_used_at: ago(5) },
      { kind: 'builtin', name: 'files_write', label: '写文件', calls: 149, failed: 1, bots: 3, last_used_at: ago(4) },
      { kind: 'skill', name: 'meeting-minutes', label: '会议纪要', calls: 88, failed: 0, bots: 1, last_used_at: ago(20) },
      { kind: 'mcp', name: 'Gitea/list_issues', label: 'Gitea · 列出议题', calls: 71, bots: 1, last_used_at: ago(9) },
      { kind: 'builtin', name: 'shell', label: '运行命令', calls: 64, failed: 5, bots: 2, last_used_at: ago(6) },
      { kind: 'skill', name: 'pdf', label: 'PDF 读写', calls: 37, failed: 1, bots: 1, last_used_at: ago(30) },
      { kind: 'mcp', name: 'Gitea/create_issue', label: 'Gitea · 新建议题', calls: 12, failed: 0, bots: 1, last_used_at: ago(50) },
      { kind: 'builtin', name: 'send_message', label: '对外发消息', calls: 9, bots: 1, last_used_at: ago(26) },
    ]
    return normalizeStatsRollup({ generated_at: this.anchorIso, days, breakdown, heatmap, tools })
  }

  // ---------- Skills ----------

  listSkills(): SkillItem[] {
    this.need('skills', 'skills_registry')
    return [...this.skills.values()].map((x) => structuredClone(x))
  }

  setSkillState(ref: string, state: 'enabled' | 'disabled', expectedRevision: number): SkillItem {
    this.need('skills', 'skills_registry')
    const cur = this.skills.get(ref) ?? fail('not_found', 'Skill not found.')
    if (cur.revision !== expectedRevision) fail('revision_conflict', 'Skill changed elsewhere.')
    if (cur.state === 'invalid') fail('invalid_argument', 'Invalid skill cannot be enabled until fixed.', 'inspect_status')
    const next = { ...cur, state, revision: cur.revision + 1, updated_at: new Date(Date.parse(at) + ++this.seq * 60_000).toISOString() }
    this.skills.set(ref, next)
    this.note('skill.state_changed', 'skill', ref, `${state === 'enabled' ? '启用' : '停用'}技能：${cur.display_name}`, { state })
    return structuredClone(next)
  }

  // ---------- MCP ----------

  listServers(): McpServerItem[] {
    this.need('mcp', 'mcp_servers')
    return [...this.servers.values()].map((x) => structuredClone(x))
  }

  setServerEnabled(ref: string, enabled: boolean, expectedRevision: number): McpServerItem {
    this.need('mcp', 'mcp_servers')
    const cur = this.servers.get(ref) ?? fail('not_found', 'MCP server not found.')
    if (cur.revision !== expectedRevision) fail('revision_conflict', 'MCP server changed elsewhere.')
    const state = enabled ? (cur.auth === 'missing' ? 'disconnected' : ref === 'mcp_browser' ? 'error' : 'connected') : 'disabled'
    const next: McpServerItem = { ...cur, state, revision: cur.revision + 1 }
    this.servers.set(ref, next)
    this.note('mcp.state_changed', 'mcp_server', ref, `${enabled ? '启用' : '停用'} MCP：${cur.display_name}`, { enabled })
    return structuredClone(next)
  }

  probeServer(ref: string): McpServerItem {
    this.need('mcp', 'mcp_servers')
    const cur = this.servers.get(ref) ?? fail('not_found', 'MCP server not found.')
    const next: McpServerItem = {
      ...cur,
      last_checked_at: new Date(Date.parse(at) + ++this.seq * 60_000).toISOString(),
      ...(ref === 'mcp_browser' && cur.state !== 'disabled' ? { state: 'error' as const, detail: '启动后 5 秒内没有握手' } : {}),
    }
    this.servers.set(ref, next)
    return structuredClone(next)
  }

  addServer(draft: McpServerDraft): McpServerItem {
    this.need('mcp', 'mcp_servers')
    const name = draft.display_name.trim()
    const endpoint = draft.endpoint.trim()
    if (!name || !endpoint) fail('invalid_argument', 'Name and endpoint are required.', 'inspect_status')
    const ref = `mcp_user_${++this.seq}`
    // 只留主机名 / 命令名，不回显完整地址
    const label = draft.transport === 'stdio' ? endpoint.split(/\s+/)[0]! : endpoint.replace(/^https?:\/\//, '').split(/[/?#]/)[0]!
    const item = normalizeMcpServer({ server_ref: ref, display_name: name, transport: draft.transport, endpoint_label: label, state: 'disconnected', detail: '已登记，等待首次探测', auth: 'none', tools: [], used_by: [], revision: 1 })!
    this.servers.set(ref, item)
    this.note('mcp.added', 'mcp_server', ref, `登记 MCP：${name}`, { transport: draft.transport })
    return structuredClone(item)
  }

  // ---------- Bot 工具策略 ----------

  policyFor(snapshot: UiSnapshot, botRef: string): BotToolPolicy {
    this.need('botTools', 'bot_tools')
    const bot = snapshot.bots.find((b) => b.bot_ref === botRef) ?? fail('not_found', 'Bot not found.')
    const cur = this.policies.get(botRef)
    if (cur) return structuredClone(cur)
    const skills = [...this.skills.values()].filter((s) => s.used_by.includes(botRef)).map((s) => s.skill_ref)
    const mcp = [...this.servers.values()].filter((m) => m.used_by.includes(botRef)).map((m) => ({ server_ref: m.server_ref, tools: [] }))
    const p = normalizeBotToolPolicy({ bot_ref: botRef, builtin: defaultBuiltin(bot.job), skills, mcp, approval: 'write', configured_by: 'default', updated_at: at, revision: 1 })!
    this.policies.set(botRef, p)
    return structuredClone(p)
  }

  updatePolicy(snapshot: UiSnapshot, botRef: string, patch: BotToolPolicyPatch, expectedRevision: number, by: 'user' | 'agent' = 'user'): BotToolPolicy {
    const cur = this.policyFor(snapshot, botRef)
    if (cur.revision !== expectedRevision) fail('revision_conflict', 'Tool policy changed elsewhere.')
    const builtin = patch.builtin ? patch.builtin.filter((t) => (BUILTIN_TOOLS as readonly string[]).includes(t)) : cur.builtin
    const next = normalizeBotToolPolicy({ ...cur, ...patch, builtin, configured_by: by, revision: cur.revision + 1, updated_at: new Date(Date.parse(at) + ++this.seq * 60_000).toISOString() })!
    this.policies.set(botRef, next)
    for (const s of this.skills.values()) {
      const has = next.skills.includes(s.skill_ref)
      const used_by = has ? [...new Set([...s.used_by, botRef])] : s.used_by.filter((r) => r !== botRef)
      this.skills.set(s.skill_ref, { ...s, used_by })
    }
    for (const m of this.servers.values()) {
      const has = next.mcp.some((g) => g.server_ref === m.server_ref)
      const used_by = has ? [...new Set([...m.used_by, botRef])] : m.used_by.filter((r) => r !== botRef)
      this.servers.set(m.server_ref, { ...m, used_by })
    }
    const name = snapshot.bots.find((b) => b.bot_ref === botRef)?.display_name ?? botRef
    this.note('bot.tools_updated', 'bot', botRef, `${by === 'agent' ? 'Agent 提议并已应用' : '修改'}工具：${name}`, { builtin: next.builtin.length, skills: next.skills.length, mcp: next.mcp.length, approval: next.approval })
    return structuredClone(next)
  }

  /** 「交给 Agent 配置」：按岗位与说明挑一份工具，写成 configured_by=agent（演示用确定性规则） */
  agentSuggest(snapshot: UiSnapshot, botRef: string): BotToolPolicyPatch {
    const bot = snapshot.bots.find((b) => b.bot_ref === botRef) ?? fail('not_found', 'Bot not found.')
    const text = `${bot.display_name} ${bot.role_summary ?? ''}`
    const builtin = new Set(defaultBuiltin(bot.job))
    if (/研究|调研|资料|research/i.test(text)) ['web_search', 'web_fetch'].forEach((t) => builtin.add(t as BuiltinTool))
    if (/代码|开发|code/i.test(text)) ['files_read', 'files_write', 'shell'].forEach((t) => builtin.add(t as BuiltinTool))
    const skills = [...this.skills.values()].filter((s) => s.state === 'enabled' && (s.name === 'internet-access' || (/纪要|会议/.test(text) && s.name === 'meeting-minutes'))).map((s) => s.skill_ref)
    return { builtin: [...builtin], skills, approval: 'write' }
  }

  // ---------- 连接器接入 ----------

  listFrameworks(): ConnectorFramework[] {
    this.need('connectorSetup', 'connector_setup')
    return this.frameworks.map((f) => structuredClone(f))
  }

  createdConnectors(): ConnectorItem[] {
    return this.created.map((c) => structuredClone(c))
  }

  createConnector(draft: ConnectorDraft): ConnectorItem {
    this.need('connectorSetup', 'connector_setup')
    const fw = this.frameworks.find((f) => f.framework_ref === draft.framework_ref) ?? fail('not_found', 'Framework not found.')
    if (fw.state === 'not_installed' || fw.state === 'unsupported') fail('invalid_argument', `${fw.display_name} is not installed on the control plane.`, 'inspect_status')
    const name = draft.display_name.trim()
    if (!name) fail('invalid_argument', 'Display name is required.', 'inspect_status')
    if (!fw.platforms.includes(draft.platform)) fail('invalid_argument', 'Platform not offered by this framework.', 'inspect_status')
    // secret 字段即使被塞进来也丢掉
    const secretKeys = new Set(fw.fields.filter((f) => f.kind === 'secret').map((f) => f.key))
    const chat = Object.entries(draft.config).find(([k]) => k === 'chat_label' && !secretKeys.has(k))?.[1]
    const ref = `cn_user_${++this.seq}`
    const driver = fw.kind === 'hermes_gateway' ? 'hermes_gateway' : fw.kind === 'openclaw' ? 'openclaw' : fw.kind === 'webhook' ? 'webhook' : 'fake'
    const fake = driver === 'fake'
    const c = normalizeConnector({
      connector_ref: ref,
      platform: draft.platform,
      display_name: name.slice(0, 60),
      driver,
      state: fake ? 'connected' : driver === 'webhook' ? 'not_configured' : 'disconnected',
      detail: fake ? '本地演示：消息不会离开本机' : driver === 'webhook' ? '等待平台的第一次回调；签名密钥请在控制面的凭据入口填写' : '已登记，等待网关报到',
      ...(chat ? { account_label: chat.slice(0, 60) } : {}),
      capabilities: { inbound: fake, send: fake, todo_sync: fake },
      ...(fw.install_hint && !fake ? { setup_hint: fw.install_hint } : {}),
      removable: true,
      updated_at: new Date(Date.parse(at) + this.seq * 60_000).toISOString(),
    })
    this.created.push(c)
    this.note('connector.created', 'connector', ref, `新建连接器：${name}`, { framework: fw.framework_ref, platform: draft.platform })
    return structuredClone(c)
  }

  removeConnector(ref: string): void {
    this.need('connectorSetup', 'connector_setup')
    const i = this.created.findIndex((c) => c.connector_ref === ref)
    if (i < 0) fail('invalid_argument', 'Only connectors created here can be removed here.', 'inspect_status')
    const [c] = this.created.splice(i, 1)
    this.note('connector.removed', 'connector', ref, `移除连接器：${c!.display_name}`)
  }
}
