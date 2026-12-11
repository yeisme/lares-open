import type { CapabilitiesSummary } from '@pa/contracts'

/**
 * Office Agent 体验面的共享契约与纯函数选择器（assistant.office_evolution.v1）。
 *
 * 这里只放**可序列化的投影**与**纯函数**：类型、规范化、锁屏选择器、导入校验、插件帧信封解析。
 * 真源（Memory 库、Prompt App、Plugin、Realtime 会话）仍然只在控制面；客户端不做乐观写入。
 *
 * 与 `@pa/contracts` 的关系：office 五个能力位（memory_vault / prompt_apps / plugins_v1 /
 * realtime_multimodal / interactive_artifacts）尚未进入 CapabilitiesSummary 的冻结字段，
 * 因此一律通过 {@link readOfficeCapabilities} 读取——缺省即 false（fail-closed），
 * 老控制面不会因为多问一句就以为开了能力。契约字段落地后可原地替换为直接读 features。
 */

export const OFFICE_EVOLUTION_SCHEMA = 'assistant.office_evolution.v1'

export const OFFICE_CAPABILITY_KEYS = [
  'memory_vault',
  'prompt_apps',
  'plugins_v1',
  'realtime_multimodal',
  'interactive_artifacts',
] as const

export type OfficeCapabilityKey = (typeof OFFICE_CAPABILITY_KEYS)[number]
export type OfficeCapabilities = Record<OfficeCapabilityKey, boolean>

/**
 * 读 office 能力位。未声明 / 类型不是 true 一律 false：
 * 老控制面、空 capabilities、拼错的字段名都不会让写入口亮起来。
 */
export function readOfficeCapabilities(caps: CapabilitiesSummary | null | undefined): OfficeCapabilities {
  const features = (caps?.features ?? null) as unknown as Record<string, unknown> | null
  const out = {} as OfficeCapabilities
  for (const key of OFFICE_CAPABILITY_KEYS) out[key] = features?.[key] === true
  return out
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function bool(value: unknown): boolean {
  return value === true
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
}

// ---------------------------------------------------------------------------
// Memory Vault
// ---------------------------------------------------------------------------

export const MEMORY_DURABILITIES = ['session', 'thread', 'long_term'] as const
export type MemoryDurability = (typeof MEMORY_DURABILITIES)[number]

export const MEMORY_STATES = ['active', 'needs_review', 'forgotten'] as const
export type MemoryState = (typeof MEMORY_STATES)[number]

/** 记忆可见范围：public 锁屏也照常显示，personal / private 锁屏一律遮蔽 */
export const MEMORY_SCOPES = ['public', 'personal', 'private'] as const
export type MemoryScope = (typeof MEMORY_SCOPES)[number]

export interface MemoryItem {
  schema: 'assistant.memory.v1'
  memory_ref: string
  revision: number
  /** 内容摘要，锁屏下不参与渲染（用展示选择器） */
  content: string
  tags: string[]
  durability: MemoryDurability
  /** 1（随口一提）– 5（必须记住） */
  importance: number
  scope: MemoryScope
  state: MemoryState
  source: 'manual' | 'agent' | 'import' | 'unsupported'
  /** 这条记忆是被哪次会话写进来的（只读溯源） */
  origin_thread?: string
  created_at: string
  updated_at: string
}

export interface MemoryPage {
  memories: MemoryItem[]
  /** 库里一共多少条（过滤后是 memories 的长度） */
  total: number
  forgotten: number
}

const MEMORY_DURABILITY_SET = new Set<string>(MEMORY_DURABILITIES)
const MEMORY_SCOPE_SET = new Set<string>(MEMORY_SCOPES)
const MEMORY_STATE_SET = new Set<string>(MEMORY_STATES)

export function normalizeMemory(raw: unknown): MemoryItem | null {
  const obj = asRecord(raw)
  const ref = str(obj.memory_ref)
  if (!ref) return null
  const durability = str(obj.durability, 'thread')
  const scope = str(obj.scope, 'personal')
  const state = str(obj.state, 'active')
  const source = str(obj.source, 'agent')
  return {
    schema: 'assistant.memory.v1',
    memory_ref: ref,
    revision: num(obj.revision, 1),
    content: str(obj.content),
    tags: strList(obj.tags),
    durability: (MEMORY_DURABILITY_SET.has(durability) ? durability : 'thread') as MemoryDurability,
    importance: Math.min(5, Math.max(1, num(obj.importance, 3))),
    scope: (MEMORY_SCOPE_SET.has(scope) ? scope : 'personal') as MemoryScope,
    state: (MEMORY_STATE_SET.has(state) ? state : 'active') as MemoryState,
    source: (['manual', 'agent', 'import'].includes(source) ? source : 'unsupported') as MemoryItem['source'],
    ...(str(obj.origin_thread) ? { origin_thread: str(obj.origin_thread) } : {}),
    created_at: str(obj.created_at, '1970-01-01T00:00:00Z'),
    updated_at: str(obj.updated_at, '1970-01-01T00:00:00Z'),
  }
}

export const MEMORY_DURABILITY_LABEL_ZH: Record<MemoryDurability, string> = {
  session: '本次会话',
  thread: '这条会话',
  long_term: '长期保留',
}

export const MEMORY_STATE_LABEL_ZH: Record<MemoryState, string> = {
  active: '在用',
  needs_review: '待复核',
  forgotten: '已遗忘',
}

export interface MemoryDisplay {
  /** false 时调用方不应渲染正文（只渲染 placeholder） */
  visible: boolean
  content: string
  /** 一律非空：可见时等于 content */
  placeholder: string
  reason: 'forgotten' | 'locked' | null
}

/** 锁屏 + 遗忘的展示选择器：真源不给正文，客户端也不猜 */
export function selectMemoryDisplay(memory: MemoryItem | null | undefined, locked: boolean): MemoryDisplay {
  if (!memory) return { visible: false, content: '', placeholder: '（没有选中记忆）', reason: null }
  if (memory.state === 'forgotten') {
    return { visible: false, content: '', placeholder: '这条记忆已被遗忘，控制面不再保存正文。', reason: 'forgotten' }
  }
  if (locked && memory.scope !== 'public') {
    return {
      visible: false,
      content: '',
      placeholder: `锁屏保护：${memory.scope === 'private' ? '私密' : '个人'}记忆正文已遮蔽（解锁后可见）。`,
      reason: 'locked',
    }
  }
  return { visible: true, content: memory.content, placeholder: memory.content, reason: null }
}

// ---------------------------------------------------------------------------
// Prompt Apps
// ---------------------------------------------------------------------------

export const PROMPT_APP_FIELD_KINDS = ['text', 'textarea', 'select', 'checkbox', 'number', 'date'] as const
export type PromptAppFieldKind = (typeof PROMPT_APP_FIELD_KINDS)[number]

export const PROMPT_APP_TOOL_MODES = ['read_only', 'write_allowed', 'ask_each_time'] as const
export type PromptAppToolMode = (typeof PROMPT_APP_TOOL_MODES)[number]

export const PROMPT_APP_TOOL_MODE_LABEL_ZH: Record<PromptAppToolMode, string> = {
  read_only: '只读工具',
  write_allowed: '可写工具',
  ask_each_time: '每次都要问',
}

export interface PromptAppFieldOption {
  value: string
  label: string
}

export interface PromptAppField {
  key: string
  label: string
  kind: PromptAppFieldKind
  required: boolean
  placeholder?: string
  helper?: string
  options?: PromptAppFieldOption[]
  max_length?: number
  default_value?: string
}

export interface PromptAppItem {
  schema: 'assistant.prompt_app.v1'
  app_ref: string
  revision: number
  title: string
  summary: string
  tags: string[]
  fields: PromptAppField[]
  model: string
  tool_mode: PromptAppToolMode
  /** 无痕执行：结果不写 Memory */
  incognito: boolean
  run_count: number
  last_run_at?: string
  state: 'ready' | 'invalid' | 'unsupported'
  created_at: string
  updated_at: string
}

const PROMPT_FIELD_KIND_SET = new Set<string>(PROMPT_APP_FIELD_KINDS)
const PROMPT_TOOL_MODE_SET = new Set<string>(PROMPT_APP_TOOL_MODES)

export function normalizePromptAppField(raw: unknown): PromptAppField | null {
  const obj = asRecord(raw)
  const key = str(obj.key)
  const label = str(obj.label)
  if (!key || !label) return null
  const kind = str(obj.kind, 'text')
  const options = Array.isArray(obj.options)
    ? obj.options
        .map((o) => asRecord(o))
        .filter((o) => str(o.value))
        .map((o) => ({ value: str(o.value), label: str(o.label, str(o.value)) }))
    : undefined
  return {
    key,
    label,
    kind: (PROMPT_FIELD_KIND_SET.has(kind) ? kind : 'text') as PromptAppFieldKind,
    required: bool(obj.required),
    ...(str(obj.placeholder) ? { placeholder: str(obj.placeholder) } : {}),
    ...(str(obj.helper) ? { helper: str(obj.helper) } : {}),
    ...(options && options.length > 0 ? { options } : {}),
    ...(num(obj.max_length) > 0 ? { max_length: num(obj.max_length) } : {}),
    ...(str(obj.default_value) ? { default_value: str(obj.default_value) } : {}),
  }
}

export function normalizePromptApp(raw: unknown): PromptAppItem | null {
  const obj = asRecord(raw)
  const ref = str(obj.app_ref)
  const title = str(obj.title)
  if (!ref || !title) return null
  const toolMode = str(obj.tool_mode, 'read_only')
  const state = str(obj.state, 'ready')
  return {
    schema: 'assistant.prompt_app.v1',
    app_ref: ref,
    revision: num(obj.revision, 1),
    title,
    summary: str(obj.summary),
    tags: strList(obj.tags),
    fields: (Array.isArray(obj.fields) ? obj.fields : []).map(normalizePromptAppField).filter((f): f is PromptAppField => f !== null),
    model: str(obj.model, 'unspecified'),
    tool_mode: (PROMPT_TOOL_MODE_SET.has(toolMode) ? toolMode : 'read_only') as PromptAppToolMode,
    incognito: bool(obj.incognito),
    run_count: num(obj.run_count),
    ...(str(obj.last_run_at) ? { last_run_at: str(obj.last_run_at) } : {}),
    state: (['ready', 'invalid'].includes(state) ? state : 'unsupported') as PromptAppItem['state'],
    created_at: str(obj.created_at, '1970-01-01T00:00:00Z'),
    updated_at: str(obj.updated_at, '1970-01-01T00:00:00Z'),
  }
}

export const PROMPT_APP_RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'blocked'] as const
export type PromptAppRunStatus = (typeof PROMPT_APP_RUN_STATUSES)[number]

export interface PromptAppRun {
  schema: 'assistant.prompt_app_run.v1'
  run_ref: string
  app_ref: string
  app_title: string
  inputs: Record<string, string>
  status: PromptAppRunStatus
  /** 只读摘要；锁屏下也用选择器遮蔽 */
  output: string
  model: string
  tool_mode: PromptAppToolMode
  incognito: boolean
  scope: MemoryScope
  created_at: string
}

const PROMPT_RUN_STATUS_SET = new Set<string>(PROMPT_APP_RUN_STATUSES)

export function normalizePromptAppRun(raw: unknown): PromptAppRun | null {
  const obj = asRecord(raw)
  const ref = str(obj.run_ref)
  if (!ref) return null
  const inputsRaw = asRecord(obj.inputs)
  const inputs: Record<string, string> = {}
  for (const [k, v] of Object.entries(inputsRaw)) inputs[k] = typeof v === 'string' ? v : String(v ?? '')
  const status = str(obj.status, 'blocked')
  const toolMode = str(obj.tool_mode, 'read_only')
  const scope = str(obj.scope, 'personal')
  return {
    schema: 'assistant.prompt_app_run.v1',
    run_ref: ref,
    app_ref: str(obj.app_ref),
    app_title: str(obj.app_title),
    inputs,
    status: (PROMPT_RUN_STATUS_SET.has(status) ? status : 'blocked') as PromptAppRunStatus,
    output: str(obj.output),
    model: str(obj.model, 'unspecified'),
    tool_mode: (PROMPT_TOOL_MODE_SET.has(toolMode) ? toolMode : 'read_only') as PromptAppToolMode,
    incognito: bool(obj.incognito),
    scope: (MEMORY_SCOPE_SET.has(scope) ? scope : 'personal') as MemoryScope,
    created_at: str(obj.created_at, '1970-01-01T00:00:00Z'),
  }
}

export interface PromptAppExport {
  schema: 'assistant.prompt_app_export.v1'
  exported_at: string
  apps: PromptAppItem[]
}

export function buildPromptAppExport(apps: PromptAppItem[], exportedAt: string): PromptAppExport {
  return { schema: 'assistant.prompt_app_export.v1', exported_at: exportedAt, apps }
}

export interface PromptAppImportResult {
  apps: PromptAppItem[]
  /** 逐条被拒的原因，给人看的中文 */
  rejected: string[]
}

/**
 * 导入校验：只认 assistant.prompt_app_export.v1（或单条 app / app 数组）。
 * 不清洗、不猜：字段不认识就整条拒掉，并把原因返回给界面按条展示。
 */
export function validatePromptAppImport(raw: unknown): { ok: true; value: PromptAppImportResult } | { ok: false; errors: string[] } {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return { ok: false, errors: ['JSON 是空的。'] }
    try {
      parsed = JSON.parse(text)
    } catch {
      return { ok: false, errors: ['不是合法的 JSON：请检查括号、引号与逗号。'] }
    }
  }
  const obj = asRecord(parsed)
  const errors: string[] = []
  const candidates: unknown[] = Array.isArray(parsed)
    ? parsed
    : obj.schema === 'assistant.prompt_app_export.v1'
      ? Array.isArray(obj.apps)
        ? obj.apps
        : []
      : obj.app_ref !== undefined
        ? [obj]
        : []
  if (candidates.length === 0) {
    errors.push('没找到 Prompt App：需要 assistant.prompt_app_export.v1 的 apps 数组，或一条带 app_ref 的 app。')
    return { ok: false, errors }
  }
  const apps: PromptAppItem[] = []
  const rejected: string[] = []
  candidates.forEach((c, i) => {
    const app = normalizePromptApp(c)
    if (!app) {
      rejected.push(`第 ${i + 1} 条缺少 app_ref 或 title，已跳过。`)
      return
    }
    if (app.fields.length === 0) {
      rejected.push(`「${app.title}」没有任何表单字段，运行它没有意义，已跳过。`)
      return
    }
    apps.push(app)
  })
  if (apps.length === 0) {
    return { ok: false, errors: rejected.length > 0 ? rejected : ['没有可导入的 Prompt App。'] }
  }
  return { ok: true, value: { apps, rejected } }
}

/** 表单初值：select 取第一项，checkbox 为 false，其余为空串 */
export function promptAppInitialValues(app: PromptAppItem): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of app.fields) {
    out[f.key] = f.default_value ?? (f.kind === 'select' ? (f.options?.[0]?.value ?? '') : '')
  }
  return out
}

/** 缺必填就没法跑；返回缺的字段 label，便于界面上手点一下就知道缺什么 */
export function promptAppMissingFields(app: PromptAppItem, values: Record<string, string>): string[] {
  return app.fields.filter((f) => f.required && !(values[f.key] ?? '').trim()).map((f) => f.label)
}

// ---------------------------------------------------------------------------
// Plugins (assistant.plugin.v1)
// ---------------------------------------------------------------------------

export const PLUGIN_TIERS = [0, 1, 2, 3] as const
export type PluginTier = (typeof PLUGIN_TIERS)[number]

export interface PluginPermission {
  scope: string
  label: string
  risk: 'read' | 'write' | 'external' | 'unknown'
}

export interface PluginCredentialRef {
  /** 永远是不透明引用（cred_*），客户端不解析、不缓存 */
  ref: string
  label: string
  state: 'present' | 'missing' | 'expired'
}

export interface PluginUiSlot {
  slot_ref: string
  title: string
  height: number
  /** 只在沙箱 iframe 里解释；带内联 CSP */
  html: string
}

export interface PluginItem {
  schema: 'assistant.plugin.v1'
  plugin_ref: string
  name: string
  version: string
  publisher: string
  tier: PluginTier
  /** 控制面计算的安装包摘要，界面上只读展示 */
  digest: string
  permissions: PluginPermission[]
  credentials: PluginCredentialRef[]
  enabled: boolean
  revision: number
  state: 'enabled' | 'blocked' | 'faulted' | 'rolled_back' | 'installed' | 'disabled' | 'invalid' | 'unsupported'
  ui_slots: PluginUiSlot[]
  installed_at: string
}

const PLUGIN_RISK_SET = new Set(['read', 'write', 'external'])

export function normalizePlugin(raw: unknown): PluginItem | null {
  const obj = asRecord(raw)
  const ref = str(obj.plugin_ref)
  const name = str(obj.name)
  if (!ref || !name) return null
  const tier = num(obj.tier, 3)
  const state = str(obj.state, 'installed')
  const knownStates = ['enabled', 'blocked', 'faulted', 'rolled_back', 'installed', 'disabled', 'invalid'] as const
  const permissions = Array.isArray(obj.permissions)
    ? obj.permissions
        .map((p) => asRecord(p))
        .filter((p) => str(p.scope))
        .map((p) => {
          const risk = str(p.risk, 'unknown')
          return {
            scope: str(p.scope),
            label: str(p.label, str(p.scope)),
            risk: (PLUGIN_RISK_SET.has(risk) ? risk : 'unknown') as PluginPermission['risk'],
          }
        })
    : []
  const credentials = Array.isArray(obj.credentials)
    ? obj.credentials
        .map((c) => asRecord(c))
        .filter((c) => str(c.ref))
        .map((c) => {
          const st = str(c.state, 'missing')
          return {
            ref: str(c.ref),
            label: str(c.label, '凭据'),
            state: (['present', 'missing', 'expired'].includes(st) ? st : 'missing') as PluginCredentialRef['state'],
          }
        })
    : []
  const uiSlots = Array.isArray(obj.ui_slots)
    ? obj.ui_slots
        .map((s) => asRecord(s))
        .filter((s) => str(s.slot_ref))
        .map((s) => ({
          slot_ref: str(s.slot_ref),
          title: str(s.title, '插件界面'),
          height: Math.min(600, Math.max(120, num(s.height, 220))),
          html: str(s.html),
        }))
    : []
  return {
    schema: 'assistant.plugin.v1',
    plugin_ref: ref,
    name,
    version: str(obj.version, '0.0.0'),
    publisher: str(obj.publisher, '未署名发布者'),
    tier: (PLUGIN_TIERS as readonly number[]).includes(tier) ? (tier as PluginTier) : 3,
    digest: str(obj.digest, 'sha256:unavailable'),
    permissions,
    credentials,
    enabled: bool(obj.enabled) || state === 'enabled',
    revision: num(obj.revision, 1),
    state: (knownStates.includes(state as (typeof knownStates)[number]) ? state : 'unsupported') as PluginItem['state'],
    ui_slots: uiSlots,
    installed_at: str(obj.installed_at, '1970-01-01T00:00:00Z'),
  }
}

export const PLUGIN_TIER_LABEL_ZH: Record<PluginTier, string> = {
  0: 'Tier 0 · 只读',
  1: 'Tier 1 · 可逆直执',
  2: 'Tier 2 · 需解锁确认',
  3: 'Tier 3 · 默认禁用',
}

export const PLUGIN_PERMISSION_RISK_LABEL_ZH: Record<PluginPermission['risk'], string> = {
  read: '只读',
  write: '会改东西',
  external: '对外 / 花钱',
  unknown: '风险未知',
}

export const PLUGIN_CREDENTIAL_STATE_LABEL_ZH: Record<PluginCredentialRef['state'], string> = {
  present: '已配置',
  missing: '未配置',
  expired: '已过期',
}

// ---------------------------------------------------------------------------
// Plugin 沙箱帧（postMessage 信封）
// ---------------------------------------------------------------------------

export const PLUGIN_FRAME_SCHEMA = 'assistant.plugin_frame.v1'
export const PLUGIN_FRAME_TYPES = ['ready', 'resize', 'action', 'error', 'ping'] as const
export type PluginFrameType = (typeof PLUGIN_FRAME_TYPES)[number]

export interface PluginFrameEnvelope {
  schema: typeof PLUGIN_FRAME_SCHEMA
  slot_ref: string
  type: PluginFrameType
  payload: Record<string, unknown>
}

const PLUGIN_FRAME_TYPE_SET = new Set<string>(PLUGIN_FRAME_TYPES)

/**
 * 只接受本契约的信封；`event.data` 可能是任意东西（第三方页面、扩展、别的 iframe），
 * 不认识就返回 null，调用方直接丢弃——绝不做宽松解析。
 */
export function parsePluginFrameEnvelope(raw: unknown): PluginFrameEnvelope | null {
  const obj = asRecord(raw)
  if (obj.schema !== PLUGIN_FRAME_SCHEMA) return null
  const slotRef = str(obj.slot_ref)
  const type = str(obj.type)
  if (!slotRef || !PLUGIN_FRAME_TYPE_SET.has(type)) return null
  return {
    schema: PLUGIN_FRAME_SCHEMA,
    slot_ref: slotRef,
    type: type as PluginFrameType,
    payload: asRecord(obj.payload),
  }
}

/** 沙箱内联 CSP：不允许外链、不允许表单提交、不允许内联 style 之外的加载 */
export const PLUGIN_SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

/** 把插件给的 HTML 包进最小文档：带 CSP meta，不带任何同源能力 */
export function buildPluginSlotDocument(html: string, csp = PLUGIN_SANDBOX_CSP): string {
  return [
    '<!doctype html><html lang="zh-CN"><head>',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="referrer" content="no-referrer">',
    '<meta charset="utf-8">',
    '<style>html,body{margin:0;padding:0;background:transparent;color:CanvasText;font:12px/1.5 system-ui,sans-serif}body{padding:8px}</style>',
    '</head><body>',
    html,
    '</body></html>',
  ].join('')
}

// ---------------------------------------------------------------------------
// Realtime voice (assistant.realtime_multimodal.v1)
// ---------------------------------------------------------------------------

export const VOICE_MODALITIES = ['audio', 'audio_vision'] as const
export type VoiceModality = (typeof VOICE_MODALITIES)[number]

export const VOICE_SESSION_STATES = ['idle', 'listening', 'speaking', 'interrupted', 'muted_locked', 'ended'] as const
export type VoiceSessionState = (typeof VOICE_SESSION_STATES)[number]

export interface RealtimeVoiceSession {
  schema: 'assistant.realtime_voice.v1'
  session_id: string
  state: VoiceSessionState
  modality: VoiceModality
  started_at: string
  updated_at: string
  /** 转写摘要：锁屏下一律遮蔽（隐私红线） */
  transcript_preview: string
  vision_frames: number
}

const VOICE_STATE_SET = new Set<string>(VOICE_SESSION_STATES)
const VOICE_MODALITY_SET = new Set<string>(VOICE_MODALITIES)

export function normalizeRealtimeVoiceSession(raw: unknown): RealtimeVoiceSession | null {
  const obj = asRecord(raw)
  const id = str(obj.session_id)
  if (!id) return null
  const state = str(obj.state, 'idle')
  const modality = str(obj.modality, 'audio')
  return {
    schema: 'assistant.realtime_voice.v1',
    session_id: id,
    state: (VOICE_STATE_SET.has(state) ? state : 'ended') as VoiceSessionState,
    modality: (VOICE_MODALITY_SET.has(modality) ? modality : 'audio') as VoiceModality,
    started_at: str(obj.started_at, '1970-01-01T00:00:00Z'),
    updated_at: str(obj.updated_at, '1970-01-01T00:00:00Z'),
    transcript_preview: str(obj.transcript_preview),
    vision_frames: num(obj.vision_frames),
  }
}

export const VOICE_STATE_LABEL_ZH: Record<VoiceSessionState, string> = {
  idle: '待说话',
  listening: '正在听',
  speaking: '正在说',
  interrupted: '已打断',
  muted_locked: '锁屏已静音',
  ended: '已结束',
}

export interface VoiceDisplay {
  label: string
  tone: 'neutral' | 'success' | 'warning' | 'destructive' | 'info'
  /** 转写原文；锁屏或非 public 时为 null */
  transcript: string | null
  notice: string | null
  interruptible: boolean
}

/** 语音条的展示选择器：锁屏时转写一律置 null，并给出静音说明 */
export function selectVoiceSessionDisplay(
  session: RealtimeVoiceSession | null | undefined,
  locked: boolean,
): VoiceDisplay {
  if (!session || session.state === 'ended') {
    return { label: '语音未开始', tone: 'neutral', transcript: null, notice: null, interruptible: false }
  }
  if (locked || session.state === 'muted_locked') {
    return {
      label: VOICE_STATE_LABEL_ZH.muted_locked,
      tone: 'warning',
      transcript: null,
      notice: '设备已锁定：麦克风与扬声器自动静音，转写内容不显示。',
      interruptible: false,
    }
  }
  if (session.state === 'interrupted') {
    return { label: VOICE_STATE_LABEL_ZH.interrupted, tone: 'warning', transcript: session.transcript_preview || null, notice: '已打断，云端语音会话仍在但不说话。', interruptible: false }
  }
  if (session.state === 'listening') {
    return { label: VOICE_STATE_LABEL_ZH.listening, tone: 'success', transcript: session.transcript_preview || null, notice: null, interruptible: true }
  }
  if (session.state === 'speaking') {
    return { label: VOICE_STATE_LABEL_ZH.speaking, tone: 'info', transcript: session.transcript_preview || null, notice: null, interruptible: true }
  }
  return { label: VOICE_STATE_LABEL_ZH.idle, tone: 'neutral', transcript: session.transcript_preview || null, notice: null, interruptible: false }
}

// ---------------------------------------------------------------------------
// Agent 结构化提问
// ---------------------------------------------------------------------------

export interface AgentQuestionOption {
  option_id: string
  label: string
  description?: string
  risk_tier: RiskTierLike
  recommended: boolean
}

export type RiskTierLike = 0 | 1 | 2 | 3 | 'unknown'

export interface AgentQuestionPrompt {
  schema: 'assistant.agent_question.v1'
  question_id: string
  /** 会话坐标（kind:ref），与 ChatThreadRef 对齐 */
  thread_key: string
  bot_ref: string
  question: string
  options: AgentQuestionOption[]
  asked_at: string
  expires_at?: string
  /** 已答：保留在历史里，不再可点 */
  answer?: { option_id: string; answered_at: string }
  /** 锁屏敏感等级：private / personal 的题干与选项在锁屏下遮蔽 */
  scope: MemoryScope
}

export function normalizeAgentQuestion(raw: unknown): AgentQuestionPrompt | null {
  const obj = asRecord(raw)
  const id = str(obj.question_id)
  const threadKey = str(obj.thread_key)
  if (!id || !threadKey) return null
  const scope = str(obj.scope, 'personal')
  const options = Array.isArray(obj.options)
    ? obj.options
        .map((o) => asRecord(o))
        .filter((o) => str(o.option_id))
        .map((o) => {
          const tier = num(o.risk_tier, 0)
          return {
            option_id: str(o.option_id),
            label: str(o.label, str(o.option_id)),
            ...(str(o.description) ? { description: str(o.description) } : {}),
            risk_tier: ((PLUGIN_TIERS as readonly number[]).includes(tier) ? tier : 'unknown') as RiskTierLike,
            recommended: bool(o.recommended),
          }
        })
    : []
  const answerObj = asRecord(obj.answer)
  const answeredAt = str(answerObj.answered_at)
  return {
    schema: 'assistant.agent_question.v1',
    question_id: id,
    thread_key: threadKey,
    bot_ref: str(obj.bot_ref),
    question: str(obj.question),
    options,
    asked_at: str(obj.asked_at, '1970-01-01T00:00:00Z'),
    ...(str(obj.expires_at) ? { expires_at: str(obj.expires_at) } : {}),
    ...(answeredAt ? { answer: { option_id: str(answerObj.option_id), answered_at: answeredAt } } : {}),
    scope: (MEMORY_SCOPE_SET.has(scope) ? scope : 'personal') as MemoryScope,
  }
}

export interface AgentQuestionDisplay {
  visible: boolean
  question: string
  options: { option_id: string; label: string; description?: string; risk_tier: RiskTierLike; recommended: boolean }[]
  placeholder: string | null
  answerable: boolean
}

/** 锁屏下结构化提问只剩「有一条待回答」这一层信息，不泄露题干与选项 */
export function selectAgentQuestionDisplay(
  question: AgentQuestionPrompt | null | undefined,
  locked: boolean,
): AgentQuestionDisplay {
  if (!question) return { visible: false, question: '', options: [], placeholder: null, answerable: false }
  const answered = Boolean(question.answer)
  if (locked && question.scope !== 'public') {
    return {
      visible: true,
      question: '',
      options: [],
      placeholder: '锁屏保护：Agent 正在等你选一项，解锁后显示问题与选项。',
      answerable: false,
    }
  }
  return {
    visible: true,
    question: question.question,
    options: question.options,
    placeholder: answered ? '已作答' : null,
    answerable: !answered && question.options.length > 0,
  }
}

export function threadKeyOf(thread: { kind: string; ref: string }): string {
  return `${thread.kind}:${thread.ref}`
}

// ---------------------------------------------------------------------------
// Office Canvas 成果
// ---------------------------------------------------------------------------

export const OFFICE_ARTIFACT_KINDS = ['html', 'react', 'mermaid', 'svg', 'table', 'markdown', 'diff', 'office_doc'] as const
export type OfficeArtifactKind = (typeof OFFICE_ARTIFACT_KINDS)[number]

export const OFFICE_ARTIFACT_KIND_LABEL_ZH: Record<OfficeArtifactKind, string> = {
  html: 'HTML 页面',
  react: 'React 组件',
  mermaid: '流程图',
  svg: '矢量图',
  table: '表格',
  markdown: 'Markdown',
  diff: '改动差异',
  office_doc: 'Office 文档',
}

export interface OfficeArtifactItem {
  schema: 'assistant.office_artifact.v1'
  artifact_ref: string
  kind: OfficeArtifactKind
  title: string
  mime: string
  /** 控制面是否给了可渲染正文；正文另走 getOfficeArtifactSource（列表不携带全文） */
  has_source: boolean
  revision: number
  digest: string
  /** 可写回（Tier 2 审批预览） */
  editable_draft: boolean
  writeback_target?: string
  /**
   * kind=react 的预编译产物：控制面负责编译，客户端只把它放进沙箱 iframe 渲染。
   * 客户端不执行 JSX（没有同源能力，也不该自己跑编译器）。
   */
  compiled_html?: string
  sensitivity: MemoryScope
  produced_by: string
  bytes: number
  created_at: string
}

const OFFICE_ARTIFACT_KIND_SET = new Set<string>(OFFICE_ARTIFACT_KINDS)

export function normalizeOfficeArtifact(raw: unknown): OfficeArtifactItem | null {
  const obj = asRecord(raw)
  const ref = str(obj.artifact_ref)
  if (!ref) return null
  const kind = str(obj.kind, 'markdown')
  const sensitivity = str(obj.sensitivity, 'personal')
  return {
    schema: 'assistant.office_artifact.v1',
    artifact_ref: ref,
    kind: (OFFICE_ARTIFACT_KIND_SET.has(kind) ? kind : 'markdown') as OfficeArtifactKind,
    title: str(obj.title, ref),
    mime: str(obj.mime, 'text/plain'),
    has_source: obj.has_source !== false,
    revision: num(obj.revision, 1),
    digest: str(obj.digest, 'sha256:unavailable'),
    editable_draft: bool(obj.editable_draft),
    ...(str(obj.writeback_target) ? { writeback_target: str(obj.writeback_target) } : {}),
    ...(str(obj.compiled_html) ? { compiled_html: str(obj.compiled_html) } : {}),
    sensitivity: (MEMORY_SCOPE_SET.has(sensitivity) ? sensitivity : 'personal') as MemoryScope,
    produced_by: str(obj.produced_by),
    bytes: num(obj.bytes),
    created_at: str(obj.created_at, '1970-01-01T00:00:00Z'),
  }
}

export interface ArtifactDisplay {
  visible: boolean
  title: string
  source: string
  /** 锁屏 / 无内容时显示的占位说明；visible=true 时为 null */
  placeholder: string | null
}

/** 锁屏下交互式预览（HTML/React 等）与私密正文一律不渲染 */
export function selectArtifactDisplay(artifact: OfficeArtifactItem | null | undefined, locked: boolean): ArtifactDisplay {
  if (!artifact) return { visible: false, title: '没有选中成果', source: '', placeholder: '从左边挑一份成果。' }
  if (locked && artifact.sensitivity !== 'public') {
    return {
      visible: false,
      title: '锁屏已遮蔽的成果',
      source: '',
      placeholder: `锁屏保护：${artifact.sensitivity === 'private' ? '私密' : '个人'}成果的预览与源码已遮蔽（解锁后可见）。`,
    }
  }
  if (!artifact.has_source) {
    return { visible: false, title: artifact.title, source: '', placeholder: '控制面没有给出可渲染的内容。' }
  }
  return { visible: true, title: artifact.title, source: '', placeholder: null }
}

/** 写回预览：Tier 2，必须先解锁并显式确认；绝不直接写 */
export interface OfficeWritebackPreview {
  schema: 'assistant.office_writeback_preview.v1'
  preview_ref: string
  artifact_ref: string
  artifact_title: string
  revision: number
  risk_tier: 2
  requires_unlock: true
  target_owner: string
  payload_digest: string
  preview_title: string
  preview_summary: string
  status: 'awaiting_approval'
}

export function normalizeWritebackPreview(raw: unknown): OfficeWritebackPreview | null {
  const obj = asRecord(raw)
  const ref = str(obj.preview_ref)
  if (!ref) return null
  return {
    schema: 'assistant.office_writeback_preview.v1',
    preview_ref: ref,
    artifact_ref: str(obj.artifact_ref),
    artifact_title: str(obj.artifact_title),
    revision: num(obj.revision, 1),
    risk_tier: 2,
    requires_unlock: true,
    target_owner: str(obj.target_owner, 'unspecified'),
    payload_digest: str(obj.payload_digest, 'sha256:unavailable'),
    preview_title: str(obj.preview_title, '写回预览'),
    preview_summary: str(obj.preview_summary),
    status: 'awaiting_approval',
  }
}

/** CSV / TSV 表格解析（成果预览用）：只做单元格切分，不做类型推断 */
export function parseDelimitedTable(source: string, delimiter?: string): string[][] {
  const text = source.replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const sep = delimiter ?? (text.split('\n')[0]!.includes('\t') ? '\t' : ',')
  return text.split('\n').map((line) => line.split(sep).map((cell) => cell.trim()))
}
