/**
 * assistant.surfaces.v2 办公 Agent 演进契约（纯增量，fail-closed）：
 * - assistant.memory.v1：透明可读可编辑记忆库与无痕会话守卫；
 * - assistant.prompt_app.v1：参数化办公微应用、快捷键与安全导入导出；
 * - assistant.plugin.v1：四层扩展、Bun Worker 沙箱、零明文凭据引用、CSP 隔离 UI 槽与帧消息验证；
 * - assistant.pairing.v1：移动端局域网直连 / E2EE 中继扫码配对与多电脑管理；
 * - assistant.realtime.v1：纯云端流式语音/视觉实时会话短期票据与截屏结构化提取；
 * - assistant.interactive_artifact.v1 & AgentQuestionPrompt：分屏 Office Canvas 与一键点按回答。
 */

import { cleanTags } from './agents-audit'
import { parseCommandStatus, type CommandStatus } from './runtime-todo'

const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const optStr = (v: unknown, max = 200): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
const reqStr = (v: unknown, max = 200): string => optStr(v, max) ?? ''
const nonNegInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined
const pick = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
const isoOr = (v: unknown): string | undefined => {
  const s = optStr(v, 40)
  return s && !Number.isNaN(Date.parse(s)) ? s : undefined
}
const strList = (v: unknown, max = 40, len = 80): string[] =>
  (Array.isArray(v) ? v : []).map((x) => optStr(x, len)).filter((x): x is string => Boolean(x)).slice(0, max)

export const SENSITIVITY_ENUM = ['public', 'personal', 'sensitive', 'private', 'secret'] as const
export type OfficeSensitivity = (typeof SENSITIVITY_ENUM)[number]
const parseOfficeSensitivity = (v: unknown): OfficeSensitivity =>
  pick(SENSITIVITY_ENUM, v, 'secret')

/** 检测字符串是否疑似明文密钥或 Bearer Token（发现即剥离并 fail-closed） */
export function looksLikePlaintextSecret(value: string): boolean {
  const v = value.trim()
  if (!v) return false
  return (
    /(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}/.test(v) ||
    /\bBearer\s+[A-Za-z0-9._-]{12,}/i.test(v) ||
    /(?:^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{16,}/.test(v) ||
    /(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{12,}/.test(v) ||
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v)
  )
}

// ============================================================================
// 1. Memory Vault (assistant.memory.v1)
// ============================================================================

export const MEMORY_DURABILITIES = ['permanent', 'temporary'] as const
export type MemoryDurability = (typeof MEMORY_DURABILITIES)[number] | 'unsupported'

export const MEMORY_SOURCES = ['chat', 'manual', 'auto', 'pinax_synced'] as const
export type MemorySource = (typeof MEMORY_SOURCES)[number] | 'unsupported'

export const MEMORY_STATES = ['active', 'forgotten', 'unknown'] as const
export type MemoryState = (typeof MEMORY_STATES)[number]

export interface MemoryItem {
  schema: 'assistant.memory.v1'
  memory_ref: string
  content: string
  content_redacted: boolean
  redacted_preview: string
  /** 0..1 检索重要度 */
  importance: number
  durability: MemoryDurability
  source: MemorySource
  state: MemoryState
  tags: string[]
  sensitivity: OfficeSensitivity
  thread_ref?: string
  pinax_proposal_ref?: string
  revision: number
  created_at: string
  updated_at: string
}

export interface MemoryDraft {
  content: string
  importance?: number
  durability?: 'permanent' | 'temporary'
  tags?: string[]
  sensitivity?: OfficeSensitivity
}

export interface MemoryPatch {
  content?: string
  importance?: number
  durability?: 'permanent' | 'temporary'
  tags?: string[]
  sensitivity?: OfficeSensitivity
}

export function normalizeMemory(raw: unknown, locked = false): MemoryItem | undefined {
  const m = rec(raw)
  const memory_ref = optStr(m.memory_ref, 80)
  if (!memory_ref) return undefined
  const sensitivity = parseOfficeSensitivity(m.sensitivity)
  const rawContent = typeof m.content === 'string' ? m.content.slice(0, 4000) : ''
  const redacted_preview = optStr(m.redacted_preview, 160) ?? '个人记忆（锁屏已遮蔽）'
  const shouldRedact = m.content_redacted === true || (locked && sensitivity !== 'public') || looksLikePlaintextSecret(rawContent)
  const imp = typeof m.importance === 'number' && Number.isFinite(m.importance) ? Math.min(1, Math.max(0, m.importance)) : 0.5
  const durability = (MEMORY_DURABILITIES as readonly string[]).includes(String(m.durability))
    ? (m.durability as MemoryDurability)
    : 'unsupported'
  const source = (MEMORY_SOURCES as readonly string[]).includes(String(m.source))
    ? (m.source as MemorySource)
    : 'unsupported'
  const state = pick(MEMORY_STATES, m.state, 'unknown')
  const now = new Date(0).toISOString()
  return {
    schema: 'assistant.memory.v1',
    memory_ref,
    content: shouldRedact ? '' : rawContent,
    content_redacted: shouldRedact,
    redacted_preview,
    importance: Number(imp.toFixed(3)),
    durability,
    source,
    state,
    tags: cleanTags(m.tags),
    sensitivity,
    ...(optStr(m.thread_ref, 96) ? { thread_ref: optStr(m.thread_ref, 96) } : {}),
    ...(optStr(m.pinax_proposal_ref, 96) ? { pinax_proposal_ref: optStr(m.pinax_proposal_ref, 96) } : {}),
    revision: nonNegInt(m.revision) ?? 0,
    created_at: isoOr(m.created_at) ?? now,
    updated_at: isoOr(m.updated_at) ?? now,
  }
}

export function selectMemoryDisplay(
  item: MemoryItem,
  locked: boolean,
): { body: string; isRedacted: boolean; canEdit: boolean } {
  if (item.state === 'forgotten') {
    return { body: '该条记忆已遗忘清除。', isRedacted: false, canEdit: false }
  }
  const redact = item.content_redacted || (locked && item.sensitivity !== 'public')
  if (redact) {
    return { body: item.redacted_preview, isRedacted: true, canEdit: false }
  }
  return {
    body: item.content,
    isRedacted: false,
    canEdit: item.state === 'active' && item.durability !== 'unsupported' && item.source !== 'unsupported',
  }
}

// ============================================================================
// 2. Prompt Apps (assistant.prompt_app.v1)
// ============================================================================

export const PROMPT_FIELD_KINDS = ['text', 'textarea', 'select', 'checkbox', 'number', 'date', 'file', 'image'] as const
export type PromptFieldKind = (typeof PROMPT_FIELD_KINDS)[number] | 'unsupported'

export const PROMPT_TOOL_MODES = ['auto', 'manual', 'none'] as const
export type PromptToolMode = (typeof PROMPT_TOOL_MODES)[number]

export const PROMPT_REASONING_LEVELS = ['off', 'low', 'medium', 'high'] as const
export type PromptReasoningLevel = (typeof PROMPT_REASONING_LEVELS)[number]

export const PROMPT_APP_STATES = ['ready', 'disabled', 'invalid', 'unknown'] as const
export type PromptAppState = (typeof PROMPT_APP_STATES)[number]

export interface PromptAppField {
  name: string
  label: string
  kind: PromptFieldKind
  default_value?: string
  required: boolean
  options?: string[]
}

export interface PromptAppItem {
  schema: 'assistant.prompt_app.v1'
  app_ref: string
  name: string
  category?: string
  description: string
  template: string
  fields: PromptAppField[]
  model_ref?: string
  /** 未知模式保守退回 none，绝不自动开启全部工具 */
  tool_mode: PromptToolMode
  allowed_tools: string[]
  reasoning_level: PromptReasoningLevel
  incognito: boolean
  hotkey?: string
  pinned: boolean
  state: PromptAppState
  revision: number
  updated_at: string
}

export interface PromptAppRunItem {
  schema: 'assistant.prompt_app_run.v1'
  execution_ref: string
  app_ref: string
  status: CommandStatus
  sensitivity: OfficeSensitivity
  output_preview: string
  redacted_preview: string
  run_ref?: string
  artifact_refs: string[]
  created_at: string
}

export function extractTemplatePlaceholders(template: string): string[] {
  const seen = new Set<string>()
  const re = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]{0,39})\s*\}\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(template)) !== null) {
    if (m[1]) seen.add(m[1])
  }
  return [...seen]
}

export function normalizePromptAppField(raw: unknown): PromptAppField | undefined {
  const f = rec(raw)
  const name = optStr(f.name, 40)
  if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/.test(name)) return undefined
  const kind = (PROMPT_FIELD_KINDS as readonly string[]).includes(String(f.kind))
    ? (f.kind as PromptFieldKind)
    : 'unsupported'
  const def = optStr(f.default_value, 500)
  return {
    name,
    label: optStr(f.label, 60) ?? name,
    kind,
    ...(def && !looksLikePlaintextSecret(def) ? { default_value: def } : {}),
    required: f.required === true,
    ...(kind === 'select' ? { options: strList(f.options, 30, 60) } : {}),
  }
}

export function normalizePromptApp(raw: unknown): PromptAppItem | undefined {
  const a = rec(raw)
  const app_ref = optStr(a.app_ref, 80)
  const name = optStr(a.name, 80)
  if (!app_ref || !name) return undefined
  const template = typeof a.template === 'string' ? a.template.slice(0, 8000) : ''
  const fields = (Array.isArray(a.fields) ? a.fields : [])
    .map(normalizePromptAppField)
    .filter((x): x is PromptAppField => Boolean(x))
    .slice(0, 24)
  const hasUnsupportedField = fields.some((f) => f.kind === 'unsupported')
  const rawState = pick(PROMPT_APP_STATES, a.state, 'unknown')
  const state: PromptAppState = hasUnsupportedField && rawState === 'ready' ? 'invalid' : rawState
  const hotkey = optStr(a.hotkey, 32)
  return {
    schema: 'assistant.prompt_app.v1',
    app_ref,
    name,
    ...(optStr(a.category, 40) ? { category: optStr(a.category, 40) } : {}),
    description: reqStr(a.description, 300),
    template,
    fields,
    ...(optStr(a.model_ref, 80) ? { model_ref: optStr(a.model_ref, 80) } : {}),
    tool_mode: pick(PROMPT_TOOL_MODES, a.tool_mode, 'none'),
    allowed_tools: strList(a.allowed_tools, 40, 64),
    reasoning_level: pick(PROMPT_REASONING_LEVELS, a.reasoning_level, 'off'),
    incognito: a.incognito === true,
    ...(hotkey && /^[A-Za-z0-9+_-]{2,32}$/.test(hotkey) ? { hotkey } : {}),
    pinned: a.pinned === true,
    state,
    revision: nonNegInt(a.revision) ?? 0,
    updated_at: isoOr(a.updated_at) ?? new Date(0).toISOString(),
  }
}

export function normalizePromptAppRun(raw: unknown): PromptAppRunItem | undefined {
  const r = rec(raw)
  const execution_ref = optStr(r.execution_ref, 80)
  const app_ref = optStr(r.app_ref, 80)
  if (!execution_ref || !app_ref) return undefined
  const rawPreview = reqStr(r.output_preview, 400)
  return {
    schema: 'assistant.prompt_app_run.v1',
    execution_ref,
    app_ref,
    status: parseCommandStatus(r.status),
    sensitivity: parseOfficeSensitivity(r.sensitivity),
    output_preview: looksLikePlaintextSecret(rawPreview) ? '' : rawPreview,
    redacted_preview: optStr(r.redacted_preview, 160) ?? '微应用执行记录（锁屏已遮蔽）',
    ...(optStr(r.run_ref, 80) ? { run_ref: optStr(r.run_ref, 80) } : {}),
    artifact_refs: strList(r.artifact_refs, 20, 80),
    created_at: isoOr(r.created_at) ?? new Date(0).toISOString(),
  }
}

export function selectPromptAppRunDisplay(
  run: PromptAppRunItem,
  locked: boolean,
): { preview: string; isRedacted: boolean } {
  if (locked && run.sensitivity !== 'public') {
    return { preview: run.redacted_preview, isRedacted: true }
  }
  return { preview: run.output_preview || run.redacted_preview, isRedacted: false }
}

export function validatePromptAppImport(
  raw: unknown,
): { ok: true; value: Omit<PromptAppItem, 'app_ref' | 'revision' | 'updated_at'> } | { ok: false; reason: string } {
  const r = rec(raw)
  if (typeof r.template !== 'string' || !r.template.trim()) {
    return { ok: false, reason: '缺少有效的模板内容' }
  }
  if (looksLikePlaintextSecret(r.template)) {
    return { ok: false, reason: '导入包疑似包含明文密钥，已拦截' }
  }
  const normalized = normalizePromptApp({
    ...r,
    app_ref: 'app_import_preview',
    state: 'ready',
  })
  if (!normalized) {
    return { ok: false, reason: '缺少有效的微应用名称' }
  }
  if (normalized.state === 'invalid') {
    return { ok: false, reason: '包含不受支持的输入字段类型' }
  }
  const placeholders = extractTemplatePlaceholders(normalized.template)
  const declared = new Set(normalized.fields.map((f) => f.name))
  const missing = placeholders.filter((p) => !declared.has(p))
  if (missing.length > 0) {
    return { ok: false, reason: `模板占位符未声明输入项：${missing.join(', ')}` }
  }
  const { app_ref: _a, revision: _r, updated_at: _u, ...rest } = normalized
  return { ok: true, value: rest }
}

// ============================================================================
// 3. Plugin Ecosystem & Sandbox Security (assistant.plugin.v1)
// ============================================================================

export const PLUGIN_TIERS = ['declarative', 'mcp', 'worker_sandbox', 'ui_sandbox'] as const
export type PluginTier = (typeof PLUGIN_TIERS)[number] | 'unsupported'

export const PLUGIN_STATES = ['enabled', 'disabled', 'faulted', 'blocked', 'unknown'] as const
export type PluginState = (typeof PLUGIN_STATES)[number]

export const PLUGIN_SIGNATURE_STATUSES = ['verified', 'unsigned', 'invalid', 'unknown'] as const
export type PluginSignatureStatus = (typeof PLUGIN_SIGNATURE_STATUSES)[number]

export const PLUGIN_PERMISSIONS = [
  'notifications',
  'storage.local',
  'storage.workspace',
  'secrets.ref',
  'chat.hooks',
  'tools.register',
  'commands.register',
  'connectors.register',
  'ui.panel',
  'ui.statusbar',
  'network.allowlist',
] as const
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number] | 'unsupported'

export const PLUGIN_UI_SLOT_KINDS = ['inspector', 'artifact_preview', 'statusbar'] as const
export type PluginUiSlotKind = (typeof PLUGIN_UI_SLOT_KINDS)[number] | 'unsupported'

/**
 * 客户端插件 UI 槽位描述符：严禁包含任何可执行脚本正文，仅携带槽位元数据与 SHA-256 完整性摘要。
 */
export interface PluginUiSlotDescriptor {
  slot_id: string
  kind: PluginUiSlotKind
  title: string
  sandbox_policy: 'strict_csp_iframe'
  entry_hash_sha256: string
  allowed_messages: string[]
}

export interface PluginItem {
  schema: 'assistant.plugin.v1'
  plugin_ref: string
  id: string
  name: string
  version: string
  description: string
  tier: PluginTier
  state: PluginState
  digest_sha256: string
  signature_status: PluginSignatureStatus
  permissions: PluginPermission[]
  has_unsupported_permission: boolean
  network_allowlist: string[]
  /** 仅允许不透明 cred_* 引用，明文密钥一律剥离 */
  credential_refs: string[]
  activation_events: string[]
  contributes_tools: string[]
  contributes_commands: string[]
  ui_slots: PluginUiSlotDescriptor[]
  fault_detail?: string
  kill_switched: boolean
  revision: number
  updated_at: string
}

export const PLUGIN_FRAME_MESSAGE_TYPES = ['ready', 'render_state', 'request_intent', 'notify', 'resize'] as const
export type PluginFrameMessageType = (typeof PLUGIN_FRAME_MESSAGE_TYPES)[number]

export interface PluginFrameEnvelope {
  schema: 'assistant.plugin_frame.v1'
  plugin_ref: string
  slot_id: string
  type: PluginFrameMessageType
  payload: Record<string, unknown>
}

function cleanAllowlistDomain(raw: unknown): string | undefined {
  const s = optStr(raw, 120)?.toLowerCase()
  if (!s || s.includes('*')) return undefined
  if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(s)) return s
  if (/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(s)) return s
  return undefined
}

export function normalizePluginUiSlot(raw: unknown): PluginUiSlotDescriptor | undefined {
  const s = rec(raw)
  // 若描述符违规夹带可执行代码字段，直接拒绝（fail-closed）
  if ('script' in s || 'code' in s || 'html' in s || 'eval' in s) {
    return undefined
  }
  const slot_id = optStr(s.slot_id, 64)
  const hash = optStr(s.entry_hash_sha256, 64)?.toLowerCase()
  if (!slot_id || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(slot_id)) return undefined
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return undefined
  const kind = (PLUGIN_UI_SLOT_KINDS as readonly string[]).includes(String(s.kind))
    ? (s.kind as PluginUiSlotKind)
    : 'unsupported'
  return {
    slot_id,
    kind,
    title: optStr(s.title, 60) ?? slot_id,
    sandbox_policy: 'strict_csp_iframe',
    entry_hash_sha256: hash,
    allowed_messages: strList(s.allowed_messages, 16, 40).filter((m) =>
      (PLUGIN_FRAME_MESSAGE_TYPES as readonly string[]).includes(m),
    ),
  }
}

export function normalizePlugin(raw: unknown): PluginItem | undefined {
  const p = rec(raw)
  const plugin_ref = optStr(p.plugin_ref, 80)
  const id = optStr(p.id, 80)
  if (!plugin_ref || !id) return undefined
  // 明确拒绝将 @oomol-lab/open-connector 伪装成插件接入
  if (id.toLowerCase().includes('open-connector') || id.toLowerCase().includes('openconnector')) {
    return undefined
  }
  const tier: PluginTier = (PLUGIN_TIERS as readonly string[]).includes(String(p.tier))
    ? (p.tier as PluginTier)
    : 'unsupported'
  const rawPerms = Array.isArray(p.permissions) ? p.permissions : []
  const permissions: PluginPermission[] = rawPerms.slice(0, 32).map((perm) =>
    typeof perm === 'string' && (PLUGIN_PERMISSIONS as readonly string[]).includes(perm)
      ? (perm as PluginPermission)
      : 'unsupported',
  )
  const has_unsupported_permission = permissions.includes('unsupported')
  const signature_status = pick(PLUGIN_SIGNATURE_STATUSES, p.signature_status, 'unknown')
  const rawState = pick(PLUGIN_STATES, p.state, 'unknown')
  const kill_switched = p.kill_switched === true
  // 未知层级、含未知权限、签名无效或触发熔断时一律降级为不可执行态
  const state: PluginState =
    kill_switched || signature_status === 'invalid'
      ? 'blocked'
      : tier === 'unsupported' || has_unsupported_permission
        ? 'unknown'
        : rawState
  const digest = optStr(p.digest_sha256, 64)?.toLowerCase() ?? ''
  const credential_refs = (Array.isArray(p.credential_refs) ? p.credential_refs : [])
    .filter((x): x is string => typeof x === 'string' && /^cred_[A-Za-z0-9_-]{1,64}$/.test(x) && !looksLikePlaintextSecret(x))
    .slice(0, 16)
  return {
    schema: 'assistant.plugin.v1',
    plugin_ref,
    id,
    name: optStr(p.name, 80) ?? id,
    version: optStr(p.version, 32) ?? '0.0.0',
    description: reqStr(p.description, 300),
    tier,
    state,
    digest_sha256: /^[0-9a-f]{64}$/.test(digest) ? digest : '',
    signature_status,
    permissions,
    has_unsupported_permission,
    network_allowlist: (Array.isArray(p.network_allowlist) ? p.network_allowlist : [])
      .map(cleanAllowlistDomain)
      .filter((x): x is string => Boolean(x))
      .slice(0, 24),
    credential_refs,
    activation_events: strList(p.activation_events, 16, 64),
    contributes_tools: strList(p.contributes_tools, 32, 64),
    contributes_commands: strList(p.contributes_commands, 32, 64),
    ui_slots: (Array.isArray(p.ui_slots) ? p.ui_slots : [])
      .map(normalizePluginUiSlot)
      .filter((x): x is PluginUiSlotDescriptor => Boolean(x))
      .slice(0, 8),
    ...(optStr(p.fault_detail, 240) ? { fault_detail: optStr(p.fault_detail, 240) } : {}),
    kill_switched,
    revision: nonNegInt(p.revision) ?? 0,
    updated_at: isoOr(p.updated_at) ?? new Date(0).toISOString(),
  }
}

export function parsePluginFrameEnvelope(raw: unknown): PluginFrameEnvelope | undefined {
  const e = rec(raw)
  if (e.schema !== 'assistant.plugin_frame.v1') return undefined
  const plugin_ref = optStr(e.plugin_ref, 80)
  const slot_id = optStr(e.slot_id, 64)
  if (!plugin_ref || !slot_id) return undefined
  if (typeof e.type !== 'string' || !(PLUGIN_FRAME_MESSAGE_TYPES as readonly string[]).includes(e.type)) {
    return undefined
  }
  const payload = rec(e.payload)
  const serialized = JSON.stringify(payload)
  if (serialized.length > 16_384 || looksLikePlaintextSecret(serialized)) {
    return undefined
  }
  return {
    schema: 'assistant.plugin_frame.v1',
    plugin_ref,
    slot_id,
    type: e.type as PluginFrameMessageType,
    payload,
  }
}

// ============================================================================
// 4. Mobile Pairing & E2EE Relay (assistant.pairing.v1)
// ============================================================================

export const PAIRING_TRANSPORTS = ['lan_direct', 'e2ee_relay'] as const
export type PairingTransport = (typeof PAIRING_TRANSPORTS)[number] | 'unsupported'

export const PAIRING_TICKET_STATUSES = ['pending', 'claimed', 'expired', 'revoked', 'unknown'] as const
export type PairingTicketStatus = (typeof PAIRING_TICKET_STATUSES)[number]

export const PAIRED_COMPANION_STATES = ['paired', 'online', 'locked', 'revoked', 'unknown'] as const
export type PairedCompanionState = (typeof PAIRED_COMPANION_STATES)[number]

export const COMPANION_PLATFORMS = ['macos', 'windows', 'linux', 'ios', 'android'] as const
export type CompanionPlatform = (typeof COMPANION_PLATFORMS)[number] | 'unsupported'

export interface PairingTicketItem {
  schema: 'assistant.pairing_ticket.v1'
  ticket_id: string
  pairing_code: string
  host_label: string
  public_key_x25519: string
  fingerprint_sha256: string
  lan_endpoints: string[]
  relay_url?: string
  status: PairingTicketStatus
  expires_at: string
}

export interface PairedCompanionItem {
  schema: 'assistant.paired_companion.v1'
  device_ref: string
  label: string
  platform: CompanionPlatform
  transport: PairingTransport
  state: PairedCompanionState
  fingerprint_sha256: string
  e2ee_verified: boolean
  last_seen_at: string
  revision: number
}

export interface E2eeEnvelope {
  schema: 'assistant.e2ee_envelope.v1'
  sender_device_ref: string
  seq: number
  nonce_b64: string
  ciphertext_b64: string
}

export function normalizePairingTicket(raw: unknown, locked = false): PairingTicketItem | undefined {
  const t = rec(raw)
  // 若响应意外包含私钥字段，立即拒绝加载
  if ('private_key' in t || 'secret_key' in t || 'private_key_x25519' in t) {
    return undefined
  }
  const ticket_id = optStr(t.ticket_id, 80)
  const public_key_x25519 = optStr(t.public_key_x25519, 128)
  const fingerprint_sha256 = optStr(t.fingerprint_sha256, 64)?.toLowerCase()
  if (!ticket_id || !public_key_x25519 || !fingerprint_sha256 || !/^[0-9a-f]{64}$/.test(fingerprint_sha256)) {
    return undefined
  }
  const relay = optStr(t.relay_url, 200)
  const safeRelay = relay && /^(?:wss|https):\/\//i.test(relay) ? relay : undefined
  return {
    schema: 'assistant.pairing_ticket.v1',
    ticket_id,
    // 锁屏态下遮蔽一次性配对码，防止旁人扫码绑定桌面
    pairing_code: locked ? '••••••' : reqStr(t.pairing_code, 32),
    host_label: optStr(t.host_label, 80) ?? '我的电脑',
    public_key_x25519,
    fingerprint_sha256,
    lan_endpoints: strList(t.lan_endpoints, 8, 120).filter((u) => /^https?:\/\//i.test(u) || /^wss?:\/\//i.test(u)),
    ...(safeRelay ? { relay_url: safeRelay } : {}),
    status: pick(PAIRING_TICKET_STATUSES, t.status, 'unknown'),
    expires_at: isoOr(t.expires_at) ?? new Date(0).toISOString(),
  }
}

export function normalizePairedCompanion(raw: unknown): PairedCompanionItem | undefined {
  const d = rec(raw)
  const device_ref = optStr(d.device_ref, 80)
  if (!device_ref) return undefined
  const platform: CompanionPlatform = (COMPANION_PLATFORMS as readonly string[]).includes(String(d.platform))
    ? (d.platform as CompanionPlatform)
    : 'unsupported'
  const transport: PairingTransport = (PAIRING_TRANSPORTS as readonly string[]).includes(String(d.transport))
    ? (d.transport as PairingTransport)
    : 'unsupported'
  const fp = optStr(d.fingerprint_sha256, 64)?.toLowerCase() ?? ''
  return {
    schema: 'assistant.paired_companion.v1',
    device_ref,
    label: optStr(d.label, 80) ?? device_ref,
    platform,
    transport,
    state: transport === 'unsupported' ? 'unknown' : pick(PAIRED_COMPANION_STATES, d.state, 'unknown'),
    fingerprint_sha256: /^[0-9a-f]{64}$/.test(fp) ? fp : '',
    e2ee_verified: d.e2ee_verified === true && /^[0-9a-f]{64}$/.test(fp),
    last_seen_at: isoOr(d.last_seen_at) ?? new Date(0).toISOString(),
    revision: nonNegInt(d.revision) ?? 0,
  }
}

export function normalizeE2eeEnvelope(raw: unknown): E2eeEnvelope | undefined {
  const e = rec(raw)
  if (e.schema !== 'assistant.e2ee_envelope.v1') return undefined
  const sender_device_ref = optStr(e.sender_device_ref, 80)
  const seq = nonNegInt(e.seq)
  const nonce_b64 = optStr(e.nonce_b64, 64)
  const ciphertext_b64 = optStr(e.ciphertext_b64, 262_144)
  if (!sender_device_ref || seq === undefined || !nonce_b64 || !ciphertext_b64) return undefined
  if (!/^[A-Za-z0-9+/=_-]+$/.test(nonce_b64) || !/^[A-Za-z0-9+/=_-]+$/.test(ciphertext_b64)) return undefined
  return {
    schema: 'assistant.e2ee_envelope.v1',
    sender_device_ref,
    seq,
    nonce_b64,
    ciphertext_b64,
  }
}

// ============================================================================
// 5. Cloud Realtime Multimodal & Vision Extract (assistant.realtime.v1)
// ============================================================================

export const REALTIME_MODALITIES = ['voice', 'vision', 'omni'] as const
export type RealtimeModality = (typeof REALTIME_MODALITIES)[number] | 'unsupported'

export const REALTIME_PROVIDER_KINDS = ['openai_realtime', 'gemini_live', 'cloud_stt_tts'] as const
export type RealtimeProviderKind = (typeof REALTIME_PROVIDER_KINDS)[number] | 'unsupported'

export const REALTIME_TRANSPORTS = ['webrtc', 'websocket'] as const
export type RealtimeTransport = (typeof REALTIME_TRANSPORTS)[number] | 'unsupported'

export const REALTIME_SESSION_STATES = [
  'connecting',
  'listening',
  'thinking',
  'speaking',
  'interrupted',
  'muted_locked',
  'closed',
  'error',
  'unknown',
] as const
export type RealtimeSessionState = (typeof REALTIME_SESSION_STATES)[number]

export interface RealtimeSessionTicket {
  schema: 'assistant.realtime_session.v1'
  realtime_session_id: string
  assistant_session_id: string
  provider_kind: RealtimeProviderKind
  modality: RealtimeModality
  transport: RealtimeTransport
  state: RealtimeSessionState
  ephemeral_endpoint?: string
  /** 仅允许短期不透明票据引用 rt_tok_*，拒绝长期 sk-* 主密钥 */
  ephemeral_token_ref?: string
  voice_preset: string
  barge_in_enabled: boolean
  lock_screen_muted: boolean
  expires_at: string
}

export const VISION_SOURCE_KINDS = ['screen_capture', 'window_capture', 'document_photo', 'whiteboard'] as const
export type VisionSourceKind = (typeof VISION_SOURCE_KINDS)[number] | 'unsupported'

export interface VisionExtractionItem {
  schema: 'assistant.vision_extract.v1'
  extract_ref: string
  source_kind: VisionSourceKind
  summary: string
  redacted_preview: string
  sensitivity: OfficeSensitivity
  suggested_todos: string[]
  artifact_ref?: string
  created_at: string
}

export function normalizeRealtimeSession(raw: unknown, locked = false): RealtimeSessionTicket | undefined {
  const s = rec(raw)
  // 严禁在客户端契约中接收原始音频字节
  if ('audio_bytes' in s || 'raw_audio' in s || 'pcm_base64' in s) {
    return undefined
  }
  const realtime_session_id = optStr(s.realtime_session_id, 80)
  const assistant_session_id = optStr(s.assistant_session_id, 80)
  if (!realtime_session_id || !assistant_session_id) return undefined
  const provider_kind: RealtimeProviderKind = (REALTIME_PROVIDER_KINDS as readonly string[]).includes(String(s.provider_kind))
    ? (s.provider_kind as RealtimeProviderKind)
    : 'unsupported'
  const modality: RealtimeModality = (REALTIME_MODALITIES as readonly string[]).includes(String(s.modality))
    ? (s.modality as RealtimeModality)
    : 'unsupported'
  const transport: RealtimeTransport = (REALTIME_TRANSPORTS as readonly string[]).includes(String(s.transport))
    ? (s.transport as RealtimeTransport)
    : 'unsupported'
  const rawState = pick(REALTIME_SESSION_STATES, s.state, 'unknown')
  const state: RealtimeSessionState =
    provider_kind === 'unsupported' || modality === 'unsupported' || transport === 'unsupported'
      ? 'unknown'
      : locked && (rawState === 'listening' || rawState === 'speaking')
        ? 'muted_locked'
        : rawState
  const endpoint = optStr(s.ephemeral_endpoint, 240)
  const safeEndpoint = endpoint && /^(?:wss|https):\/\//i.test(endpoint) ? endpoint : undefined
  const tok = optStr(s.ephemeral_token_ref, 120)
  const safeTok = !locked && tok && /^rt_tok_[A-Za-z0-9_-]{4,96}$/.test(tok) && !looksLikePlaintextSecret(tok) ? tok : undefined
  return {
    schema: 'assistant.realtime_session.v1',
    realtime_session_id,
    assistant_session_id,
    provider_kind,
    modality,
    transport,
    state,
    ...(safeEndpoint ? { ephemeral_endpoint: safeEndpoint } : {}),
    ...(safeTok ? { ephemeral_token_ref: safeTok } : {}),
    voice_preset: optStr(s.voice_preset, 40) ?? 'calm_office',
    barge_in_enabled: s.barge_in_enabled !== false,
    lock_screen_muted: locked || s.lock_screen_muted === true,
    expires_at: isoOr(s.expires_at) ?? new Date(0).toISOString(),
  }
}

export function normalizeVisionExtraction(raw: unknown): VisionExtractionItem | undefined {
  const v = rec(raw)
  const extract_ref = optStr(v.extract_ref, 80)
  if (!extract_ref) return undefined
  const source_kind: VisionSourceKind = (VISION_SOURCE_KINDS as readonly string[]).includes(String(v.source_kind))
    ? (v.source_kind as VisionSourceKind)
    : 'unsupported'
  const rawSummary = reqStr(v.summary, 1000)
  return {
    schema: 'assistant.vision_extract.v1',
    extract_ref,
    source_kind,
    summary: looksLikePlaintextSecret(rawSummary) ? '' : rawSummary,
    redacted_preview: optStr(v.redacted_preview, 160) ?? '视觉提取内容（锁屏已遮蔽）',
    sensitivity: parseOfficeSensitivity(v.sensitivity),
    suggested_todos: strList(v.suggested_todos, 12, 200),
    ...(optStr(v.artifact_ref, 80) ? { artifact_ref: optStr(v.artifact_ref, 80) } : {}),
    created_at: isoOr(v.created_at) ?? new Date(0).toISOString(),
  }
}

export function selectVisionExtractDisplay(
  item: VisionExtractionItem,
  locked: boolean,
): { summary: string; todos: string[]; isRedacted: boolean } {
  if (locked && item.sensitivity !== 'public') {
    return { summary: item.redacted_preview, todos: [], isRedacted: true }
  }
  return { summary: item.summary, todos: item.suggested_todos, isRedacted: false }
}

// ============================================================================
// 6. Interactive Office Canvas & Tappable Agent Questions
// ============================================================================

export const OFFICE_CANVAS_MODES = [
  'sandbox_html',
  'sandbox_react',
  'mermaid',
  'svg_inline',
  'spreadsheet_grid',
  'office_diff',
  'none',
] as const
export type OfficeCanvasMode = (typeof OFFICE_CANVAS_MODES)[number]

export interface InteractiveArtifactMeta {
  canvas_mode: OfficeCanvasMode
  editable_draft: boolean
  /** 写回外部办公文档（飞书文档/本机文件）前必须经过 Tier 2 审批 */
  writeback_requires_approval: boolean
  base_revision?: number
  diff_summary?: string
  redacted_preview: string
}

export function normalizeInteractiveArtifactMeta(raw: unknown): InteractiveArtifactMeta | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const m = rec(raw)
  const canvas_mode = pick(OFFICE_CANVAS_MODES, m.canvas_mode, 'none')
  return {
    canvas_mode,
    editable_draft: m.editable_draft === true && canvas_mode !== 'none',
    // 默认 fail-closed：除非显式为纯本地草稿（false），写回一律需要批准
    writeback_requires_approval: m.writeback_requires_approval !== false,
    ...(nonNegInt(m.base_revision) !== undefined ? { base_revision: nonNegInt(m.base_revision) } : {}),
    ...(optStr(m.diff_summary, 240) ? { diff_summary: optStr(m.diff_summary, 240) } : {}),
    redacted_preview: optStr(m.redacted_preview, 160) ?? '交互式办公画布（锁屏已遮蔽）',
  }
}

export const AGENT_QUESTION_STATUSES = ['pending', 'answered', 'expired', 'unknown'] as const
export type AgentQuestionStatus = (typeof AGENT_QUESTION_STATUSES)[number]

export interface AgentQuestionOption {
  option_id: string
  label: string
  description?: string
  recommended: boolean
}

export interface AgentQuestionPrompt {
  question_id: string
  prompt: string
  redacted_prompt: string
  sensitivity: OfficeSensitivity
  options: AgentQuestionOption[]
  allow_freeform: boolean
  selected_option_id?: string
  status: AgentQuestionStatus
}

export function normalizeAgentQuestion(raw: unknown): AgentQuestionPrompt | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const q = rec(raw)
  const question_id = optStr(q.question_id, 80)
  const prompt = optStr(q.prompt, 400)
  if (!question_id || !prompt) return undefined
  const seen = new Set<string>()
  const options: AgentQuestionOption[] = []
  for (const rawOpt of Array.isArray(q.options) ? q.options : []) {
    const o = rec(rawOpt)
    const option_id = optStr(o.option_id, 40)
    const label = optStr(o.label, 80)
    if (!option_id || !label || seen.has(option_id)) continue
    seen.add(option_id)
    options.push({
      option_id,
      label,
      ...(optStr(o.description, 160) ? { description: optStr(o.description, 160) } : {}),
      recommended: o.recommended === true,
    })
    if (options.length >= 6) break
  }
  return {
    question_id,
    prompt,
    redacted_prompt: optStr(q.redacted_prompt, 140) ?? 'Agent 正在等待你的选择（解锁后可查看并点按回答）',
    sensitivity: parseOfficeSensitivity(q.sensitivity),
    options,
    allow_freeform: q.allow_freeform !== false,
    ...(optStr(q.selected_option_id, 40) ? { selected_option_id: optStr(q.selected_option_id, 40) } : {}),
    status: pick(AGENT_QUESTION_STATUSES, q.status, 'unknown'),
  }
}

export function selectAgentQuestionDisplay(
  question: AgentQuestionPrompt,
  locked: boolean,
): { prompt: string; options: AgentQuestionOption[]; isRedacted: boolean; canAnswer: boolean } {
  if (locked && question.sensitivity !== 'public') {
    return {
      prompt: question.redacted_prompt,
      options: [],
      isRedacted: true,
      canAnswer: false,
    }
  }
  return {
    prompt: question.prompt,
    options: question.options,
    isRedacted: false,
    canAnswer: question.status === 'pending',
  }
}
