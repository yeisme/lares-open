/**
 * assistant.tooling.v1 的客户端投影（客户端自有的可选合同，后端见 docs/integration/tooling-stats-backend-handoff.md）：
 * - 统计汇总（stats_rollup）：按天的运行结局、待办吞吐、决策数，与按 Bot / 运行时 / 连接器 / 编队的分解；
 * - Skills 目录（skills_registry）与 MCP 服务（mcp_servers）；
 * - Bot 工具策略（bot_tools）：每个 Bot 能用哪些内置工具、Skills、MCP 工具，以及何时要你批准；
 * - 连接器接入（connector_setup）：可接入的框架目录（原生 / 复用 Hermes 网关、OpenClaw）与新建连接器。
 * 未声明的能力一律 false（fail-closed）；未知状态永远不当成「正常」或 0。
 * 凭据从不经过客户端：只出现「已设置 / 未设置」，配置里只放非敏感字段。
 */
import { RUNTIME_KINDS, type RuntimeKind } from './runtime-todo'

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const optStr = (v: unknown, max = 120) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const reqStr = (v: unknown, max = 120) => optStr(v, max) ?? ''
const nonNegInt = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined)
const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T => ((allowed as readonly string[]).includes(String(v)) ? (v as T) : fallback)
const strList = (v: unknown, max = 40, len = 60) => (Array.isArray(v) ? v : []).map((x) => optStr(x, len)).filter((x): x is string => Boolean(x)).slice(0, max)
const isoOr = (v: unknown) => {
  const s = optStr(v, 40)
  return s && !Number.isNaN(Date.parse(s)) ? s : undefined
}

// ---------- 统计汇总 ----------

export interface StatsDay {
  /** 本地日期 YYYY-MM-DD */
  day: string
  completed: number
  failed: number
  cancelled: number
  /** unknown / reconcile_required：单独计，不并入成功或失败 */
  unknown: number
  todos_created: number
  todos_done: number
  decisions: number
  /** 工具调用次数；缺省 = 控制面没统计（不当 0） */
  tool_calls?: number
  /** 发起的批准请求数 */
  approvals?: number
  /** 当天「等你批准」时长的中位（毫秒） */
  approval_wait_p50_ms?: number
}

export const STATS_DIMENSIONS = ['bot', 'runtime', 'connector', 'team'] as const
export type StatsDimension = (typeof STATS_DIMENSIONS)[number]

export interface StatsBreakdownRow {
  dimension: StatsDimension
  key: string
  label: string
  completed: number
  failed: number
  unknown: number
  /** 中位耗时（毫秒）；缺省 = 不知道 */
  median_run_ms?: number
  todos_done: number
  /** 连接器：收到的消息数 */
  messages_in?: number
  last_active_at?: string
  tool_calls?: number
  approval_wait_p50_ms?: number
}

export const STATS_TOOL_KINDS = ['builtin', 'skill', 'mcp'] as const
export type StatsToolKind = (typeof STATS_TOOL_KINDS)[number]

/** 整段汇总期内某个工具（内置工具 / Skill / MCP 工具）的使用 */
export interface StatsToolRow {
  kind: StatsToolKind
  /** 内置工具 id、Skill 名或 `服务器/工具` */
  name: string
  label: string
  calls: number
  /** 失败次数；缺省 = 不知道 */
  failed?: number
  /** 用过它的 Bot 数 */
  bots?: number
  last_used_at?: string
}

export interface StatsRollup {
  schema: 'assistant.stats_rollup.v1'
  generated_at: string
  days: StatsDay[]
  breakdown: StatsBreakdownRow[]
  /** 运行开始时刻分布：7 行（周一…周日）× 24 列；缺省 = 没给 */
  heatmap?: number[][]
  /** 工具使用排行；缺省 = 控制面没统计 */
  tools?: StatsToolRow[]
}

const count = (v: unknown) => nonNegInt(v) ?? 0
/** 只带上合法的可选计数；缺省或非法的字段直接不出现（= 不知道） */
function optInts<K extends string>(x: Record<string, unknown>, keys: K[]): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {}
  for (const k of keys) {
    const v = nonNegInt(x[k])
    if (v !== undefined) out[k] = v
  }
  return out
}

export function normalizeStatsRollup(raw: unknown): StatsRollup {
  const r = rec(raw)
  const days = (Array.isArray(r.days) ? r.days : [])
    .map((d) => {
      const x = rec(d)
      const day = optStr(x.day, 10)
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined
      return {
        day,
        completed: count(x.completed),
        failed: count(x.failed),
        cancelled: count(x.cancelled),
        unknown: count(x.unknown),
        todos_created: count(x.todos_created),
        todos_done: count(x.todos_done),
        decisions: count(x.decisions),
        ...optInts(x, ['tool_calls', 'approvals', 'approval_wait_p50_ms']),
      }
    })
    .filter((d): d is StatsDay => Boolean(d))
    .sort((a, b) => a.day.localeCompare(b.day))
  const breakdown = (Array.isArray(r.breakdown) ? r.breakdown : [])
    .map((b) => {
      const x = rec(b)
      const key = optStr(x.key)
      const dimension = pick(STATS_DIMENSIONS, x.dimension, 'bot')
      if (!key || !(STATS_DIMENSIONS as readonly string[]).includes(String(x.dimension))) return undefined
      const row: StatsBreakdownRow = {
        dimension,
        key,
        label: optStr(x.label, 60) ?? key,
        completed: count(x.completed),
        failed: count(x.failed),
        unknown: count(x.unknown),
        todos_done: count(x.todos_done),
      }
      const ms = nonNegInt(x.median_run_ms)
      if (ms !== undefined) row.median_run_ms = ms
      const msgs = nonNegInt(x.messages_in)
      if (msgs !== undefined) row.messages_in = msgs
      const last = isoOr(x.last_active_at)
      if (last) row.last_active_at = last
      Object.assign(row, optInts(x, ['tool_calls', 'approval_wait_p50_ms']))
      return row
    })
    .filter((b): b is StatsBreakdownRow => Boolean(b))
  const heat = Array.isArray(r.heatmap) && r.heatmap.length === 7 ? r.heatmap.map((row) => (Array.isArray(row) && row.length === 24 ? row.map(count) : null)) : null
  const tools = Array.isArray(r.tools)
    ? r.tools
        .map((t) => {
          const x = rec(t)
          const name = optStr(x.name, 120)
          const calls = nonNegInt(x.calls)
          if (!name || calls === undefined || !(STATS_TOOL_KINDS as readonly string[]).includes(String(x.kind))) return undefined
          const row: StatsToolRow = { kind: x.kind as StatsToolKind, name, label: optStr(x.label, 60) ?? name, calls, ...optInts(x, ['failed', 'bots']) }
          const last = isoOr(x.last_used_at)
          if (last) row.last_used_at = last
          return row
        })
        .filter((t): t is StatsToolRow => Boolean(t))
        .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    : undefined
  return {
    schema: 'assistant.stats_rollup.v1',
    generated_at: isoOr(r.generated_at) ?? new Date(0).toISOString(),
    days,
    breakdown,
    ...(heat && heat.every(Boolean) ? { heatmap: heat as number[][] } : {}),
    ...(tools ? { tools } : {}),
  }
}

// ---------- Skills ----------

export const SKILL_SOURCES = ['yeisme', 'imported', 'local', 'agent_made'] as const
export type SkillSource = (typeof SKILL_SOURCES)[number] | 'unsupported'
export const SKILL_STATES = ['enabled', 'disabled', 'invalid'] as const
export type SkillState = (typeof SKILL_STATES)[number] | 'unknown'

export interface SkillItem {
  skill_ref: string
  /** 机器名（技能目录名） */
  name: string
  display_name: string
  description: string
  source: SkillSource
  version?: string
  state: SkillState
  /** invalid 的原因（如 SKILL.md 缺 frontmatter） */
  detail?: string
  /** 用到这个技能的 Bot */
  used_by: string[]
  updated_at: string
  revision: number
}

export function normalizeSkill(raw: unknown): SkillItem | undefined {
  const s = rec(raw)
  const skill_ref = optStr(s.skill_ref)
  const name = optStr(s.name, 64)
  if (!skill_ref || !name) return undefined
  return {
    skill_ref,
    name,
    display_name: optStr(s.display_name, 60) ?? name,
    description: reqStr(s.description, 400),
    source: pick([...SKILL_SOURCES, 'unsupported'] as const, s.source, 'unsupported'),
    ...(optStr(s.version, 24) ? { version: optStr(s.version, 24) } : {}),
    state: pick([...SKILL_STATES, 'unknown'] as const, s.state, 'unknown'),
    ...(optStr(s.detail, 200) ? { detail: optStr(s.detail, 200) } : {}),
    used_by: strList(s.used_by),
    updated_at: isoOr(s.updated_at) ?? new Date(0).toISOString(),
    revision: nonNegInt(s.revision) ?? 0,
  }
}

export const normalizeSkillList = (raw: unknown): SkillItem[] =>
  (Array.isArray(rec(raw).skills) ? (rec(raw).skills as unknown[]) : []).map(normalizeSkill).filter((x): x is SkillItem => Boolean(x))

// ---------- MCP 服务 ----------

export const MCP_TRANSPORTS = ['stdio', 'http', 'sse'] as const
export type McpTransport = (typeof MCP_TRANSPORTS)[number] | 'unsupported'
export const MCP_STATES = ['connected', 'disconnected', 'error', 'disabled'] as const
export type McpState = (typeof MCP_STATES)[number] | 'unknown'
export const TOOL_RISKS = ['read', 'write', 'external'] as const
/** read 只读；write 改本机或控制面数据；external 对外发消息 / 花钱；unknown 按最高风险对待 */
export type ToolRisk = (typeof TOOL_RISKS)[number] | 'unknown'

export interface McpToolItem {
  name: string
  description?: string
  risk: ToolRisk
}

export interface McpServerItem {
  server_ref: string
  display_name: string
  transport: McpTransport
  /** 只给命令名或主机名，不给完整地址 / 参数（可能含凭据） */
  endpoint_label?: string
  state: McpState
  detail?: string
  /** 凭据只给「是否已设置」 */
  auth: 'none' | 'set' | 'missing'
  tools: McpToolItem[]
  last_checked_at?: string
  used_by: string[]
  revision: number
}

function normalizeTool(raw: unknown): McpToolItem | undefined {
  const t = rec(raw)
  const name = optStr(t.name, 64)
  if (!name) return undefined
  return { name, ...(optStr(t.description, 200) ? { description: optStr(t.description, 200) } : {}), risk: pick([...TOOL_RISKS, 'unknown'] as const, t.risk, 'unknown') }
}

export function normalizeMcpServer(raw: unknown): McpServerItem | undefined {
  const m = rec(raw)
  const server_ref = optStr(m.server_ref)
  if (!server_ref) return undefined
  return {
    server_ref,
    display_name: optStr(m.display_name, 60) ?? server_ref,
    transport: pick([...MCP_TRANSPORTS, 'unsupported'] as const, m.transport, 'unsupported'),
    ...(optStr(m.endpoint_label, 80) ? { endpoint_label: optStr(m.endpoint_label, 80) } : {}),
    state: pick([...MCP_STATES, 'unknown'] as const, m.state, 'unknown'),
    ...(optStr(m.detail, 200) ? { detail: optStr(m.detail, 200) } : {}),
    auth: pick(['none', 'set', 'missing'] as const, m.auth, 'missing'),
    tools: (Array.isArray(m.tools) ? m.tools : []).map(normalizeTool).filter((x): x is McpToolItem => Boolean(x)).slice(0, 200),
    ...(isoOr(m.last_checked_at) ? { last_checked_at: isoOr(m.last_checked_at) } : {}),
    used_by: strList(m.used_by),
    revision: nonNegInt(m.revision) ?? 0,
  }
}

export const normalizeMcpServerList = (raw: unknown): McpServerItem[] =>
  (Array.isArray(rec(raw).servers) ? (rec(raw).servers as unknown[]) : []).map(normalizeMcpServer).filter((x): x is McpServerItem => Boolean(x))

export interface McpServerDraft {
  display_name: string
  transport: 'stdio' | 'http' | 'sse'
  /** stdio：命令名；http / sse：地址。凭据不在这里，走控制面的凭据入口 */
  endpoint: string
}

// ---------- Bot 工具策略 ----------

export const BUILTIN_TOOLS = [
  'web_search',
  'web_fetch',
  'files_read',
  'files_write',
  'shell',
  'todos',
  'artifacts',
  'send_message',
  'memory_recall',
  'memory_save',
  'chrome_relay',
  'vision_extract',
  'ecosystem_delegate',
] as const
export type BuiltinTool = (typeof BUILTIN_TOOLS)[number]
export const BUILTIN_TOOL_RISK: Record<BuiltinTool, ToolRisk> = {
  web_search: 'read',
  web_fetch: 'read',
  files_read: 'read',
  files_write: 'write',
  shell: 'write',
  todos: 'write',
  artifacts: 'write',
  send_message: 'external',
  memory_recall: 'read',
  memory_save: 'write',
  chrome_relay: 'external',
  vision_extract: 'read',
  ecosystem_delegate: 'external',
}
/**
 * 内置工具的执行状态。`ecosystem_delegate` 只在契约里占位：
 * 控制面尚未接任何执行器（截至 2026-11 S0 安全切片），打开开关不会有任何运行时行为。
 * UI 必须把它渲染为不可用并说明原因，直到接入遵守 Tier 2 payload_digest
 * 确认的 EcosystemDelegatorHub 执行器为止。
 */
export const BUILTIN_TOOL_STATUS: Record<BuiltinTool, 'available' | 'not_implemented'> = {
  web_search: 'available',
  web_fetch: 'available',
  files_read: 'available',
  files_write: 'available',
  shell: 'available',
  todos: 'available',
  artifacts: 'available',
  send_message: 'available',
  memory_recall: 'available',
  memory_save: 'available',
  chrome_relay: 'available',
  vision_extract: 'available',
  ecosystem_delegate: 'not_implemented',
}
export const TOOL_APPROVALS = ['never', 'write', 'always'] as const
/** never 不用批；write 改东西 / 对外前要批；always 每次都批 */
export type ToolApproval = (typeof TOOL_APPROVALS)[number]

export interface BotMcpGrant {
  server_ref: string
  /** 空数组 = 整个服务都可用 */
  tools: string[]
}

export interface BotToolPolicy {
  bot_ref: string
  builtin: BuiltinTool[]
  skills: string[]
  mcp: BotMcpGrant[]
  approval: ToolApproval
  /** 由谁定的：你手动、Bot 自己提议后你同意、默认 */
  configured_by: 'user' | 'agent' | 'default'
  updated_at: string
  revision: number
}

export type BotToolPolicyPatch = Partial<Pick<BotToolPolicy, 'builtin' | 'skills' | 'mcp' | 'approval'>>

export function normalizeBotToolPolicy(raw: unknown): BotToolPolicy | undefined {
  const p = rec(raw)
  const bot_ref = optStr(p.bot_ref)
  if (!bot_ref) return undefined
  return {
    bot_ref,
    builtin: strList(p.builtin).filter((t): t is BuiltinTool => (BUILTIN_TOOLS as readonly string[]).includes(t)),
    skills: strList(p.skills, 60),
    mcp: (Array.isArray(p.mcp) ? p.mcp : [])
      .map((g) => {
        const x = rec(g)
        const server_ref = optStr(x.server_ref)
        return server_ref ? { server_ref, tools: strList(x.tools, 200, 64) } : undefined
      })
      .filter((g): g is BotMcpGrant => Boolean(g)),
    // 未知批准档按最严（always）处理
    approval: pick(TOOL_APPROVALS, p.approval, 'always'),
    configured_by: pick(['user', 'agent', 'default'] as const, p.configured_by, 'default'),
    updated_at: isoOr(p.updated_at) ?? new Date(0).toISOString(),
    revision: nonNegInt(p.revision) ?? 0,
  }
}

// ---------- 连接器接入 ----------

export const CONNECTOR_FRAMEWORK_KINDS = [
  'native',
  'feishu_ws',
  'wecom_stream',
  'dingtalk_stream',
  'mail_calendar',
  'chrome_relay',
  'mcp_gateway',
  'hermes_gateway',
  'openclaw',
  'webhook',
  /** 预设模板：只是接入说明与字段，需要控制面有对应驱动才真正可用（无驱动时客户端标「未接入」） */
  'preset',
] as const
export type ConnectorFrameworkKind = (typeof CONNECTOR_FRAMEWORK_KINDS)[number] | 'unsupported'
export const FRAMEWORK_STATES = ['ready', 'needs_setup', 'not_installed', 'unsupported'] as const
export type FrameworkState = (typeof FRAMEWORK_STATES)[number] | 'unknown'

export interface FrameworkField {
  key: string
  label: string
  /** secret 字段客户端不收：只提示去控制面的凭据入口 */
  kind: 'text' | 'select' | 'secret'
  options?: string[]
  placeholder?: string
  required?: boolean
}

export interface ConnectorFramework {
  framework_ref: string
  kind: ConnectorFrameworkKind
  display_name: string
  summary: string
  /** native = 控制面自带；reuse = 复用开源项目 */
  origin: 'native' | 'reuse'
  license?: string
  homepage?: string
  platforms: string[]
  state: FrameworkState
  detail?: string
  install_hint?: string
  setup_steps: string[]
  fields: FrameworkField[]
}

function normalizeField(raw: unknown): FrameworkField | undefined {
  const f = rec(raw)
  const key = optStr(f.key, 40)
  if (!key || !/^[a-z][a-z0-9_]*$/.test(key)) return undefined
  return {
    key,
    label: optStr(f.label, 40) ?? key,
    kind: pick(['text', 'select', 'secret'] as const, f.kind, 'text'),
    ...(Array.isArray(f.options) ? { options: strList(f.options, 20, 40) } : {}),
    ...(optStr(f.placeholder, 80) ? { placeholder: optStr(f.placeholder, 80) } : {}),
    ...(f.required === true ? { required: true } : {}),
  }
}

export function normalizeConnectorFramework(raw: unknown): ConnectorFramework | undefined {
  const c = rec(raw)
  const framework_ref = optStr(c.framework_ref)
  if (!framework_ref) return undefined
  const homepage = optStr(c.homepage, 200)
  return {
    framework_ref,
    kind: pick([...CONNECTOR_FRAMEWORK_KINDS, 'unsupported'] as const, c.kind, 'unsupported'),
    display_name: optStr(c.display_name, 60) ?? framework_ref,
    summary: reqStr(c.summary, 300),
    origin: c.origin === 'reuse' ? 'reuse' : 'native',
    ...(optStr(c.license, 30) ? { license: optStr(c.license, 30) } : {}),
    // 只收 https 链接
    ...(homepage && homepage.startsWith('https://') ? { homepage } : {}),
    platforms: strList(c.platforms, 20, 30),
    state: pick([...FRAMEWORK_STATES, 'unknown'] as const, c.state, 'unknown'),
    ...(optStr(c.detail, 200) ? { detail: optStr(c.detail, 200) } : {}),
    ...(optStr(c.install_hint, 120) ? { install_hint: optStr(c.install_hint, 120) } : {}),
    setup_steps: strList(c.setup_steps, 10, 200),
    fields: (Array.isArray(c.fields) ? c.fields : []).map(normalizeField).filter((x): x is FrameworkField => Boolean(x)).slice(0, 12),
  }
}

export const normalizeFrameworkList = (raw: unknown): ConnectorFramework[] =>
  (Array.isArray(rec(raw).frameworks) ? (rec(raw).frameworks as unknown[]) : []).map(normalizeConnectorFramework).filter((x): x is ConnectorFramework => Boolean(x))

export interface ConnectorDraft {
  framework_ref: string
  platform: string
  display_name: string
  /** 只放非敏感字段（secret 字段不收） */
  config: Record<string, string>
}

// ---------- 运行时接入（与连接器同一页管理） ----------

export interface RuntimeFramework {
  kind: RuntimeKind
  display_name: string
  summary: string
  origin: 'native' | 'reuse'
  homepage?: string
  enable_hint?: string
}

/** 运行时的说明是客户端自带的静态目录（只是文字；启停仍由控制面决定） */
export const RUNTIME_FRAMEWORKS: RuntimeFramework[] = [
  { kind: 'pa_native', display_name: 'Lares 原生内核（Pi）', summary: '第一方内嵌 Pi SDK 运行时：支持多模型切换、受控办公工具集、流式步骤与零外部网关开箱即用。', origin: 'native' },
  { kind: 'codex', display_name: 'Codex CLI', summary: '在工作树里改代码、跑测试；会消耗模型额度。', origin: 'reuse', homepage: 'https://github.com/openai/codex', enable_hint: 'PA_RUNTIME_CODEX=1' },
  { kind: 'claude_code', display_name: 'Claude Code（ACP）', summary: '经 Agent Client Protocol 适配器接入。', origin: 'reuse', homepage: 'https://agentclientprotocol.com', enable_hint: '安装 ACP 适配器' },
  { kind: 'herdr_core', display_name: 'Herdr Core', summary: '本机终端编排：给每个 Agent 一个可观察的终端。', origin: 'native' },
  { kind: 'fake', display_name: '模拟运行时', summary: '本地演示：回复与步骤都是合成的。', origin: 'native' },
]

export const isRuntimeKind = (v: unknown): v is RuntimeKind => (RUNTIME_KINDS as readonly string[]).includes(String(v))
