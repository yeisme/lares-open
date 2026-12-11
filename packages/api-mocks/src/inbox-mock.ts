import type { OmnichannelInboxItem } from '@pa/contracts'
import {
  type BotLifecycle,
  type ResidentConfig,
  type BotLifecycleRow,
  type BotLifecycleList,
  type InboxKind,
  type InboxItem,
  type InboxList,
  type InboxMarkResult,
  type OmnichannelInboxAction,
  type OmnichannelInboxActionResult,
  type OmnichannelInboxQuery,
  type ServerNotice,
  type NoticeList,
  type TeamMemberVitals,
  type TeamOverviewRow,
  type RecommendCandidate,
  InboxApiError,
  type InboxTransport,
} from '@pa/api-client/inbox-api'
import { transportFailure, type TransportResult } from '@pa/api-client/transport-result'

const AGO = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

/** `?mode=mock` 专用的全渠道分诊演示条目，仅在显式 mock 模式下使用。 */
export function createMockOmnichannelInboxItems(now = Date.now()): OmnichannelInboxItem[] {
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  return [
    {
      id: 'mock_inbox_feishu_release',
      channel: 'feishu',
      sender: '产品发布群 · 林',
      subject: '今晚 22:00 发布窗口确认',
      preview: 'Wave 15 灰度比例从 10% 提到 50% 需要你拍板，群里 3 人在等回复。',
      status: 'unread',
      created_at: ago(6),
    },
    {
      id: 'mock_inbox_approval_purchase',
      channel: 'approval',
      sender: '飞书审批 · 采购',
      subject: '采购申请：2 台 Mac mini 构建机',
      preview: '申请人 王工 · 金额 ¥9,998 · 用途：CI 构建扩容，审批流停在你这一级。',
      status: 'unread',
      created_at: ago(18),
    },
    {
      id: 'mock_inbox_telegram_disk',
      channel: 'telegram',
      sender: '@ops_oncall',
      subject: 'prod-db-02 磁盘使用率 88%',
      preview: '/var/lib/postgresql 持续上涨，是否先清理 WAL 归档还是直接扩容？',
      status: 'unread',
      created_at: ago(32),
    },
    {
      id: 'mock_inbox_email_billing',
      channel: 'email',
      sender: 'billing@cloud.example.com',
      subject: '11 月云账单超出预算 18%',
      preview: 'GPU 实例费用环比上涨，附件里是按项目拆分的明细，建议核对闲置节点。',
      status: 'unread',
      created_at: ago(75),
    },
    {
      id: 'mock_inbox_email_csv',
      channel: 'email',
      sender: '客户成功 · 陈',
      subject: '客户反馈：导出 CSV 用 Excel 打开乱码',
      preview: '客户用 Excel 直接打开 UTF-8 文件出现乱码，问能否默认带 BOM。',
      status: 'snoozed',
      snooze_until: new Date(now + 2 * 60 * 60_000).toISOString(),
      created_at: ago(140),
    },
    {
      id: 'mock_inbox_feishu_design',
      channel: 'feishu',
      sender: '设计评审群',
      subject: '收件箱新版视觉稿已更新',
      preview: '按「先拍板、再分诊」重新排了分区，评论区可直接留意见。',
      status: 'settled',
      created_at: ago(260),
      linked_bot_ref: 'bot-steward',
    },
  ]
}

/** 演示：内存里一份收件箱 / 通知 / 三个生命周期状态的 Bot；写操作只改内存 */
export class MockInboxTransport implements InboxTransport {
  private steward: string | null = null
  private omnichannelItems: OmnichannelInboxItem[]
  constructor(opts: { omnichannelItems?: OmnichannelInboxItem[] } = {}) {
    this.omnichannelItems = opts.omnichannelItems ? opts.omnichannelItems.map((it) => ({ ...it })) : createMockOmnichannelInboxItems()
  }
  private items: InboxItem[] = [
    { item_id: 'run_result:run_demo_1', kind: 'run_result', title: '每日资讯整理完成', summary: '收录 12 条，3 条值得细看。', severity: 'success', read: false, needs_decision: false, bot_ref: 'bot_research_lead', run_ref: 'run_demo_1', url: '#/bots/bot/bot_research_lead', created_at: AGO(2) },
    { item_id: 'artifact:art_demo_1', kind: 'artifact', title: '分镜脚本 v3', summary: '短剧第 4 集分镜，24 个镜头。', severity: 'info', read: false, needs_decision: false, bot_ref: 'bot_research_lead', url: '#/assets', created_at: AGO(5) },
    { item_id: 'approval:apr_demo_1', kind: 'approval', title: '请求发送周报邮件', summary: '等你批准后才会发出。', severity: 'warning', read: false, needs_decision: true, url: '#/inbox', created_at: AGO(8) },
    { item_id: 'stage_gate:srun_mock_1:implement', kind: 'stage_gate', title: '研究小组：「实现」阶段等你批准', summary: '下一阶段需要 Tier 2 审批，等你确认。', severity: 'warning', read: false, needs_decision: true, team_ref: 'team_research_cell', staged_run_ref: 'srun_mock_1', url: '#/teams/team_research_cell/orchestration', created_at: AGO(3) },
    { item_id: 'check_failed:firing:rfr_mock_3', kind: 'check_failed', title: '每日资讯：检查没通过', summary: '例行任务的结果检查失败，已停在这里。', severity: 'warning', read: true, needs_decision: false, run_ref: 'run_demo_2', routine_ref: 'rtn_mock_daily_news', created_at: AGO(25) },
    { item_id: 'budget:team:team_research_cell:warning:1', kind: 'budget', title: '研究小组今日运行已用 80%', summary: '接近每天 10 次的上限。', severity: 'info', read: true, needs_decision: false, team_ref: 'team_research_cell', url: '#/teams/team_research_cell/queue', created_at: AGO(40) },
    { item_id: 'run_result:run_demo_2', kind: 'run_result', title: '素材归档失败', summary: '磁盘空间不足，已停止。', severity: 'critical', read: true, needs_decision: false, run_ref: 'run_demo_2', created_at: AGO(30) },
  ]
  private ns: ServerNotice[] = [
    { notification_id: 'ntf_demo_1', category: 'resident_result', severity: 'success', title: '常驻 Bot 有新结果', redacted_preview: '研究组长完成了一次巡检', bot_ref: 'bot_research_lead', url: '#/bots/bot/bot_research_lead?inbox=1', created_at: AGO(2), updated_at: AGO(2) },
    { notification_id: 'ntf_demo_2', category: 'bot_lifecycle', severity: 'warning', title: '有 Bot 长期没用了', redacted_preview: '本地 CLI 会话已 16 天没有活动，可以归档', created_at: AGO(20), updated_at: AGO(20) },
  ]
  private bots: BotLifecycleRow[] = [
    { bot_ref: 'bot_hermes_steward', display_name: '日常管家', job: 'chief_of_staff', runtime_ref: 'rt_pa_native', resident: { enabled: true, interval_minutes: 30, prompt: '晨间简报与到期提醒', updated_at: AGO(72) }, archived_at: null, last_active_at: AGO(1), lifecycle: 'active', success_rate: 0.95, runs_30d: 63 },
    { bot_ref: 'bot_research_lead', display_name: '研究组长', job: 'research', runtime_ref: 'rt_pa_native', resident: { enabled: true, interval_minutes: 60, prompt: '巡检今天的资讯', updated_at: AGO(48) }, archived_at: null, last_active_at: AGO(2), lifecycle: 'active', success_rate: 0.92, runs_30d: 41 },
    { bot_ref: 'bot_drama_writer', display_name: '剧本助手', job: 'custom', runtime_ref: 'rt_pa_native', resident: null, archived_at: null, last_active_at: AGO(1), lifecycle: 'active', success_rate: 0.88, runs_30d: 27 },
    { bot_ref: 'bot_media_producer', display_name: '制作助手', job: 'custom', runtime_ref: 'rt_pa_native', resident: null, archived_at: null, last_active_at: AGO(96), lifecycle: 'idle', success_rate: 0.7, runs_30d: 9 },
    { bot_ref: 'bot_pinax_archivist', display_name: '归档助手', job: 'archivist', runtime_ref: 'rt_pa_native', resident: null, archived_at: null, last_active_at: AGO(30), lifecycle: 'idle', success_rate: 0.81, runs_30d: 18 },
    { bot_ref: 'bot_external_cli_guard', display_name: '本地 CLI 会话', job: 'custom', runtime_ref: 'rt_pa_native', resident: null, archived_at: null, last_active_at: AGO(24 * 16), lifecycle: 'stale', success_rate: 0.4, runs_30d: 1 },
  ]

  private view(): InboxList {
    const by_kind: Partial<Record<InboxKind, number>> = {}
    for (const i of this.items) if (!i.read) by_kind[i.kind] = (by_kind[i.kind] ?? 0) + 1
    return { items: this.items.map((i) => ({ ...i })), unread: this.items.filter((i) => !i.read).length, by_kind, total: this.items.length }
  }
  private row(ref: string) {
    const b = this.bots.find((x) => x.bot_ref === ref)
    if (!b) throw new InboxApiError(404, 'not_found', 'Bot 不存在。')
    return b
  }

  async setStewardBot(botRef: string | null) {
    this.steward = botRef
    return { steward_bot_ref: botRef }
  }
  async stewardBotRef() {
    return this.steward
  }
  async inbox(q: { state?: 'unread' | 'all'; kind?: InboxKind; limit?: number } = {}) {
    const v = this.view()
    const items = v.items.filter((i) => (q.state !== 'unread' || !i.read) && (!q.kind || i.kind === q.kind)).slice(0, q.limit ?? 100)
    return { ...v, items }
  }
  async markInbox(i: { itemIds?: string[]; all?: boolean; read?: boolean }): Promise<InboxMarkResult> {
    const read = i.read !== false
    let marked = 0
    const skipped: InboxMarkResult['skipped'] = []
    for (const it of this.items) {
      if (!i.all && !i.itemIds?.includes(it.item_id)) continue
      if (it.needs_decision) {
        skipped.push({ item_id: it.item_id, reason: 'needs_decision' })
        continue
      }
      if (it.read !== read) marked += 1
      it.read = read
    }
    return { marked, skipped }
  }
  async notices(q: { unreadOnly?: boolean; limit?: number } = {}): Promise<NoticeList> {
    const list = this.ns.filter((n) => !q.unreadOnly || !n.read_at).slice(0, q.limit ?? 100)
    return { notices: list.map((n) => ({ ...n })), unread: this.ns.filter((n) => !n.read_at).length, total: this.ns.length }
  }
  async markNotices(i: { ids?: string[]; all?: boolean; read?: boolean }) {
    let marked = 0
    for (const n of this.ns) {
      if (!i.all && !i.ids?.includes(n.notification_id)) continue
      if (i.read === false) delete n.read_at
      else if (!n.read_at) (n.read_at = new Date().toISOString(), (marked += 1))
    }
    return { marked }
  }
  async setResident(botRef: string, patch: Partial<Pick<ResidentConfig, 'enabled' | 'interval_minutes' | 'prompt'>>) {
    const b = this.row(botRef)
    if (b.archived_at) throw new InboxApiError(409, 'bot_archived', '这个 Bot 已归档。')
    const interval = patch.interval_minutes ?? b.resident?.interval_minutes ?? 60
    if (interval < 5 || interval > 10080) throw new InboxApiError(400, 'invalid_argument', '间隔需在 5 分钟到 7 天之间。')
    b.resident = { enabled: false, prompt: '', ...b.resident, ...patch, interval_minutes: interval, updated_at: new Date().toISOString() }
  }
  async removeResident(botRef: string) {
    this.row(botRef).resident = null
  }
  async runResidentNow(botRef: string) {
    const b = this.row(botRef)
    if (!b.resident) throw new InboxApiError(409, 'resident_not_configured', '还没有设为常驻。')
    b.last_active_at = new Date().toISOString()
    b.lifecycle = 'active'
    return { run_ref: `run_mock_${Date.now()}` }
  }
  async archiveBot(botRef: string) {
    const b = this.row(botRef)
    if (this.steward === botRef) throw new InboxApiError(409, 'steward_bot_in_use', '它是主管家，先换一个主管家。')
    b.archived_at = new Date().toISOString()
    b.lifecycle = 'archived'
    if (b.resident) b.resident = { ...b.resident, enabled: false }
  }
  async restoreBot(botRef: string) {
    const b = this.row(botRef)
    b.archived_at = null
    b.lifecycle = 'idle'
  }
  async botLifecycle(q: { lifecycle?: BotLifecycle; sort?: 'activity' | 'success' | 'name' } = {}): Promise<BotLifecycleList> {
    const rows = this.bots.filter((b) => !q.lifecycle || b.lifecycle === q.lifecycle).map((b) => ({ ...b }))
    const counts: Record<BotLifecycle, number> = { active: 0, idle: 0, stale: 0, archived: 0 }
    for (const b of this.bots) counts[b.lifecycle] += 1
    return { bots: rows, counts }
  }
  async teamsOverview(): Promise<TeamOverviewRow[]> {
    const vit = (ref: string, role: string): TeamMemberVitals => {
      const b = this.row(ref)
      return { member_ref: b.bot_ref, kind: 'bot', role, lifecycle: b.lifecycle, last_active_at: b.last_active_at, success_rate: b.success_rate }
    }
    const team = (team_ref: string, display_name: string, roles: [string, string][]): TeamOverviewRow => {
      const member_vitals = roles.map(([ref, role]) => vit(ref, role))
      const rates = member_vitals.map((m) => m.success_rate).filter((x): x is number => typeof x === 'number')
      return {
        team_ref,
        display_name,
        state: 'active',
        members: roles.map(([ref, role]) => ({ member_ref: ref, role })),
        member_vitals,
        health: {
          active_members: member_vitals.filter((m) => m.lifecycle === 'active').length,
          stale_members: member_vitals.filter((m) => m.lifecycle === 'stale').length,
          avg_success_rate: rates.length ? rates.reduce((x, y) => x + y, 0) / rates.length : null,
          last_active_at: member_vitals[0]?.last_active_at ?? null,
        },
      }
    }
    return [
      team('team_drama_studio', '产品发布编队', [['bot_drama_writer', 'lead'], ['bot_media_producer', 'member'], ['bot_pinax_archivist', 'reviewer']]),
      team('team_daily_steward', '日常管家', [['bot_hermes_steward', 'lead'], ['bot_pinax_archivist', 'member']]),
      team('team_research_cell', '研究小组', [['bot_research_lead', 'lead'], ['bot_external_cli_guard', 'member']]),
    ]
  }
  async recommend(q: { role?: string; q?: string; limit?: number }): Promise<RecommendCandidate[]> {
    const needle = q.q?.toLowerCase()
    return this.bots
      .filter((b) => b.lifecycle !== 'archived' && (!needle || `${b.job ?? ''} ${b.display_name}`.toLowerCase().includes(needle)))
      .map((b) => ({ bot_ref: b.bot_ref, display_name: b.display_name, job: b.job, score: (b.success_rate ?? 0) * 0.4 + (b.lifecycle === 'active' ? 0.4 : 0), reasons: b.success_rate !== null && b.success_rate >= 0.8 ? [`成功率 ${Math.round(b.success_rate * 100)}%`] : [], lifecycle: b.lifecycle, success_rate: b.success_rate }))
      .sort((x, y) => y.score - x.score)
      .slice(0, q.limit ?? 5)
  }
  async fetchOmnichannelInbox(q: OmnichannelInboxQuery = {}): Promise<TransportResult<OmnichannelInboxItem[]>> {
    const filtered = this.omnichannelItems
      .filter((it) => (!q.channel || it.channel === q.channel) && (!q.status || it.status === q.status))
      .slice(0, q.limit ?? this.omnichannelItems.length)
      .map((it) => ({ ...it }))
    return { ok: true, data: filtered }
  }
  async postInboxAction<T = OmnichannelInboxActionResult>(
    id: string,
    action: OmnichannelInboxAction,
    body: Record<string, unknown> = {},
  ): Promise<TransportResult<T>> {
    const item = this.omnichannelItems.find((it) => it.id === id)
    if (!item) {
      return transportFailure({
        tone: 'error',
        code: 'not_found',
        message: '收件箱条目不存在。',
        http_status: 404,
      })
    }
    if (action === 'settle') {
      item.status = 'settled'
      delete item.snooze_until
    } else if (action === 'snooze') {
      const rawUntil = typeof body.snooze_until === 'string' ? body.snooze_until : typeof body.until === 'string' ? body.until : ''
      const parsed = rawUntil ? Date.parse(rawUntil) : Date.now() + 2 * 60 * 60 * 1000
      if (!Number.isFinite(parsed)) {
        return transportFailure({
          tone: 'error',
          code: 'invalid_argument',
          message: '延后时间格式无效。',
          http_status: 400,
        })
      }
      item.status = 'snoozed'
      item.snooze_until = new Date(parsed).toISOString()
    } else if (action === 'reply') {
      const text = typeof body.text === 'string' ? body.text.trim() : typeof body.body === 'string' ? body.body.trim() : ''
      if (!text) {
        return transportFailure({
          tone: 'error',
          code: 'invalid_argument',
          message: '回复内容不能为空。',
          http_status: 400,
        })
      }
      item.status = 'settled'
      delete item.snooze_until
    } else if (action === 'convert-to-task') {
      item.linked_task_ref = item.linked_task_ref ?? `todo_${item.id}`
    } else if (action === 'dispatch-agent') {
      const botRef = typeof body.bot_ref === 'string' ? body.bot_ref.trim() : typeof body.agent_ref === 'string' ? body.agent_ref.trim() : ''
      if (!botRef) {
        return transportFailure({
          tone: 'error',
          code: 'invalid_argument',
          message: '缺少目标 Bot 引用。',
          http_status: 400,
        })
      }
      item.linked_bot_ref = botRef
    }
    return { ok: true, data: { item: { ...item } } as T }
  }
}
