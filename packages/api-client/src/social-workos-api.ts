import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'
import {
  SOCIAL_WORKOS_CAPABILITY,
  parseBlueprint,
  parseBotGenome,
  parseBrief,
  parseCanvasCollab,
  parseGenUiBlocks,
  parseGroupOrchestration,
  parseGroupMessageNotes,
  parseSpaceBudget,
  parseLiveStage,
  parseMission,
  parseOvertimeGrant,
  completionEvidenceProblem,
  parseLease,
  parseOrgPack,
  parseOrgSpace,
  parseTasteRule,
  parseTemporalFact,
  parseTemporalFactList,
  parseContextPack,
  parseVerifierReceipt,
  parseVerifierReceiptList,
  parseWatcherEventList,
  parseBrowserTakeover,
  parseBrowserCopilotSnapshot,
  parseGuestPass,
  parseGuestPassList,
  type ApiErrorPayload,
  type BotBlueprint,
  type BotGenome,
  type BrowserCopilotSnapshot,
  type BrowserTakeoverView,
  type CanvasCollab,
  type CapabilityReadiness,
  type CareerRank,
  type ContextPackView,
  type GenUiBlock,
  type GroupOrchestration,
  type GroupMessageNotes,
  type GuestPassView,
  type SpaceBudget,
  type LiveStage,
  type Mission,
  type OvertimeGrant,
  type CompletionEvidenceInput,
  type OrgArchetype,
  type OrgPack,
  type OrgSpace,
  type RhythmBrief,
  type SessionApprovalLease,
  type TasteRule,
  type TemporalFactView,
  type VerifierCheckName,
  type VerifierReceiptView,
  type WatcherEventView,
} from '@pa/contracts'
import { TransportClientError } from './errors'

/**
 * Social WorkOS v2 传输接口（capability `social_workos_v2`）。
 *
 * 真实实现只连控制面；能力位缺失 / 控制面不可达时抛 TransportClientError，
 * 界面据此渲染 Control Plane Unavailable，绝不回退到演示数据。
 * 写入一律带 Idempotency-Key 或 If-Match，成功后调用方就地重拉，不做乐观更新。
 */
export interface GenomeEnvelope {
  genome: BotGenome
  etag: string
  promotion: { from: CareerRank; to: CareerRank } | null
}

export interface GroupMessage {
  message_id: string
  author_ref: string
  kind: 'human' | 'bot' | 'system'
  text: string
  notes?: GroupMessageNotes
}

export interface GroupPostResult {
  messages: GroupMessage[]
  orchestration: GroupOrchestration
  blocks: GenUiBlock[]
}

export interface SerendipityResult {
  spark: { spark_id: string; bot_refs: string[]; text: string } | null
  reason: 'created' | 'budget_zero' | 'no_idle_pair' | 'paused'
}

export interface TryoutPreview {
  blueprint: BotBlueprint
  style: { archetype: string; tone: string; station_prop: string }
  animation_slots: string[]
  tool_plan: string[]
  readiness: CapabilityReadiness[]
  /** 单轮沙盒面试：候选 Bot 对试探问题的回答（只读，不进任何会话） */
  interview: Array<{ role: 'candidate'; text: string }>
  /** 蓝图推荐的 Offer 默认值（按模型档位 20/40/60） */
  offer_defaults: { daily_budget_units: number; autonomy_ceiling: number }
  /** 试用永远零写入 */
  writes: 0
}

export interface ImportResult {
  kind: 'bot_blueprint' | 'org_pack'
  blueprint?: BotBlueprint
  org_pack?: OrgPack
}

export interface InstallResult {
  space: OrgSpace
  installed_bot_refs: string[]
  replayed: boolean
  /** 指定入群时回显 */
  target_group_ref?: string
}

export interface PlaybookResult {
  playbook_id: string
  title: string
  steps: string[]
}

export interface CreateSpaceInput {
  archetype: OrgArchetype
  name?: string
  pack_id?: string
  idempotencyKey: string
}

export interface InstallInput {
  /** blueprint_id 与 pack_id 二选一 */
  blueprint_id?: string
  pack_id?: string
  space_ref: string
  /** 整数 1..1000 */
  daily_budget_units: number
  /** 招入指定群聊（须属于 space_ref）；不传时进空间第一个群 */
  target_group_ref?: string
  idempotencyKey: string
}

/** 模型档位推荐日预算：fast 20 / balanced 40 / deep 60 */
export function tierBudget(tier: string): number {
  return tier === 'deep_reasoning' ? 60 : tier === 'balanced_work' ? 40 : 20
}
/** Offer 日预算口径：整数 1..1000（控制面、表单与 mock 一致） */
export const OFFER_BUDGET_MIN = 1
export const OFFER_BUDGET_MAX = 1000
export function isValidOfferBudget(n: number): boolean {
  return Number.isInteger(n) && n >= OFFER_BUDGET_MIN && n <= OFFER_BUDGET_MAX
}
function parseOfferDefaults(raw: unknown, tier: string): TryoutPreview['offer_defaults'] {
  const o = asRecord(raw)
  const b = typeof o.daily_budget_units === 'number' && isValidOfferBudget(o.daily_budget_units) ? o.daily_budget_units : tierBudget(tier)
  const a = o.autonomy_ceiling === 0 || o.autonomy_ceiling === 1 || o.autonomy_ceiling === 2 ? o.autonomy_ceiling : 1
  return { daily_budget_units: b, autonomy_ceiling: a }
}

export interface SocialWorkosTransport {
  readonly mode: 'live' | 'mock'
  /** 控制面是否声明 social_workos_v2；false 时界面只渲染阻断态 */
  hasCapability(): Promise<boolean>
  listSpaces(): Promise<OrgSpace[]>
  createSpace(input: CreateSpaceInput): Promise<OrgSpace>
  getSpace(spaceRef: string): Promise<OrgSpace>
  getStage(spaceRef: string): Promise<LiveStage>
  getGenome(botRef: string): Promise<GenomeEnvelope>
  patchGenome(input: { botRef: string; ifMatch: string; patch: Record<string, unknown> }): Promise<GenomeEnvelope>
  approvePromotion(input: { botRef: string; idempotencyKey: string }): Promise<GenomeEnvelope>
  postGroupMessage(input: { groupRef: string; text: string; idempotencyKey: string }): Promise<GroupPostResult>
  getOrchestration(groupRef: string): Promise<GroupOrchestration>
  /** 当天额度：池子与逐 Bot；旧后端没有这条路由时抛错，调用方当作"未知" */
  getSpaceBudget(spaceRef: string): Promise<SpaceBudget>
  postRuling(input: { groupRef: string; optionId: string; idempotencyKey: string }): Promise<GroupOrchestration>
  serendipityTick(spaceRef: string): Promise<SerendipityResult>
  /** 偶遇花费总开关（空间级）；有 revision 时带 If-Match */
  setSerendipityEnabled(input: { spaceRef: string; enabled: boolean; revision?: number }): Promise<OrgSpace>
  /** 群聊「加班申请」：房主给某个 Bot 今天一次性加额度，幂等、有上限 */
  grantOvertime(input: { spaceRef: string; botRef: string; extraUnits: number; idempotencyKey: string }): Promise<OvertimeGrant>
  /** 任务标记完成：必须带完成证据，Goal 完成与此无关 */
  completeMission(input: { missionId: string; evidence: CompletionEvidenceInput; idempotencyKey: string }): Promise<Mission>
  listBlueprints(): Promise<BotBlueprint[]>
  listOrgPacks(): Promise<OrgPack[]>
  importManifest(input: { json: unknown; idempotencyKey: string }): Promise<ImportResult>
  tryout(input: { blueprint_id: string; prompt?: string }): Promise<TryoutPreview>
  install(input: InstallInput): Promise<InstallResult>
  proposeCanvas(input: { docRef: string; before: string; after: string; author_ref?: string }): Promise<CanvasCollab>
  decideHunk(input: { docRef: string; hunkId: string; status: 'accepted' | 'rejected'; reason?: string; ifMatch: string }): Promise<CanvasCollab>
  createMission(input: { title: string; contributors?: Array<{ ref: string; kind: 'bot' | 'human'; role: string }>; deps?: string[]; idempotencyKey: string }): Promise<Mission>
  listMissions(): Promise<Mission[]>
  createLease(input: { expires_in_s: number; max_uses: number; idempotencyKey: string }): Promise<SessionApprovalLease>
  killLeases(): Promise<{ killed: number }>
  getBrief(input: { spaceRef: string; kind: 'morning' | 'eod' }): Promise<RhythmBrief>
  listTasteRules(): Promise<TasteRule[]>
  createTasteRule(input: { text: string; sensitivity?: TasteRule['sensitivity']; idempotencyKey: string }): Promise<TasteRule>
  patchTasteRule(input: { ruleId: string; patch: { status?: TasteRule['status']; text?: string; promote_to_pinax?: boolean } }): Promise<TasteRule>
  extractPlaybook(input: { source_ref: string; source_kind: 'run' | 'group'; idempotencyKey: string }): Promise<PlaybookResult>
  /** 小镇悬赏榜（合同提案路由，owner 待确认）：提交 ≤100 字竞标 */
  submitBid(input: { spaceRef: string; bountyId: string; workshop_ref: string; pitch: string; estimated_units: number | null; idempotencyKey: string }): Promise<OrgSpace>
  /** 市长选定中标者，自动创建项目剧组群 */
  pickBountyWinner(input: { spaceRef: string; bountyId: string; bidId: string; idempotencyKey: string }): Promise<{ space: OrgSpace; group_ref: string }>
  // ---- V3 Intelligence Core ----
  listTemporalFacts(spaceRef: string): Promise<{ facts: TemporalFactView[]; locked: boolean }>
  admitTemporalFact(input: { spaceRef: string; topic: string; text: string; mode?: 'supersede' | 'contest'; idempotencyKey: string }): Promise<{ fact: TemporalFactView; active: TemporalFactView[]; contested: TemporalFactView[] }>
  resolveTemporalFact(input: { spaceRef: string; factRef: string; decision: 'keep' | 'discard'; idempotencyKey: string }): Promise<{ resolved: TemporalFactView; active: TemporalFactView[]; contested: TemporalFactView[] }>
  getContextPack(spaceRef: string): Promise<ContextPackView>
  listVerifications(spaceRef?: string): Promise<VerifierReceiptView[]>
  verifyMission(input: { missionId: string; authorRef: string; reviewerRef: string; groupRef?: string; checks: Record<VerifierCheckName, boolean>; notes?: string; idempotencyKey: string }): Promise<{ mission: Mission; verification: VerifierReceiptView }>
  listWatchers(spaceRef?: string): Promise<WatcherEventView[]>
  listBrowserCopilot(spaceRef?: string): Promise<BrowserCopilotSnapshot>
  resumeBrowserTakeover(input: { takeoverRef: string; idempotencyKey: string }): Promise<BrowserTakeoverView>
  listGuestPasses(spaceRef?: string): Promise<GuestPassView[]>
  issueGuestPass(input: { spaceRef: string; groupRef: string; guestLabel: string; maxTurns?: number; idempotencyKey: string }): Promise<{ pass: GuestPassView; pass_token: string }>
  revokeGuestPass(input: { passRef: string; idempotencyKey: string }): Promise<GuestPassView>
}

/** 控制面返回、但不在通用稳定码表里的社交写入码（原样透传给界面分流） */
export type SocialExtraCode = 'completion_evidence_required' | 'completion_checklist_required' | 'overtime_cap_exceeded' | 'precondition_failed' | 'already_completed'
export function socialError(code: ApiErrorPayload['code'] | SocialExtraCode, message: string, status?: number): TransportClientError {
  return new TransportClientError({
    code: code as ApiErrorPayload['code'],
    message,
    ...(status ? { status } : {}),
    retryable: code === 'network_unavailable' || code === 'revision_conflict',
    recovery: code === 'unsupported_contract' ? 'verify_control_plane' : 'inspect_status',
    correlation_id: `corr_social_${code}`,
  })
}

const asRecord = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const listOf = (raw: unknown, key: string): unknown[] => (Array.isArray(raw) ? raw : Array.isArray(asRecord(raw)[key]) ? (asRecord(raw)[key] as unknown[]) : [])

function envelope(raw: unknown, etagHeader?: string): GenomeEnvelope {
  const obj = asRecord(raw)
  const genome = parseBotGenome(obj.genome ?? raw)
  const p = asRecord(obj.promotion)
  const promotion = typeof p.from === 'string' && typeof p.to === 'string' ? { from: p.from as CareerRank, to: p.to as CareerRank } : null
  const etag = typeof obj.etag === 'string' ? obj.etag : (etagHeader ?? '')
  return { genome, etag, promotion }
}

function blueprints(raw: unknown): BotBlueprint[] {
  return listOf(raw, 'blueprints').flatMap((b) => { const r = parseBlueprint(b); return r.ok ? [r.value] : [] })
}
function orgPacks(raw: unknown): OrgPack[] {
  return listOf(raw, 'org_packs').flatMap((b) => { const r = parseOrgPack(b); return r.ok ? [r.value] : [] })
}

type Init = { method?: string; body?: unknown; idempotencyKey?: string; ifMatch?: string }

export class HttpSocialWorkosTransport implements SocialWorkosTransport {
  readonly mode = 'live' as const
  constructor(private readonly baseUrl = '') {}

  private async call<T>(path: string, init: Init = {}): Promise<{ body: T; etag?: string }> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(init.idempotencyKey ? { 'Idempotency-Key': init.idempotencyKey } : {}),
          ...(init.ifMatch ? { 'If-Match': init.ifMatch } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw socialError('network_unavailable', 'Personal Assistant control plane is unreachable.')
    }
    if (!res.ok) {
      let body: Record<string, unknown> = {}
      try { body = asRecord(await res.json()) } catch { /* ignore */ }
      const e = asRecord(body.error ?? body)
      throw new TransportClientError({
        code: (typeof e.code === 'string' ? e.code : 'internal_error') as ApiErrorPayload['code'],
        message: typeof e.message === 'string' ? e.message : `Control plane returned HTTP ${res.status}`,
        status: res.status,
        retryable: e.retryable === true,
        recovery: typeof e.recovery === 'string' ? e.recovery : 'inspect_status',
        correlation_id: typeof e.correlation_id === 'string' ? e.correlation_id : `corr_http_${res.status}`,
      })
    }
    const etag = res.headers.get('ETag') ?? undefined
    return { body: (await res.json()) as T, ...(etag ? { etag } : {}) }
  }

  private async get(path: string) { return (await this.call<unknown>(path)).body }
  private async send(path: string, init: Init) { return (await this.call<unknown>(path, init)).body }
  private enc = encodeURIComponent

  async hasCapability() {
    const caps = asRecord(await this.get('/v1/capabilities'))
    return asRecord(caps.features)[SOCIAL_WORKOS_CAPABILITY] === true
  }
  async listSpaces() { return listOf(await this.get('/v1/social/spaces'), 'spaces').map(parseOrgSpace) }
  async createSpace(i: CreateSpaceInput) {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/social/spaces', { method: 'POST', body, idempotencyKey }))
    return parseOrgSpace(r.space ?? r)
  }
  async getSpace(ref: string) { const r = asRecord(await this.get(`/v1/social/spaces/${this.enc(ref)}`)); return parseOrgSpace(r.space ?? r) }
  async getStage(ref: string) { const r = asRecord(await this.get(`/v1/social/spaces/${this.enc(ref)}/stage`)); return parseLiveStage(r.stage ?? r) }
  async getGenome(ref: string) {
    const { body, etag } = await this.call<unknown>(`/v1/social/bots/${this.enc(ref)}/genome`)
    return envelope(body, etag)
  }
  async patchGenome(i: { botRef: string; ifMatch: string; patch: Record<string, unknown> }) {
    const { body, etag } = await this.call<unknown>(`/v1/social/bots/${this.enc(i.botRef)}/genome`, { method: 'PATCH', body: i.patch, ifMatch: i.ifMatch })
    return envelope(body, etag)
  }
  async approvePromotion(i: { botRef: string; idempotencyKey: string }) {
    const { body, etag } = await this.call<unknown>(`/v1/social/bots/${this.enc(i.botRef)}/promotion/approve`, { method: 'POST', body: {}, idempotencyKey: i.idempotencyKey })
    return envelope(body, etag)
  }
  async postGroupMessage(i: { groupRef: string; text: string; idempotencyKey: string }): Promise<GroupPostResult> {
    const r = asRecord(await this.send(`/v1/social/groups/${this.enc(i.groupRef)}/messages`, { method: 'POST', body: { text: i.text }, idempotencyKey: i.idempotencyKey }))
    const messages = listOf(r, 'messages').map((m, n): GroupMessage => {
      const o = asRecord(m)
      const k = o.author_kind ?? o.kind // 控制面用 author_kind 表示发言者，kind 表示消息形态
      return { message_id: String(o.message_id ?? o.message_ref ?? `msg_${n}`), author_ref: String(o.author_ref ?? 'unknown'), kind: k === 'human' || k === 'system' ? k : 'bot', text: typeof o.text === 'string' ? o.text : (typeof o.redacted_preview === 'string' ? o.redacted_preview : ''), notes: parseGroupMessageNotes(o.blocks) }
    })
    return { messages, orchestration: parseGroupOrchestration(r.orchestration), blocks: parseGenUiBlocks(r.blocks) }
  }
  async getSpaceBudget(ref: string) { return parseSpaceBudget(await this.get(`/v1/social/spaces/${this.enc(ref)}/budget`)) }
  async getOrchestration(ref: string) { const r = asRecord(await this.get(`/v1/social/groups/${this.enc(ref)}/orchestration`)); return parseGroupOrchestration(r.orchestration ?? r) }
  async postRuling(i: { groupRef: string; optionId: string; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/social/groups/${this.enc(i.groupRef)}/rulings`, { method: 'POST', body: { option_id: i.optionId }, idempotencyKey: i.idempotencyKey }))
    return parseGroupOrchestration(r.orchestration ?? r)
  }
  async serendipityTick(ref: string): Promise<SerendipityResult> {
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(ref)}/serendipity/tick`, { method: 'POST', body: {} }))
    const s = asRecord(r.spark)
    const bots = Array.isArray(s.bot_refs) ? s.bot_refs.filter((x): x is string => typeof x === 'string') : []
    const spark = typeof s.text === 'string' && bots.length === 2 ? { spark_id: String(s.spark_id ?? 'spark'), bot_refs: bots, text: s.text } : null
    if (r.reason === 'serendipity_paused') return { spark: null, reason: 'paused' }
    const reason = r.reason === 'budget_zero' || r.reason === 'serendipity_disabled' ? 'budget_zero' : r.reason === 'created' || !r.reason ? 'created' : 'no_idle_pair'
    return { spark, reason: spark ? 'created' : reason === 'created' ? 'no_idle_pair' : reason }
  }
  async setSerendipityEnabled(i: { spaceRef: string; enabled: boolean; revision?: number }) {
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(i.spaceRef)}`, { method: 'PATCH', body: { serendipity_enabled: i.enabled }, ...(i.revision !== undefined ? { ifMatch: `"r${i.revision}"` } : {}) }))
    return parseOrgSpace(r.space ?? r)
  }
  async grantOvertime(i: { spaceRef: string; botRef: string; extraUnits: number; idempotencyKey: string }) {
    return parseOvertimeGrant(await this.send(`/v1/social/spaces/${this.enc(i.spaceRef)}/bots/${this.enc(i.botRef)}/overtime-grant`, { method: 'POST', body: { extra_units: i.extraUnits }, idempotencyKey: i.idempotencyKey }))
  }
  async completeMission(i: { missionId: string; evidence: CompletionEvidenceInput; idempotencyKey: string }) {
    const problem = completionEvidenceProblem(i.evidence)
    if (problem) throw socialError(problem === 'completion_checklist_required' ? 'completion_checklist_required' : problem === 'invalid_link' ? 'invalid_argument' : 'completion_evidence_required', '完成证据不完整。', problem === 'invalid_link' ? 400 : 409)
    const r = asRecord(await this.send(`/v1/missions/${this.enc(i.missionId)}/complete`, { method: 'POST', body: { evidence: i.evidence }, idempotencyKey: i.idempotencyKey }))
    return parseMission(r.mission ?? r)
  }
  async listBlueprints() { return blueprints(await this.get('/v1/market/blueprints')) }
  async listOrgPacks() { return orgPacks(await this.get('/v1/market/org-packs')) }
  async importManifest(i: { json: unknown; idempotencyKey: string }): Promise<ImportResult> {
    const r = asRecord(await this.send('/v1/market/import', { method: 'POST', body: i.json, idempotencyKey: i.idempotencyKey }))
    // 控制面是权威：这里只做二次解析，解析失败按 400 处理，不展示半成品
    const bp = r.blueprint ? parseBlueprint(r.blueprint) : null
    if (bp?.ok) return { kind: 'bot_blueprint', blueprint: bp.value }
    const pk = r.org_pack ? parseOrgPack(r.org_pack) : null
    if (pk?.ok) return { kind: 'org_pack', org_pack: pk.value }
    throw socialError('invalid_argument', '控制面返回了无法识别的导入结果。', 400)
  }
  async tryout(i: { blueprint_id: string; prompt?: string }): Promise<TryoutPreview> {
    const r = asRecord(await this.send('/v1/market/tryout', { method: 'POST', body: i }))
    const bp = parseBlueprint(r.blueprint)
    if (!bp.ok) throw socialError('invalid_argument', '试用预览缺少有效蓝图。', 400)
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    const st = asRecord(r.style)
    return {
      blueprint: bp.value,
      style: { archetype: String(st.archetype ?? bp.value.archetype), tone: String(st.tone ?? bp.value.tone), station_prop: String(st.station_prop ?? bp.value.station_prop) },
      animation_slots: strs(r.animation_slots),
      tool_plan: (Array.isArray(r.tool_plan) ? r.tool_plan : []).flatMap((x) => { if (typeof x === 'string') return [x]; const o = asRecord(x); return typeof o.connector_ref === 'string' ? [`${o.connector_ref} · ${typeof o.mode === 'string' ? o.mode : 'read_only'}`] : [] }),
      readiness: listOf(r, 'readiness').flatMap((x) => { const o = asRecord(x); return typeof o.ref === 'string' && (o.kind === 'connector' || o.kind === 'mcp' || o.kind === 'skill') ? [{ ref: o.ref, kind: o.kind, ready: o.ready === true } as CapabilityReadiness] : [] }),
      interview: listOf(r, 'interview').flatMap((x) => { const o = asRecord(x); return typeof o.text === 'string' && o.text ? [{ role: 'candidate' as const, text: o.text }] : [] }),
      offer_defaults: parseOfferDefaults(r.offer_defaults, bp.value.model_tier),
      writes: 0,
    }
  }
  async install(i: InstallInput): Promise<InstallResult> {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/market/install', { method: 'POST', body, idempotencyKey }))
    return { space: parseOrgSpace(r.space), installed_bot_refs: Array.isArray(r.installed_bot_refs) ? r.installed_bot_refs.filter((x): x is string => typeof x === 'string') : [], replayed: r.replayed === true, ...(typeof r.target_group_ref === 'string' ? { target_group_ref: r.target_group_ref } : {}) }
  }
  async proposeCanvas(i: { docRef: string; before: string; after: string; author_ref?: string }) {
    const r = asRecord(await this.send(`/v1/canvas/${this.enc(i.docRef)}/proposals`, { method: 'POST', body: { before: i.before, after: i.after, author_ref: i.author_ref } }))
    return parseCanvasCollab(r.canvas ?? r)
  }
  async decideHunk(i: { docRef: string; hunkId: string; status: 'accepted' | 'rejected'; reason?: string; ifMatch: string }) {
    const r = asRecord(await this.send(`/v1/canvas/${this.enc(i.docRef)}/hunks/${this.enc(i.hunkId)}/decision`, { method: 'POST', body: { status: i.status, reason: i.reason }, ifMatch: i.ifMatch }))
    return parseCanvasCollab(r.canvas ?? r)
  }
  async createMission(i: { title: string; contributors?: Array<{ ref: string; kind: 'bot' | 'human'; role: string }>; deps?: string[]; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/missions', { method: 'POST', body, idempotencyKey }))
    return parseMission(r.mission ?? r)
  }
  async listMissions() { return listOf(await this.get('/v1/missions'), 'missions').map(parseMission) }
  async createLease(i: { expires_in_s: number; max_uses: number; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/leases', { method: 'POST', body, idempotencyKey }))
    const lease = parseLease(r.lease ?? r)
    if (!lease) throw socialError('invalid_argument', '控制面返回的租约无效。', 400)
    return lease
  }
  async killLeases() { const r = asRecord(await this.send('/v1/leases/kill', { method: 'POST', body: {} })); return { killed: typeof r.killed === 'number' ? r.killed : 0 } }
  async getBrief(i: { spaceRef: string; kind: 'morning' | 'eod' }) {
    const r = asRecord(await this.get(`/v1/rhythm/brief?space_ref=${this.enc(i.spaceRef)}&kind=${i.kind}`))
    return parseBrief(r.brief ?? r)
  }
  async listTasteRules() { return listOf(await this.get('/v1/taste/rules'), 'rules').map(parseTasteRule) }
  async createTasteRule(i: { text: string; sensitivity?: TasteRule['sensitivity']; idempotencyKey: string }) {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/taste/rules', { method: 'POST', body, idempotencyKey }))
    return parseTasteRule(r.rule ?? r)
  }
  async patchTasteRule(i: { ruleId: string; patch: { status?: TasteRule['status']; text?: string; promote_to_pinax?: boolean } }) {
    const r = asRecord(await this.send(`/v1/taste/rules/${this.enc(i.ruleId)}`, { method: 'PATCH', body: i.patch }))
    return parseTasteRule(r.rule ?? r)
  }
  async submitBid(i: { spaceRef: string; bountyId: string; workshop_ref: string; pitch: string; estimated_units: number | null; idempotencyKey: string }) {
    const { spaceRef, bountyId, idempotencyKey, ...body } = i
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(spaceRef)}/bounties/${this.enc(bountyId)}/bids`, { method: 'POST', body, idempotencyKey }))
    return parseOrgSpace(r.space ?? r)
  }
  async pickBountyWinner(i: { spaceRef: string; bountyId: string; bidId: string; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(i.spaceRef)}/bounties/${this.enc(i.bountyId)}/pick`, { method: 'POST', body: { bid_id: i.bidId }, idempotencyKey: i.idempotencyKey }))
    return { space: parseOrgSpace(r.space), group_ref: String(r.group_ref ?? '') }
  }
  async extractPlaybook(i: { source_ref: string; source_kind: 'run' | 'group'; idempotencyKey: string }): Promise<PlaybookResult> {
    const { idempotencyKey, ...body } = i
    const r = asRecord(await this.send('/v1/playbooks/extract', { method: 'POST', body, idempotencyKey }))
    return { playbook_id: String(r.playbook_id ?? r.draft_ref ?? 'playbook_unknown'), title: String(r.title ?? ''), steps: (Array.isArray(r.steps) ? r.steps : []).flatMap((x) => (typeof x === 'string' ? [x] : typeof asRecord(x).instruction === 'string' ? [String(asRecord(x).instruction)] : [])) }
  }
  async listTemporalFacts(spaceRef: string) {
    return parseTemporalFactList(await this.get(`/v1/social/spaces/${this.enc(spaceRef)}/memory/facts`))
  }
  async admitTemporalFact(i: { spaceRef: string; topic: string; text: string; mode?: 'supersede' | 'contest'; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(i.spaceRef)}/memory/facts`, {
      method: 'POST',
      body: { topic: i.topic, text: i.text, ...(i.mode ? { mode: i.mode } : {}) },
      idempotencyKey: i.idempotencyKey,
    }))
    return {
      fact: parseTemporalFact(r.fact),
      active: listOf(r, 'active').map((x) => parseTemporalFact(x)),
      contested: listOf(r, 'contested').map((x) => parseTemporalFact(x)),
    }
  }
  async resolveTemporalFact(i: { spaceRef: string; factRef: string; decision: 'keep' | 'discard'; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/social/spaces/${this.enc(i.spaceRef)}/memory/facts/${this.enc(i.factRef)}/resolve`, {
      method: 'POST',
      body: { decision: i.decision },
      idempotencyKey: i.idempotencyKey,
    }))
    return {
      resolved: parseTemporalFact(r.resolved),
      active: listOf(r, 'active').map((x) => parseTemporalFact(x)),
      contested: listOf(r, 'contested').map((x) => parseTemporalFact(x)),
    }
  }
  async getContextPack(spaceRef: string) {
    return parseContextPack(await this.get(`/v1/social/spaces/${this.enc(spaceRef)}/context-pack`))
  }
  async listVerifications(spaceRef?: string) {
    const q = spaceRef ? `?space_ref=${this.enc(spaceRef)}` : ''
    return parseVerifierReceiptList(await this.get(`/v1/social/verifications${q}`))
  }
  async verifyMission(i: { missionId: string; authorRef: string; reviewerRef: string; groupRef?: string; checks: Record<VerifierCheckName, boolean>; notes?: string; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/missions/${this.enc(i.missionId)}/verify`, {
      method: 'POST',
      body: {
        author_ref: i.authorRef,
        reviewer_ref: i.reviewerRef,
        ...(i.groupRef ? { group_ref: i.groupRef } : {}),
        checks: i.checks,
        ...(i.notes ? { notes: i.notes } : {}),
      },
      idempotencyKey: i.idempotencyKey,
    }))
    return { mission: parseMission(r.mission), verification: parseVerifierReceipt(r.verification) }
  }
  async listWatchers(spaceRef?: string) {
    const q = spaceRef ? `?space_ref=${this.enc(spaceRef)}` : ''
    return parseWatcherEventList(await this.get(`/v1/social/watchers${q}`))
  }
  async listBrowserCopilot(spaceRef?: string) {
    const q = spaceRef ? `?space_ref=${this.enc(spaceRef)}` : ''
    return parseBrowserCopilotSnapshot(await this.get(`/v1/social/browser/playbooks${q}`))
  }
  async resumeBrowserTakeover(i: { takeoverRef: string; idempotencyKey: string }) {
    return parseBrowserTakeover(await this.send(`/v1/social/browser/takeover/${this.enc(i.takeoverRef)}/resume`, {
      method: 'POST',
      body: {},
      idempotencyKey: i.idempotencyKey,
    }))
  }
  async listGuestPasses(spaceRef?: string) {
    const q = spaceRef ? `?space_ref=${this.enc(spaceRef)}` : ''
    return parseGuestPassList(await this.get(`/v1/social/guest-passes${q}`))
  }
  async issueGuestPass(i: { spaceRef: string; groupRef: string; guestLabel: string; maxTurns?: number; idempotencyKey: string }) {
    const r = asRecord(await this.send('/v1/social/guest-passes', {
      method: 'POST',
      body: { space_ref: i.spaceRef, group_ref: i.groupRef, guest_label: i.guestLabel, ...(i.maxTurns ? { max_turns: i.maxTurns } : {}) },
      idempotencyKey: i.idempotencyKey,
    }))
    return { pass: parseGuestPass(r.pass), pass_token: typeof r.pass_token === 'string' ? r.pass_token : '' }
  }
  async revokeGuestPass(i: { passRef: string; idempotencyKey: string }) {
    const r = asRecord(await this.send(`/v1/social/guest-passes/${this.enc(i.passRef)}/revoke`, {
      method: 'POST',
      body: {},
      idempotencyKey: i.idempotencyKey,
    }))
    return parseGuestPass(r.pass ?? r)
  }
}

export { isMockRequested, isMockModeEnabled } from './mock-mode'

export function createSocialWorkosTransport(opts: { baseUrl?: string } = {}): SocialWorkosTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpSocialWorkosTransport(baseUrl)
}
