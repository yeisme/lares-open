import { buildSocialMockScenario, type SocialMockScenario } from './social-scenario'
import {
  BID_PITCH_MAX,
  CAREER_RANKS,
  computeReadiness,
  defaultAppearance,
  parseBlueprint,
  parseBotGenome,
  parseOrgPack,
  parseRitualCommand,
  promotionProposalFor,
  type BotBlueprint,
  type CanvasCollab,
  type GenUiBlock,
  type GroupOrchestration,
  type LiveStage,
  type Mission,
  type OvertimeGrant,
  type CompletionEvidenceInput,
  completionEvidenceProblem,
  overtimeMax,
  type OrgPack,
  type OrgSpace,
  type SpaceBudget,
  type RhythmBrief,
  type SessionApprovalLease,
  type TasteRule,
  type BrowserCopilotSnapshot,
  type BrowserTakeoverView,
  type ContextPackView,
  type GuestPassView,
  type TemporalFactView,
  type VerifierCheckName,
  type VerifierReceiptView,
  type WatcherEventView,
} from '@pa/contracts'
import {
  decideHunk as reduceHunk,
  diffBlocks,
  initOrchestration,
  nextTurn,
  reduceOrchestration,
  rulingMatrix,
  serendipityPair,
  toOrchestration,
  type OrchGuardState,
} from '@pa/client-core'
import {
  isValidOfferBudget,
  tierBudget,
  socialError,
  type CreateSpaceInput,
  type GenomeEnvelope,
  type GroupMessage,
  type GroupPostResult,
  type ImportResult,
  type InstallInput,
  type InstallResult,
  type PlaybookResult,
  type SerendipityResult,
  type SocialWorkosTransport,
  type TryoutPreview,
} from '@pa/api-client/social-workos-api'
import { emitMockMarketInstall, SOUL_TO_JOB, type MockInstalledBot } from './mock-market-bridge'

/** bot_ref -> 蓝图 id：让 mock 基因档案和市场蓝图对得上 */
const BOT_BLUEPRINT: Record<string, string> = {
  bot_cos: 'cos', bot_product: 'product_planner', bot_fullstack: 'fullstack_architect', bot_qa: 'qa_auditor', bot_intel: 'market_intel',
  bot_butler: 'family_butler', bot_finance: 'expense_accountant', bot_health: 'nutritionist', bot_tutor: 'study_tutor', bot_travel: 'travel_planner',
  bot_manju_hotlist: 'hot_topic_catcher', bot_auctra: 'scriptwriter', bot_eikona: 'visual_artist', bot_scaena: 'storyboard_director', bot_pinax: 'scholar_librarian',
}
const AVAILABLE_CONNECTORS = ['web_search', 'gitea']
const clone = <T,>(v: T): T => structuredClone(v)
const hueOf = (ref: string): number => [...ref].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7)
const SCENARIO_CAREER: Record<string, { quests: number; rate: number; rank: (typeof CAREER_RANKS)[number] }> = {
  bot_fullstack: { quests: 6, rate: 0.72, rank: 'L1_intern' }, // 达到晋升阈值 -> 出现晋升提案
  bot_cos: { quests: 45, rate: 0.9, rank: 'L4_lead' },
  bot_product: { quests: 20, rate: 0.75, rank: 'L3_senior' },
}

export interface MockSocialOptions {
  /** 首次使用：不预置任何空间，走首次选择流程 */
  firstRun?: boolean
}

export class MockSocialWorkosTransport implements SocialWorkosTransport {
  readonly mode = 'mock' as const
  private s: SocialMockScenario
  private spaces = new Map<string, OrgSpace>()
  private stages = new Map<string, LiveStage>()
  private orch = new Map<string, OrchGuardState>()
  private genomes = new Map<string, { genome: ReturnType<typeof parseBotGenome>; rev: number }>()
  private blueprints: BotBlueprint[]
  private packs: OrgPack[]
  private missions: Mission[]
  private leases: SessionApprovalLease[] = []
  private taste: TasteRule[]
  private canvases = new Map<string, { before: string; canvas: CanvasCollab }>()
  private idem = new Map<string, unknown>()
  private sparkUsed = new Map<string, number>()
  /** botRef -> 今天已批的加班额度 */
  private overtime = new Map<string, number>()
  /** 演示用：让某个 Bot 的今日已用额度可知（用完场景） */
  private spentOverride = new Map<string, number>()
  private temporalFacts: TemporalFactView[] = []
  private verifications: VerifierReceiptView[] = []
  private watcherEvents: WatcherEventView[] = []
  private takeovers: BrowserTakeoverView[] = []
  private guestPasses: GuestPassView[] = []
  private seq = 0

  constructor(opts: MockSocialOptions = {}) {
    this.s = buildSocialMockScenario()
    if (!opts.firstRun) for (const sp of this.s.spaces) this.addSpace(clone(sp), clone(this.s.stages[sp.space_ref]!))
    this.blueprints = clone(this.s.blueprints)
    this.packs = clone(this.s.org_packs)
    this.missions = clone(this.s.missions)
    this.taste = clone(this.s.taste_rules)
    if (!opts.firstRun && this.s.spaces[0]) {
      const spRef = this.s.spaces[0].space_ref
      this.temporalFacts = [
        { fact_ref: 'fact_mock_1', space_ref: spRef, topic: 'release_window', status: 'active', text: 'V3 智核定于本周三灰度验收', valid_from: '2026-11-12T08:00:00Z' },
        { fact_ref: 'fact_mock_2', space_ref: spRef, topic: 'budget_cap', status: 'contested', text: '单日自动值班上限 100 单位', valid_from: '2026-11-12T08:30:00Z' },
        { fact_ref: 'fact_mock_3', space_ref: spRef, topic: 'budget_cap', status: 'contested', text: '单日自动值班上限 60 单位', valid_from: '2026-11-12T09:00:00Z' },
      ]
      this.watcherEvents = [
        { event_ref: 'wake_mock_1', watcher_ref: 'wch_hotlist', space_ref: spRef, source: 'hotlist', autonomy_ceiling: 1, summary: '[untrusted_event:hotlist] 热门漫剧日榜前三名次异动，已生成待审简报草稿', triggered_at: '2026-11-12T09:15:00Z', cooldown_seconds: 60, draft_ref: 'mem_mock_1' },
      ]
      this.takeovers = [
        { takeover_ref: 'btko_mock_1', space_ref: spRef, reason: 'captcha', domain: 'analytics.example.com', note: '导出周报时遇到图形验证码，请手动验证后恢复', status: 'pending', requested_at: '2026-11-12T09:20:00Z' },
      ]
    }
    for (const o of this.s.orchestrations) this.orch.set(o.group_ref, { max_auto_turns: o.max_auto_turns, auto_turn_count: o.auto_turn_count, state: o.state })
  }

  private id(prefix: string) { this.seq += 1; return `${prefix}_${this.seq}` }
  private once<T>(key: string, make: () => T): T {
    if (this.idem.has(key)) return clone(this.idem.get(key) as T)
    const v = make()
    this.idem.set(key, clone(v))
    return v
  }
  private addSpace(sp: OrgSpace, stage: LiveStage) { this.spaces.set(sp.space_ref, sp); this.stages.set(sp.space_ref, stage) }
  private space(ref: string): OrgSpace {
    const sp = this.spaces.get(ref)
    if (!sp) throw socialError('not_found', `space ${ref} not found`, 404)
    return sp
  }
  private spaceOfBot(botRef: string): OrgSpace | undefined { return [...this.spaces.values()].find((sp) => sp.roster.some((r) => r.bot_ref === botRef)) }
  private spaceOfGroup(groupRef: string): OrgSpace | undefined { return [...this.spaces.values()].find((sp) => sp.group_refs.includes(groupRef)) }

  async hasCapability() { return true }
  async listSpaces() { return clone([...this.spaces.values()]) }
  async getSpace(ref: string) { return clone(this.space(ref)) }
  async getStage(ref: string) { this.space(ref); return clone(this.stages.get(ref)!) }

  async createSpace(i: CreateSpaceInput): Promise<OrgSpace> {
    return this.once(`space:${i.idempotencyKey}`, () => {
      const tpl = this.s.spaces.find((x) => x.archetype === i.archetype)
      if (!tpl) throw socialError('invalid_argument', `unknown archetype ${i.archetype}`, 400)
      const n = [...this.spaces.values()].filter((x) => x.archetype === i.archetype).length
      const suffix = n === 0 ? '' : `_${n + 1}`
      const sp = clone(tpl)
      sp.space_ref = `${tpl.space_ref}${suffix}`
      sp.name = (i.name ?? '').trim().slice(0, 24) || (n === 0 ? tpl.name : `${tpl.name} ${n + 1}`)
      const tplStage = this.s.stages[tpl.space_ref]!
      const stage: LiveStage = { ...clone(tplStage), space_ref: sp.space_ref }
      if (n > 0) {
        // 同类第二个空间：成员 ref 加后缀，避免跨空间串档
        const map = (r: string) => `${r}${suffix}`
        sp.roster = sp.roster.map((m) => ({ ...m, bot_ref: map(m.bot_ref) }))
        sp.group_refs = sp.group_refs.map(map)
        stage.actors = stage.actors.map((a) => ({ ...a, bot_ref: map(a.bot_ref) }))
        for (const g of sp.group_refs) this.orch.set(g, initOrchestration(4))
      }
      this.addSpace(sp, stage)
      return sp
    })
  }

  private genomeFor(botRef: string) {
    let g = this.genomes.get(botRef)
    if (g) return g
    // 演示数据里的 Bot 列表与空间花名册是两套 ref：花名册外的 Bot 退回第一个空间，保证基因工坊在 mock 下可达
    const sp = this.spaceOfBot(botRef) ?? [...this.spaces.values()][0]
    const member = sp?.roster.find((r) => r.bot_ref === botRef) ?? (sp ? { bot_ref: botRef, role_title: '成员' } : undefined)
    if (!sp || !member) throw socialError('not_found', `bot ${botRef} not found`, 404)
    const base = botRef.replace(/_\d+$/, '')
    const bp = this.blueprints.find((b) => b.blueprint_id === `bp_${BOT_BLUEPRINT[base] ?? ''}`)
    const car = SCENARIO_CAREER[base] ?? { quests: 2, rate: 0.5, rank: 'L1_intern' as const }
    g = {
      rev: 1,
      genome: parseBotGenome({
        bot_ref: botRef, name: bp?.name ?? member.role_title,
        appearance: { base: bp?.appearance ?? defaultAppearance(hueOf(botRef)), station_prop: bp?.station_prop ?? 'executive_desk', state_slots: {} },
        soul: { archetype: bp?.archetype ?? 'executor', tone: bp?.tone ?? 'executive_concise', motto: '先把事办妥，再把话说漂亮。', redlines: ['不替我做付款决定', '不对外发送未经批准的消息'] },
        charter: { space_ref: sp.space_ref, role_title: member.role_title, reports_to: { kind: 'me' }, department: sp.archetype === 'company' ? '研发' : undefined },
        loadout: { runtime_ref: 'rt_pa_native', model_tier: bp?.model_tier ?? 'fast_daily', skill_refs: bp?.skill_refs ?? [], mcp_tool_scopes: [], connector_refs: bp?.connector_refs ?? [] },
        compensation_guard: { daily_budget_units: 50, spent_today_units: sp.archetype === 'town' ? null : 12, autonomy_ceiling: 1, over_budget_policy: 'pause_and_ask' },
        career: { memory_scopes: ['bot_private', 'team_shared'], completed_quests: car.quests, first_pass_accept_rate: car.rate, taste_hits: 3, rank: car.rank },
      }),
    }
    this.genomes.set(botRef, g)
    return g
  }
  private env(botRef: string): GenomeEnvelope {
    const g = this.genomeFor(botRef)
    return { genome: clone(g.genome), etag: `g${g.rev}`, promotion: promotionProposalFor(g.genome) }
  }
  async getGenome(botRef: string) { return this.env(botRef) }
  async patchGenome(i: { botRef: string; ifMatch: string; patch: Record<string, unknown> }) {
    const g = this.genomeFor(i.botRef)
    if (i.ifMatch !== `g${g.rev}`) throw socialError('revision_conflict', 'genome revision changed', 409)
    const raw = clone(g.genome) as unknown as Record<string, Record<string, unknown>>
    for (const [k, v] of Object.entries(i.patch)) {
      if (!['soul', 'compensation_guard', 'loadout', 'charter'].includes(k) || typeof v !== 'object' || v === null) throw socialError('invalid_argument', `field ${k} is not patchable`, 400)
      raw[k] = { ...raw[k], ...(v as Record<string, unknown>) }
    }
    g.genome = parseBotGenome(raw) // 重新走 fail-closed 解析，未知枚举回退安全默认
    g.rev += 1
    return this.env(i.botRef)
  }
  async approvePromotion(i: { botRef: string; idempotencyKey: string }) {
    return this.once(`promo:${i.idempotencyKey}`, () => {
      const g = this.genomeFor(i.botRef)
      const p = promotionProposalFor(g.genome)
      if (!p) throw socialError('invalid_argument', '未达到晋升阈值，没有可批准的晋升提案。', 400)
      g.genome = { ...g.genome, career: { ...g.genome.career, rank: p.to } }
      g.rev += 1
      return this.env(i.botRef)
    })
  }

  // ---------------------------------------------------------------- 群聊编排（走 client-core 归约器，4 轮硬上限）
  private orchState(groupRef: string): OrchGuardState {
    let st = this.orch.get(groupRef)
    if (!st) { st = initOrchestration(4); this.orch.set(groupRef, st) }
    return st
  }
  private orchView(groupRef: string): GroupOrchestration {
    const sp = this.spaceOfGroup(groupRef)
    return toOrchestration(groupRef, this.orchState(groupRef), sp?.roster[0]?.bot_ref)
  }
  async getOrchestration(groupRef: string) { return this.orchView(groupRef) }
  async getSpaceBudget(spaceRef: string): Promise<SpaceBudget> {
    const sp = this.spaces.get(spaceRef)
    if (!sp) throw socialError('not_found', '空间不存在。', 404)
    const per = sp.roster.length ? Math.floor(sp.budget_pool.total_units / sp.roster.length) : 0
    return {
      schema: 'assistant.social_budget.v1',
      space_ref: spaceRef,
      day: new Date().toISOString().slice(0, 10),
      pool: { total_units: sp.budget_pool.total_units, spent_units: sp.budget_pool.spent_units, reserved_units: 0 },
      bots: sp.roster.map((r) => ({ bot_ref: r.bot_ref, limit_units: per + (this.overtime.get(r.bot_ref) ?? 0), spent_units: this.spentOverride.get(r.bot_ref) ?? null, reserved_units: 0, overtime_units: this.overtime.get(r.bot_ref) ?? 0, base_limit_units: per })),
    }
  }
  async postGroupMessage(i: { groupRef: string; text: string; idempotencyKey: string }): Promise<GroupPostResult> {
    return this.once(`msg:${i.idempotencyKey}`, () => {
      const text = i.text.trim()
      if (!text || [...text].length > 4000) throw socialError('invalid_argument', '消息为空或过长。', 400)
      if (text.startsWith('/') && !parseRitualCommand(text)) throw socialError('invalid_argument', '仪式命令参数不完整。', 400)
      const sp = this.spaceOfGroup(i.groupRef)
      const lead = sp?.roster[0]?.bot_ref ?? 'bot_lead'
      const members = (sp?.roster ?? []).slice(1).map((r) => r.bot_ref)
      let st = reduceOrchestration(this.orchState(i.groupRef), { type: 'human_message' }).state
      const messages: GroupMessage[] = [{ message_id: this.id('msg'), author_ref: 'me', kind: 'human', text }]
      const blocks: GenUiBlock[] = []
      // 演示：消息里带「加班」时，被点到的成员今天的额度用完，编排进入 budget_exhausted（只给 mock 用，不进真实流程）
      if (/加班/.test(text)) {
        const who = members[0] ?? lead
        this.exhaustBot(who)
        st = reduceOrchestration(st, { type: 'budget_exhausted' }).state
        messages.push({ message_id: this.id('msg'), author_ref: who, kind: 'system', text: '今天的额度用完了，这次没发言。', notes: { budget_blocked: { bot_ref: who } } })
        this.orch.set(i.groupRef, st)
        return { messages, orchestration: this.orchView(i.groupRef), blocks }
      }
      // 含「分歧 / debate」时成员互相接话，直到撞上上限；否则 Lead 拆分 -> 成员答 -> Lead 收口
      const contentious = /分歧|争|debate/i.test(text)
      const plan = contentious
        ? Array.from({ length: 8 }, (_, n): [string, boolean] => [n === 0 ? lead : (members[(n - 1) % Math.max(members.length, 1)] ?? lead), false])
        : ([[lead, false], [members[0] ?? lead, false], [lead, true]] as Array<[string, boolean]>)
      for (const [author, closing] of plan) {
        const step = nextTurn(st, closing)
        if (!step.allowed) break // 第 cap+1 轮永远不会产生
        st = step.state
        messages.push({ message_id: this.id('msg'), author_ref: author, kind: 'bot', text: closing ? '收口：结论已记录。' : author === lead ? '我来拆分并点名相关成员。' : '收到，我来处理这一部分。' })
        if (step.needs_ruling) { blocks.push(rulingMatrix(text.slice(0, 80))); break }
      }
      if (parseRitualCommand(text)?.ritual === 'standup') blocks.push({ type: 'standup_digest', block_id: this.id('sd'), title: '站会', done: ['完成昨日待办'], in_progress: ['推进本周目标'], blocked: [] })
      this.orch.set(i.groupRef, st)
      return { messages, orchestration: this.orchView(i.groupRef), blocks }
    })
  }
  async postRuling(i: { groupRef: string; optionId: string; idempotencyKey: string }) {
    return this.once(`ruling:${i.idempotencyKey}`, () => {
      if (!['continue', 'adopt_lead', 'stop'].includes(i.optionId)) throw socialError('invalid_argument', '未知裁决选项。', 400)
      const step = reduceOrchestration(this.orchState(i.groupRef), { type: 'ruling' })
      if (!step.allowed) throw socialError('invalid_argument', '当前没有等待裁决的讨论。', 400)
      this.orch.set(i.groupRef, step.state)
      return this.orchView(i.groupRef)
    })
  }

  async serendipityTick(spaceRef: string): Promise<SerendipityResult> {
    const sp = this.space(spaceRef)
    if (sp.serendipity_enabled === false) return { spark: null, reason: 'paused' }
    const used = this.sparkUsed.get(spaceRef) ?? 0
    if (sp.daily_serendipity_budget_units <= 0 || used >= sp.daily_serendipity_budget_units) return { spark: null, reason: 'budget_zero' }
    const pair = serendipityPair(this.stages.get(spaceRef)!, sp.daily_serendipity_budget_units - used)
    if (!pair) return { spark: null, reason: 'no_idle_pair' }
    this.sparkUsed.set(spaceRef, used + 1)
    return { spark: { spark_id: this.id('spark'), bot_refs: [...pair], text: '咖啡机旁：两位聊起了彼此手头的难题，已写入晨报。' }, reason: 'created' }
  }

  // ---------------------------------------------------------------- 市场
  async setSerendipityEnabled(i: { spaceRef: string; enabled: boolean; revision?: number }) {
    const sp = this.space(i.spaceRef)
    if (i.revision !== undefined && sp.revision !== undefined && i.revision !== sp.revision) throw socialError('precondition_failed', '空间已被改动，请刷新后再试。', 412)
    sp.serendipity_enabled = i.enabled
    sp.revision = (sp.revision ?? 1) + 1
    return clone(sp)
  }
  async grantOvertime(i: { spaceRef: string; botRef: string; extraUnits: number; idempotencyKey: string }): Promise<OvertimeGrant> {
    return this.once(`overtime:${i.idempotencyKey}`, () => {
      const sp = this.space(i.spaceRef)
      if (!sp.roster.some((r) => r.bot_ref === i.botRef)) throw socialError('not_found', '没有这个成员。', 404)
      if (!Number.isInteger(i.extraUnits) || i.extraUnits < 1) throw socialError('invalid_argument', '加班额度需为正整数。', 400)
      const per = sp.roster.length ? Math.floor(sp.budget_pool.total_units / sp.roster.length) : 0
      const max = overtimeMax(per)
      const cur = this.overtime.get(i.botRef) ?? 0
      if (cur + i.extraUnits > max) throw socialError('overtime_cap_exceeded', '加班额度不能超过基础额度的 100%。', 409)
      this.overtime.set(i.botRef, cur + i.extraUnits)
      for (const g of sp.group_refs) { const o = this.orch.get(g); if (o?.state === 'budget_exhausted') this.orch.set(g, { ...o, state: 'idle' }) }
      this.spentOverride.set(i.botRef, this.spentOverride.get(i.botRef) ?? per)
      return { schema: 'assistant.overtime_grant.v1' as const, space_ref: i.spaceRef, bot_ref: i.botRef, day: new Date().toISOString().slice(0, 10), granted_units: i.extraUnits, overtime_units: cur + i.extraUnits, limit_units: per + cur + i.extraUnits, max_overtime_units: max, replayed: false }
    })
  }
  async completeMission(i: { missionId: string; evidence: CompletionEvidenceInput; idempotencyKey: string }) {
    return this.once(`complete:${i.idempotencyKey}`, () => {
      const m = this.missions.find((x) => x.mission_id === i.missionId)
      if (!m) throw socialError('not_found', '任务不存在。', 404)
      const problem = completionEvidenceProblem(i.evidence)
      if (problem === 'invalid_link') throw socialError('invalid_argument', '链接需为 http(s) 地址。', 400)
      if (problem) throw socialError(problem, '完成证据不完整。', 409)
      if (m.state === 'done') throw socialError('already_completed', '任务已经完成。', 409)
      const e = i.evidence
      m.state = 'done'
      m.completion_evidence = { ...(e.artifact_ref?.trim() ? { artifact_ref: e.artifact_ref.trim() } : {}), ...(e.link?.trim() ? { link: e.link.trim() } : {}), ...(e.note?.trim() ? { note: e.note.trim() } : {}), checklist_confirmed: true, at: new Date().toISOString() }
      return clone(m)
    })
  }
  /** 演示钩子：把某个 Bot 的今日额度标为用完（用于加班申请卡场景） */
  exhaustBot(botRef: string) {
    const sp = this.spaceOfBot(botRef)
    if (!sp) return
    const per = sp.roster.length ? Math.floor(sp.budget_pool.total_units / sp.roster.length) : 0
    this.spentOverride.set(botRef, per)
  }
  async listBlueprints() { return clone(this.blueprints) }
  async listOrgPacks() { return clone(this.packs) }
  async importManifest(i: { json: unknown; idempotencyKey: string }): Promise<ImportResult> {
    const raw = typeof i.json === 'string' ? safeJson(i.json) : i.json
    const kind = (raw as { kind?: unknown } | null)?.kind
    if (kind === 'bot_blueprint') {
      const r = parseBlueprint(raw)
      if (!r.ok) throw socialError('invalid_argument', r.reason, 400)
      if (!this.blueprints.some((b) => b.blueprint_id === r.value.blueprint_id)) this.blueprints.push(r.value)
      return { kind: 'bot_blueprint', blueprint: clone(r.value) }
    }
    if (kind === 'org_pack') {
      const r = parseOrgPack(raw)
      if (!r.ok) throw socialError('invalid_argument', r.reason, 400)
      if (!this.packs.some((p) => p.pack_id === r.value.pack_id)) this.packs.push(r.value)
      return { kind: 'org_pack', org_pack: clone(r.value) }
    }
    throw socialError('invalid_argument', 'kind: 必须是 bot_blueprint 或 org_pack', 400)
  }
  async tryout(i: { blueprint_id: string; prompt?: string }): Promise<TryoutPreview> {
    const bp = this.blueprints.find((b) => b.blueprint_id === i.blueprint_id)
    if (!bp) throw socialError('not_found', `blueprint ${i.blueprint_id} not found`, 404)
    const prompt = (i.prompt ?? '').trim()
    if (/\b(sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{12,})/.test(prompt)) throw socialError('invalid_argument', '试探问题里像是有密钥，已拦下。', 400)
    return {
      interview: [{ role: 'candidate', text: `我是${bp.name}（${bp.role_title}）。${bp.summary}${prompt ? ` 关于「${prompt.slice(0, 60)}」，我会先确认目标与验收标准，再给出方案。` : ''}` }],
      offer_defaults: { daily_budget_units: tierBudget(bp.model_tier), autonomy_ceiling: 1 },
      blueprint: clone(bp),
      style: { archetype: bp.archetype, tone: bp.tone, station_prop: bp.station_prop },
      animation_slots: ['typing', 'discussing', 'off_duty'],
      tool_plan: [...bp.skill_refs.map((x) => `技能 ${x}`), ...bp.connector_refs.map((x) => `连接器 ${x}（只读）`), '提案写入需你批准'],
      readiness: computeReadiness(bp, { skills: bp.skill_refs, mcp: [], connectors: AVAILABLE_CONNECTORS }),
      writes: 0, // 沙盒试用零写入：不动任何空间、预算与记忆
    }
  }
  async install(i: InstallInput): Promise<InstallResult> {
    const first = !this.idem.has(`install:${i.idempotencyKey}`)
    const installed: MockInstalledBot[] = []
    const res = this.once(`install:${i.idempotencyKey}`, () => {
      if (!isValidOfferBudget(i.daily_budget_units)) throw socialError('invalid_argument', '每日预算需是 1–1000 的整数。', 400)
      const sp = this.space(i.space_ref)
      if (i.target_group_ref !== undefined && !sp.group_refs.includes(i.target_group_ref)) throw socialError('invalid_argument', '目标群聊不在这个空间里。', 400)
      const bps = i.pack_id
        ? (this.packs.find((p) => p.pack_id === i.pack_id)?.blueprint_refs ?? []).map((r) => this.blueprints.find((b) => b.blueprint_id === r)).filter((b): b is BotBlueprint => Boolean(b))
        : this.blueprints.filter((b) => b.blueprint_id === i.blueprint_id)
      if (!bps.length) throw socialError('not_found', '蓝图或组织包不存在。', 404)
      const stage = this.stages.get(sp.space_ref)!
      const added: string[] = []
      for (const bp of bps) {
        let ref = `bot_${bp.blueprint_id.replace(/^bp_/, '')}`
        while (sp.roster.some((r) => r.bot_ref === ref)) ref += '_2'
        sp.roster.push({ bot_ref: ref, role_title: bp.role_title })
        stage.actors.push({ bot_ref: ref, zone: 'cozy_lounge', activity: 'idle', seat: { zone: 'cozy_lounge', index: stage.actors.filter((a) => a.zone === 'cozy_lounge').length } })
        added.push(ref)
        const g = this.genomeFor(ref)
        g.genome = { ...g.genome, compensation_guard: { ...g.genome.compensation_guard, daily_budget_units: i.daily_budget_units } }
        installed.push({ bot_ref: ref, display_name: bp.name, role_title: bp.role_title, job: SOUL_TO_JOB[bp.archetype] ?? 'custom', avatar_hue: bp.appearance?.palette.hue ?? hueOf(ref), appearance: clone(bp.appearance ?? defaultAppearance(hueOf(ref))), ...(i.target_group_ref ? { target_group_ref: i.target_group_ref } : {}) })
      }
      return { space: clone(sp), installed_bot_refs: added, replayed: false, ...(i.target_group_ref ? { target_group_ref: i.target_group_ref } : {}) }
    })
    emitMockMarketInstall(installed)
    return first ? res : { ...res, replayed: true }
  }

  // ---------------------------------------------------------------- 画布协作
  async proposeCanvas(i: { docRef: string; before: string; after: string; author_ref?: string }): Promise<CanvasCollab> {
    const prev = this.canvases.get(i.docRef)
    const revision = (prev?.canvas.revision ?? 0) + 1
    const canvas: CanvasCollab = {
      schema: 'assistant.canvas_collab.v1', canvas_ref: i.docRef, view: 'diff', revision, etag: `c${revision}`,
      hunks: diffBlocks(i.before, i.after, i.author_ref ?? 'bot_unknown'),
    }
    this.canvases.set(i.docRef, { before: i.before, canvas })
    return clone(canvas)
  }
  async decideHunk(i: { docRef: string; hunkId: string; status: 'accepted' | 'rejected'; reason?: string; ifMatch: string }): Promise<CanvasCollab> {
    const doc = this.canvases.get(i.docRef)
    if (!doc) throw socialError('not_found', `canvas ${i.docRef} not found`, 404)
    if (i.ifMatch !== doc.canvas.etag) throw socialError('revision_conflict', 'canvas revision changed', 409)
    if (!doc.canvas.hunks.some((h) => h.hunk_id === i.hunkId)) throw socialError('not_found', 'hunk not found', 404)
    const revision = doc.canvas.revision + 1
    doc.canvas = { ...doc.canvas, revision, etag: `c${revision}`, hunks: reduceHunk(doc.canvas.hunks, i.hunkId, i.status, i.reason) }
    if (i.status === 'rejected' && i.reason?.trim()) {
      // 拒绝理由进入口味飞轮：只生成「待确认」规则，不自动生效
      this.taste.push({ schema: 'assistant.taste.v1', rule_id: this.id('tr'), text: i.reason.trim().slice(0, 240), sensitivity: 'personal', source: 'canvas_reject', status: 'proposed' })
    }
    return clone(doc.canvas)
  }

  // ---------------------------------------------------------------- 任务 / 租约 / 节律 / 口味
  async createMission(i: { title: string; contributors?: Array<{ ref: string; kind: 'bot' | 'human'; role: string }>; deps?: string[]; idempotencyKey: string }) {
    return this.once(`mission:${i.idempotencyKey}`, () => {
      const title = i.title.trim().slice(0, 100)
      if (!title) throw socialError('invalid_argument', '任务标题不能为空。', 400)
      const m: Mission = { schema: 'assistant.mission.v1', mission_id: this.id('mission'), title, accountable_ref: 'me', contributors: i.contributors ?? [], view: 'kanban', state: 'open', deps: i.deps ?? [] }
      this.missions.push(m)
      return m
    })
  }
  async listMissions() { return clone(this.missions) }
  async createLease(i: { expires_in_s: number; max_uses: number; idempotencyKey: string }) {
    return this.once(`lease:${i.idempotencyKey}`, () => {
      if (!(i.expires_in_s > 0 && i.expires_in_s <= 86_400) || !(i.max_uses >= 1 && i.max_uses <= 100)) throw socialError('invalid_argument', '租约时长或次数超出范围。', 400)
      const lease: SessionApprovalLease = { expires_at: new Date(Date.now() + i.expires_in_s * 1000).toISOString(), max_uses: i.max_uses, used: 0, tier: 1, killed: false }
      this.leases.push(lease)
      return lease
    })
  }
  async killLeases() {
    const live = this.leases.filter((l) => !l.killed)
    for (const l of live) l.killed = true
    return { killed: live.length }
  }
  async getBrief(i: { spaceRef: string; kind: 'morning' | 'eod' }): Promise<RhythmBrief> {
    const sp = this.space(i.spaceRef)
    const base = clone(this.s.brief)
    if (sp.space_ref === base.space_ref && i.kind === 'morning') return base
    return {
      ...base, brief_id: `brief_${i.kind}_${sp.space_ref}`, kind: i.kind, space_ref: sp.space_ref,
      items: [{ item_id: 'i1', kind: i.kind === 'eod' ? 'note' : 'plan', text: i.kind === 'eod' ? `${sp.name}《昨日小记》：今天的事都有交代。` : `${sp.name}：今天从最紧的一件开始。`, sensitivity: 'public' }],
      sparks: [],
    }
  }
  async listTasteRules() { return clone(this.taste) }
  async createTasteRule(i: { text: string; sensitivity?: TasteRule['sensitivity']; idempotencyKey: string }) {
    return this.once(`taste:${i.idempotencyKey}`, () => {
      const text = i.text.trim().slice(0, 240)
      if (!text) throw socialError('invalid_argument', '偏好内容不能为空。', 400)
      const r: TasteRule = { schema: 'assistant.taste.v1', rule_id: this.id('tr'), text, sensitivity: i.sensitivity ?? 'personal', source: 'manual', status: 'active' }
      this.taste.push(r)
      return r
    })
  }
  async patchTasteRule(i: { ruleId: string; patch: { status?: TasteRule['status']; text?: string; promote_to_pinax?: boolean } }) {
    const r = this.taste.find((x) => x.rule_id === i.ruleId)
    if (!r) throw socialError('not_found', 'rule not found', 404)
    if (i.patch.status) r.status = i.patch.status
    if (i.patch.text?.trim()) r.text = i.patch.text.trim().slice(0, 240)
    if (i.patch.promote_to_pinax) r.pinax_promotion = { status: 'proposed' } // 只产出提案，写入 Pinax 仍需 Tier 2 批准
    return clone(r)
  }
  async extractPlaybook(i: { source_ref: string; source_kind: 'run' | 'group'; idempotencyKey: string }): Promise<PlaybookResult> {
    return this.once(`playbook:${i.idempotencyKey}`, () => ({ playbook_id: this.id('playbook'), title: `SOP：来自 ${i.source_ref}`, steps: ['澄清目标与验收标准', '拆分并认领子任务', '实现并自测', '提交验收'] }))
  }

  // ---------------------------------------------------------------- 小镇悬赏榜
  async submitBid(i: { spaceRef: string; bountyId: string; workshop_ref: string; pitch: string; estimated_units: number | null; idempotencyKey: string }) {
    return this.once(`bid:${i.idempotencyKey}`, () => {
      const sp = this.space(i.spaceRef)
      const b = sp.panels.bounty_board.find((x) => x.bounty_id === i.bountyId)
      const pitch = i.pitch.trim()
      if (!b) throw socialError('not_found', 'bounty not found', 404)
      if (b.status !== 'open') throw socialError('invalid_argument', '悬赏已揭榜。', 400)
      if (!pitch || [...pitch].length > BID_PITCH_MAX) throw socialError('invalid_argument', `竞标说明需为 1–${BID_PITCH_MAX} 字。`, 400)
      b.bids.push({ bid_id: this.id('bid'), workshop_ref: i.workshop_ref, pitch, estimated_units: i.estimated_units })
      return clone(sp)
    })
  }
  async pickBountyWinner(i: { spaceRef: string; bountyId: string; bidId: string; idempotencyKey: string }) {
    return this.once(`pick:${i.idempotencyKey}`, () => {
      const sp = this.space(i.spaceRef)
      const b = sp.panels.bounty_board.find((x) => x.bounty_id === i.bountyId)
      if (!b || !b.bids.some((x) => x.bid_id === i.bidId)) throw socialError('not_found', 'bounty or bid not found', 404)
      if (b.status !== 'open') throw socialError('invalid_argument', '悬赏已揭榜。', 400)
      b.status = 'picked'
      b.winner_bid_id = i.bidId
      const group_ref = `grp_crew_${b.bounty_id}`
      if (!sp.group_refs.includes(group_ref)) sp.group_refs.push(group_ref)
      this.orchState(group_ref)
      return { space: clone(sp), group_ref }
    })
  }

  // ---------------------------------------------------------------- V3 智核 Mock
  async listTemporalFacts(spaceRef: string) {
    this.space(spaceRef)
    return { facts: clone(this.temporalFacts.filter((f) => f.space_ref === spaceRef)), locked: false }
  }
  async admitTemporalFact(i: { spaceRef: string; topic: string; text: string; mode?: 'supersede' | 'contest'; idempotencyKey: string }) {
    return this.once(`v3fact:${i.idempotencyKey}`, () => {
      this.space(i.spaceRef)
      const now = new Date().toISOString()
      const peers = this.temporalFacts.filter((f) => f.space_ref === i.spaceRef && f.topic === i.topic && f.status !== 'superseded')
      const fact: TemporalFactView = {
        fact_ref: this.id('fact'),
        space_ref: i.spaceRef,
        topic: i.topic.trim() || 'general',
        status: i.mode === 'contest' && peers.length > 0 ? 'contested' : 'active',
        text: i.text.trim().slice(0, 500),
        valid_from: now,
      }
      if (fact.status === 'contested') {
        for (const p of peers) p.status = 'contested'
      } else {
        for (const p of peers) { p.status = 'superseded'; p.superseded_by = fact.fact_ref; p.valid_until = now }
      }
      this.temporalFacts.push(fact)
      const spaceFacts = this.temporalFacts.filter((f) => f.space_ref === i.spaceRef)
      return {
        fact: clone(fact),
        active: clone(spaceFacts.filter((f) => f.status === 'active')),
        contested: clone(spaceFacts.filter((f) => f.status === 'contested')),
      }
    })
  }
  async resolveTemporalFact(i: { spaceRef: string; factRef: string; decision: 'keep' | 'discard'; idempotencyKey: string }) {
    return this.once(`v3res:${i.idempotencyKey}`, () => {
      this.space(i.spaceRef)
      const target = this.temporalFacts.find((f) => f.space_ref === i.spaceRef && f.fact_ref === i.factRef)
      if (!target) throw socialError('not_found', 'fact not found', 404)
      const now = new Date().toISOString()
      if (i.decision === 'keep') {
        for (const p of this.temporalFacts) {
          if (p.space_ref === i.spaceRef && p.topic === target.topic && p.fact_ref !== target.fact_ref && p.status !== 'superseded') {
            p.status = 'superseded'; p.superseded_by = target.fact_ref; p.valid_until = now
          }
        }
        target.status = 'active'
      } else {
        target.status = 'superseded'; target.valid_until = now
        const rest = this.temporalFacts.filter((f) => f.space_ref === i.spaceRef && f.topic === target.topic && f.status === 'contested')
        if (rest.length === 1) rest[0]!.status = 'active'
      }
      const spaceFacts = this.temporalFacts.filter((f) => f.space_ref === i.spaceRef)
      return {
        resolved: clone(target),
        active: clone(spaceFacts.filter((f) => f.status === 'active')),
        contested: clone(spaceFacts.filter((f) => f.status === 'contested')),
      }
    })
  }
  async getContextPack(spaceRef: string): Promise<ContextPackView> {
    this.space(spaceRef)
    const active = this.temporalFacts.filter((f) => f.space_ref === spaceRef && f.status === 'active')
    const rules = this.taste.filter((t) => t.status === 'active').map((t) => t.text)
    const prompt = [`[space:${spaceRef}]`, ...active.map((f) => `fact(${f.topic}): ${f.text}`), ...rules.map((r) => `taste: ${r}`)].join('\n').slice(0, 2048)
    return {
      schema: 'assistant.context_pack.v1',
      space_ref: spaceRef,
      max_bytes: 2048,
      byte_length: new TextEncoder().encode(prompt).byteLength,
      active_facts: active.map((f) => ({ fact_ref: f.fact_ref, topic: f.topic, text: f.text, valid_from: f.valid_from })),
      taste_rules: rules,
      chemistry_notes: ['幕僚长 -> 产品策划: structured bullet summary (synergy=0.88)'],
      serialized_prompt: prompt,
    }
  }
  async listVerifications(_spaceRef?: string) { return clone(this.verifications) }
  async verifyMission(i: { missionId: string; authorRef: string; reviewerRef: string; groupRef?: string; checks: Record<VerifierCheckName, boolean>; notes?: string; idempotencyKey: string }) {
    return this.once(`v3vrf:${i.idempotencyKey}`, () => {
      if (i.authorRef === i.reviewerRef) throw socialError('invalid_argument', '作者不能自审盖章。', 400)
      const m = this.missions.find((x) => x.mission_id === i.missionId)
      if (!m) throw socialError('not_found', 'mission not found', 404)
      const prior = this.verifications.filter((v) => v.target_ref === i.missionId)
      const round = prior.length + 1
      const failed = (['citation', 'budget', 'consistency', 'taste'] as const).filter((k) => !i.checks[k])
      const verdict = failed.length === 0 ? 'verified' : round >= 2 ? 'needs_human' : 'rework'
      const rec: VerifierReceiptView = {
        receipt_ref: this.id('vrf'),
        target_kind: 'mission',
        target_ref: i.missionId,
        ...(i.groupRef ? { group_ref: i.groupRef } : {}),
        author_ref: i.authorRef,
        reviewer_ref: i.reviewerRef,
        round,
        checks: { ...i.checks },
        verdict,
        failed: [...failed],
        ...(i.notes ? { notes: i.notes } : {}),
        at: new Date().toISOString(),
      }
      this.verifications.push(rec)
      return { mission: clone(m), verification: clone(rec) }
    })
  }
  async listWatchers(spaceRef?: string) {
    return clone(spaceRef ? this.watcherEvents.filter((w) => w.space_ref === spaceRef) : this.watcherEvents)
  }
  async listBrowserCopilot(spaceRef?: string): Promise<BrowserCopilotSnapshot> {
    const takeovers = spaceRef ? this.takeovers.filter((t) => t.space_ref === spaceRef) : this.takeovers
    return { takeovers: clone(takeovers), playbooks: [], locked: false }
  }
  async resumeBrowserTakeover(i: { takeoverRef: string; idempotencyKey: string }) {
    return this.once(`v3tko:${i.idempotencyKey}`, () => {
      const tko = this.takeovers.find((t) => t.takeover_ref === i.takeoverRef)
      if (!tko) throw socialError('not_found', 'takeover not found', 404)
      tko.status = 'resumed'
      tko.resumed_at = new Date().toISOString()
      return clone(tko)
    })
  }
  async listGuestPasses(spaceRef?: string) {
    return clone(spaceRef ? this.guestPasses.filter((p) => p.space_ref === spaceRef) : this.guestPasses)
  }
  async issueGuestPass(i: { spaceRef: string; groupRef: string; guestLabel: string; maxTurns?: number; idempotencyKey: string }) {
    return this.once(`v3gp:${i.idempotencyKey}`, () => {
      const pass: GuestPassView = {
        pass_ref: this.id('gpass'),
        space_ref: i.spaceRef,
        group_ref: i.groupRef,
        guest_label: i.guestLabel.trim() || 'guest',
        autonomy_ceiling: 1,
        max_turns: i.maxTurns ?? 3,
        used_turns: 0,
        expires_at: new Date(Date.now() + 1800_000).toISOString(),
        revoked: false,
        status: 'active',
      }
      this.guestPasses.push(pass)
      return { pass: clone(pass), pass_token: `gp_mock_${pass.pass_ref}` }
    })
  }
  async revokeGuestPass(i: { passRef: string; idempotencyKey: string }) {
    return this.once(`v3gprev:${i.idempotencyKey}`, () => {
      const p = this.guestPasses.find((x) => x.pass_ref === i.passRef)
      if (!p) throw socialError('not_found', 'guest pass not found', 404)
      p.revoked = true
      p.status = 'revoked'
      return clone(p)
    })
  }
}

function safeJson(s: string): unknown {
  try { return JSON.parse(s) } catch { return null }
}
