import { type BriefDeliveryItem } from '@pa/contracts'
import {
  type StewardSettings,
  type StewardSpend,
  type StewardBrief,
  type StewardAcceptanceRow,
  type StewardAcceptance,
  type StewardOverview,
  type StewardSettingsPatch,
  type StewardTestResult,
  StewardApiError,
  type StewardTransport,
} from '@pa/api-client/steward-api'

/** 演示 / mock 模式：内存里的一份设置，模型「开启」后测试连接与晨报都给固定结果，不碰网络 */
export class MockStewardTransport implements StewardTransport {
  private key?: string
  private verifiedAt: string | null = null
  private briefs_: StewardBrief[] = []
  private s: StewardSettings = {
    schema: 'lares.steward_settings.v1',
    enabled: false,
    ready: false,
    base_url: '',
    model: '',
    api_key_set: false,
    api_key_source: 'none',
    daily_token_budget: 50000,
    brief_enabled: true,
    brief_time: '08:30',
    timezone: 'Asia/Shanghai',
    nudges_enabled: true,
    revision: 0,
    updated_at: '2026-11-12T00:00:00Z',
  }
  private spend: StewardSpend = { day: '2026-11-12', used_tokens: 0, reserved_tokens: 0, unknown_tokens: 0, calls: 0, estimated_calls: 0, unknown_calls: 0, failed_calls: 0, budget_tokens: 50000, remaining_tokens: 50000 }

  private view(): StewardOverview {
    const remaining = Math.max(0, this.s.daily_token_budget - this.spend.used_tokens - this.spend.unknown_tokens)
    return {
      schema: 'lares.steward.v1',
      settings: { ...this.s },
      steward_bot_ref: this.s.steward_bot_ref ?? null,
      spend_today: { ...this.spend, budget_tokens: this.s.daily_token_budget, remaining_tokens: remaining },
      latest_brief: this.briefs_[0] ?? null,
      live_ready: Boolean(this.s.ready && remaining > 0),
      last_verified_at: this.verifiedAt,
      budget_remaining_tokens: this.s.daily_token_budget > 0 ? remaining : null,
      budget_has_unknown: this.spend.unknown_tokens > 0 || this.spend.unknown_calls > 0,
    }
  }

  async overview() {
    return this.view()
  }

  async updateSettings(patch: StewardSettingsPatch, expectedRevision: number) {
    if (expectedRevision !== this.s.revision) throw new StewardApiError(409, 'revision_conflict', '设置在别处改过了，刷新后再试。')
    const { api_key, ...rest } = patch
    if (api_key !== undefined) this.key = api_key || undefined
    const next = { ...this.s, ...rest }
    if (next.base_url && !/^https?:\/\//.test(next.base_url)) throw new StewardApiError(400, 'invalid_argument', 'base_url must be http(s).')
    if (next.enabled && (!next.base_url || !next.model || !this.key)) throw new StewardApiError(400, 'model_not_configured', '打开模型需要地址、模型名和密钥。')
    this.s = {
      ...next,
      api_key_set: Boolean(this.key),
      api_key_source: this.key ? 'settings' : 'none',
      ...(this.key ? { api_key_hint: `…${this.key.slice(-4)}` } : { api_key_hint: undefined }),
      ready: Boolean(next.enabled && next.base_url && next.model && this.key),
      revision: this.s.revision + 1,
    }
    return this.view()
  }

  async test(): Promise<StewardTestResult> {
    if (!this.s.base_url || !this.s.model || !this.key) return { ok: false, code: 'model_not_configured', message: '先填好地址、模型和密钥。', spend_today: this.view().spend_today }
    this.spend = { ...this.spend, used_tokens: this.spend.used_tokens + 24, calls: this.spend.calls + 1 }
    this.verifiedAt = '2026-11-14T08:00:00Z'
    const v = this.view()
    return {
      ok: true,
      message: '连接正常。',
      latency_ms: 420,
      reply_preview: '在的',
      verified_at: this.verifiedAt,
      live_ready: v.live_ready,
      last_verified_at: v.last_verified_at,
      budget_remaining_tokens: v.budget_remaining_tokens,
      budget_has_unknown: v.budget_has_unknown,
      spend_today: v.spend_today,
    }
  }

  /** 演示：七天里有送达、没送达、未知；审计只从 11-09 起有记录，更早的外部写入是未知 */
  async acceptance(days = 7): Promise<StewardAcceptance> {
    const budget = this.s.daily_token_budget
    const used = this.spend.used_tokens
    const mk = (date: string, delivered: boolean | null, spend: StewardAcceptanceRow['spend'], writes: number | null): StewardAcceptanceRow => ({ date, brief_delivered: delivered, spend, unapproved_external_writes: writes })
    const sp = (u: number, unknown = 0) => ({ used_tokens: u, budget_tokens: budget, unknown_tokens: unknown, unknown_count: unknown ? 1 : 0 })
    const rows = [
      mk('2026-11-06', null, null, null),
      mk('2026-11-07', false, sp(0), null),
      mk('2026-11-08', null, sp(0), null),
      mk('2026-11-09', true, sp(610), 0),
      mk('2026-11-10', true, sp(0), 0),
      mk('2026-11-11', true, sp(610, 300), 0),
      mk('2026-11-12', this.briefs_.length > 0 ? true : false, sp(used), 0),
    ].slice(-days)
    return { schema: 'lares.steward_acceptance.v1', days, audit_coverage_since: '2026-11-09', rows, generated_at: new Date().toISOString() }
  }

  /** 演示：前两天各有一份已发的晨报（一份模型、一份模板），今天的靠「现在生成」 */
  async briefs(limit = 7) {
    const mk = (day: string, model: boolean): StewardBrief => ({
      schema: 'lares.steward_brief.v1',
      brief_ref: `brief_${day}_1`,
      day,
      trigger: 'scheduled',
      source: model ? 'model' : 'template',
      ...(model ? { model: 'deepseek-chat', usage: { prompt_tokens: 520, completion_tokens: 90, total_tokens: 610 } } : { fallback_reason: 'model_off' }),
      text: '早上好，这是当天的简报。',
      facts: { overdue: [], due_today: [], high_priority: [], open_todos: 4, approvals_pending: 0, needs_you: 0, runs_completed_24h: 2, runs_failed_24h: 0 },
      message_ref: `msg_${day}`,
      delivered: true,
      channels: ['chat'],
      created_at: `${day}T00:30:00Z`,
    })
    return [...this.briefs_, mk('2026-11-11', true), mk('2026-11-10', false)].slice(0, limit)
  }

  /** 单测辅助：模拟晨报异步外部通道投递回执回写（仅 sent 计入 channels，全量记入 delivery）。 */
  setMockBriefDelivery(briefRef: string, delivery: BriefDeliveryItem[]): void {
    const idx = this.briefs_.findIndex((b) => b.brief_ref === briefRef)
    if (idx < 0) return
    const cur = this.briefs_[idx]!
    const channels = [...cur.channels]
    for (const d of delivery) {
      if (d.status === 'sent' && !channels.includes(d.channel)) channels.push(d.channel)
    }
    this.briefs_[idx] = { ...cur, channels, delivery: delivery.map((d) => ({ ...d })) }
  }

  async generateBrief(idempotencyKey: string) {
    const prior = this.briefs_.find((b) => b.message_ref === idempotencyKey)
    if (prior) return { ...this.view(), brief: prior, replayed: true }
    const model = this.s.ready
    if (model) this.spend = { ...this.spend, used_tokens: this.spend.used_tokens + 640, calls: this.spend.calls + 1 }
    const brief: StewardBrief = {
      schema: 'lares.steward_brief.v1',
      brief_ref: `brief_2026-11-12_${this.briefs_.length + 1}`,
      day: '2026-11-12',
      trigger: 'manual',
      source: model ? 'model' : 'template',
      ...(model ? { model: this.s.model, usage: { prompt_tokens: 560, completion_tokens: 80, total_tokens: 640 } } : { fallback_reason: 'model_off' }),
      text: model
        ? '早上好。今天最要紧的是 10:00 前交周报；另外有 1 项审批等了 5 小时。其余 4 项待办不急。'
        : '早上好，这是今天的简报。\n今天到期 1 项：「交周报」（11/12 10:00）。\n有 1 项等你批准，最早的已经等了 5 小时。',
      facts: {
        overdue: [],
        due_today: [{ todo_ref: 'todo_demo_report', title: '交周报', due_at: '2026-11-12T02:00:00Z' }],
        high_priority: [],
        open_todos: 5,
        approvals_pending: 1,
        oldest_approval_hours: 5,
        needs_you: 1,
        runs_completed_24h: 3,
        runs_failed_24h: 0,
      },
      message_ref: idempotencyKey,
      delivered: true,
      channels: ['chat'],
      created_at: new Date().toISOString(),
    }
    this.briefs_.unshift(brief)
    return { ...this.view(), brief, replayed: false }
  }
}
