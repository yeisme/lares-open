import type {
  Routine,
  RoutineFireResponse,
  RoutineFiring,
  RoutineFiringList,
  RoutineList,
  RoutinePatch,
  RoutinePreview,
  RoutineRotateTokenResponse,
  RoutineTrigger,
} from '@pa/contracts'
import { ROUTINE_SCHEMA } from '@pa/contracts'
import { REPLACE_RESIDENT_FIELD, type RoutineCreateInput, RoutinesApiError, type RoutinesTransport } from '@pa/api-client/routines-api'


// ------------------------------------------------------------------ 演示（仅 ?mode=mock）

const MOCK_AT = (iso: string) => iso
const MOCK_CREATED = '2026-11-01T08:00:00.000Z'

/**
 * 演示用的极简 cron 展开：只支持 `* | n | a,b | a-b | *\/n` 五段，按本机时区逐分钟扫描 8 天。
 * 真实解析与时区/夏令时只在服务端，这里仅为演示预览，不要当作权威。
 */
function mockCronFires(expr: string, from: number, count: number): string[] | string {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== 5) return 'cron 需要 5 段：分 时 日 月 周'
  const ranges: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]]
  const sets: Array<Set<number>> = []
  for (const [i, p] of parts.entries()) {
    const [lo, hi] = ranges[i]!
    const s = new Set<number>()
    for (const piece of p.split(',')) {
      const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(piece)
      if (!m) return `第 ${i + 1} 段「${p}」写法不对`
      const step = m[2] ? Number(m[2]) : 1
      if (step < 1) return `第 ${i + 1} 段步长不对`
      let a = lo
      let b = hi
      if (m[1] !== '*') {
        const [x, y] = m[1]!.split('-')
        a = Number(x)
        b = y === undefined ? (m[2] ? hi : a) : Number(y)
      }
      if (a < lo || b > hi || a > b) return `第 ${i + 1} 段超出范围`
      for (let v = a; v <= b; v += step) s.add(i === 4 && v === 7 ? 0 : v)
    }
    sets.push(s)
  }
  const out: string[] = []
  const t = new Date(from)
  t.setSeconds(0, 0)
  for (let n = 0; n < 8 * 24 * 60 && out.length < count; n++) {
    t.setMinutes(t.getMinutes() + 1)
    if (sets[0]!.has(t.getMinutes()) && sets[1]!.has(t.getHours()) && sets[2]!.has(t.getDate()) && sets[3]!.has(t.getMonth() + 1) && sets[4]!.has(t.getDay())) out.push(t.toISOString())
  }
  return out
}

export class MockRoutinesTransport implements RoutinesTransport {
  private seq = 0
  private rows: Routine[]
  private fired = new Map<string, RoutineFiring[]>()

  constructor(private readonly now: () => number = Date.now) {
    const base = (r: Partial<Routine> & Pick<Routine, 'routine_ref' | 'display_name' | 'prompt' | 'target' | 'triggers'>): Routine => ({
      schema: ROUTINE_SCHEMA,
      state: 'active',
      overlap: 'skip',
      missed: 'catch_up_once',
      max_fires_per_hour: 4,
      source: 'routine',
      revision: 1,
      created_at: MOCK_CREATED,
      updated_at: MOCK_CREATED,
      ...r,
    })
    this.rows = [
      base({ routine_ref: 'rtn_mock_daily_news', display_name: '（演示）每日资讯整理', prompt: '巡检今天的资讯，整理出 3 条值得细看的要点。', target: { kind: 'bot', ref: 'bot_research_lead' }, triggers: [{ kind: 'cron', expr: '0 9 * * 1-5', timezone: 'Asia/Shanghai' }] }),
      base({ routine_ref: 'rtn_mock_team_weekly', display_name: '（演示）团队周报', prompt: '汇总本周进展，生成周报草稿。', target: { kind: 'team', ref: 'team_drama_studio' }, triggers: [{ kind: 'cron', expr: '0 17 * * 5', timezone: 'Asia/Shanghai' }], overlap: 'queue', state: 'paused' }),
      base({ routine_ref: 'rtn_resident_bot_hermes_steward', display_name: '日常管家 · 常驻', prompt: '晨间简报与到期提醒', target: { kind: 'bot', ref: 'bot_hermes_steward' }, triggers: [{ kind: 'cron', expr: '*/30 * * * *', timezone: 'Asia/Shanghai' }], source: 'resident' }),
    ]
    this.fired.set('rtn_mock_daily_news', [
      { firing_ref: 'rfr_mock_1', routine_ref: 'rtn_mock_daily_news', trigger_kind: 'cron', slot_key: 'mock-slot-1', decision: 'fired', outcome: 'session_ended', run_ref: 'run_demo_1', fired_at: MOCK_AT('2026-11-25T01:00:00.000Z'), finished_at: MOCK_AT('2026-11-25T01:04:00.000Z') },
      { firing_ref: 'rfr_mock_2', routine_ref: 'rtn_mock_daily_news', trigger_kind: 'cron', slot_key: 'mock-slot-2', decision: 'skipped_overlap', reason: '上一次还在跑', fired_at: MOCK_AT('2026-11-24T01:00:00.000Z') },
      { firing_ref: 'rfr_mock_3', routine_ref: 'rtn_mock_daily_news', trigger_kind: 'cron', slot_key: 'mock-slot-3', decision: 'fired', outcome: 'failed', run_ref: 'run_demo_2', reason: '磁盘空间不足', fired_at: MOCK_AT('2026-11-23T01:00:00.000Z'), finished_at: MOCK_AT('2026-11-23T01:01:00.000Z') },
    ])
  }

  private find(ref: string) {
    const r = this.rows.find((x) => x.routine_ref === ref)
    if (!r) throw new RoutinesApiError(404, 'not_found', '例行任务不存在。')
    return r
  }
  private writable(ref: string) {
    const r = this.find(ref)
    if (r.source === 'resident') throw new RoutinesApiError(409, 'resident_readonly', '常驻任务是只读的，请到 Bot 设置里改。')
    return r
  }
  private view(r: Routine): Routine {
    const next = r.state === 'active' ? this.nextFire(r) : undefined
    const last = this.fired.get(r.routine_ref)?.[0]
    const { next_fire_at: _n, last_firing: _l, ...rest } = r
    return { ...rest, triggers: r.triggers.map((t) => ({ ...t })), target: { ...r.target }, ...(next ? { next_fire_at: next } : {}), ...(last ? { last_firing: { ...last } } : {}) }
  }
  private nextFire(r: Routine): string | undefined {
    const times: string[] = []
    for (const t of r.triggers) {
      if (t.kind === 'once' && Date.parse(t.at) > this.now()) times.push(t.at)
      if (t.kind === 'cron') {
        const f = mockCronFires(t.expr, this.now(), 1)
        if (Array.isArray(f) && f[0]) times.push(f[0])
      }
    }
    return times.sort()[0]
  }
  private record(ref: string, f: Omit<RoutineFiring, 'firing_ref' | 'routine_ref' | 'slot_key' | 'fired_at'>): RoutineFiring {
    this.seq += 1
    const row: RoutineFiring = { firing_ref: `rfr_mock_new_${this.seq}`, routine_ref: ref, slot_key: `mock-manual-${this.seq}`, fired_at: new Date(this.now()).toISOString(), ...f }
    this.fired.set(ref, [row, ...(this.fired.get(ref) ?? [])])
    return row
  }

  async list(): Promise<RoutineList> {
    const items = this.rows.map((r) => this.view(r))
    return { items, total: items.length }
  }
  async get(ref: string) {
    return this.view(this.find(ref))
  }
  private readonly createKeys = new Map<string, string>()
  async create(input: RoutineCreateInput, opts: { idempotencyKey?: string } = {}) {
    const replay = opts.idempotencyKey ? this.rows.find((r) => r.routine_ref === this.createKeys.get(opts.idempotencyKey!)) : undefined
    if (replay) return this.view(replay)
    this.seq += 1
    const iso = new Date(this.now()).toISOString()
    const row: Routine = {
      schema: ROUTINE_SCHEMA,
      routine_ref: `rtn_mock_new_${this.seq}`,
      display_name: input.display_name,
      prompt: input.prompt,
      target: { ...input.target },
      triggers: input.triggers.map((t) => (t.kind === 'webhook' ? { kind: 'webhook', token_hint: '' } : t)),
      state: input.state ?? 'active',
      overlap: input.overlap ?? 'skip',
      missed: input.missed ?? 'catch_up_once',
      max_fires_per_hour: input.max_fires_per_hour ?? 4,
      source: 'routine',
      revision: 1,
      created_at: iso,
      updated_at: iso,
    }
    if (input[REPLACE_RESIDENT_FIELD]) this.rows = this.rows.filter((r) => !(r.source === 'resident' && r.target.ref === input.target.ref))
    this.rows.push(row)
    if (opts.idempotencyKey) this.createKeys.set(opts.idempotencyKey, row.routine_ref)
    return this.view(row)
  }
  async patch(ref: string, patch: RoutinePatch, revision: number) {
    const r = this.writable(ref)
    if (r.revision !== revision) throw new RoutinesApiError(409, 'revision_conflict', '别处已经改过这条例行，请刷新后再改。')
    // 令牌尾号归服务端所有：webhook 还在就保留，删掉就清空
    const hint = r.triggers.find((t) => t.kind === 'webhook')
    const triggers = patch.triggers?.map((t): RoutineTrigger => (t.kind === 'webhook' ? { kind: 'webhook', token_hint: hint?.kind === 'webhook' ? hint.token_hint : '' } : t))
    Object.assign(r, patch, triggers ? { triggers } : {}, { revision: r.revision + 1, updated_at: new Date(this.now()).toISOString() })
    return this.view(r)
  }
  async rotateToken(ref: string): Promise<RoutineRotateTokenResponse> {
    const r = this.writable(ref)
    if (!r.triggers.some((t) => t.kind === 'webhook')) throw new RoutinesApiError(409, 'webhook_trigger_required', '先加上 Webhook 触发再生成令牌。')
    this.seq += 1
    const token = `rtk_mock${this.seq}${Math.random().toString(36).slice(2, 10)}`
    r.triggers = r.triggers.map((t) => (t.kind === 'webhook' ? { kind: 'webhook', token_hint: token.slice(-4) } : t))
    r.revision += 1
    return { token }
  }
  async remove(ref: string) {
    this.writable(ref)
    this.rows = this.rows.filter((r) => r.routine_ref !== ref)
    this.fired.delete(ref)
  }
  async runNow(ref: string): Promise<RoutineFireResponse> {
    const r = this.writable(ref)
    const f = this.record(r.routine_ref, { trigger_kind: 'manual', decision: 'fired', outcome: 'running', run_ref: `run_mock_${this.seq + 1}` })
    return { firing_ref: f.firing_ref, decision: f.decision, ...(f.run_ref ? { run_ref: f.run_ref } : {}) }
  }
  async pause(ref: string) {
    const r = this.writable(ref)
    r.state = 'paused'
    r.revision += 1
    return this.view(r)
  }
  async resume(ref: string) {
    const r = this.writable(ref)
    r.state = 'active'
    r.revision += 1
    return this.view(r)
  }
  async firings(ref: string, q: { limit?: number } = {}): Promise<RoutineFiringList> {
    this.find(ref)
    const all = this.fired.get(ref) ?? []
    return { items: all.slice(0, q.limit ?? 50).map((f) => ({ ...f })), total: all.length }
  }
  async preview(trigger: RoutineTrigger): Promise<RoutinePreview> {
    if (trigger.kind === 'once') {
      const t = Date.parse(trigger.at)
      if (!Number.isFinite(t)) return { next_fires: [], error: '时间格式不对。' }
      return t > this.now() ? { next_fires: [new Date(t).toISOString()] } : { next_fires: [], error: '这个时间已经过去了。' }
    }
    if (trigger.kind !== 'cron') return { next_fires: [], error: '这种触发方式没有固定时间。' }
    const f = mockCronFires(trigger.expr, this.now(), 5)
    return typeof f === 'string' ? { next_fires: [], error: f } : { next_fires: f }
  }
}
