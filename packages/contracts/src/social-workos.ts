/**
 * assistant.surfaces.v3 Social & Sticky WorkOS v2 契约（纯增量，fail-closed）：
 * bot_genome / live_stage / social_org / group_orchestration / marketplace / genui /
 * canvas_collab / mission / rhythm / taste。线上字段保持 snake_case。
 * 所有解析：未知枚举回退安全默认、疑似密钥剥离、锁屏时非公开文本只给 redacted_preview。
 */
import { z } from 'zod'
import { looksLikePlaintextSecret } from './office-evolution'
import { parseAppearance, defaultAppearance, type BotAppearance } from './appearance'
import { ECOSYSTEM_GENUI_OWNERS } from './ecosystem'

export const SURFACES_VERSION_V3 = 'assistant.surfaces.v3' as const
export const SOCIAL_WORKOS_CAPABILITY = 'social_workos_v2' as const

// ---------------------------------------------------------------- helpers
const rec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const pickEnum = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
/** 疑似密钥（含 AKIA）一律视为不可展示 */
export function looksSecret(s: string): boolean {
  return looksLikePlaintextSecret(s) || /(?:^|[^A-Za-z0-9])AKIA[0-9A-Z]{12,}/.test(s)
}
/** 文本清洗：非字符串/空白 → undefined；疑似密钥 → undefined（剥离） */
const text = (v: unknown, max = 200): string | undefined => {
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  if (!t || looksSecret(t)) return undefined
  return t.slice(0, max)
}
const str = (v: unknown, max = 200): string => text(v, max) ?? ''
const refStr = (v: unknown, max = 80): string | undefined => {
  const t = text(v, max)
  return t && /^[A-Za-z0-9_.:@/-]+$/.test(t) ? t : undefined
}
const strList = (v: unknown, max = 20, len = 80): string[] =>
  arr(v).map((x) => text(x, len)).filter((x): x is string => Boolean(x)).slice(0, max)
const refList = (v: unknown, max = 20): string[] =>
  arr(v).map((x) => refStr(x)).filter((x): x is string => Boolean(x)).slice(0, max)
const num = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback
const int = (v: unknown, lo: number, hi: number, fallback: number): number => Math.round(num(v, lo, hi, fallback))
/** 未知数值：缺失/非法 → null，绝不当作 0 */
export const knownUnits = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
export const formatUnits = (v: number | null | undefined): string => (v === null || v === undefined ? '未知' : String(v))

export type ParseResult<T> = { ok: true; value: T } | { ok: false; code: 'invalid_argument'; reason: string }
const fail = (reason: string): { ok: false; code: 'invalid_argument'; reason: string } => ({ ok: false, code: 'invalid_argument', reason })

// ---------------------------------------------------------------- sensitivity / lock redaction
export const TEXT_SENSITIVITIES = ['public', 'personal', 'sensitive', 'private', 'secret'] as const
export type TextSensitivity = (typeof TEXT_SENSITIVITIES)[number]
export const LOCKED_PREVIEW = '已保护（锁屏）'
export interface LockableText { text: string; sensitivity?: TextSensitivity; redacted_preview?: string }
const parseSens = (v: unknown): TextSensitivity => pickEnum(TEXT_SENSITIVITIES, v, 'secret')

export function parseLockable(raw: unknown, max = 400): LockableText {
  const r = rec(raw)
  return { text: str(r.text, max), sensitivity: parseSens(r.sensitivity), redacted_preview: text(r.redacted_preview, 120) }
}
/** 锁屏时非 public 文本只给 redacted_preview；未锁或 public 原样返回 */
export function redactForLock(x: LockableText, locked: boolean): { text: string; redacted: boolean } {
  if (!locked || x.sensitivity === 'public') return { text: x.text, redacted: false }
  return { text: x.redacted_preview ?? LOCKED_PREVIEW, redacted: true }
}

// ---------------------------------------------------------------- sha256 + canonical json (pure, sync)
const K256 = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])
export function sha256Hex(input: string): string {
  const data = new TextEncoder().encode(input)
  const bitLen = data.length * 8
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6)
  padded.set(data)
  padded[data.length] = 0x80
  const dv = new DataView(padded.buffer)
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32))
  dv.setUint32(padded.length - 4, bitLen >>> 0)
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] as number, b = w[i - 2] as number
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10)
      w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, hh] = Array.from(h) as [number, number, number, number, number, number, number, number]
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + (K256[i] as number) + (w[i] as number)) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    ;[a, b, c, d, e, f, g, hh].forEach((v, i) => { h[i] = ((h[i] as number) + v) >>> 0 })
  }
  return Array.from(h, (v) => v.toString(16).padStart(8, '0')).join('')
}
/** 键排序的规范 JSON，用作摘要输入 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}
export const digestOf = (v: unknown): string => `sha256:${sha256Hex(canonicalJson(v))}`

// ================================================================ 1. bot_genome.v1
export const BOT_STATE_SLOTS_V3 = ['discussing', 'off_duty'] as const
export type BotStateSlotV3 = (typeof BOT_STATE_SLOTS_V3)[number]
export const STATION_PROPS = ['coder_dual_screen', 'executive_desk', 'artist_easel', 'family_bar', 'scholar_bookshelf', 'town_stall'] as const
export type StationProp = (typeof STATION_PROPS)[number]
export const SOUL_ARCHETYPES = ['strategist', 'executor', 'guardian', 'challenger', 'creator', 'steward'] as const
export type SoulArchetype = (typeof SOUL_ARCHETYPES)[number]
export const SOUL_TONES = ['executive_concise', 'warm_supportive', 'rigorous_analytical', 'socratic_challenger'] as const
export type SoulTone = (typeof SOUL_TONES)[number]
export const RUNTIME_REFS = ['rt_pa_native', 'herdr_core', 'codex', 'claude_code'] as const
export type RuntimeRef = (typeof RUNTIME_REFS)[number]
export const MODEL_TIERS = ['fast_daily', 'balanced_work', 'deep_reasoning'] as const
export type ModelTier = (typeof MODEL_TIERS)[number]
export const OVER_BUDGET_POLICIES = ['pause_and_ask', 'downgrade_fast_model'] as const
export type OverBudgetPolicy = (typeof OVER_BUDGET_POLICIES)[number]
export const MEMORY_SCOPES_V3 = ['bot_private', 'team_shared', 'space_board', 'pinax_grounded'] as const
export type MemoryScopeV3 = (typeof MEMORY_SCOPES_V3)[number]
export const CAREER_RANKS = ['L1_intern', 'L2_specialist', 'L3_senior', 'L4_lead'] as const
export type CareerRank = (typeof CAREER_RANKS)[number]
export const BLUEPRINT_PERMISSIONS = ['read_memory_scoped', 'read_files_scoped', 'propose_writes', 'use_connector_readonly', 'join_group_chat', 'spend_budget_capped'] as const
export type BlueprintPermission = (typeof BLUEPRINT_PERMISSIONS)[number]

export interface BotGenome {
  schema: 'assistant.bot_genome.v1'
  bot_ref: string
  name: string
  appearance: {
    base: BotAppearance
    station_prop: StationProp
    state_slots: Partial<Record<BotStateSlotV3, string>>
  }
  soul: { archetype: SoulArchetype; tone: SoulTone; motto?: string; redlines: string[] }
  charter: {
    space_ref: string
    department?: string
    role_title: string
    reports_to: { kind: 'me' | 'bot'; ref?: string }
    deliverable_contract?: string
  }
  loadout: { runtime_ref: RuntimeRef; model_tier: ModelTier; skill_refs: string[]; mcp_tool_scopes: string[]; connector_refs: string[] }
  compensation_guard: { daily_budget_units: number; spent_today_units: number | null; autonomy_ceiling: 0 | 1 | 2; over_budget_policy: OverBudgetPolicy }
  career: { memory_scopes: MemoryScopeV3[]; completed_quests: number; first_pass_accept_rate: number; taste_hits: number; rank: CareerRank }
}

const parseStateSlots = (raw: unknown): Partial<Record<BotStateSlotV3, string>> => {
  const out: Partial<Record<BotStateSlotV3, string>> = {}
  for (const [k, v] of Object.entries(rec(raw))) {
    const s = text(v, 64)
    if ((BOT_STATE_SLOTS_V3 as readonly string[]).includes(k) && s && /^[A-Za-z0-9_:. -]+$/.test(s)) out[k as BotStateSlotV3] = s
  }
  return out
}
export function parseBotGenome(raw: unknown): BotGenome {
  const r = rec(raw)
  const ap = rec(r.appearance)
  const soul = rec(r.soul)
  const ch = rec(r.charter)
  const rt = rec(ch.reports_to)
  const lo = rec(r.loadout)
  const cg = rec(r.compensation_guard)
  const ca = rec(r.career)
  const rank = pickEnum(CAREER_RANKS, ca.rank, 'L1_intern')
  const reportsBot = rt.kind === 'bot' && refStr(rt.ref)
  const ceiling = int(cg.autonomy_ceiling, 0, 2, 0) as 0 | 1 | 2
  return {
    schema: 'assistant.bot_genome.v1',
    bot_ref: refStr(r.bot_ref) ?? 'bot_unknown',
    name: str(r.name, 24) || '未命名',
    appearance: {
      base: parseAppearance(ap.base ?? ap, undefined) ?? defaultAppearance(),
      station_prop: pickEnum(STATION_PROPS, ap.station_prop, 'executive_desk'),
      state_slots: parseStateSlots(ap.state_slots),
    },
    soul: {
      archetype: pickEnum(SOUL_ARCHETYPES, soul.archetype, 'executor'),
      tone: pickEnum(SOUL_TONES, soul.tone, 'executive_concise'),
      ...(text(soul.motto, 80) ? { motto: text(soul.motto, 80) as string } : {}),
      redlines: strList(soul.redlines, 6, 120),
    },
    charter: {
      space_ref: refStr(ch.space_ref) ?? 'space_unknown',
      ...(text(ch.department, 40) ? { department: text(ch.department, 40) as string } : {}),
      role_title: str(ch.role_title, 40) || '成员',
      reports_to: reportsBot ? { kind: 'bot', ref: reportsBot } : { kind: 'me' },
      ...(text(ch.deliverable_contract, 200) ? { deliverable_contract: text(ch.deliverable_contract, 200) as string } : {}),
    },
    loadout: {
      runtime_ref: pickEnum(RUNTIME_REFS, lo.runtime_ref, 'rt_pa_native'),
      model_tier: pickEnum(MODEL_TIERS, lo.model_tier, 'fast_daily'),
      skill_refs: refList(lo.skill_refs),
      mcp_tool_scopes: refList(lo.mcp_tool_scopes),
      connector_refs: refList(lo.connector_refs),
    },
    compensation_guard: {
      daily_budget_units: num(cg.daily_budget_units, 0, 1_000_000, 0),
      spent_today_units: knownUnits(cg.spent_today_units),
      autonomy_ceiling: ceiling,
      over_budget_policy: pickEnum(OVER_BUDGET_POLICIES, cg.over_budget_policy, 'pause_and_ask'),
    },
    career: {
      memory_scopes: [...new Set(arr(ca.memory_scopes).filter((x): x is MemoryScopeV3 => (MEMORY_SCOPES_V3 as readonly unknown[]).includes(x)))],
      completed_quests: int(ca.completed_quests, 0, 1_000_000, 0),
      first_pass_accept_rate: num(ca.first_pass_accept_rate, 0, 1, 0),
      taste_hits: int(ca.taste_hits, 0, 1_000_000, 0),
      rank,
    },
  }
}
export const PROMOTION_THRESHOLDS: Record<CareerRank, { quests: number; accept_rate: number } | null> = {
  L1_intern: { quests: 5, accept_rate: 0.6 },
  L2_specialist: { quests: 15, accept_rate: 0.7 },
  L3_senior: { quests: 40, accept_rate: 0.8 },
  L4_lead: null,
}
/** 达到阈值才产出晋升提案；是否晋升必须由人批准 */
export function promotionProposalFor(g: BotGenome): { from: CareerRank; to: CareerRank } | null {
  const th = PROMOTION_THRESHOLDS[g.career.rank]
  if (!th || g.career.completed_quests < th.quests || g.career.first_pass_accept_rate < th.accept_rate) return null
  return { from: g.career.rank, to: CAREER_RANKS[CAREER_RANKS.indexOf(g.career.rank) + 1] as CareerRank }
}
export const isLeadEligible = (g: BotGenome): boolean => g.career.rank === 'L4_lead'

// ================================================================ 2. live_stage.v1
export const STAGE_MODES = ['strip', 'split', 'theater'] as const
export type StageMode = (typeof STAGE_MODES)[number]
export const STAGE_ZONES = ['work_desks', 'roundtable', 'needs_you_counter', 'archive_shelf', 'cozy_lounge', 'reconcile_bay'] as const
export type StageZone = (typeof STAGE_ZONES)[number]
export const STAGE_ACTIVITIES = ['typing', 'reading', 'talking', 'holding_sign', 'archiving', 'napping', 'coffee', 'walking', 'reconciling', 'idle'] as const
export type StageActivity = (typeof STAGE_ACTIVITIES)[number]
export interface StageBubble extends LockableText { text: string }
export interface StageActor {
  bot_ref: string
  zone: StageZone
  activity: StageActivity
  bubble?: StageBubble
  seat: { zone: StageZone; index: number }
}
export interface LiveStage {
  schema: 'assistant.live_stage.v1'
  space_ref: string
  mode: StageMode
  actors: StageActor[]
}
export const WORKING_PROTECTED_BUBBLE = '工作中 · 已保护'
export function parseStageActor(raw: unknown): StageActor | null {
  const r = rec(raw)
  const bot_ref = refStr(r.bot_ref)
  if (!bot_ref) return null
  const zone = pickEnum(STAGE_ZONES, r.zone, 'reconcile_bay') // 未知区域 -> 对账区，不假装在工作
  const seat = rec(r.seat)
  const hasBubble = typeof r.bubble === 'object' && r.bubble !== null
  const bubble = hasBubble ? parseLockable(r.bubble, 160) : undefined
  return {
    bot_ref,
    zone,
    activity: pickEnum(STAGE_ACTIVITIES, r.activity, 'idle'),
    ...(bubble && bubble.text ? { bubble } : {}),
    seat: { zone: pickEnum(STAGE_ZONES, seat.zone, zone), index: int(seat.index, 0, 63, 0) },
  }
}
export function parseLiveStage(raw: unknown): LiveStage {
  const r = rec(raw)
  return {
    schema: 'assistant.live_stage.v1',
    space_ref: refStr(r.space_ref) ?? 'space_unknown',
    mode: pickEnum(STAGE_MODES, r.mode, 'strip'),
    actors: arr(r.actors).map(parseStageActor).filter((x): x is StageActor => Boolean(x)).slice(0, 64),
  }
}
/** 锁屏：气泡非 public 一律遮蔽；working 区气泡固定为“工作中 · 已保护” */
export function redactStageActor(a: StageActor, locked: boolean): StageActor {
  if (!locked || !a.bubble) return a
  const r = redactForLock(a.bubble, true)
  if (!r.redacted) return a
  const t = a.zone === 'work_desks' ? WORKING_PROTECTED_BUBBLE : r.text
  return { ...a, bubble: { text: t, sensitivity: a.bubble.sensitivity, redacted_preview: t } }
}

// ================================================================ 3. social_org.v1
export const ORG_ARCHETYPES = ['company', 'family', 'town'] as const
export type OrgArchetype = (typeof ORG_ARCHETYPES)[number]
export const MEMORY_PRIVACY_TIERS = ['personal', 'space_board'] as const
export type MemoryPrivacyTier = (typeof MEMORY_PRIVACY_TIERS)[number]
export const BOUNTY_STATUSES = ['open', 'picked', 'closed'] as const
export interface OrgBid { bid_id: string; workshop_ref: string; pitch: string; estimated_units: number | null }
export interface OrgBounty { bounty_id: string; title: string; status: (typeof BOUNTY_STATUSES)[number]; bids: OrgBid[]; winner_bid_id?: string }
export interface OrgSpace {
  schema: 'assistant.social_org.v1'
  space_ref: string
  name: string
  archetype: OrgArchetype
  roster: Array<{ bot_ref: string; role_title: string }>
  group_refs: string[]
  budget_pool: { total_units: number; spent_units: number | null }
  daily_serendipity_budget_units: number
  /** 偶遇花费总开关；旧后端不报时视为开 */
  serendipity_enabled?: boolean
  /** 空间修订号，开关写入用 If-Match */
  revision?: number
  memory_privacy: { default_tier: MemoryPrivacyTier }
  panels: {
    okr: Array<{ objective_id: string; title: string; progress: number; key_results: string[] }>
    pnl: Array<{ department: string; spend_units: number | null; accepted_deliverables: number }>
    sop: Array<{ step_id: string; title: string; owner_ref?: string }>
    fridge_notes: Array<{ note_id: string; text: string; author_ref?: string }>
    care_calendar: Array<{ event_id: string; title: string; kind: 'checkup' | 'bill' | 'anniversary' | 'other'; due_at?: string }>
    bounty_board: OrgBounty[]
  }
}
export const BID_PITCH_MAX = 100
function parseBid(raw: unknown): OrgBid | null {
  const r = rec(raw)
  const bid_id = refStr(r.bid_id)
  const workshop_ref = refStr(r.workshop_ref)
  const pitch = text(r.pitch, 4000)
  if (!bid_id || !workshop_ref || !pitch || [...pitch].length > BID_PITCH_MAX) return null // 超长竞标直接丢弃，不截断改义
  return { bid_id, workshop_ref, pitch, estimated_units: knownUnits(r.estimated_units) }
}
export function parseOrgSpace(raw: unknown): OrgSpace {
  const r = rec(raw)
  const b = rec(r.budget_pool)
  const p = rec(r.panels)
  return {
    schema: 'assistant.social_org.v1',
    space_ref: refStr(r.space_ref) ?? 'space_unknown',
    name: str(r.name, 40) || '未命名空间',
    archetype: pickEnum(ORG_ARCHETYPES, r.archetype, 'company'),
    roster: arr(r.roster).map((x) => {
      const o = rec(x)
      const bot_ref = refStr(o.bot_ref)
      return bot_ref ? { bot_ref, role_title: str(o.role_title, 40) || '成员' } : null
    }).filter((x): x is { bot_ref: string; role_title: string } => Boolean(x)).slice(0, 32),
    group_refs: refList(r.group_refs),
    budget_pool: { total_units: num(b.total_units, 0, 1e9, 0), spent_units: knownUnits(b.spent_units) },
    daily_serendipity_budget_units: int(r.daily_serendipity_budget_units, 0, 10, 1),
    serendipity_enabled: r.serendipity_enabled !== false,
    ...(typeof r.revision === 'number' && Number.isInteger(r.revision) && r.revision >= 0 ? { revision: r.revision } : {}),
    memory_privacy: { default_tier: pickEnum(MEMORY_PRIVACY_TIERS, rec(r.memory_privacy).default_tier, 'personal') },
    panels: {
      okr: arr(p.okr).map((x) => { const o = rec(x); const id = refStr(o.objective_id); return id ? { objective_id: id, title: str(o.title, 80), progress: num(o.progress, 0, 1, 0), key_results: strList(o.key_results, 8, 100) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      pnl: arr(p.pnl).map((x) => { const o = rec(x); const d = text(o.department, 40); return d ? { department: d, spend_units: knownUnits(o.spend_units), accepted_deliverables: int(o.accepted_deliverables, 0, 1e6, 0) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      sop: arr(p.sop).map((x) => { const o = rec(x); const id = refStr(o.step_id); return id ? { step_id: id, title: str(o.title, 80), ...(refStr(o.owner_ref) ? { owner_ref: refStr(o.owner_ref) as string } : {}) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      fridge_notes: arr(p.fridge_notes).map((x) => { const o = rec(x); const id = refStr(o.note_id); const t = text(o.text, 200); return id && t ? { note_id: id, text: t, ...(refStr(o.author_ref) ? { author_ref: refStr(o.author_ref) as string } : {}) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      care_calendar: arr(p.care_calendar).map((x) => { const o = rec(x); const id = refStr(o.event_id); return id ? { event_id: id, title: str(o.title, 80), kind: pickEnum(['checkup', 'bill', 'anniversary', 'other'] as const, o.kind, 'other'), ...(text(o.due_at, 40) ? { due_at: text(o.due_at, 40) as string } : {}) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      bounty_board: arr(p.bounty_board).map((x) => {
        const o = rec(x)
        const id = refStr(o.bounty_id)
        if (!id) return null
        const bids = arr(o.bids).map(parseBid).filter((y): y is OrgBid => Boolean(y)).slice(0, 20)
        const win = refStr(o.winner_bid_id)
        return { bounty_id: id, title: str(o.title, 80), status: pickEnum(BOUNTY_STATUSES, o.status, 'closed'), bids, ...(win && bids.some((y) => y.bid_id === win) ? { winner_bid_id: win } : {}) }
      }).filter((x): x is OrgBounty => Boolean(x)),
    },
  }
}
/** 记忆跨空间永不外泄：personal 仅所有者；space_board 仅同空间成员 */
export function canReadMemory(m: { space_ref: string; tier: MemoryPrivacyTier; owner_ref: string }, reader: { space_ref: string; bot_ref: string }): boolean {
  if (m.space_ref !== reader.space_ref) return false
  return m.tier === 'space_board' || m.owner_ref === reader.bot_ref
}

// ================================================================ 4. group_orchestration.v1
export const ORCH_MODES = ['lead_moderated', 'round_robin', 'free_mention', 'auto'] as const
export type OrchMode = (typeof ORCH_MODES)[number]
export const ORCH_STATES = ['idle', 'lead_planning', 'members_answering', 'lead_closing', 'suspended_for_ruling', 'budget_exhausted'] as const
export type OrchState = (typeof ORCH_STATES)[number]
export const RITUALS = ['standup', 'split', 'debate', 'handoff', 'whisper', 'hire'] as const
export type Ritual = (typeof RITUALS)[number]
export const MAX_AUTO_TURNS_DEFAULT = 4
export const MAX_AUTO_TURNS_RANGE = [1, 6] as const
export interface GroupOrchestration {
  schema: 'assistant.group_orchestration.v1'
  group_ref: string
  mode: OrchMode
  lead_ref?: string
  max_auto_turns: number
  auto_turn_count: number
  state: OrchState
}
export const clampMaxAutoTurns = (v: unknown): number => int(v, MAX_AUTO_TURNS_RANGE[0], MAX_AUTO_TURNS_RANGE[1], MAX_AUTO_TURNS_DEFAULT)
export function parseGroupOrchestration(raw: unknown): GroupOrchestration {
  const r = rec(raw)
  const max = clampMaxAutoTurns(r.max_auto_turns)
  const count = int(r.auto_turn_count, 0, 1000, 0)
  let state = pickEnum(ORCH_STATES, r.state, 'suspended_for_ruling') // 未知状态不继续自动发言
  if (count >= max && state !== 'budget_exhausted') state = 'suspended_for_ruling'
  return {
    schema: 'assistant.group_orchestration.v1',
    group_ref: refStr(r.group_ref) ?? 'group_unknown',
    mode: pickEnum(ORCH_MODES, r.mode, 'lead_moderated'),
    ...(refStr(r.lead_ref) ? { lead_ref: refStr(r.lead_ref) as string } : {}),
    max_auto_turns: max,
    auto_turn_count: Math.min(count, max),
    state,
  }
}
export interface RitualCommand { ritual: Ritual; args: string; mentions: string[] }
/** 解析 /standup /split /debate /handoff /whisper /hire；未知命令或缺必需参数返回 null */
export function parseRitualCommand(input: string): RitualCommand | null {
  const m = /^\s*\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(input)
  if (!m) return null
  const ritual = m[1] as Ritual
  if (!(RITUALS as readonly string[]).includes(ritual)) return null
  const rest = (m[2] ?? '').trim()
  const mentions = [...rest.matchAll(/(?:^|\s)@([A-Za-z0-9_.-]{1,40})/g)].map((x) => x[1] as string)
  const args = rest.replace(/(?:^|\s)@[A-Za-z0-9_.-]{1,40}/g, ' ').replace(/\s+/g, ' ').trim()
  if ((ritual === 'split' || ritual === 'debate') && !args) return null
  if (ritual === 'debate' && (mentions.length < 2 || mentions.length > 3)) return null
  if ((ritual === 'handoff' || ritual === 'whisper') && mentions.length !== 1) return null
  return { ritual, args, mentions }
}

// ================================================================ 5. marketplace.v1
export const FORBIDDEN_MANIFEST_KEYS = ['script', 'scripts', 'exec', 'command', 'commands', 'eval', 'shell', 'run', 'hooks', 'postinstall', 'preinstall', 'entrypoint', 'code', 'source_code', 'binary'] as const
export const APPEARANCE_PAYLOAD_MAX_BYTES = 16 * 1024
export interface BotBlueprint {
  schema: 'assistant.marketplace.v1'
  kind: 'bot_blueprint'
  blueprint_id: string
  name: string
  role_title: string
  summary: string
  archetype: SoulArchetype
  tone: SoulTone
  station_prop: StationProp
  space_archetypes: OrgArchetype[]
  model_tier: ModelTier
  appearance?: BotAppearance
  skill_refs: string[]
  mcp_tool_scopes: string[]
  connector_refs: string[]
  permissions: BlueprintPermission[]
  manifest_digest: string
}
export interface OrgPack {
  schema: 'assistant.marketplace.v1'
  kind: 'org_pack'
  pack_id: string
  name: string
  summary: string
  archetype: OrgArchetype
  blueprint_refs: string[]
  group_names: string[]
  permissions: BlueprintPermission[]
  manifest_digest: string
}
const REF_RE = /^[A-Za-z0-9_.:/-]{1,80}$/
const hexDigest = /^sha256:[0-9a-f]{64}$/

function scanManifest(v: unknown, path: string, depth = 0): string | null {
  if (depth > 8) return `${path}: too deep`
  if (typeof v === 'string') return looksSecret(v) ? `${path}: secret-like string` : null
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) { const e = scanManifest(v[i], `${path}[${i}]`, depth + 1); if (e) return e }
    return null
  }
  if (typeof v === 'object' && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      if ((FORBIDDEN_MANIFEST_KEYS as readonly string[]).includes(k.toLowerCase())) return `${path}.${k}: executable field forbidden`
      if (looksSecret(k)) return `${path}: secret-like key`
      const e = scanManifest(x, `${path}.${k}`, depth + 1)
      if (e) return e
    }
  }
  return null
}
const refArray = z.array(z.string().regex(REF_RE)).max(24)
const permArray = z.array(z.enum(BLUEPRINT_PERMISSIONS)).max(12)
const blueprintZ = z.object({
  schema: z.literal('assistant.marketplace.v1'),
  kind: z.literal('bot_blueprint'),
  blueprint_id: z.string().regex(REF_RE),
  name: z.string().min(1).max(40),
  role_title: z.string().min(1).max(40),
  summary: z.string().max(240).default(''),
  archetype: z.enum(SOUL_ARCHETYPES),
  tone: z.enum(SOUL_TONES),
  station_prop: z.enum(STATION_PROPS),
  space_archetypes: z.array(z.enum(ORG_ARCHETYPES)).min(1).max(3),
  model_tier: z.enum(MODEL_TIERS),
  appearance: z.record(z.string(), z.unknown()).optional(),
  skill_refs: refArray,
  mcp_tool_scopes: refArray,
  connector_refs: refArray,
  permissions: permArray,
  manifest_digest: z.string().regex(hexDigest),
}).strict()
const orgPackZ = z.object({
  schema: z.literal('assistant.marketplace.v1'),
  kind: z.literal('org_pack'),
  pack_id: z.string().regex(REF_RE),
  name: z.string().min(1).max(40),
  summary: z.string().max(240).default(''),
  archetype: z.enum(ORG_ARCHETYPES),
  blueprint_refs: z.array(z.string().regex(REF_RE)).min(1).max(12),
  group_names: z.array(z.string().min(1).max(40)).max(8),
  permissions: permArray,
  manifest_digest: z.string().regex(hexDigest),
}).strict()

const byteLen = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v) ?? '').length
function parseManifest<T extends { manifest_digest: string }>(raw: unknown, schema: z.ZodType<T>): ParseResult<T> {
  const bad = scanManifest(raw, '$')
  if (bad) return fail(bad)
  const r = rec(raw)
  if (r.appearance !== undefined && byteLen(r.appearance) > APPEARANCE_PAYLOAD_MAX_BYTES) return fail('appearance payload exceeds 16KB')
  const p = schema.safeParse(raw)
  if (!p.success) return fail(`${p.error.issues[0]?.path.join('.') || '$'}: ${p.error.issues[0]?.message ?? 'invalid'}`)
  const { manifest_digest, ...body } = p.data as Record<string, unknown>
  if (digestOf(body) !== manifest_digest) return fail('manifest_digest mismatch')
  return { ok: true, value: p.data }
}
export function parseBlueprint(raw: unknown): ParseResult<BotBlueprint> {
  const res = parseManifest(raw, blueprintZ as unknown as z.ZodType<BotBlueprint>)
  if (!res.ok) return res
  // 外观走 BotAppearance v1 的 fail-closed 解析；不认识的外观整体丢弃
  const appearance = res.value.appearance ? parseAppearance(res.value.appearance) : undefined
  return { ok: true, value: { ...res.value, ...(appearance ? { appearance } : { appearance: undefined }) } }
}
export function parseOrgPack(raw: unknown): ParseResult<OrgPack> {
  return parseManifest(raw, orgPackZ as unknown as z.ZodType<OrgPack>)
}
/** 给草稿封印 SHA-256 摘要（摘要对规范 JSON 计算，不含 manifest_digest 自身） */
export function sealManifest<T extends Record<string, unknown>>(draft: T): T & { manifest_digest: string } {
  const { manifest_digest: _drop, ...body } = draft as Record<string, unknown>
  void _drop
  return { ...(body as T), manifest_digest: digestOf(body) }
}
export interface CapabilityReadiness { ref: string; kind: 'connector' | 'mcp' | 'skill'; ready: boolean }
export function computeReadiness(bp: Pick<BotBlueprint, 'skill_refs' | 'mcp_tool_scopes' | 'connector_refs'>, available: { skills?: string[]; mcp?: string[]; connectors?: string[] }): CapabilityReadiness[] {
  const has = (list: string[] | undefined, ref: string) => (list ?? []).includes(ref)
  return [
    ...bp.connector_refs.map((ref) => ({ ref, kind: 'connector' as const, ready: has(available.connectors, ref) })),
    ...bp.mcp_tool_scopes.map((ref) => ({ ref, kind: 'mcp' as const, ready: has(available.mcp, ref) })),
    ...bp.skill_refs.map((ref) => ({ ref, kind: 'skill' as const, ready: has(available.skills, ref) })),
  ]
}

// ================================================================ 7. canvas_collab.v1 (定义在 genui 之前以便 diff_proposal 复用)
export const CANVAS_VIEWS = ['coedit', 'diff', 'source'] as const
export type CanvasView = (typeof CANVAS_VIEWS)[number]
export const HUNK_OPS = ['insert', 'delete', 'replace'] as const
export const HUNK_STATUSES = ['pending', 'accepted', 'rejected'] as const
export interface CanvasDiffHunk {
  hunk_id: string
  index: number
  op: (typeof HUNK_OPS)[number]
  before: string
  after: string
  author_ref: string
  status: (typeof HUNK_STATUSES)[number]
  reject_reason?: string
}
export interface CanvasCollab {
  schema: 'assistant.canvas_collab.v1'
  canvas_ref: string
  view: CanvasView
  revision: number
  etag: string
  hunks: CanvasDiffHunk[]
}
const rawText = (v: unknown, max: number): string => (typeof v === 'string' && !looksSecret(v) ? v.slice(0, max) : '')
export function parseHunk(raw: unknown): CanvasDiffHunk | null {
  const r = rec(raw)
  const hunk_id = refStr(r.hunk_id)
  if (!hunk_id) return null
  const status = pickEnum(HUNK_STATUSES, r.status, 'pending')
  const reason = text(r.reject_reason, 200)
  return {
    hunk_id,
    index: int(r.index, 0, 1_000_000, 0),
    op: pickEnum(HUNK_OPS, r.op, 'replace'),
    before: rawText(r.before, 8000),
    after: rawText(r.after, 8000),
    author_ref: refStr(r.author_ref) ?? 'unknown',
    status,
    ...(status === 'rejected' && reason ? { reject_reason: reason } : {}),
  }
}
export function parseCanvasCollab(raw: unknown): CanvasCollab {
  const r = rec(raw)
  return {
    schema: 'assistant.canvas_collab.v1',
    canvas_ref: refStr(r.canvas_ref) ?? 'canvas_unknown',
    view: pickEnum(CANVAS_VIEWS, r.view, 'source'),
    revision: int(r.revision, 0, 1e9, 0),
    etag: str(r.etag, 80),
    hunks: arr(r.hunks).map(parseHunk).filter((x): x is CanvasDiffHunk => Boolean(x)).slice(0, 200).sort((a, b) => a.index - b.index),
  }
}
/** If-Match：etag 为空或不一致即拒绝写回 */
export const canWriteBack = (current: string, ifMatch: string): boolean => current !== '' && current === ifMatch

// ================================================================ 6. genui.v1
export const GENUI_TYPES = ['decision_matrix', 'quest_plan', 'param_form', 'diff_proposal', 'budget_receipt', 'standup_digest', 'ecosystem_artifact', 'preference_nudge'] as const
export type GenUiType = (typeof GENUI_TYPES)[number]
export const RULING_REASONS = ['turn_cap', 'disagreement', 'over_authority', 'user'] as const
/** 单一真源在 ./ecosystem.ts：readiness 通道去掉 aigora_video（gateway 的传输别名）加上 manju/unknown */
export const ECOSYSTEM_OWNERS = ECOSYSTEM_GENUI_OWNERS
export type GenUiBlock =
  | { type: 'decision_matrix'; block_id: string; title: string; reason: (typeof RULING_REASONS)[number]; options: Array<{ option_id: string; label: string; pros: string[]; cons: string[]; cost_units: number | null }>; recommended_option_id?: string }
  | { type: 'quest_plan'; block_id: string; title: string; quests: Array<{ quest_id: string; title: string; depends_on: string[]; claimed_by?: string; state: 'open' | 'claimed' | 'done' }> }
  | { type: 'param_form'; block_id: string; title: string; submit_label: string; fields: Array<{ key: string; label: string; kind: 'text' | 'number' | 'select' | 'toggle'; required: boolean; options: string[] }> }
  | { type: 'diff_proposal'; block_id: string; title: string; target_ref: string; revision: number; hunks: CanvasDiffHunk[] }
  | { type: 'budget_receipt'; block_id: string; title: string; status: 'estimated' | 'verified' | 'pending'; estimated_units: number | null; verified_units: number | null; pending_units: number | null }
  | { type: 'standup_digest'; block_id: string; title: string; done: string[]; in_progress: string[]; blocked: string[] }
  | { type: 'ecosystem_artifact'; block_id: string; title: string; owner: (typeof ECOSYSTEM_OWNERS)[number]; artifact_ref: string; preview_text?: string; read_only: true }
  | { type: 'preference_nudge'; block_id: string; title: string; rule_text: string; evidence_hunk_ids: string[]; proposed_rule_id?: string }
  | { type: 'unsupported'; block_id: string; title: string; original_type: string; collapsed: true }

export function parseGenUiBlock(raw: unknown, ordinal = 0): GenUiBlock {
  const r = rec(raw)
  const block_id = refStr(r.block_id) ?? `block_${ordinal}`
  const title = str(r.title, 80)
  const t = r.type
  const unsupported = (): GenUiBlock => ({ type: 'unsupported', block_id, title: title || '暂不支持的卡片', original_type: typeof t === 'string' ? t.slice(0, 40).replace(/[^A-Za-z0-9_.-]/g, '_') : 'unknown', collapsed: true })
  switch (t) {
    case 'decision_matrix': {
      const options = arr(r.options).map((x) => { const o = rec(x); const id = refStr(o.option_id); return id ? { option_id: id, label: str(o.label, 60), pros: strList(o.pros, 5, 80), cons: strList(o.cons, 5, 80), cost_units: knownUnits(o.cost_units) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 6)
      const rec_id = refStr(r.recommended_option_id)
      return { type: t, block_id, title, reason: pickEnum(RULING_REASONS, r.reason, 'user'), options, ...(rec_id && options.some((o) => o.option_id === rec_id) ? { recommended_option_id: rec_id } : {}) }
    }
    case 'quest_plan':
      return { type: t, block_id, title, quests: arr(r.quests).map((x) => { const o = rec(x); const id = refStr(o.quest_id); return id ? { quest_id: id, title: str(o.title, 80), depends_on: refList(o.depends_on, 10), ...(refStr(o.claimed_by) ? { claimed_by: refStr(o.claimed_by) as string } : {}), state: pickEnum(['open', 'claimed', 'done'] as const, o.state, 'open') } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 24) }
    case 'param_form':
      return { type: t, block_id, title, submit_label: str(r.submit_label, 20) || '提交', fields: arr(r.fields).map((x) => { const o = rec(x); const k = refStr(o.key, 40); return k ? { key: k, label: str(o.label, 40) || k, kind: pickEnum(['text', 'number', 'select', 'toggle'] as const, o.kind, 'text'), required: o.required === true, options: strList(o.options, 12, 40) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 12) }
    case 'diff_proposal':
      return { type: t, block_id, title, target_ref: refStr(r.target_ref) ?? 'unknown', revision: int(r.revision, 0, 1e9, 0), hunks: arr(r.hunks).map(parseHunk).filter((x): x is CanvasDiffHunk => Boolean(x)).slice(0, 100) }
    case 'budget_receipt': {
      const verified = knownUnits(r.verified_units)
      const pending = knownUnits(r.pending_units)
      // 状态只在有对应已知数据时才信任；否则退回 pending，未知永远不显示为 0
      let status = pickEnum(['estimated', 'verified', 'pending'] as const, r.status, 'pending')
      if (status === 'verified' && verified === null) status = 'pending'
      return { type: t, block_id, title, status, estimated_units: knownUnits(r.estimated_units), verified_units: verified, pending_units: pending }
    }
    case 'standup_digest':
      return { type: t, block_id, title, done: strList(r.done, 3, 120), in_progress: strList(r.in_progress, 3, 120), blocked: strList(r.blocked, 3, 120) }
    case 'ecosystem_artifact':
      return { type: t, block_id, title, owner: pickEnum(ECOSYSTEM_OWNERS, r.owner, 'unknown'), artifact_ref: refStr(r.artifact_ref, 160) ?? 'unknown', ...(text(r.preview_text, 400) ? { preview_text: text(r.preview_text, 400) as string } : {}), read_only: true }
    case 'preference_nudge':
      return { type: t, block_id, title, rule_text: str(r.rule_text, 200), evidence_hunk_ids: refList(r.evidence_hunk_ids, 10), ...(refStr(r.proposed_rule_id) ? { proposed_rule_id: refStr(r.proposed_rule_id) as string } : {}) }
    default:
      return unsupported()
  }
}
export const parseGenUiBlocks = (raw: unknown): GenUiBlock[] => arr(raw).slice(0, 20).map((b, i) => parseGenUiBlock(b, i))
/** 群消息附带的说明块：auto 模式下谁挑的人、成员额度用完。只读，不是 GenUI 卡片 */
export interface RouterPickNote { picked_by: 'rules' | 'model'; bot_refs: string[]; reason: string }
export interface BudgetBlockedNote { bot_ref: string }
export interface GroupMessageNotes { router_pick?: RouterPickNote; budget_blocked?: BudgetBlockedNote }
export function parseGroupMessageNotes(raw: unknown): GroupMessageNotes {
  const out: GroupMessageNotes = {}
  for (const x of arr(raw).slice(0, 20)) {
    const o = rec(x)
    if (o.type === 'router_pick' && !out.router_pick) {
      out.router_pick = { picked_by: pickEnum(['rules', 'model'] as const, o.picked_by, 'rules'), bot_refs: refList(o.bot_refs, 4), reason: str(o.reason, 200) }
    } else if (o.type === 'budget_blocked' && !out.budget_blocked) {
      const bot_ref = refStr(o.bot_ref)
      if (bot_ref) out.budget_blocked = { bot_ref }
    }
  }
  return out
}

/** GET /v1/social/spaces/:ref/budget：当天额度，未知数字保持 null 不显示为 0 */
export interface SpaceBudget {
  schema: 'assistant.social_budget.v1'
  space_ref: string
  day: string
  pool: { total_units: number | null; spent_units: number | null; reserved_units: number | null }
  bots: Array<{ bot_ref: string; limit_units: number | null; spent_units: number | null; reserved_units: number | null; /** 今天已批的一次性加班额度；旧后端不报为 null */ overtime_units: number | null; base_limit_units: number | null }>
}
export function parseSpaceBudget(raw: unknown): SpaceBudget {
  const r = rec(raw)
  const p = rec(r.pool)
  return {
    schema: 'assistant.social_budget.v1',
    space_ref: refStr(r.space_ref) ?? 'space_unknown',
    day: str(r.day, 20),
    pool: { total_units: knownUnits(p.total_units), spent_units: knownUnits(p.spent_units), reserved_units: knownUnits(p.reserved_units) },
    bots: arr(r.bots).map((x) => {
      const o = rec(x)
      const bot_ref = refStr(o.bot_ref)
      return bot_ref ? { bot_ref, limit_units: knownUnits(o.limit_units), spent_units: knownUnits(o.spent_units), reserved_units: knownUnits(o.reserved_units), overtime_units: knownUnits(o.overtime_units), base_limit_units: knownUnits(o.base_limit_units) } : null
    }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 64),
  }
}
/** 加班申请：当天额度用完（已知数字才判定；未知不算用完） */
export const botBudgetSpent = (b: SpaceBudget['bots'][number]): boolean => b.limit_units !== null && b.spent_units !== null && b.spent_units >= b.limit_units
/** 一次性加班上限：不超过基础额度的 +100%，至少 5 个单位（与后端 overtime-grant 同口径） */
export const overtimeMax = (baseLimit: number | null): number => Math.max(baseLimit ?? 0, 5)
export interface OvertimeGrant {
  schema: 'assistant.overtime_grant.v1'
  space_ref: string
  bot_ref: string
  day: string
  granted_units: number
  overtime_units: number
  limit_units: number
  max_overtime_units: number
  replayed: boolean
}
export function parseOvertimeGrant(raw: unknown): OvertimeGrant {
  const r = rec(raw)
  return {
    schema: 'assistant.overtime_grant.v1',
    space_ref: refStr(r.space_ref) ?? 'space_unknown',
    bot_ref: refStr(r.bot_ref) ?? 'bot_unknown',
    day: str(r.day, 20),
    granted_units: int(r.granted_units, 0, 1e6, 0),
    overtime_units: int(r.overtime_units, 0, 1e6, 0),
    limit_units: int(r.limit_units, 0, 1e9, 0),
    max_overtime_units: int(r.max_overtime_units, 0, 1e6, 0),
    replayed: r.replayed === true,
  }
}
export const budgetReceiptLabel = (b: Extract<GenUiBlock, { type: 'budget_receipt' }>): string =>
  `预估 ${formatUnits(b.estimated_units)} · 已核实 ${formatUnits(b.verified_units)} · 待结算 ${formatUnits(b.pending_units)}`

// ================================================================ 8. mission / rhythm / taste
export const MISSION_VIEWS = ['kanban', 'dag', 'timebox'] as const
export const MISSION_STATES = ['open', 'in_progress', 'blocked', 'done'] as const
export interface SessionApprovalLease { expires_at: string; max_uses: number; used: number; tier: 1; killed: boolean }
export interface Mission {
  schema: 'assistant.mission.v1'
  mission_id: string
  title: string
  accountable_ref: 'me'
  contributors: Array<{ ref: string; kind: 'bot' | 'human'; role: string }>
  view: (typeof MISSION_VIEWS)[number]
  state: (typeof MISSION_STATES)[number]
  deps: string[]
  lease?: SessionApprovalLease
  /** 只有显式完成证据才会出现；Goal 是否完成与它无关 */
  completion_evidence?: CompletionEvidence
}
export interface CompletionEvidence {
  artifact_ref?: string
  link?: string
  note?: string
  checklist_confirmed: true
  at?: string
}
export const COMPLETION_CHECKLIST = '我确认：交付物已核对，结果与任务要求一致。'
export interface CompletionEvidenceInput { artifact_ref?: string; link?: string; note?: string; checklist_confirmed: boolean }
/** 提交前自检，口径与后端一致：三选一证据 + 清单确认；返回 null 表示可提交 */
export function completionEvidenceProblem(i: CompletionEvidenceInput): 'completion_evidence_required' | 'completion_checklist_required' | 'invalid_link' | null {
  const artifact = (i.artifact_ref ?? '').trim()
  const link = (i.link ?? '').trim()
  const note = (i.note ?? '').trim()
  if (!artifact && !link && !note) return 'completion_evidence_required'
  if (link && !/^https?:\/\/\S+$/i.test(link)) return 'invalid_link'
  if (!i.checklist_confirmed) return 'completion_checklist_required'
  return null
}
export function parseCompletionEvidence(raw: unknown): CompletionEvidence | undefined {
  const r = rec(raw)
  if (r.checklist_confirmed !== true) return undefined // 没有清单确认的不算证据
  const artifact = refStr(r.artifact_ref ?? r.source_ref)
  const link = text(r.link, 500)
  const note = text(r.note ?? r.summary, 500)
  if (!artifact && !link && !note) return undefined
  const at = text(r.at, 40)
  return { ...(artifact ? { artifact_ref: artifact } : {}), ...(link && /^https?:\/\/\S+$/i.test(link) ? { link } : {}), ...(note ? { note } : {}), checklist_confirmed: true, ...(at ? { at } : {}) }
}
export function parseLease(raw: unknown): SessionApprovalLease | undefined {
  const r = rec(raw)
  const exp = text(r.expires_at, 40)
  if (!exp || Number.isNaN(Date.parse(exp))) return undefined
  const max = int(r.max_uses, 0, 1000, 0)
  return { expires_at: exp, max_uses: max, used: Math.min(int(r.used, 0, 1000, max), max), tier: 1, killed: r.killed !== false } // 缺省视为已终止
}
export const leaseUsable = (l: SessionApprovalLease | undefined, nowMs: number): boolean =>
  Boolean(l) && !(l as SessionApprovalLease).killed && Date.parse((l as SessionApprovalLease).expires_at) > nowMs && (l as SessionApprovalLease).used < (l as SessionApprovalLease).max_uses
export function consumeLease(l: SessionApprovalLease, nowMs: number): { ok: boolean; lease: SessionApprovalLease } {
  return leaseUsable(l, nowMs) ? { ok: true, lease: { ...l, used: l.used + 1 } } : { ok: false, lease: l }
}
export function parseMission(raw: unknown): Mission {
  const r = rec(raw)
  const lease = parseLease(r.lease)
  const evidence = parseCompletionEvidence(r.completion_evidence)
  return {
    schema: 'assistant.mission.v1',
    mission_id: refStr(r.mission_id) ?? 'mission_unknown',
    title: str(r.title, 100),
    accountable_ref: 'me', // 委派不转移问责
    contributors: arr(r.contributors).map((x) => { const o = rec(x); const ref = refStr(o.ref); return ref ? { ref, kind: pickEnum(['bot', 'human'] as const, o.kind, 'bot'), role: str(o.role, 40) } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 16),
    view: pickEnum(MISSION_VIEWS, r.view, 'kanban'),
    state: pickEnum(MISSION_STATES, r.state, 'blocked'),
    deps: refList(r.deps, 20),
    ...(lease ? { lease } : {}),
    ...(evidence ? { completion_evidence: evidence } : {}),
  }
}

export const BRIEF_KINDS = ['morning', 'eod'] as const
export const BRIEF_ITEM_KINDS = ['needs_you', 'done', 'plan', 'note'] as const
export interface RhythmBrief {
  schema: 'assistant.rhythm.v1'
  brief_id: string
  kind: (typeof BRIEF_KINDS)[number]
  space_ref: string
  date: string
  items: Array<LockableText & { item_id: string; kind: (typeof BRIEF_ITEM_KINDS)[number] }>
  sparks: Array<{ spark_id: string; bot_refs: string[]; text: string }>
}
export function parseBrief(raw: unknown): RhythmBrief {
  const r = rec(raw)
  return {
    schema: 'assistant.rhythm.v1',
    brief_id: refStr(r.brief_id) ?? 'brief_unknown',
    kind: pickEnum(BRIEF_KINDS, r.kind, 'morning'),
    space_ref: refStr(r.space_ref) ?? 'space_unknown',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) ? String(r.date) : '',
    items: arr(r.items).map((x, i) => { const o = rec(x); return { item_id: refStr(o.item_id) ?? `item_${i}`, kind: pickEnum(BRIEF_ITEM_KINDS, o.kind, 'note'), ...parseLockable(o, 240) } }).filter((x) => x.text).slice(0, 30),
    sparks: arr(r.sparks).map((x, i) => { const o = rec(x); const bots = refList(o.bot_refs, 2); const t = text(o.text, 200); return t && bots.length === 2 ? { spark_id: refStr(o.spark_id) ?? `spark_${i}`, bot_refs: bots, text: t } : null }).filter((x): x is NonNullable<typeof x> => Boolean(x)).slice(0, 5),
  }
}
export function redactBrief(b: RhythmBrief, locked: boolean): RhythmBrief {
  if (!locked) return b
  return { ...b, items: b.items.map((it) => ({ ...it, text: redactForLock(it, true).text })), sparks: b.sparks.map((s) => ({ ...s, text: LOCKED_PREVIEW })) }
}

export const TASTE_SOURCES = ['correction', 'manual', 'canvas_reject', 'group_ruling'] as const
export const TASTE_STATUSES = ['proposed', 'active', 'archived'] as const
export interface TasteRule extends LockableText {
  schema: 'assistant.taste.v1'
  rule_id: string
  source: (typeof TASTE_SOURCES)[number]
  status: (typeof TASTE_STATUSES)[number]
  pinax_promotion?: { status: 'proposed' | 'approved' | 'rejected'; proposal_ref?: string }
}
export function parseTasteRule(raw: unknown): TasteRule {
  const r = rec(raw)
  const pp = rec(r.pinax_promotion)
  const hasPromo = typeof r.pinax_promotion === 'object' && r.pinax_promotion !== null
  const l = parseLockable(r, 240)
  return {
    schema: 'assistant.taste.v1',
    rule_id: refStr(r.rule_id) ?? 'rule_unknown',
    ...l,
    source: pickEnum(TASTE_SOURCES, r.source, 'manual'),
    status: pickEnum(TASTE_STATUSES, r.status, 'proposed'), // 未知不自动生效
    ...(hasPromo ? { pinax_promotion: { status: pickEnum(['proposed', 'approved', 'rejected'] as const, pp.status, 'proposed'), ...(refStr(pp.proposal_ref) ? { proposal_ref: refStr(pp.proposal_ref) as string } : {}) } } : {}),
  }
}
export const redactTasteRule = (r: TasteRule, locked: boolean): TasteRule => (locked ? { ...r, text: redactForLock(r, true).text } : r)
