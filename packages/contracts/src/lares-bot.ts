/**
 * lares.bot.v1 / lares.bot_pack.v1 / lares.persona_feeling.v1 / lares.memory_tombstone.v1
 * 纯声明式契约（fail-closed）：
 * - 任何深度包含可执行键（script/exec/eval/command/hooks/__proto__ 等）一律拒绝；
 * - 疑似密钥（sk-/AKIA/Bearer 等）剥离或在严格校验时直接拒绝；
 * - honest_partner 强制关闭已读不回与撤回重说（allow_ghost=false, ghost_rate_pct=0, allow_retract=false, retract_rate_pct=0）；
 * - 锁屏（locked === true）遮蔽私密感受句与墓碑原词。
 */
import {
  APPEARANCE_LIMITS,
  BOT_ACCESSORIES,
  BOT_BINDING_STATES,
  BOT_CHANNELS,
  BOT_EARS,
  BOT_EYES,
  BOT_HEADS,
  BOT_JOINTS,
  BOT_LIMBS,
  BOT_MOUTHS,
  BOT_POSTURES,
  BOT_PRESET_ACTIONS,
  BOT_TONES,
  BOT_TORSOS,
  MODEL_LIMITS,
  defaultAppearance,
  parseAppearance,
  type BotAction,
  type BotActionTrack,
  type BotAppearance,
  type BotBindingState,
  type BotChannel,
  type BotJoint,
} from './appearance'
import {
  APPEARANCE_PAYLOAD_MAX_BYTES,
  FORBIDDEN_MANIFEST_KEYS,
  LOCKED_PREVIEW,
  digestOf,
  looksSecret,
  type BotGenome,
  type CareerRank,
  type MemoryScopeV3,
  type ParseResult,
  type SoulArchetype,
  type SoulTone,
  type StationProp,
} from './social-workos'

// ================================================================ 1. Domains, 24 Archetypes & 6 Packs
export const LARES_BOT_DOMAINS = [
  'steward_ops',
  'engineering',
  'research_knowledge',
  'creative_studio',
  'life_companion',
] as const
export type LaresBotDomain = (typeof LARES_BOT_DOMAINS)[number]

export const LARES_BOT_ARCHETYPE_IDS = [
  // steward_ops (4)
  'chief_of_staff',
  'inbox_triage',
  'schedule_keeper',
  'expense_auditor',
  // engineering (5)
  'code_partner',
  'fullstack_architect',
  'qa_gatekeeper',
  'harsh_reviewer',
  'fleet_warden',
  // research_knowledge (4)
  'market_intel',
  'pinax_curator',
  'product_strategist',
  'socratic_tutor',
  // creative_studio (6)
  'manju_producer',
  'hot_topic_catcher',
  'auctra_director',
  'eikona_artist',
  'scaena_editor',
  'growth_experimenter',
  // life_companion (5)
  'family_butler',
  'ledger_keeper',
  'diet_sleep_coach',
  'journey_curator',
  'night_companion',
] as const
export type LaresBotArchetypeId = (typeof LARES_BOT_ARCHETYPE_IDS)[number]

export const LARES_ARCHETYPE_DOMAIN: Record<LaresBotArchetypeId, LaresBotDomain> = {
  chief_of_staff: 'steward_ops',
  inbox_triage: 'steward_ops',
  schedule_keeper: 'steward_ops',
  expense_auditor: 'steward_ops',
  code_partner: 'engineering',
  fullstack_architect: 'engineering',
  qa_gatekeeper: 'engineering',
  harsh_reviewer: 'engineering',
  fleet_warden: 'engineering',
  market_intel: 'research_knowledge',
  pinax_curator: 'research_knowledge',
  product_strategist: 'research_knowledge',
  socratic_tutor: 'research_knowledge',
  manju_producer: 'creative_studio',
  hot_topic_catcher: 'creative_studio',
  auctra_director: 'creative_studio',
  eikona_artist: 'creative_studio',
  scaena_editor: 'creative_studio',
  growth_experimenter: 'creative_studio',
  family_butler: 'life_companion',
  ledger_keeper: 'life_companion',
  diet_sleep_coach: 'life_companion',
  journey_curator: 'life_companion',
  night_companion: 'life_companion',
}

export const LARES_BOT_PACK_IDS = [
  'pack_daily_core',
  'pack_engineering_ship',
  'pack_research_vault',
  'pack_manju_studio',
  'pack_warm_household',
  'pack_solo_all_star',
] as const
export type LaresBotPackId = (typeof LARES_BOT_PACK_IDS)[number]

// ================================================================ 2. Persona Spec
export const LARES_DIALECTS = [
  'south_soft',
  'north_blunt',
  'crisp_tech',
  'canton_pragmatic',
  'dry_editorial',
  'warm_hearth',
  'scholarly_calm',
  'sharp_critic',
] as const
export type LaresDialect = (typeof LARES_DIALECTS)[number]

export const LARES_REALISM_TIERS = ['honest_partner', 'immersive_role', 'full_human_sim'] as const
export type LaresRealismTier = (typeof LARES_REALISM_TIERS)[number]

export const LARES_GENDERS = ['female', 'male', 'neutral'] as const
export type LaresGender = (typeof LARES_GENDERS)[number]

export const LARES_STRICTNESS = ['loose', 'default', 'strict'] as const
export type LaresStrictness = (typeof LARES_STRICTNESS)[number]

export interface LaresFewShotExample {
  user: string
  reply: string
}

export interface LaresPersonaSpec {
  dialect: LaresDialect
  realism_tier: LaresRealismTier
  gender: LaresGender
  age_feel: string
  spice_level: number
  strictness: LaresStrictness
  motto: string
  catchphrases: string[]
  redlines: string[]
  few_shot_examples: Array<{ user: string; reply: string }>
}

// ================================================================ 3. 5-Axis Independent Mechanism Spec
export const LARES_WATCHER_SOURCES = [
  'mail',
  'calendar',
  'hotlist',
  'drivebridge',
  'webhook',
  'worktree_dirty',
  'run_failed',
  'budget_threshold',
  'idle_heartbeat',
] as const
export type LaresWatcherSource = (typeof LARES_WATCHER_SOURCES)[number]

export const LARES_INTERRUPT_POLICIES = ['abort_and_keep_partial', 'queue_strict'] as const
export type LaresInterruptPolicy = (typeof LARES_INTERRUPT_POLICIES)[number]

export const LARES_WEB_PACING = ['fast_split', 'stream_deliver'] as const
export type LaresWebPacing = (typeof LARES_WEB_PACING)[number]

export const LARES_IM_PACING = ['human_delay', 'instant'] as const
export type LaresImPacing = (typeof LARES_IM_PACING)[number]

export const LARES_MEMORY_SCOPES = ['bot_private', 'team_shared', 'space_board', 'pinax_grounded'] as const
export type LaresMemoryScope = (typeof LARES_MEMORY_SCOPES)[number]

export const LARES_RUNTIME_REFS = ['rt_pa_native', 'herdr_core', 'codex', 'claude_code'] as const
export type LaresRuntimeRef = (typeof LARES_RUNTIME_REFS)[number]

const RUNTIME_REF_ALIASES: Record<string, string> = {
  pa_native: 'rt_pa_native',
  herdr_core: 'rt_herdr_core',
  codex: 'rt_codex',
  claude_code: 'rt_claude_code',
  opencode: 'rt_opencode',
  gemini: 'rt_gemini',
  dsh: 'rt_dsh',
  fake: 'rt_fake',
}

/**
 * Canonicalizes legacy unprefixed runtime refs (e.g. `herdr_core`, `codex`, `claude_code`)
 * to RuntimeRegistry IDs (`rt_herdr_core`, `rt_codex`, `rt_claude_code`).
 */
export function normalizeRuntimeRef(ref?: string): string | undefined {
  if (!ref) return undefined
  const trimmed = ref.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('rt_')) return trimmed
  return RUNTIME_REF_ALIASES[trimmed] ?? trimmed
}

export const LARES_MODEL_TIERS = ['fast_daily', 'balanced_work', 'deep_reasoning'] as const
export type LaresModelTier = (typeof LARES_MODEL_TIERS)[number]

export const LARES_WORKTREE_ISOLATIONS = ['none', 'inherit_readonly', 'isolated_worktree'] as const
export type LaresWorktreeIsolation = (typeof LARES_WORKTREE_ISOLATIONS)[number]

export const LARES_OVER_BUDGET_POLICIES = ['pause_and_ask', 'downgrade_fast_model'] as const
export type LaresOverBudgetPolicy = (typeof LARES_OVER_BUDGET_POLICIES)[number]

export const LARES_SPEAK_TRIGGERS = [
  'mention_only',
  'domain_keyword_snipe',
  'error_or_humor_interject',
  'devil_advocate_gate',
  'lead_moderator',
] as const
export type LaresSpeakTrigger = (typeof LARES_SPEAK_TRIGGERS)[number]

export interface LaresWakeMechanism {
  cron_specs: string[]
  watcher_sources: LaresWatcherSource[]
  daily_proactive_cap: number
  quiet_hours: { start_hour: number; end_hour: number }
  unresponded_backoff_hours: number
  require_concrete_fact: boolean
}

export interface LaresDeliveryMechanism {
  debounce_ms: number
  interrupt_policy: LaresInterruptPolicy
  max_bubbles: 1 | 2 | 3 | 4
  max_bubble_chars: number
  web_pacing: LaresWebPacing
  im_pacing: LaresImPacing
  allow_ghost: boolean
  ghost_rate_pct: number
  allow_retract: boolean
  retract_rate_pct: number
}

export interface LaresMemoryMechanism {
  lens_topics: string[]
  write_threshold: number
  candidate_hits_to_promote: number
  scopes: LaresMemoryScope[]
  sleep_consolidation: boolean
  honor_never_mention: true
}

export interface LaresExecutionMechanism {
  default_runtime_ref: LaresRuntimeRef
  chat_model_tier: LaresModelTier
  deliver_model_tier: LaresModelTier
  worktree_isolation: LaresWorktreeIsolation
  autonomy_ceiling: 0 | 1 | 2
  daily_budget_units: number
  over_budget_policy: LaresOverBudgetPolicy
  silent_background_runs: boolean
  colloquial_approval_ask: boolean
}

export interface LaresGroupMechanism {
  speak_trigger: LaresSpeakTrigger
  snipe_keywords: string[]
  max_group_sentences: 1 | 2
  friction_targets: string[]
  privacy_firewall: 'strict'
}

export interface LaresBotMechanisms {
  wake: LaresWakeMechanism
  delivery: LaresDeliveryMechanism
  memory: LaresMemoryMechanism
  execution: LaresExecutionMechanism
  group: LaresGroupMechanism
}

// ================================================================ 4. Dossier, Pack, Feeling & Tombstone
export interface LaresStarterPrompt {
  title: string
  text: string
}

export interface LaresBotDossier {
  schema: 'lares.bot.v1'
  bot_id: string
  archetype_id: LaresBotArchetypeId | 'custom'
  domain: LaresBotDomain
  display_name: string
  role_title: string
  role_summary: string
  avatar_hue: number
  appearance: BotAppearance
  persona: LaresPersonaSpec
  mechanisms: LaresBotMechanisms
  skill_refs: string[]
  mcp_tool_scopes: string[]
  connector_refs: string[]
  starter_prompts: Array<{ title: string; text: string }>
  manifest_digest: string
}

export type LaresBotDossierDraft = Omit<LaresBotDossier, 'schema' | 'appearance' | 'manifest_digest'> & {
  schema?: 'lares.bot.v1'
  appearance?: BotAppearance
  manifest_digest?: string
}

export interface LaresPackDefaultGroup {
  name: string
  lead_archetype: string
  members: 'all' | string[]
}

export interface LaresBotPack {
  schema: 'lares.bot_pack.v1'
  pack_id: LaresBotPackId | string
  domain: LaresBotDomain
  name: string
  summary: string
  archetype_ids: string[]
  default_groups: Array<{ name: string; lead_archetype: string; members: 'all' | string[] }>
  manifest_digest: string
}

export type LaresBotPackDraft = Omit<LaresBotPack, 'schema' | 'manifest_digest'> & {
  schema?: 'lares.bot_pack.v1'
  manifest_digest?: string
}

export interface LaresPersonaFeelingView {
  schema: 'lares.persona_feeling.v1'
  mood_label: string
  energy_label: string
  relation_label: string
  state_sentence: string
  time_sentence: string
  sleeping: boolean
  updated_at: string
}

export interface LaresMemoryTombstoneView {
  schema: 'lares.memory_tombstone.v1'
  tombstone_ref: string
  bot_ref?: string
  topic_or_phrase: string
  redacted_preview?: string
  created_at: string
}

export interface SystemMetricsSnapshot {
  schema: 'lares.system_metrics.v1'
  generated_at: string
  uptime_sec: number
  window_ms: number
  process: {
    rss_mb: number
    heap_used_mb: number
    heap_total_mb: number
    event_loop_lag_p95_ms: number | null
    event_loop_lag_max_ms: number | null
  }
  http: {
    total_requests: number
    error_requests: number
    latency_p50_ms: number | null
    latency_p95_ms: number | null
    latency_p99_ms: number | null
    slow_routes: Array<{ route: string; count: number; p95_ms: number | null }>
    top_routes: Array<{
      route: string
      count: number
      errors: number
      p50_ms: number | null
      p95_ms: number | null
      p99_ms: number | null
      max_ms: number | null
    }>
    recent_slow: Array<{ method: string; route: string; status: number; duration_ms: number; at: string }>
  }
  db: {
    queries: number
    slow_queries: number
    latency_p50_ms: number | null
    latency_p95_ms: number | null
  }
  runtime: {
    sse_connections: number
    sse_reconnects: number
    projection_cache_size: number
    projection_cache_hits: number
    projection_cache_misses: number
    projection_cache_evictions: number
    projection_cache_hit_rate: number | null
    queue_depth: number
    outbox_pending: number
  }
  lares: {
    plans: number
    rewrites: number
    rewrite_rate: number | null
    prompt_p95_ms: number | null
    rewrite_p95_ms: number | null
    delivery_p95_ms: number | null
    plan_p95_ms: number | null
  }
}

// ================================================================ 5. Deep Guards & Helpers
const FORBIDDEN_DEEP_SET = new Set<string>([
  ...FORBIDDEN_MANIFEST_KEYS,
  '__proto__',
  'constructor',
  'prototype',
])
const REF_RE = /^[A-Za-z0-9_.:@/-]{1,80}$/
const ID_RE = /^[A-Za-z0-9_.:/-]{1,80}$/
const HEX_DIGEST_RE = /^sha256:[0-9a-f]{64}$/
const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/

function isValidClipBinding(v: string): boolean {
  if (!v.startsWith('clip:')) return false
  const clip = v.slice(5)
  if (clip.length < 1 || clip.length > 64) return false
  for (let i = 0; i < clip.length; i++) {
    if (clip.charCodeAt(i) < 0x20) return false
  }
  return true
}

const isPlainObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const asRec = (v: unknown): Record<string, unknown> => (isPlainObj(v) ? v : {})
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const fail = <T>(reason: string): ParseResult<T> => ({ ok: false, code: 'invalid_argument', reason })
const pickEnum = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback
const clampInt = (v: unknown, lo: number, hi: number, fallback: number): number =>
  Math.round(clampNum(v, lo, hi, fallback))
const normHue = (v: unknown, fallback = 210): number =>
  typeof v === 'number' && Number.isFinite(v) ? ((Math.round(v) % 360) + 360) % 360 : fallback
const cleanOptStr = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  if (!t || looksSecret(t)) return undefined
  return t.slice(0, max)
}
const cleanStr = (v: unknown, max: number): string => cleanOptStr(v, max) ?? ''
const cleanRef = (v: unknown, pattern = REF_RE): string | undefined => {
  const s = cleanOptStr(v, 80)
  return s && pattern.test(s) ? s : undefined
}
const byteLen = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v) ?? '').length

/**
 * 递归扫描任意深度的嵌套对象与数组，发现可执行脚本键或原型污染键立即返回命中路径。
 */
export function hasForbiddenManifestKeyDeep(raw: unknown): string | undefined {
  const seen = new WeakSet<object>()
  const walk = (node: unknown, path: string): string | undefined => {
    if (typeof node !== 'object' || node === null) return undefined
    if (seen.has(node)) return undefined
    seen.add(node)
    if (Array.isArray(node)) {
      for (const k of Object.getOwnPropertyNames(node)) {
        if (k === 'length' || ARRAY_INDEX_RE.test(k)) continue
        if (FORBIDDEN_DEEP_SET.has(k.toLowerCase())) return path ? `${path}.${k}` : k
      }
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${path}[${i}]`)
        if (hit) return hit
      }
      return undefined
    }
    const proto = Object.getPrototypeOf(node)
    if (proto !== null && proto !== Object.prototype) {
      return path ? `${path}.__proto__` : '__proto__'
    }
    const rec = node as Record<string, unknown>
    for (const k of Object.getOwnPropertyNames(rec)) {
      if (FORBIDDEN_DEEP_SET.has(k.toLowerCase())) return path ? `${path}.${k}` : k
      const hit = walk(rec[k], path ? `${path}.${k}` : k)
      if (hit) return hit
    }
    return undefined
  }
  return walk(raw, '')
}

function findSecretDeep(raw: unknown): string | undefined {
  const seen = new WeakSet<object>()
  const walk = (node: unknown, path: string): string | undefined => {
    if (typeof node === 'string') return looksSecret(node) ? path || '$' : undefined
    if (typeof node !== 'object' || node === null) return undefined
    if (seen.has(node)) return undefined
    seen.add(node)
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${path}[${i}]`)
        if (hit) return hit
      }
      return undefined
    }
    const rec = node as Record<string, unknown>
    for (const k of Object.keys(rec)) {
      const nextPath = path ? `${path}.${k}` : k
      if (looksSecret(k)) return nextPath
      const hit = walk(rec[k], nextPath)
      if (hit) return hit
    }
    return undefined
  }
  return walk(raw, '')
}

function enforceHonestDelivery(delivery: LaresDeliveryMechanism, realismTier: LaresRealismTier): LaresDeliveryMechanism {
  if (realismTier !== 'honest_partner') return delivery
  return {
    ...delivery,
    allow_ghost: false,
    ghost_rate_pct: 0,
    allow_retract: false,
    retract_rate_pct: 0,
  }
}

// ================================================================ 6. Strict Validators (seal & verify)
function checkExactKeys(obj: Record<string, unknown>, allowed: readonly string[], at: string): string | undefined {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return `${at}.${k}: unknown field`
  }
  return undefined
}

function reqEnum<T extends string>(allowed: readonly T[], v: unknown, at: string): ParseResult<T> {
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return { ok: true, value: v as T }
  return fail(`${at}: invalid enum`)
}

function reqInt(v: unknown, lo: number, hi: number, at: string): ParseResult<number> {
  if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) return { ok: true, value: v }
  return fail(`${at}: expected integer in [${lo}, ${hi}]`)
}

function reqNum(v: unknown, lo: number, hi: number, at: string): ParseResult<number> {
  if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) return { ok: true, value: v }
  return fail(`${at}: expected number in [${lo}, ${hi}]`)
}

function reqBool(v: unknown, at: string): ParseResult<boolean> {
  if (typeof v === 'boolean') return { ok: true, value: v }
  return fail(`${at}: expected boolean`)
}

function reqStr(v: unknown, min: number, max: number, at: string): ParseResult<string> {
  if (typeof v !== 'string') return fail(`${at}: expected string`)
  const t = v.trim()
  if (t.length < min || t.length > max) return fail(`${at}: string length must be in [${min}, ${max}]`)
  return { ok: true, value: t }
}

function reqStrList(v: unknown, maxItems: number, minLen: number, maxLen: number, at: string): ParseResult<string[]> {
  if (!Array.isArray(v) || v.length > maxItems) return fail(`${at}: expected array of <= ${maxItems} items`)
  const out: string[] = []
  for (let i = 0; i < v.length; i++) {
    const r = reqStr(v[i], minLen, maxLen, `${at}[${i}]`)
    if (!r.ok) return r
    out.push(r.value)
  }
  return { ok: true, value: out }
}

function reqRefList(v: unknown, maxItems: number, pattern: RegExp, at: string): ParseResult<string[]> {
  if (!Array.isArray(v) || v.length > maxItems) return fail(`${at}: expected array of <= ${maxItems} refs`)
  const out: string[] = []
  for (let i = 0; i < v.length; i++) {
    if (typeof v[i] !== 'string' || !pattern.test(v[i] as string)) return fail(`${at}[${i}]: invalid ref`)
    out.push(v[i] as string)
  }
  return { ok: true, value: out }
}

function validateAppearanceStrict(raw: unknown): ParseResult<BotAppearance> {
  if (!isPlainObj(raw)) return fail('appearance: must be an object')
  if (byteLen(raw) > APPEARANCE_PAYLOAD_MAX_BYTES) return fail('appearance: exceeds 16KB')
  if (raw.v !== 1) return fail('appearance.v: must be 1')
  const L = APPEARANCE_LIMITS
  const body = isPlainObj(raw.body) ? raw.body : null
  const palette = isPlainObj(raw.palette) ? raw.palette : null
  const face = isPlainObj(raw.face) ? raw.face : null
  if (!body || !palette || !face) return fail('appearance: body, palette, and face are required')
  let prop: Record<string, unknown> | null = {}
  if (body.proportions !== undefined) {
    prop = isPlainObj(body.proportions) ? body.proportions : null
  }
  if (!prop) return fail('appearance.body.proportions: must be an object')

  const head = reqEnum(BOT_HEADS, body.head, 'appearance.body.head')
  if (!head.ok) return head
  const torso = reqEnum(BOT_TORSOS, body.torso, 'appearance.body.torso')
  if (!torso.ok) return torso
  const limbs = body.limbs === undefined ? ({ ok: true, value: 'stub' as const } as const) : reqEnum(BOT_LIMBS, body.limbs, 'appearance.body.limbs')
  if (!limbs.ok) return limbs
  const ears = body.ears === undefined ? ({ ok: true, value: 'none' as const } as const) : reqEnum(BOT_EARS, body.ears, 'appearance.body.ears')
  if (!ears.ok) return ears
  const size = body.size === undefined ? ({ ok: true, value: 1 } as const) : reqNum(body.size, L.size[0], L.size[1], 'appearance.body.size')
  if (!size.ok) return size
  const pHead = prop.head === undefined ? ({ ok: true, value: 1 } as const) : reqNum(prop.head, L.proportion[0], L.proportion[1], 'appearance.body.proportions.head')
  if (!pHead.ok) return pHead
  const pTorso = prop.torso === undefined ? ({ ok: true, value: 1 } as const) : reqNum(prop.torso, L.proportion[0], L.proportion[1], 'appearance.body.proportions.torso')
  if (!pTorso.ok) return pTorso
  const pArm = prop.arm === undefined ? ({ ok: true, value: 1 } as const) : reqNum(prop.arm, L.proportion[0], L.proportion[1], 'appearance.body.proportions.arm')
  if (!pArm.ok) return pArm

  const pHue = reqNum(palette.hue, 0, 359, 'appearance.palette.hue')
  if (!pHue.ok) return pHue
  const pAccent = reqNum(palette.accent_hue, 0, 359, 'appearance.palette.accent_hue')
  if (!pAccent.ok) return pAccent
  const pTone = palette.tone === undefined ? ({ ok: true, value: 'matte' as const } as const) : reqEnum(BOT_TONES, palette.tone, 'appearance.palette.tone')
  if (!pTone.ok) return pTone

  const fEyes = reqEnum(BOT_EYES, face.eyes, 'appearance.face.eyes')
  if (!fEyes.ok) return fEyes
  const fMouth = face.mouth === undefined ? ({ ok: true, value: 'none' as const } as const) : reqEnum(BOT_MOUTHS, face.mouth, 'appearance.face.mouth')
  if (!fMouth.ok) return fMouth

  let accRaw: unknown[] | null = []
  if (raw.accessories !== undefined) {
    accRaw = Array.isArray(raw.accessories) ? raw.accessories : null
  }
  if (!accRaw || accRaw.length > L.accessories) return fail('appearance.accessories: invalid')
  const accessories: BotAppearance['accessories'] = []
  for (let i = 0; i < accRaw.length; i++) {
    const a = reqEnum(BOT_ACCESSORIES, accRaw[i], `appearance.accessories[${i}]`)
    if (!a.ok) return a
    if (!accessories.includes(a.value)) accessories.push(a.value)
  }

  const posture = raw.posture === undefined ? ({ ok: true, value: 'seated' as const } as const) : reqEnum(BOT_POSTURES, raw.posture, 'appearance.posture')
  if (!posture.ok) return posture

  let actRaw: unknown[] | null = []
  if (raw.actions !== undefined) {
    actRaw = Array.isArray(raw.actions) ? raw.actions : null
  }
  if (!actRaw || actRaw.length > L.actions) return fail('appearance.actions: invalid')
  const actionIds = new Set<string>()
  const actions: BotAction[] = []
  for (let i = 0; i < actRaw.length; i++) {
    const ar = actRaw[i]
    if (!isPlainObj(ar)) return fail(`appearance.actions[${i}]: must be an object`)
    if (typeof ar.id !== 'string' || !/^act_[a-z0-9_]{1,32}$/.test(ar.id)) return fail(`appearance.actions[${i}].id: invalid`)
    if (actionIds.has(ar.id) || (BOT_PRESET_ACTIONS as readonly string[]).includes(ar.id)) return fail(`appearance.actions[${i}].id: duplicate`)
    actionIds.add(ar.id)
    const nm = reqStr(ar.name, 1, L.nameChars, `appearance.actions[${i}].name`)
    if (!nm.ok) return nm
    const dur = reqNum(ar.duration_ms, L.durationMs[0], L.durationMs[1], `appearance.actions[${i}].duration_ms`)
    if (!dur.ok) return dur
    if (!Array.isArray(ar.tracks) || ar.tracks.length > L.tracks) return fail(`appearance.actions[${i}].tracks: invalid`)
    const seenTrack = new Set<string>()
    const tracks: BotActionTrack[] = []
    for (let j = 0; j < ar.tracks.length; j++) {
      const tr = ar.tracks[j]
      if (!isPlainObj(tr)) return fail(`appearance.actions[${i}].tracks[${j}]: must be an object`)
      const joint = reqEnum(BOT_JOINTS, tr.joint, `appearance.actions[${i}].tracks[${j}].joint`)
      if (!joint.ok) return joint
      const channel = reqEnum(BOT_CHANNELS, tr.channel, `appearance.actions[${i}].tracks[${j}].channel`)
      if (!channel.ok) return channel
      const tk = `${joint.value}.${channel.value}`
      if (seenTrack.has(tk)) return fail(`appearance.actions[${i}].tracks[${j}]: duplicate track`)
      seenTrack.add(tk)
      if (!Array.isArray(tr.keys) || tr.keys.length < 1 || tr.keys.length > L.keys) return fail(`appearance.actions[${i}].tracks[${j}].keys: invalid`)
      const lim = channel.value === 'py' ? L.pos : L.rot
      const keys: [number, number][] = []
      for (let n = 0; n < tr.keys.length; n++) {
        const kv = tr.keys[n]
        if (!Array.isArray(kv) || kv.length !== 2) return fail(`appearance.actions[${i}].tracks[${j}].keys[${n}]: invalid`)
        const kt = reqNum(kv[0], 0, 1, 'key.t')
        if (!kt.ok) return kt
        const kval = reqNum(kv[1], -lim, lim, 'key.v')
        if (!kval.ok) return kval
        keys.push([kt.value, kval.value])
      }
      keys.sort((a, b) => a[0] - b[0])
      tracks.push({ joint: joint.value as BotJoint, channel: channel.value as BotChannel, keys })
    }
    actions.push({ id: ar.id, name: nm.value, duration_ms: Math.round(dur.value), loop: ar.loop === true, tracks })
  }

  let modelRef: string | undefined
  if (raw.model_ref !== undefined && raw.model_ref !== null) {
    if (typeof raw.model_ref !== 'string' || !MODEL_LIMITS.refPattern.test(raw.model_ref)) return fail('appearance.model_ref: invalid')
    modelRef = raw.model_ref
  }
  const rig: Partial<Record<BotJoint, string>> = {}
  if (raw.model_rig !== undefined && raw.model_rig !== null) {
    if (!modelRef || !isPlainObj(raw.model_rig)) return fail('appearance.model_rig: invalid')
    for (const [k, v] of Object.entries(raw.model_rig)) {
      const joint = reqEnum(BOT_JOINTS, k, `appearance.model_rig.${k}`)
      if (!joint.ok) return joint
      if (typeof v !== 'string' || !v.trim() || v.length > MODEL_LIMITS.boneName) return fail(`appearance.model_rig.${k}: invalid bone`)
      rig[joint.value] = v
    }
  }
  let bindingsRaw: Record<string, unknown> | null = {}
  if (raw.bindings !== undefined) {
    bindingsRaw = isPlainObj(raw.bindings) ? raw.bindings : null
  }
  if (!bindingsRaw) return fail('appearance.bindings: must be an object')
  const bindings: BotAppearance['bindings'] = {}
  for (const [k, v] of Object.entries(bindingsRaw)) {
    const st = reqEnum(BOT_BINDING_STATES, k, `appearance.bindings.${k}`)
    if (!st.ok) return st
    const ok = typeof v === 'string' && ((BOT_PRESET_ACTIONS as readonly string[]).includes(v) || actionIds.has(v) || (modelRef !== undefined && isValidClipBinding(v)))
    if (!ok) return fail(`appearance.bindings.${k}: invalid binding target`)
    bindings[st.value as BotBindingState] = v
  }

  const out: BotAppearance = {
    v: 1,
    body: {
      head: head.value,
      torso: torso.value,
      limbs: limbs.value,
      ears: ears.value,
      size: size.value,
      proportions: { head: pHead.value, torso: pTorso.value, arm: pArm.value },
    },
    palette: { hue: Math.round(pHue.value), accent_hue: Math.round(pAccent.value), tone: pTone.value },
    face: { eyes: fEyes.value, mouth: fMouth.value },
    accessories,
    posture: posture.value,
    actions,
    bindings,
  }
  if (modelRef) {
    out.model_ref = modelRef
    if (Object.keys(rig).length > 0) out.model_rig = rig
  }
  return { ok: true, value: out }
}

function validatePersonaStrict(raw: unknown): ParseResult<LaresPersonaSpec> {
  if (!isPlainObj(raw)) return fail('persona: must be an object')
  const badKey = checkExactKeys(raw, ['dialect', 'realism_tier', 'gender', 'age_feel', 'spice_level', 'strictness', 'motto', 'catchphrases', 'redlines', 'few_shot_examples'], 'persona')
  if (badKey) return fail(badKey)
  const dialect = reqEnum(LARES_DIALECTS, raw.dialect, 'persona.dialect')
  if (!dialect.ok) return dialect
  const realism = reqEnum(LARES_REALISM_TIERS, raw.realism_tier, 'persona.realism_tier')
  if (!realism.ok) return realism
  const gender = reqEnum(LARES_GENDERS, raw.gender, 'persona.gender')
  if (!gender.ok) return gender
  const ageFeel = reqStr(raw.age_feel, 0, 24, 'persona.age_feel')
  if (!ageFeel.ok) return ageFeel
  const spice = reqInt(raw.spice_level, 0, 10, 'persona.spice_level')
  if (!spice.ok) return spice
  const strictness = reqEnum(LARES_STRICTNESS, raw.strictness, 'persona.strictness')
  if (!strictness.ok) return strictness
  const motto = reqStr(raw.motto, 0, 80, 'persona.motto')
  if (!motto.ok) return motto
  const catchphrases = reqStrList(raw.catchphrases, 6, 1, 24, 'persona.catchphrases')
  if (!catchphrases.ok) return catchphrases
  const redlines = reqStrList(raw.redlines, 6, 1, 120, 'persona.redlines')
  if (!redlines.ok) return redlines
  if (!Array.isArray(raw.few_shot_examples) || raw.few_shot_examples.length > 5) {
    return fail('persona.few_shot_examples: expected array of <= 5 items')
  }
  const examples: Array<{ user: string; reply: string }> = []
  for (let i = 0; i < raw.few_shot_examples.length; i++) {
    const ex = raw.few_shot_examples[i]
    if (!isPlainObj(ex)) return fail(`persona.few_shot_examples[${i}]: must be an object`)
    const exBad = checkExactKeys(ex, ['user', 'reply'], `persona.few_shot_examples[${i}]`)
    if (exBad) return fail(exBad)
    const u = reqStr(ex.user, 1, 160, `persona.few_shot_examples[${i}].user`)
    if (!u.ok) return u
    const rp = reqStr(ex.reply, 1, 160, `persona.few_shot_examples[${i}].reply`)
    if (!rp.ok) return rp
    examples.push({ user: u.value, reply: rp.value })
  }
  return {
    ok: true,
    value: {
      dialect: dialect.value,
      realism_tier: realism.value,
      gender: gender.value,
      age_feel: ageFeel.value,
      spice_level: spice.value,
      strictness: strictness.value,
      motto: motto.value,
      catchphrases: catchphrases.value,
      redlines: redlines.value,
      few_shot_examples: examples,
    },
  }
}

function validateMechanismsStrict(raw: unknown, realismTier: LaresRealismTier): ParseResult<LaresBotMechanisms> {
  if (!isPlainObj(raw)) return fail('mechanisms: must be an object')
  const badTop = checkExactKeys(raw, ['wake', 'delivery', 'memory', 'execution', 'group'], 'mechanisms')
  if (badTop) return fail(badTop)

  // 1. wake
  if (!isPlainObj(raw.wake)) return fail('mechanisms.wake: must be an object')
  const badWake = checkExactKeys(raw.wake, ['cron_specs', 'watcher_sources', 'daily_proactive_cap', 'quiet_hours', 'unresponded_backoff_hours', 'require_concrete_fact'], 'mechanisms.wake')
  if (badWake) return fail(badWake)
  const crons = reqStrList(raw.wake.cron_specs, 6, 1, 80, 'mechanisms.wake.cron_specs')
  if (!crons.ok) return crons
  if (!Array.isArray(raw.wake.watcher_sources) || raw.wake.watcher_sources.length > LARES_WATCHER_SOURCES.length) {
    return fail('mechanisms.wake.watcher_sources: invalid array')
  }
  const watcherSources: LaresWatcherSource[] = []
  for (let i = 0; i < raw.wake.watcher_sources.length; i++) {
    const ws = reqEnum(LARES_WATCHER_SOURCES, raw.wake.watcher_sources[i], `mechanisms.wake.watcher_sources[${i}]`)
    if (!ws.ok) return ws
    if (!watcherSources.includes(ws.value)) watcherSources.push(ws.value)
  }
  const dailyCap = reqInt(raw.wake.daily_proactive_cap, 0, 10, 'mechanisms.wake.daily_proactive_cap')
  if (!dailyCap.ok) return dailyCap
  if (!isPlainObj(raw.wake.quiet_hours)) return fail('mechanisms.wake.quiet_hours: must be an object')
  const badQh = checkExactKeys(raw.wake.quiet_hours, ['start_hour', 'end_hour'], 'mechanisms.wake.quiet_hours')
  if (badQh) return fail(badQh)
  const qStart = reqInt(raw.wake.quiet_hours.start_hour, 0, 23, 'mechanisms.wake.quiet_hours.start_hour')
  if (!qStart.ok) return qStart
  const qEnd = reqInt(raw.wake.quiet_hours.end_hour, 0, 23, 'mechanisms.wake.quiet_hours.end_hour')
  if (!qEnd.ok) return qEnd
  const backoffRaw = raw.wake.unresponded_backoff_hours ?? 48
  const backoff = reqInt(backoffRaw, 1, 168, 'mechanisms.wake.unresponded_backoff_hours')
  if (!backoff.ok) return backoff
  const reqFact = reqBool(raw.wake.require_concrete_fact, 'mechanisms.wake.require_concrete_fact')
  if (!reqFact.ok) return reqFact

  // 2. delivery
  if (!isPlainObj(raw.delivery)) return fail('mechanisms.delivery: must be an object')
  const badDel = checkExactKeys(raw.delivery, ['debounce_ms', 'interrupt_policy', 'max_bubbles', 'max_bubble_chars', 'web_pacing', 'im_pacing', 'allow_ghost', 'ghost_rate_pct', 'allow_retract', 'retract_rate_pct'], 'mechanisms.delivery')
  if (badDel) return fail(badDel)
  const debounce = reqInt(raw.delivery.debounce_ms, 0, 3000, 'mechanisms.delivery.debounce_ms')
  if (!debounce.ok) return debounce
  const interrupt = reqEnum(LARES_INTERRUPT_POLICIES, raw.delivery.interrupt_policy, 'mechanisms.delivery.interrupt_policy')
  if (!interrupt.ok) return interrupt
  const maxBubbles = reqInt(raw.delivery.max_bubbles, 1, 4, 'mechanisms.delivery.max_bubbles')
  if (!maxBubbles.ok) return maxBubbles
  const maxBubbleChars = reqInt(raw.delivery.max_bubble_chars, 12, 200, 'mechanisms.delivery.max_bubble_chars')
  if (!maxBubbleChars.ok) return maxBubbleChars
  const webPacing = reqEnum(LARES_WEB_PACING, raw.delivery.web_pacing, 'mechanisms.delivery.web_pacing')
  if (!webPacing.ok) return webPacing
  const imPacing = reqEnum(LARES_IM_PACING, raw.delivery.im_pacing, 'mechanisms.delivery.im_pacing')
  if (!imPacing.ok) return imPacing
  const allowGhost = reqBool(raw.delivery.allow_ghost, 'mechanisms.delivery.allow_ghost')
  if (!allowGhost.ok) return allowGhost
  const ghostRate = reqInt(raw.delivery.ghost_rate_pct, 0, 15, 'mechanisms.delivery.ghost_rate_pct')
  if (!ghostRate.ok) return ghostRate
  const allowRetract = reqBool(raw.delivery.allow_retract, 'mechanisms.delivery.allow_retract')
  if (!allowRetract.ok) return allowRetract
  const retractRate = reqInt(raw.delivery.retract_rate_pct, 0, 10, 'mechanisms.delivery.retract_rate_pct')
  if (!retractRate.ok) return retractRate

  const delivery = enforceHonestDelivery(
    {
      debounce_ms: debounce.value,
      interrupt_policy: interrupt.value,
      max_bubbles: maxBubbles.value as 1 | 2 | 3 | 4,
      max_bubble_chars: maxBubbleChars.value,
      web_pacing: webPacing.value,
      im_pacing: imPacing.value,
      allow_ghost: allowGhost.value,
      ghost_rate_pct: ghostRate.value,
      allow_retract: allowRetract.value,
      retract_rate_pct: retractRate.value,
    },
    realismTier,
  )

  // 3. memory
  if (!isPlainObj(raw.memory)) return fail('mechanisms.memory: must be an object')
  const badMem = checkExactKeys(raw.memory, ['lens_topics', 'write_threshold', 'candidate_hits_to_promote', 'scopes', 'sleep_consolidation', 'honor_never_mention'], 'mechanisms.memory')
  if (badMem) return fail(badMem)
  const lensTopics = reqStrList(raw.memory.lens_topics, 8, 1, 40, 'mechanisms.memory.lens_topics')
  if (!lensTopics.ok) return lensTopics
  const writeTh = reqNum(raw.memory.write_threshold, 0.3, 0.95, 'mechanisms.memory.write_threshold')
  if (!writeTh.ok) return writeTh
  const hitsPromote = reqInt(raw.memory.candidate_hits_to_promote, 1, 5, 'mechanisms.memory.candidate_hits_to_promote')
  if (!hitsPromote.ok) return hitsPromote
  if (!Array.isArray(raw.memory.scopes) || raw.memory.scopes.length > LARES_MEMORY_SCOPES.length) {
    return fail('mechanisms.memory.scopes: invalid array')
  }
  const scopes: LaresMemoryScope[] = []
  for (let i = 0; i < raw.memory.scopes.length; i++) {
    const sc = reqEnum(LARES_MEMORY_SCOPES, raw.memory.scopes[i], `mechanisms.memory.scopes[${i}]`)
    if (!sc.ok) return sc
    if (!scopes.includes(sc.value)) scopes.push(sc.value)
  }
  const sleepCons = reqBool(raw.memory.sleep_consolidation, 'mechanisms.memory.sleep_consolidation')
  if (!sleepCons.ok) return sleepCons
  if (raw.memory.honor_never_mention !== true) return fail('mechanisms.memory.honor_never_mention: must be true')

  // 4. execution
  if (!isPlainObj(raw.execution)) return fail('mechanisms.execution: must be an object')
  const badExec = checkExactKeys(raw.execution, ['default_runtime_ref', 'chat_model_tier', 'deliver_model_tier', 'worktree_isolation', 'autonomy_ceiling', 'daily_budget_units', 'over_budget_policy', 'silent_background_runs', 'colloquial_approval_ask'], 'mechanisms.execution')
  if (badExec) return fail(badExec)
  const rtRef = reqEnum(LARES_RUNTIME_REFS, raw.execution.default_runtime_ref, 'mechanisms.execution.default_runtime_ref')
  if (!rtRef.ok) return rtRef
  const chatTier = reqEnum(LARES_MODEL_TIERS, raw.execution.chat_model_tier, 'mechanisms.execution.chat_model_tier')
  if (!chatTier.ok) return chatTier
  const delivTier = reqEnum(LARES_MODEL_TIERS, raw.execution.deliver_model_tier, 'mechanisms.execution.deliver_model_tier')
  if (!delivTier.ok) return delivTier
  const wtIso = reqEnum(LARES_WORKTREE_ISOLATIONS, raw.execution.worktree_isolation, 'mechanisms.execution.worktree_isolation')
  if (!wtIso.ok) return wtIso
  const autoCeil = reqInt(raw.execution.autonomy_ceiling, 0, 2, 'mechanisms.execution.autonomy_ceiling')
  if (!autoCeil.ok) return autoCeil
  const budget = reqInt(raw.execution.daily_budget_units, 0, 10000, 'mechanisms.execution.daily_budget_units')
  if (!budget.ok) return budget
  const overPol = reqEnum(LARES_OVER_BUDGET_POLICIES, raw.execution.over_budget_policy, 'mechanisms.execution.over_budget_policy')
  if (!overPol.ok) return overPol
  const silentBg = reqBool(raw.execution.silent_background_runs, 'mechanisms.execution.silent_background_runs')
  if (!silentBg.ok) return silentBg
  const colAsk = reqBool(raw.execution.colloquial_approval_ask, 'mechanisms.execution.colloquial_approval_ask')
  if (!colAsk.ok) return colAsk

  // 5. group
  if (!isPlainObj(raw.group)) return fail('mechanisms.group: must be an object')
  const badGrp = checkExactKeys(raw.group, ['speak_trigger', 'snipe_keywords', 'max_group_sentences', 'friction_targets', 'privacy_firewall'], 'mechanisms.group')
  if (badGrp) return fail(badGrp)
  const speakTrig = reqEnum(LARES_SPEAK_TRIGGERS, raw.group.speak_trigger, 'mechanisms.group.speak_trigger')
  if (!speakTrig.ok) return speakTrig
  const snipeKw = reqStrList(raw.group.snipe_keywords, 12, 1, 24, 'mechanisms.group.snipe_keywords')
  if (!snipeKw.ok) return snipeKw
  const maxSent = reqInt(raw.group.max_group_sentences, 1, 2, 'mechanisms.group.max_group_sentences')
  if (!maxSent.ok) return maxSent
  const friction = reqStrList(raw.group.friction_targets, 6, 1, 80, 'mechanisms.group.friction_targets')
  if (!friction.ok) return friction
  if (raw.group.privacy_firewall !== 'strict') return fail('mechanisms.group.privacy_firewall: must be strict')

  return {
    ok: true,
    value: {
      wake: {
        cron_specs: crons.value,
        watcher_sources: watcherSources,
        daily_proactive_cap: dailyCap.value,
        quiet_hours: { start_hour: qStart.value, end_hour: qEnd.value },
        unresponded_backoff_hours: backoff.value,
        require_concrete_fact: reqFact.value,
      },
      delivery,
      memory: {
        lens_topics: lensTopics.value,
        write_threshold: writeTh.value,
        candidate_hits_to_promote: hitsPromote.value,
        scopes,
        sleep_consolidation: sleepCons.value,
        honor_never_mention: true,
      },
      execution: {
        default_runtime_ref: rtRef.value,
        chat_model_tier: chatTier.value,
        deliver_model_tier: delivTier.value,
        worktree_isolation: wtIso.value,
        autonomy_ceiling: autoCeil.value as 0 | 1 | 2,
        daily_budget_units: budget.value,
        over_budget_policy: overPol.value,
        silent_background_runs: silentBg.value,
        colloquial_approval_ask: colAsk.value,
      },
      group: {
        speak_trigger: speakTrig.value,
        snipe_keywords: snipeKw.value,
        max_group_sentences: maxSent.value as 1 | 2,
        friction_targets: friction.value,
        privacy_firewall: 'strict',
      },
    },
  }
}

function normalizeDossierStrict(
  raw: unknown,
  requireDigest: boolean,
): ParseResult<Omit<LaresBotDossier, 'manifest_digest'> & { manifest_digest?: string }> {
  if (!isPlainObj(raw)) return fail('dossier must be an object')
  const badKey = hasForbiddenManifestKeyDeep(raw)
  if (badKey) return fail(`executable or prototype field forbidden: ${badKey}`)
  const secretHit = findSecretDeep(raw)
  if (secretHit) return fail(`secret-like string forbidden at ${secretHit}`)

  const badTop = checkExactKeys(
    raw,
    [
      'schema',
      'bot_id',
      'archetype_id',
      'domain',
      'display_name',
      'role_title',
      'role_summary',
      'avatar_hue',
      'appearance',
      'persona',
      'mechanisms',
      'skill_refs',
      'mcp_tool_scopes',
      'connector_refs',
      'starter_prompts',
      'manifest_digest',
    ],
    '$',
  )
  if (badTop) return fail(badTop)

  const schemaVal = requireDigest ? raw.schema : (raw.schema ?? 'lares.bot.v1')
  if (schemaVal !== 'lares.bot.v1') return fail('schema: must be lares.bot.v1')
  if (typeof raw.bot_id !== 'string' || !ID_RE.test(raw.bot_id)) return fail('bot_id: invalid ref')

  let archetypeId: LaresBotArchetypeId | 'custom'
  if (raw.archetype_id === 'custom') {
    archetypeId = 'custom'
  } else {
    const arch = reqEnum(LARES_BOT_ARCHETYPE_IDS, raw.archetype_id, 'archetype_id')
    if (!arch.ok) return arch
    archetypeId = arch.value
  }

  const domain = reqEnum(LARES_BOT_DOMAINS, raw.domain, 'domain')
  if (!domain.ok) return domain
  const displayName = reqStr(raw.display_name, 1, 40, 'display_name')
  if (!displayName.ok) return displayName
  const roleTitle = reqStr(raw.role_title, 1, 40, 'role_title')
  if (!roleTitle.ok) return roleTitle
  const roleSummary = reqStr(raw.role_summary, 0, 240, 'role_summary')
  if (!roleSummary.ok) return roleSummary

  if (typeof raw.avatar_hue !== 'number' || !Number.isFinite(raw.avatar_hue)) {
    return fail('avatar_hue: expected number')
  }
  if (requireDigest && (!Number.isInteger(raw.avatar_hue) || raw.avatar_hue < 0 || raw.avatar_hue > 359)) {
    return fail('avatar_hue: expected integer in [0, 359]')
  }
  const hue = normHue(raw.avatar_hue, 210)

  const rawAppearance = !requireDigest && raw.appearance === undefined ? defaultAppearance(hue) : raw.appearance
  const appearance = validateAppearanceStrict(rawAppearance)
  if (!appearance.ok) return appearance

  const persona = validatePersonaStrict(raw.persona)
  if (!persona.ok) return persona
  const mechanisms = validateMechanismsStrict(raw.mechanisms, persona.value.realism_tier)
  if (!mechanisms.ok) return mechanisms

  const skillRefs = reqRefList(raw.skill_refs, 24, REF_RE, 'skill_refs')
  if (!skillRefs.ok) return skillRefs
  const mcpScopes = reqRefList(raw.mcp_tool_scopes, 24, REF_RE, 'mcp_tool_scopes')
  if (!mcpScopes.ok) return mcpScopes
  const connRefs = reqRefList(raw.connector_refs, 24, REF_RE, 'connector_refs')
  if (!connRefs.ok) return connRefs

  if (!Array.isArray(raw.starter_prompts) || raw.starter_prompts.length > 4) {
    return fail('starter_prompts: expected array of <= 4 items')
  }
  const starterPrompts: Array<{ title: string; text: string }> = []
  for (let i = 0; i < raw.starter_prompts.length; i++) {
    const sp = raw.starter_prompts[i]
    if (!isPlainObj(sp)) return fail(`starter_prompts[${i}]: must be an object`)
    const spBad = checkExactKeys(sp, ['title', 'text'], `starter_prompts[${i}]`)
    if (spBad) return fail(spBad)
    const stTitle = reqStr(sp.title, 1, 40, `starter_prompts[${i}].title`)
    if (!stTitle.ok) return stTitle
    const stText = reqStr(sp.text, 1, 240, `starter_prompts[${i}].text`)
    if (!stText.ok) return stText
    starterPrompts.push({ title: stTitle.value, text: stText.value })
  }

  let digest: string | undefined
  if (requireDigest) {
    if (typeof raw.manifest_digest !== 'string' || !HEX_DIGEST_RE.test(raw.manifest_digest)) {
      return fail('manifest_digest: required sha256:<hex>')
    }
    digest = raw.manifest_digest
  }

  return {
    ok: true,
    value: {
      schema: 'lares.bot.v1',
      bot_id: raw.bot_id,
      archetype_id: archetypeId,
      domain: domain.value,
      display_name: displayName.value,
      role_title: roleTitle.value,
      role_summary: roleSummary.value,
      avatar_hue: hue,
      appearance: appearance.value,
      persona: persona.value,
      mechanisms: mechanisms.value,
      skill_refs: skillRefs.value,
      mcp_tool_scopes: mcpScopes.value,
      connector_refs: connRefs.value,
      starter_prompts: starterPrompts,
      ...(digest ? { manifest_digest: digest } : {}),
    },
  }
}

export function sealLaresBotDossier(draft: LaresBotDossierDraft): LaresBotDossier {
  const res = normalizeDossierStrict(draft, false)
  if (!res.ok) throw new Error(`Invalid LaresBotDossier draft: ${res.reason}`)
  const { manifest_digest: _drop, ...body } = res.value
  void _drop
  return { ...body, manifest_digest: digestOf(body) }
}

export function verifyLaresBotDossier(raw: unknown): ParseResult<LaresBotDossier> {
  const res = normalizeDossierStrict(raw, true)
  if (!res.ok) return res
  const { manifest_digest, ...body } = res.value
  if (!manifest_digest || digestOf(body) !== manifest_digest) {
    return fail('manifest_digest mismatch')
  }
  return { ok: true, value: { ...body, manifest_digest } }
}

function normalizePackStrict(
  raw: unknown,
  requireDigest: boolean,
): ParseResult<Omit<LaresBotPack, 'manifest_digest'> & { manifest_digest?: string }> {
  if (!isPlainObj(raw)) return fail('pack must be an object')
  const badKey = hasForbiddenManifestKeyDeep(raw)
  if (badKey) return fail(`executable or prototype field forbidden: ${badKey}`)
  const secretHit = findSecretDeep(raw)
  if (secretHit) return fail(`secret-like string forbidden at ${secretHit}`)

  const badTop = checkExactKeys(
    raw,
    ['schema', 'pack_id', 'domain', 'name', 'summary', 'archetype_ids', 'default_groups', 'manifest_digest'],
    '$',
  )
  if (badTop) return fail(badTop)

  const schemaVal = requireDigest ? raw.schema : (raw.schema ?? 'lares.bot_pack.v1')
  if (schemaVal !== 'lares.bot_pack.v1') return fail('schema: must be lares.bot_pack.v1')
  if (typeof raw.pack_id !== 'string' || !ID_RE.test(raw.pack_id)) return fail('pack_id: invalid ref')
  const domain = reqEnum(LARES_BOT_DOMAINS, raw.domain, 'domain')
  if (!domain.ok) return domain
  const name = reqStr(raw.name, 1, 40, 'name')
  if (!name.ok) return name
  const summary = reqStr(raw.summary, 0, 240, 'summary')
  if (!summary.ok) return summary

  const archIds = reqRefList(raw.archetype_ids, 24, ID_RE, 'archetype_ids')
  if (!archIds.ok) return archIds
  if (archIds.value.length === 0) return fail('archetype_ids: must not be empty')

  if (!Array.isArray(raw.default_groups) || raw.default_groups.length > 8) {
    return fail('default_groups: expected array of <= 8 items')
  }
  const defaultGroups: Array<{ name: string; lead_archetype: string; members: 'all' | string[] }> = []
  for (let i = 0; i < raw.default_groups.length; i++) {
    const g = raw.default_groups[i]
    if (!isPlainObj(g)) return fail(`default_groups[${i}]: must be an object`)
    const gBad = checkExactKeys(g, ['name', 'lead_archetype', 'members'], `default_groups[${i}]`)
    if (gBad) return fail(gBad)
    const gName = reqStr(g.name, 1, 40, `default_groups[${i}].name`)
    if (!gName.ok) return gName
    if (typeof g.lead_archetype !== 'string' || !ID_RE.test(g.lead_archetype)) {
      return fail(`default_groups[${i}].lead_archetype: invalid ref`)
    }
    let members: 'all' | string[]
    if (g.members === 'all') {
      members = 'all'
    } else {
      const mList = reqRefList(g.members, 24, ID_RE, `default_groups[${i}].members`)
      if (!mList.ok) return mList
      if (mList.value.length === 0) return fail(`default_groups[${i}].members: must not be empty`)
      members = mList.value
    }
    defaultGroups.push({ name: gName.value, lead_archetype: g.lead_archetype, members })
  }

  let digest: string | undefined
  if (requireDigest) {
    if (typeof raw.manifest_digest !== 'string' || !HEX_DIGEST_RE.test(raw.manifest_digest)) {
      return fail('manifest_digest: required sha256:<hex>')
    }
    digest = raw.manifest_digest
  }

  return {
    ok: true,
    value: {
      schema: 'lares.bot_pack.v1',
      pack_id: raw.pack_id,
      domain: domain.value,
      name: name.value,
      summary: summary.value,
      archetype_ids: archIds.value,
      default_groups: defaultGroups,
      ...(digest ? { manifest_digest: digest } : {}),
    },
  }
}

export function sealLaresBotPack(draft: LaresBotPackDraft): LaresBotPack {
  const res = normalizePackStrict(draft, false)
  if (!res.ok) throw new Error(`Invalid LaresBotPack draft: ${res.reason}`)
  const { manifest_digest: _drop, ...body } = res.value
  void _drop
  return { ...body, manifest_digest: digestOf(body) }
}

export function verifyLaresBotPack(raw: unknown): ParseResult<LaresBotPack> {
  const res = normalizePackStrict(raw, true)
  if (!res.ok) return res
  const { manifest_digest, ...body } = res.value
  if (!manifest_digest || digestOf(body) !== manifest_digest) {
    return fail('manifest_digest mismatch')
  }
  return { ok: true, value: { ...body, manifest_digest } }
}

// ================================================================ 7. Fail-Closed UI Parsers & Normalizers
export function parseLaresPersona(raw: unknown): LaresPersonaSpec {
  const r = asRec(raw)
  const examples: Array<{ user: string; reply: string }> = []
  for (const item of asArr(r.few_shot_examples).slice(0, 5)) {
    const ex = asRec(item)
    const u = cleanOptStr(ex.user, 160)
    const rp = cleanOptStr(ex.reply, 160)
    if (u && rp) examples.push({ user: u, reply: rp })
  }
  return {
    dialect: pickEnum(LARES_DIALECTS, r.dialect, 'dry_editorial'),
    realism_tier: pickEnum(LARES_REALISM_TIERS, r.realism_tier, 'honest_partner'),
    gender: pickEnum(LARES_GENDERS, r.gender, 'neutral'),
    age_feel: cleanStr(r.age_feel, 24),
    spice_level: clampInt(r.spice_level, 0, 10, 2),
    strictness: pickEnum(LARES_STRICTNESS, r.strictness, 'default'),
    motto: cleanStr(r.motto, 80),
    catchphrases: asArr(r.catchphrases)
      .map((x) => cleanOptStr(x, 24))
      .filter((x): x is string => Boolean(x))
      .slice(0, 6),
    redlines: asArr(r.redlines)
      .map((x) => cleanOptStr(x, 120))
      .filter((x): x is string => Boolean(x))
      .slice(0, 6),
    few_shot_examples: examples,
  }
}

export function parseLaresMechanisms(raw: unknown, realismTier: LaresRealismTier = 'honest_partner'): LaresBotMechanisms {
  const r = asRec(raw)
  const w = asRec(r.wake)
  const qh = asRec(w.quiet_hours)
  const d = asRec(r.delivery)
  const m = asRec(r.memory)
  const e = asRec(r.execution)
  const g = asRec(r.group)

  const watcherSources: LaresWatcherSource[] = []
  for (const x of asArr(w.watcher_sources)) {
    if (typeof x === 'string' && (LARES_WATCHER_SOURCES as readonly string[]).includes(x)) {
      const ws = x as LaresWatcherSource
      if (!watcherSources.includes(ws)) watcherSources.push(ws)
    }
  }

  const scopes: LaresMemoryScope[] = []
  for (const x of asArr(m.scopes)) {
    if (typeof x === 'string' && (LARES_MEMORY_SCOPES as readonly string[]).includes(x)) {
      const sc = x as LaresMemoryScope
      if (!scopes.includes(sc)) scopes.push(sc)
    }
  }

  const maxBubbles = clampInt(d.max_bubbles, 1, 4, 2) as 1 | 2 | 3 | 4
  const autoCeiling = clampInt(e.autonomy_ceiling, 0, 2, 0) as 0 | 1 | 2
  const maxSentences = clampInt(g.max_group_sentences, 1, 2, 2) as 1 | 2

  const delivery = enforceHonestDelivery(
    {
      debounce_ms: clampInt(d.debounce_ms, 0, 3000, 600),
      interrupt_policy: pickEnum(LARES_INTERRUPT_POLICIES, d.interrupt_policy, 'abort_and_keep_partial'),
      max_bubbles: maxBubbles,
      max_bubble_chars: clampInt(d.max_bubble_chars, 12, 200, 120),
      web_pacing: pickEnum(LARES_WEB_PACING, d.web_pacing, 'stream_deliver'),
      im_pacing: pickEnum(LARES_IM_PACING, d.im_pacing, 'instant'),
      allow_ghost: d.allow_ghost === true,
      ghost_rate_pct: clampInt(d.ghost_rate_pct, 0, 15, 0),
      allow_retract: d.allow_retract === true,
      retract_rate_pct: clampInt(d.retract_rate_pct, 0, 10, 0),
    },
    realismTier,
  )

  return {
    wake: {
      cron_specs: asArr(w.cron_specs)
        .map((x) => cleanOptStr(x, 80))
        .filter((x): x is string => Boolean(x))
        .slice(0, 6),
      watcher_sources: watcherSources,
      daily_proactive_cap: clampInt(w.daily_proactive_cap, 0, 10, 2),
      quiet_hours: {
        start_hour: clampInt(qh.start_hour, 0, 23, 23),
        end_hour: clampInt(qh.end_hour, 0, 23, 8),
      },
      unresponded_backoff_hours: clampInt(w.unresponded_backoff_hours, 1, 168, 48),
      require_concrete_fact: w.require_concrete_fact !== false,
    },
    delivery,
    memory: {
      lens_topics: asArr(m.lens_topics)
        .map((x) => cleanOptStr(x, 40))
        .filter((x): x is string => Boolean(x))
        .slice(0, 8),
      write_threshold: clampNum(m.write_threshold, 0.3, 0.95, 0.65),
      candidate_hits_to_promote: clampInt(m.candidate_hits_to_promote, 1, 5, 2),
      scopes: scopes.length > 0 ? scopes : ['bot_private'],
      sleep_consolidation: m.sleep_consolidation !== false,
      honor_never_mention: true,
    },
    execution: {
      default_runtime_ref: pickEnum(LARES_RUNTIME_REFS, e.default_runtime_ref, 'rt_pa_native'),
      chat_model_tier: pickEnum(LARES_MODEL_TIERS, e.chat_model_tier, 'fast_daily'),
      deliver_model_tier: pickEnum(LARES_MODEL_TIERS, e.deliver_model_tier, 'fast_daily'),
      worktree_isolation: pickEnum(LARES_WORKTREE_ISOLATIONS, e.worktree_isolation, 'none'),
      autonomy_ceiling: autoCeiling,
      daily_budget_units: clampInt(e.daily_budget_units, 0, 10000, 0),
      over_budget_policy: pickEnum(LARES_OVER_BUDGET_POLICIES, e.over_budget_policy, 'pause_and_ask'),
      silent_background_runs: e.silent_background_runs !== false,
      colloquial_approval_ask: e.colloquial_approval_ask !== false,
    },
    group: {
      speak_trigger: pickEnum(LARES_SPEAK_TRIGGERS, g.speak_trigger, 'mention_only'),
      snipe_keywords: asArr(g.snipe_keywords)
        .map((x) => cleanOptStr(x, 24))
        .filter((x): x is string => Boolean(x))
        .slice(0, 12),
      max_group_sentences: maxSentences,
      friction_targets: asArr(g.friction_targets)
        .map((x) => cleanOptStr(x, 80))
        .filter((x): x is string => Boolean(x))
        .slice(0, 6),
      privacy_firewall: 'strict',
    },
  }
}

export function normalizeLaresBotDossier(raw: unknown): LaresBotDossier | undefined {
  if (!isPlainObj(raw) || hasForbiddenManifestKeyDeep(raw)) return undefined
  if (raw.schema !== undefined && raw.schema !== 'lares.bot.v1') return undefined
  const botId = cleanRef(raw.bot_id, ID_RE)
  if (!botId) return undefined

  let archetypeId: LaresBotArchetypeId | 'custom' = 'custom'
  if (typeof raw.archetype_id === 'string' && (LARES_BOT_ARCHETYPE_IDS as readonly string[]).includes(raw.archetype_id)) {
    archetypeId = raw.archetype_id as LaresBotArchetypeId
  }
  const fallbackDomain: LaresBotDomain = archetypeId !== 'custom' ? LARES_ARCHETYPE_DOMAIN[archetypeId] : 'steward_ops'
  const domain = pickEnum(LARES_BOT_DOMAINS, raw.domain, fallbackDomain)
  const avatarHue = normHue(raw.avatar_hue, 210)
  const appearance = parseAppearance(raw.appearance, avatarHue) ?? defaultAppearance(avatarHue)
  const persona = parseLaresPersona(raw.persona)
  const mechanisms = parseLaresMechanisms(raw.mechanisms, persona.realism_tier)

  const starterPrompts: Array<{ title: string; text: string }> = []
  for (const item of asArr(raw.starter_prompts).slice(0, 4)) {
    const sp = asRec(item)
    const title = cleanOptStr(sp.title, 40)
    const text = cleanOptStr(sp.text, 240)
    if (title && text) starterPrompts.push({ title, text })
  }

  const body: Omit<LaresBotDossier, 'manifest_digest'> = {
    schema: 'lares.bot.v1',
    bot_id: botId,
    archetype_id: archetypeId,
    domain,
    display_name: cleanOptStr(raw.display_name, 40) ?? botId,
    role_title: cleanOptStr(raw.role_title, 40) ?? '成员',
    role_summary: cleanStr(raw.role_summary, 240),
    avatar_hue: avatarHue,
    appearance,
    persona,
    mechanisms,
    skill_refs: asArr(raw.skill_refs)
      .map((x) => cleanRef(x, REF_RE))
      .filter((x): x is string => Boolean(x))
      .slice(0, 24),
    mcp_tool_scopes: asArr(raw.mcp_tool_scopes)
      .map((x) => cleanRef(x, REF_RE))
      .filter((x): x is string => Boolean(x))
      .slice(0, 24),
    connector_refs: asArr(raw.connector_refs)
      .map((x) => cleanRef(x, REF_RE))
      .filter((x): x is string => Boolean(x))
      .slice(0, 24),
    starter_prompts: starterPrompts,
  }
  const rawDigest = typeof raw.manifest_digest === 'string' && HEX_DIGEST_RE.test(raw.manifest_digest) ? raw.manifest_digest : undefined
  return { ...body, manifest_digest: rawDigest ?? digestOf(body) }
}

export function parsePersonaFeeling(raw: unknown, locked = false): LaresPersonaFeelingView | undefined {
  if (!isPlainObj(raw) || hasForbiddenManifestKeyDeep(raw)) return undefined
  if (raw.schema !== undefined && raw.schema !== 'lares.persona_feeling.v1') return undefined
  const hasMood = typeof raw.mood_label === 'string' && raw.mood_label.trim().length > 0
  const hasState = typeof raw.state_sentence === 'string' && raw.state_sentence.trim().length > 0
  if (raw.schema !== 'lares.persona_feeling.v1' && !hasMood && !hasState) return undefined

  const stateSentence = locked ? LOCKED_PREVIEW : cleanStr(raw.state_sentence, 160)
  return {
    schema: 'lares.persona_feeling.v1',
    mood_label: cleanStr(raw.mood_label, 40),
    energy_label: cleanStr(raw.energy_label, 40),
    relation_label: cleanStr(raw.relation_label, 40),
    state_sentence: stateSentence,
    time_sentence: cleanStr(raw.time_sentence, 80),
    sleeping: raw.sleeping === true,
    updated_at: cleanStr(raw.updated_at, 64),
  }
}

export function parseMemoryTombstone(raw: unknown, locked = false): LaresMemoryTombstoneView | undefined {
  if (!isPlainObj(raw) || hasForbiddenManifestKeyDeep(raw)) return undefined
  if (raw.schema !== undefined && raw.schema !== 'lares.memory_tombstone.v1') return undefined
  const tombstoneRef = cleanRef(raw.tombstone_ref, ID_RE)
  if (!tombstoneRef) return undefined
  const botRef = cleanRef(raw.bot_ref, ID_RE)
  const redactedPreview = cleanOptStr(raw.redacted_preview, 120)
  const topicOrPhrase = locked ? (redactedPreview ?? LOCKED_PREVIEW) : cleanStr(raw.topic_or_phrase, 240)
  return {
    schema: 'lares.memory_tombstone.v1',
    tombstone_ref: tombstoneRef,
    ...(botRef ? { bot_ref: botRef } : {}),
    topic_or_phrase: topicOrPhrase,
    ...(redactedPreview ? { redacted_preview: redactedPreview } : {}),
    created_at: cleanStr(raw.created_at, 64),
  }
}

// ================================================================ 8. Legacy BotGenome <-> LaresBotDossier Compatibility
const LEGACY_ARCHETYPE_ALIASES: Record<string, LaresBotArchetypeId> = {
  product_planner: 'product_strategist',
  qa_auditor: 'qa_gatekeeper',
  growth_hacker: 'growth_experimenter',
  expense_accountant: 'expense_auditor',
  finance_keeper: 'ledger_keeper',
  nutritionist: 'diet_sleep_coach',
  study_tutor: 'socratic_tutor',
  travel_planner: 'journey_curator',
  scaena_solocut: 'scaena_editor',
}

function inferArchetypeFromRef(ref: string): LaresBotArchetypeId | 'custom' {
  const stripped = ref.replace(/^(?:bp_|bot_)/, '')
  if ((LARES_BOT_ARCHETYPE_IDS as readonly string[]).includes(stripped)) {
    return stripped as LaresBotArchetypeId
  }
  const aliased = LEGACY_ARCHETYPE_ALIASES[stripped]
  return aliased ?? 'custom'
}

function inferDomainFromProp(prop: StationProp): LaresBotDomain {
  switch (prop) {
    case 'coder_dual_screen':
      return 'engineering'
    case 'artist_easel':
    case 'town_stall':
      return 'creative_studio'
    case 'family_bar':
      return 'life_companion'
    case 'scholar_bookshelf':
      return 'research_knowledge'
    default:
      return 'steward_ops'
  }
}

function inferDialectFromSoul(tone: SoulTone, archetype: SoulArchetype, prop: StationProp): LaresDialect {
  if (tone === 'warm_supportive') return 'warm_hearth'
  if (tone === 'socratic_challenger') return archetype === 'challenger' ? 'sharp_critic' : 'scholarly_calm'
  if (tone === 'rigorous_analytical') return prop === 'coder_dual_screen' ? 'crisp_tech' : 'scholarly_calm'
  return 'dry_editorial'
}

function inferSpeakTrigger(rank: CareerRank, archetype: SoulArchetype): LaresSpeakTrigger {
  if (rank === 'L4_lead') return 'lead_moderator'
  if (archetype === 'challenger') return 'devil_advocate_gate'
  return 'mention_only'
}

export function projectLegacyGenomeToLaresBot(genome: BotGenome): LaresBotDossier {
  const botId = cleanRef(genome.bot_ref, ID_RE) ?? 'bot_unknown'
  const archetypeId = inferArchetypeFromRef(botId)
  const domain = archetypeId !== 'custom' ? LARES_ARCHETYPE_DOMAIN[archetypeId] : inferDomainFromProp(genome.appearance.station_prop)
  const appearance = parseAppearance(genome.appearance.base, undefined) ?? defaultAppearance(210)
  const avatarHue = normHue(appearance.palette.hue, 210)
  const dialect = inferDialectFromSoul(genome.soul.tone, genome.soul.archetype, genome.appearance.station_prop)
  const strictness: LaresStrictness =
    genome.soul.archetype === 'guardian' || genome.soul.tone === 'rigorous_analytical' ? 'strict' : 'default'
  const scopes: LaresMemoryScope[] = []
  for (const sc of genome.career.memory_scopes) {
    if ((LARES_MEMORY_SCOPES as readonly string[]).includes(sc) && !scopes.includes(sc)) {
      scopes.push(sc)
    }
  }

  return sealLaresBotDossier({
    bot_id: botId,
    archetype_id: archetypeId,
    domain,
    display_name: cleanOptStr(genome.name, 40) ?? '未命名',
    role_title: cleanOptStr(genome.charter.role_title, 40) ?? '成员',
    role_summary: cleanStr(genome.charter.deliverable_contract ?? genome.soul.motto ?? '', 240),
    avatar_hue: avatarHue,
    appearance,
    persona: {
      dialect,
      realism_tier: 'honest_partner',
      gender: 'neutral',
      age_feel: '成熟稳重',
      spice_level: genome.soul.archetype === 'challenger' ? 6 : 2,
      strictness,
      motto: cleanStr(genome.soul.motto ?? '', 80),
      catchphrases: [],
      redlines: genome.soul.redlines
        .map((r) => cleanOptStr(r, 120))
        .filter((r): r is string => Boolean(r))
        .slice(0, 6),
      few_shot_examples: [],
    },
    mechanisms: {
      wake: {
        cron_specs: [],
        watcher_sources: [],
        daily_proactive_cap: 2,
        quiet_hours: { start_hour: 23, end_hour: 8 },
        unresponded_backoff_hours: 48,
        require_concrete_fact: true,
      },
      delivery: {
        debounce_ms: 600,
        interrupt_policy: 'abort_and_keep_partial',
        max_bubbles: 2,
        max_bubble_chars: 120,
        web_pacing: 'stream_deliver',
        im_pacing: 'instant',
        allow_ghost: false,
        ghost_rate_pct: 0,
        allow_retract: false,
        retract_rate_pct: 0,
      },
      memory: {
        lens_topics: [],
        write_threshold: 0.65,
        candidate_hits_to_promote: 2,
        scopes: scopes.length > 0 ? scopes : ['bot_private'],
        sleep_consolidation: true,
        honor_never_mention: true,
      },
      execution: {
        default_runtime_ref: genome.loadout.runtime_ref,
        chat_model_tier: genome.loadout.model_tier,
        deliver_model_tier: genome.loadout.model_tier,
        worktree_isolation: domain === 'engineering' ? 'isolated_worktree' : 'none',
        autonomy_ceiling: genome.compensation_guard.autonomy_ceiling,
        daily_budget_units: clampInt(genome.compensation_guard.daily_budget_units, 0, 10000, 20),
        over_budget_policy: genome.compensation_guard.over_budget_policy,
        silent_background_runs: true,
        colloquial_approval_ask: true,
      },
      group: {
        speak_trigger: inferSpeakTrigger(genome.career.rank, genome.soul.archetype),
        snipe_keywords: [],
        max_group_sentences: 2,
        friction_targets: [],
        privacy_firewall: 'strict',
      },
    },
    skill_refs: genome.loadout.skill_refs.filter((r) => REF_RE.test(r)).slice(0, 24),
    mcp_tool_scopes: genome.loadout.mcp_tool_scopes.filter((r) => REF_RE.test(r)).slice(0, 24),
    connector_refs: genome.loadout.connector_refs.filter((r) => REF_RE.test(r)).slice(0, 24),
    starter_prompts: [],
  })
}

function stationPropForDomain(domain: LaresBotDomain): StationProp {
  switch (domain) {
    case 'engineering':
      return 'coder_dual_screen'
    case 'creative_studio':
      return 'artist_easel'
    case 'life_companion':
      return 'family_bar'
    case 'research_knowledge':
      return 'scholar_bookshelf'
    default:
      return 'executive_desk'
  }
}

function soulArchetypeForDossier(dossier: LaresBotDossier): SoulArchetype {
  if (dossier.persona.dialect === 'sharp_critic' || dossier.mechanisms.group.speak_trigger === 'devil_advocate_gate') {
    return 'challenger'
  }
  if (dossier.archetype_id === 'qa_gatekeeper' || dossier.persona.strictness === 'strict') {
    if (dossier.domain === 'engineering') return 'guardian'
  }
  if (dossier.domain === 'creative_studio') return 'creator'
  if (dossier.domain === 'life_companion') return 'steward'
  if (dossier.domain === 'steward_ops') return 'strategist'
  return 'executor'
}

function soulToneForDialect(dialect: LaresDialect): SoulTone {
  if (dialect === 'warm_hearth' || dialect === 'south_soft') return 'warm_supportive'
  if (dialect === 'sharp_critic') return 'socratic_challenger'
  if (dialect === 'crisp_tech' || dialect === 'scholarly_calm') return 'rigorous_analytical'
  return 'executive_concise'
}

export function projectLaresBotToLegacyGenome(dossier: LaresBotDossier): BotGenome {
  const rank: CareerRank = dossier.mechanisms.group.speak_trigger === 'lead_moderator' ? 'L4_lead' : 'L1_intern'
  const memoryScopes: MemoryScopeV3[] = [...dossier.mechanisms.memory.scopes]
  return {
    schema: 'assistant.bot_genome.v1',
    bot_ref: dossier.bot_id,
    name: dossier.display_name.slice(0, 24) || '未命名',
    appearance: {
      base: dossier.appearance,
      station_prop: stationPropForDomain(dossier.domain),
      state_slots: {},
    },
    soul: {
      archetype: soulArchetypeForDossier(dossier),
      tone: soulToneForDialect(dossier.persona.dialect),
      ...(dossier.persona.motto ? { motto: dossier.persona.motto } : {}),
      redlines: [...dossier.persona.redlines],
    },
    charter: {
      space_ref: 'space_default',
      role_title: dossier.role_title.slice(0, 40) || '成员',
      reports_to: { kind: 'me' },
      ...(dossier.role_summary ? { deliverable_contract: dossier.role_summary.slice(0, 200) } : {}),
    },
    loadout: {
      runtime_ref: dossier.mechanisms.execution.default_runtime_ref,
      model_tier: dossier.mechanisms.execution.deliver_model_tier,
      skill_refs: [...dossier.skill_refs],
      mcp_tool_scopes: [...dossier.mcp_tool_scopes],
      connector_refs: [...dossier.connector_refs],
    },
    compensation_guard: {
      daily_budget_units: dossier.mechanisms.execution.daily_budget_units,
      spent_today_units: 0,
      autonomy_ceiling: dossier.mechanisms.execution.autonomy_ceiling,
      over_budget_policy: dossier.mechanisms.execution.over_budget_policy,
    },
    career: {
      memory_scopes: memoryScopes,
      completed_quests: 0,
      first_pass_accept_rate: 0,
      taste_hits: 0,
      rank,
    },
  }
}
