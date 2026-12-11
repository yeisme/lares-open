import {
  type AssistantEvent,
  type BotAppearance,
  type BotFallbackPolicy,
  type BotFallbackStep,
  type BotJob,
  type BotModelTier,
  type BotProfileItem,
  type ChatEventType,
  type ChatMessageItem,
  type CommandStatus,
  type UiSnapshot,
  APPEARANCE_LIMITS,
  BOT_JOBS,
  BOT_MODEL_TIERS,
  normalizeChatMessage,
  parseAppearance,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import { type ChatThreadKind, type ChatThreadRef, type ChatPage, JOB_LABEL_ZH } from '@pa/api-client/bot-hub'

/**
 * Mock Bot 会话中心（assistant.bot_hub.v1）。种子会话与后端 `src/bot-hub-seed.ts` 保持一致；
 * 模拟回复只改会话与投递状态，绝不改 Run / Goal。
 */

/** 示例外观，与后端 `src/bot-hub-seed.ts` 的 SEED_APPEARANCE 一致 */
const SEED_APPEARANCE: Record<string, unknown> = {
  bot_hermes_steward: {
    v: 1,
    body: { head: 'round', torso: 'capsule', limbs: 'stub', ears: 'cat', size: 1, proportions: { head: 1.05, torso: 1, arm: 1 } },
    palette: { hue: 168, accent_hue: 38, tone: 'pastel' },
    face: { eyes: 'arcs', mouth: 'smile' },
    accessories: ['headset'],
    posture: 'seated',
    actions: [
      {
        id: 'act_hello',
        name: '挥手致意',
        duration_ms: 1400,
        loop: false,
        tracks: [
          { joint: 'arm_r', channel: 'rz', keys: [[0, 0], [0.25, 2.4], [1, 0]] },
          { joint: 'forearm_r', channel: 'rz', keys: [[0, 0], [0.35, 0.5], [0.55, -0.4], [0.75, 0.5], [1, 0]] },
          { joint: 'head', channel: 'rz', keys: [[0, 0], [0.4, -0.15], [1, 0]] },
        ],
      },
    ],
    bindings: { done: 'act_hello' },
  },
  bot_pinax_archivist: {
    v: 1,
    body: { head: 'box', torso: 'pear', limbs: 'long', ears: 'none', size: 1.05, proportions: { head: 0.95, torso: 1.1, arm: 1 } },
    palette: { hue: 262, accent_hue: 200, tone: 'matte' },
    face: { eyes: 'dots', mouth: 'line' },
    accessories: ['glasses', 'scarf'],
    posture: 'standing',
    actions: [],
    bindings: { idle: 'think' },
  },
  // 外观换成导入的 GLB（mock-media/bot-blocky.glb），自带片段绑到状态
  bot_external_cli_guard: {
    v: 1,
    body: { head: 'box', torso: 'box', limbs: 'stub' },
    palette: { hue: 350, accent_hue: 42 },
    face: { eyes: 'dots' },
    model_ref: 'art_seed_model_blocky',
    bindings: { done: 'clip:Wave', idle: 'clip:Nod' },
  },
}

/**
 * 提交的外观是否原样被解析器接受：提交里出现的每个值都必须原样留在解析结果里（解析器钳过、丢过就说明越界），
 * 与控制面整体拒绝的语义一致。关键帧按时刻排序后再比；解析器补的默认字段和不认识的多余字段不算。
 */
function covers(input: unknown, parsed: unknown): boolean {
  if (Array.isArray(input)) {
    if (!Array.isArray(parsed) || input.length !== parsed.length) return false
    const items = input.every((k) => Array.isArray(k) && k.length === 2 && typeof k[0] === 'number') ? [...input].sort((a, b) => a[0] - b[0]) : input
    return items.every((v, i) => covers(v, parsed[i]))
  }
  if (typeof input === 'object' && input !== null) {
    if (typeof parsed !== 'object' || parsed === null) return false
    const p = parsed as Record<string, unknown>
    return Object.entries(input).every(([k, v]) => !(k in p) || covers(v, p[k]))
  }
  return input === parsed || (typeof input === 'string' && typeof parsed === 'string' && input.trim() === parsed)
}

type SeedMessage =
  | { at: string; from: 'user'; text: string }
  | { at: string; from: 'bot'; text: string; bot?: string }
  | { at: string; from: 'system'; event: Exclude<ChatEventType, 'unsupported'>; text: string; refs?: Record<string, string> }

const BOT_PROFILE: Record<string, { job: BotJob; hue: number; editable: boolean }> = {
  bot_hermes_steward: { job: 'chief_of_staff', hue: 168, editable: true },
  bot_pinax_archivist: { job: 'archivist', hue: 262, editable: true },
  bot_research_lead: { job: 'research', hue: 214, editable: true },
  bot_external_cli_guard: { job: 'custom', hue: 350, editable: false },
  bot_drama_writer: { job: 'custom', hue: 28, editable: true },
  bot_media_producer: { job: 'custom', hue: 300, editable: true },
}

const BOT_THREADS: Record<string, SeedMessage[]> = {
  bot_drama_writer: [
    { at: '2026-11-08T01:36:00Z', from: 'user', text: '第 4 集分镜今天要出，先把前 24 个镜头排出来。' },
    { at: '2026-11-08T01:36:40Z', from: 'bot', text: '收到，我按场景拆三段，配音和剪辑交给制作助手并行。' },
    { at: '2026-11-08T01:40:00Z', from: 'system', event: 'run_started', text: '开始拆分短剧第 4 集。', refs: { run_ref: 'run_drama_lead_01', goal_ref: 'goal_drama_ep4', team_ref: 'team_drama_studio' } },
    { at: '2026-11-08T02:05:00Z', from: 'bot', text: '分镜写到第 17 个镜头了，台词里有两处需要你定语气。' },
  ],
  bot_media_producer: [
    { at: '2026-11-08T01:50:00Z', from: 'bot', text: '配音合成需要先确认角色音色，确认后我马上开跑。' },
    { at: '2026-11-08T01:51:00Z', from: 'system', event: 'approval_requested', text: '想用合成音色「少年-清朗」生成配音，等你批准。', refs: { run_ref: 'run_drama_voice_03', goal_ref: 'goal_drama_ep4', team_ref: 'team_drama_studio' } },
  ],
  bot_hermes_steward: [
    { at: '2026-11-07T23:40:00Z', from: 'user', text: '明天上午帮我盯一下周报，别又拖到下午。' },
    { at: '2026-11-07T23:40:20Z', from: 'bot', text: '好，我把周报放进明早的第一优先级，10 点前没动静我会提醒你。' },
    { at: '2026-11-08T01:30:00Z', from: 'system', event: 'run_started', text: '开始对账本周运行数据，准备周报材料。', refs: { run_ref: 'run_lead_01', goal_ref: 'goal_weekly_ops_01' } },
    { at: '2026-11-08T01:52:00Z', from: 'bot', text: '材料基本齐了，就差评审纪要那一条，发出去之前得你点头。' },
    { at: '2026-11-08T01:53:00Z', from: 'system', event: 'approval_requested', text: '想向架构评审群发《双仓边界纪要》，等你批准。', refs: { approval_ref: 'pai_tier2_msg_01', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:05:00Z', from: 'user', text: '先放着，我看完纪要再说。' },
    { at: '2026-11-08T02:05:30Z', from: 'bot', text: '行，我不会动它。你看完告诉我一声。' },
  ],
  bot_pinax_archivist: [
    { at: '2026-11-07T20:10:00Z', from: 'bot', text: '昨晚的会议记录我归好档了，一共 6 条，其中 2 条标成了待确认。' },
    { at: '2026-11-07T20:12:00Z', from: 'user', text: '待确认的是哪两条？' },
    { at: '2026-11-07T20:12:40Z', from: 'bot', text: '一条是 Android 前台服务的清单，一条是周三走查的会议室，来源里写得不太清楚。' },
    { at: '2026-11-08T01:38:00Z', from: 'system', event: 'memory_updated', text: '更新了记忆：你偏好把走查类会议放在下午 3 点。', refs: { goal_ref: 'goal_schedule_sync_03' } },
    { at: '2026-11-08T01:40:00Z', from: 'bot', text: '这条我先当提案存着，你确认之后才算数。' },
  ],
  bot_research_lead: [
    { at: '2026-11-08T01:58:00Z', from: 'user', text: '把近两周 Pinax 里和评审相关的笔记梳理一下，要带来源。' },
    { at: '2026-11-08T01:58:40Z', from: 'bot', text: '收到，我拆成两路：一路查会议纪要，一路查私密分区。' },
    { at: '2026-11-08T02:01:00Z', from: 'system', event: 'run_started', text: '开始拆分「Pinax 笔记复盘」。', refs: { run_ref: 'run_team_lead_04', goal_ref: 'goal_pinax_review_02', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:02:30Z', from: 'system', event: 'handoff', text: '把私密笔记那一路交给了 researcher，正在等你批准读取权限。', refs: { run_ref: 'run_sub_research_06', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:07:30Z', from: 'bot', text: '会议纪要那路已经出了一版，私密分区还卡在审批上。' },
  ],
}

const TEAM_THREADS: Record<string, SeedMessage[]> = {
  team_drama_studio: [
    { at: '2026-11-08T01:30:00Z', from: 'user', text: '第 4 集今晚要出粗剪，大家分头推进，卡住的在这里说。' },
    { at: '2026-11-08T01:41:00Z', from: 'system', event: 'dispatched', text: '已派给剧本助手：「短剧第 4 集」。', refs: { run_ref: 'run_drama_lead_01', goal_ref: 'goal_drama_ep4', team_ref: 'team_drama_studio', bot_ref: 'bot_drama_writer' } },
    { at: '2026-11-08T01:52:00Z', from: 'bot', bot: 'bot_media_producer', text: '配音等你确认音色，粗剪排在配音之后。' },
    { at: '2026-11-08T02:05:00Z', from: 'bot', bot: 'bot_drama_writer', text: '分镜 17/24，预计半小时后出完。' },
  ],
  team_daily_steward: [
    { at: '2026-11-07T09:00:00Z', from: 'user', text: '今天的日程和提醒大家对一下，有冲突就在这里说。' },
    { at: '2026-11-07T09:01:00Z', from: 'bot', bot: 'bot_hermes_steward', text: '我看了一遍，15:00 的走查和另一场会撞了，我先标出来。' },
    { at: '2026-11-07T09:03:00Z', from: 'system', event: 'handoff', text: '把冲突的会议交给归档助手核对来源。', refs: { bot_ref: 'bot_pinax_archivist', team_ref: 'team_daily_steward' } },
    { at: '2026-11-07T09:10:00Z', from: 'bot', bot: 'bot_pinax_archivist', text: '核对完了，是旧纪要里的时间没更新，实际不冲突。' },
    { at: '2026-11-08T01:38:00Z', from: 'system', event: 'memory_updated', text: '归档助手记下了新的会议偏好（待你确认）。', refs: { bot_ref: 'bot_pinax_archivist', team_ref: 'team_daily_steward' } },
    { at: '2026-11-08T01:40:00Z', from: 'bot', bot: 'bot_hermes_steward', text: '周报今天上午我来推，评审群那条消息等你批。' },
  ],
  team_research_cell: [
    { at: '2026-11-05T14:00:00Z', from: 'system', event: 'member_added', text: '研究小组组长建组，两位 researcher 加入。', refs: { bot_ref: 'bot_research_lead', team_ref: 'team_research_cell' } },
    { at: '2026-11-08T02:00:00Z', from: 'user', text: '这次复盘要快，今天内给我一个带来源的结论。' },
    { at: '2026-11-08T02:00:40Z', from: 'bot', bot: 'bot_research_lead', text: '明白，我现在就拆。' },
    { at: '2026-11-08T02:01:00Z', from: 'system', event: 'dispatched', text: '已派给研究小组组长：「整理架构评审纪要」。', refs: { run_ref: 'run_team_lead_04', goal_ref: 'goal_pinax_review_02', team_ref: 'team_research_cell', bot_ref: 'bot_research_lead' } },
    { at: '2026-11-08T02:02:00Z', from: 'system', event: 'handoff', text: '正在询问 researcher：近两周的会议纪要…', refs: { run_ref: 'run_sub_research_05', team_ref: 'team_research_cell', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:02:30Z', from: 'system', event: 'subagent_spawned', text: '又派生一个子任务，去读私密笔记分区。', refs: { run_ref: 'run_sub_research_06', team_ref: 'team_research_cell', goal_ref: 'goal_pinax_review_02' } },
    { at: '2026-11-08T02:08:00Z', from: 'system', event: 'approval_requested', text: '私密分区读取需要你批准后才能继续。', refs: { approval_ref: 'pai_tier2_msg_01', run_ref: 'run_sub_research_06', team_ref: 'team_research_cell' } },
  ],
}

export const MOCK_BOT_LIMITS = { max_bots: 50, max_message_chars: 4000 } as const
export const MOCK_REPLY_DELAY_MS = 800

function fail(code: string, message: string, recovery = 'refresh_snapshot'): never {
  throw new TransportClientError({
    code: code as never,
    message,
    retryable: false,
    recovery,
    correlation_id: `corr_mock_${code}`,
  })
}

const threadKey = (t: ChatThreadRef) => `${t.kind}:${t.ref}`

function chatPreview(body: string): string {
  return body.length > 140 ? `${body.slice(0, 139)}…` : body
}

const REPLY_LINES = {
  bot: (s: string) => [`收到，我先看一下「${s}」，有结果就回你。`, `好的，「${s}」我记下了，先去核对一下。`, '明白，这件事我来跟，稍后在这里告诉你进展。'],
  team: (s: string) => [`我是组长，「${s}」我来拆给大家，进展会在群里同步。`, '收到，我先排一下谁来做，稍后回你。'],
}

const ATTACHED_LINES = (s: string) => [`给你做了一份初稿，先看看是不是你要的。`, `「${s}」的初稿在这里，有问题直接说。`, '整理好了，附件在下面。']

export class MockBotHub {
  private threads = new Map<string, ChatMessageItem[]>()
  private ledger = new Map<string, { digest: string; ref: string }>()
  private timers = new Set<ReturnType<typeof setTimeout>>()
  /** 还没回复的用户消息 → 回复计时器；改写据此判断「还在排队」 */
  private pending = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<(event: AssistantEvent) => void>()
  private counter = 0

  /** 模拟回复的附件来源（assistant.run_artifacts.v1）：返回成果 ref，没有就不附 */
  replyAttachment?: (text: string, thread: ChatThreadRef, botRef: string) => string | undefined

  constructor(readonly enabled: boolean) {}

  /** 给快照里的 Bot 补上 hub 字段并灌入种子会话；未启用时原样返回（旧控制面形态）。 */
  seed(
    snapshot: UiSnapshot,
    attachments: { kind: ChatThreadKind; ref: string; at: string; bot: string; body: string; refs: string[] }[] = [],
  ): UiSnapshot {
    this.dispose()
    this.threads.clear()
    this.ledger.clear()
    if (!this.enabled) return snapshot
    const leadOf = (teamRef: string) => snapshot.agent_teams?.find((t) => t.team_ref === teamRef)?.lead_bot_ref
    const seedThread = (kind: ChatThreadKind, ref: string, items: SeedMessage[]) => {
      items.forEach((m, i) => {
        const base = { message_ref: `msg_seed_${ref}_${i + 1}`, created_at: m.at }
        if (m.from === 'user') {
          this.append({ kind, ref }, { ...base, author: { kind: 'user' }, kind: 'text', body: m.text, delivery_state: 'delivered' })
        } else if (m.from === 'bot') {
          const botRef = m.bot ?? (kind === 'team' ? leadOf(ref) : ref) ?? ref
          this.append({ kind, ref }, { ...base, author: { kind: 'bot', ref: botRef }, kind: 'text', body: m.text })
        } else {
          this.append(
            { kind, ref },
            { ...base, author: { kind: 'system' }, kind: 'event', body: m.text, event: { type: m.event, refs: { ...m.refs } } },
          )
        }
      })
    }
    for (const [ref, items] of Object.entries(BOT_THREADS)) {
      if (snapshot.bots.some((b) => b.bot_ref === ref)) seedThread('bot', ref, items)
    }
    for (const [ref, items] of Object.entries(TEAM_THREADS)) {
      if (snapshot.agent_teams?.some((t) => t.team_ref === ref)) seedThread('team', ref, items)
    }
    for (const a of attachments) {
      if (!this.threads.has(threadKey(a))) continue
      this.append(a, {
        message_ref: `msg_seed_${a.ref}_att_${a.refs[0]}`,
        created_at: a.at,
        author: { kind: 'bot', ref: a.bot },
        kind: 'text',
        body: a.body,
        attachments: a.refs,
      })
    }
    return {
      ...snapshot,
      bots: snapshot.bots.map((b) => {
        const profile = BOT_PROFILE[b.bot_ref]
        const decorated: BotProfileItem = profile
          ? {
              ...b,
              job: profile.job,
              avatar_hue: profile.hue,
              revision: 1,
              editable: profile.editable,
              ...(SEED_APPEARANCE[b.bot_ref] ? { appearance: parseAppearance(SEED_APPEARANCE[b.bot_ref], profile.hue) } : {}),
            }
          : { ...b, job: 'custom', avatar_hue: 30, revision: 1, editable: true }
        return this.withLastMessage(decorated)
      }),
    }
  }

  subscribe(listener: (event: AssistantEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose(): void {
    for (const t of this.timers) clearTimeout(t)
    this.timers.clear()
    this.pending.clear()
  }

  hasThread(thread: ChatThreadRef): boolean {
    return this.threads.has(threadKey(thread))
  }

  list(thread: ChatThreadRef, afterSeq = 0, limit = 100): ChatPage {
    const all = this.threads.get(threadKey(thread)) ?? []
    const rest = all.filter((m) => m.seq > afterSeq)
    const messages = rest.slice(0, Math.min(limit, 200))
    return {
      messages: structuredClone(messages),
      nextAfterSeq: messages.length ? messages[messages.length - 1].seq : afterSeq,
      hasMore: rest.length > messages.length,
    }
  }

  /** 用户发言：先存为 queued；约 800ms 后由 Bot（编队里是 lead）回复并标 delivered。回复不是完成。 */
  postUser(
    snapshot: UiSnapshot,
    thread: ChatThreadRef,
    body: string,
    idempotencyKey: string,
    onSnapshot: (next: UiSnapshot) => void,
    /** 已由调用方校验归属的成果引用；titleOf 用来在回复里点名附件 */
    refs: { attachments?: string[]; titleOf?: (ref: string) => string | undefined; editedFrom?: string } = {},
  ): { message: ChatMessageItem; snapshot: UiSnapshot } {
    const text = body.trim()
    if (!text || text.length > MOCK_BOT_LIMITS.max_message_chars) fail('invalid_argument', 'Message body is empty or too long.')
    const attachments = refs.attachments ?? []
    // 与控制面一致：摘要包含附件引用，同 key 换附件算冲突
    const digest = attachments.length ? `${text}\u0000${attachments.join(',')}` : text
    const replay = this.ledger.get(`msg:${idempotencyKey}`)
    if (replay) {
      if (replay.digest !== digest) fail('idempotency_conflict', 'Same key with a different message body.')
      const existing = (this.threads.get(threadKey(thread)) ?? []).find((m) => m.message_ref === replay.ref)
      if (existing) return { message: structuredClone(existing), snapshot }
    }
    const message = this.append(thread, {
      message_ref: `msg_${(++this.counter).toString(36)}_${Date.now().toString(36)}`,
      created_at: new Date().toISOString(),
      author: { kind: 'user' },
      kind: 'text',
      body: text,
      delivery_state: 'queued',
      ...(attachments.length ? { attachments } : {}),
      ...(refs.editedFrom ? { edited_from: refs.editedFrom } : {}),
    })
    this.ledger.set(`msg:${idempotencyKey}`, { digest, ref: message.message_ref })
    this.emitPosted(thread, message)
    const next = this.touchBots(snapshot, thread)

    const replyBot = thread.kind === 'bot' ? thread.ref : snapshot.agent_teams?.find((t) => t.team_ref === thread.ref)?.lead_bot_ref
    if (replyBot) {
      const timer = setTimeout(() => {
        this.timers.delete(timer)
        this.pending.delete(message.message_ref)
        message.delivery_state = 'delivered'
        const snippet = text.length > 20 ? `${text.slice(0, 20)}…` : text
        const attached = this.replyAttachment?.(text, thread, replyBot)
        const lines = attached ? ATTACHED_LINES(snippet) : REPLY_LINES[thread.kind](snippet)
        const cited = attachments[0] ? refs.titleOf?.(attachments[0]) : undefined
        const reply = this.append(thread, {
          message_ref: `msg_${(++this.counter).toString(36)}_${Date.now().toString(36)}`,
          created_at: new Date().toISOString(),
          author: { kind: 'bot', ref: replyBot },
          kind: 'text',
          body: cited
            ? `看了你附带的「${cited}」${attachments.length > 1 ? `等 ${attachments.length} 份` : ''}，我按它来处理「${snippet}」。`
            : lines[message.seq % lines.length],
          ...(attached ? { attachments: [attached] } : {}),
        })
        this.emit('chat.message_delivered', thread, { message_ref: message.message_ref, seq: message.seq, delivery_state: 'delivered' })
        this.emitPosted(thread, reply)
        onSnapshot(this.touchBots(next, thread))
      }, MOCK_REPLY_DELAY_MS)
      this.timers.add(timer)
      this.pending.set(message.message_ref, timer)
    }
    return { message: structuredClone(message), snapshot: next }
  }

  /** 与控制面同语义：只改最后一条、还没被回复的用户消息；旧消息撤回，新消息带 edited_from 重新排队 */
  editUser(
    snapshot: UiSnapshot,
    thread: ChatThreadRef,
    input: { messageRef: string; body: string; expectedSeq?: number; idempotencyKey: string },
    onSnapshot: (next: UiSnapshot) => void,
  ): { message: ChatMessageItem; snapshot: UiSnapshot; replayed: boolean } {
    const replay = this.ledger.get(`edit:${input.idempotencyKey}`)
    const digest = `${input.messageRef}\u0000${input.body.trim()}`
    if (replay) {
      if (replay.digest !== digest) fail('idempotency_conflict', 'Same key with a different edit.')
      const existing = (this.threads.get(threadKey(thread)) ?? []).find((m) => m.message_ref === replay.ref)
      if (existing) return { message: structuredClone(existing), snapshot, replayed: true }
    }
    const list = this.threads.get(threadKey(thread)) ?? []
    if (input.expectedSeq !== undefined && list.length && list[list.length - 1].seq !== input.expectedSeq) {
      fail('thread_changed', 'The thread has new messages; refresh before editing.', 'fetch_latest_and_repreview')
    }
    const target = list.find((m) => m.message_ref === input.messageRef)
    if (!target) fail('not_found', 'Message not found.')
    const lastUser = [...list].reverse().find((m) => m.author.kind === 'user' && m.kind === 'text' && !m.retracted)
    if (target !== lastUser) fail('not_latest_user_message', 'Only the latest user message can be edited.')
    const timer = this.pending.get(target.message_ref)
    if (!timer) fail('message_already_dispatched', 'The message has already been picked up; send a follow-up instead.')
    clearTimeout(timer)
    this.timers.delete(timer)
    this.pending.delete(target.message_ref)
    this.retract(thread, target)
    const res = this.postUser(snapshot, thread, input.body, `edit:${input.idempotencyKey}`, onSnapshot, {
      ...(target.attachments?.length ? { attachments: target.attachments } : {}),
      editedFrom: target.message_ref,
    })
    this.ledger.set(`edit:${input.idempotencyKey}`, { digest, ref: res.message.message_ref })
    return { ...res, replayed: false }
  }

  /** 线程空闲时撤回这条 Bot 回复，约 800ms 后重答一条 */
  regenerate(
    snapshot: UiSnapshot,
    thread: ChatThreadRef,
    input: { messageRef: string; idempotencyKey: string },
    onSnapshot: (next: UiSnapshot) => void,
  ): { turnRef: string; retractedMessageRef: string; snapshot: UiSnapshot; replayed: boolean } {
    const replay = this.ledger.get(`regen:${input.idempotencyKey}`)
    if (replay) {
      if (replay.digest !== input.messageRef) fail('idempotency_conflict', 'Same key with a different message.')
      return { turnRef: replay.ref, retractedMessageRef: input.messageRef, snapshot, replayed: true }
    }
    const list = this.threads.get(threadKey(thread)) ?? []
    const index = list.findIndex((m) => m.message_ref === input.messageRef)
    const target = list[index]
    if (!target) fail('not_found', 'Message not found.')
    if (target.author.kind !== 'bot' || target.kind !== 'text' || target.retracted) fail('invalid_argument', 'Only a bot text reply can be regenerated.')
    const prompt = list.slice(0, index).reverse().find((m) => m.author.kind === 'user' && m.kind === 'text' && !m.retracted)
    if (!prompt) fail('no_prompt', 'There is no user message before this reply to answer again.')
    if (list.some((m) => this.pending.has(m.message_ref))) fail('run_active', 'Wait for the current turn to finish before regenerating.', 'wait_for_turn')
    const author = target.author
    this.retract(thread, target)
    const turnRef = `turn_${(++this.counter).toString(36)}_${Date.now().toString(36)}`
    this.ledger.set(`regen:${input.idempotencyKey}`, { digest: input.messageRef, ref: turnRef })
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      this.pending.delete(turnRef)
      const snippet = prompt.body.length > 20 ? `${prompt.body.slice(0, 20)}…` : prompt.body
      const reply = this.append(thread, {
        message_ref: `msg_${(++this.counter).toString(36)}_${Date.now().toString(36)}`,
        created_at: new Date().toISOString(),
        author,
        kind: 'text',
        body: `换个说法：关于「${snippet}」，我重新整理了一遍，有不对的地方直接指出来。`,
      })
      this.emitPosted(thread, reply)
      onSnapshot(this.touchBots(snapshot, thread))
    }, MOCK_REPLY_DELAY_MS)
    this.timers.add(timer)
    this.pending.set(turnRef, timer)
    return { turnRef, retractedMessageRef: target.message_ref, snapshot: this.touchBots(snapshot, thread), replayed: false }
  }

  /** v1 只分叉 Bot 线程：克隆 Bot 外观与职责，复制截至这条消息的文字往来 */
  fork(
    snapshot: UiSnapshot,
    input: { botRef: string; fromMessageRef: string; displayName?: string; idempotencyKey: string },
  ): { bot: BotProfileItem; snapshot: UiSnapshot; replayed: boolean } {
    const source = snapshot.bots.find((b) => b.bot_ref === input.botRef)
    if (!source) fail('not_found', 'Bot not found.')
    const name = (input.displayName?.trim() || `${source.display_name}（分叉）`).slice(0, 80)
    const digest = `${input.fromMessageRef}\u0000${name}`
    const replay = this.ledger.get(`fork:${input.idempotencyKey}`)
    if (replay) {
      if (replay.digest !== digest) fail('idempotency_conflict', 'Same key with a different fork.')
      const bot = snapshot.bots.find((b) => b.bot_ref === replay.ref)
      if (bot) return { bot, snapshot, replayed: true }
    }
    const list = this.threads.get(threadKey({ kind: 'bot', ref: input.botRef })) ?? []
    const index = list.findIndex((m) => m.message_ref === input.fromMessageRef)
    if (index < 0) fail('not_found', 'Message not found.')
    if (snapshot.bots.length >= MOCK_BOT_LIMITS.max_bots) fail('bot_limit_reached', 'Bot limit reached.')
    const at = new Date().toISOString()
    const ref = `bot_fork_${(++this.counter).toString(36)}${Date.now().toString(36).slice(-4)}`
    const bot: BotProfileItem = {
      ...source,
      bot_ref: ref,
      display_name: name,
      canonical_chat_ref: `chat_${ref}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: `从「${source.display_name}」的对话分叉。`,
      updated_at: at,
      revision: 1,
      editable: true,
      forked_from: { bot_ref: source.bot_ref, message_ref: input.fromMessageRef, at },
    }
    delete bot.last_message
    this.threads.set(threadKey({ kind: 'bot', ref }), [])
    list.slice(0, index + 1).forEach((m, i) => {
      if (m.kind !== 'text' || m.retracted) return
      this.append({ kind: 'bot', ref }, {
        message_ref: `msg_${ref}_${i + 1}`,
        created_at: m.created_at,
        author: m.author.kind === 'bot' ? { kind: 'bot', ref } : { ...m.author },
        kind: 'text',
        body: m.body,
        ...(m.author.kind === 'user' ? { delivery_state: 'delivered' as const } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      })
    })
    this.ledger.set(`fork:${input.idempotencyKey}`, { digest, ref })
    this.emit('bot.created', { kind: 'bot', ref }, { forked_from: source.bot_ref })
    const decorated = this.withLastMessage(bot)
    return { bot: decorated, snapshot: { ...snapshot, bots: [...snapshot.bots, decorated] }, replayed: false }
  }

  private retract(thread: ChatThreadRef, message: ChatMessageItem) {
    message.retracted = { original_preview: chatPreview(message.body), replaced_at: new Date().toISOString() }
    this.emit('chat.message_retracted', thread, { message_ref: message.message_ref, seq: message.seq })
  }

  /** 成果贴回会话（脚本结束时）：Bot 文本或系统事件行，都带附件 */
  postAttachments(
    thread: ChatThreadRef,
    author: { kind: 'bot'; ref: string } | { kind: 'system' },
    body: string,
    attachments: string[],
    event?: { type: Exclude<ChatEventType, 'unsupported'>; refs: Record<string, string> },
  ): void {
    if (!this.enabled || !this.threads.has(threadKey(thread))) return
    const message = this.append(thread, {
      message_ref: `msg_${(++this.counter).toString(36)}_${Date.now().toString(36)}`,
      created_at: new Date().toISOString(),
      author,
      kind: event ? 'event' : 'text',
      body,
      ...(event ? { event } : {}),
      attachments,
    })
    this.emitPosted(thread, message)
  }

  /** 控制面联动消息（派发、派生、成员、暂停…）。 */
  postEvent(thread: ChatThreadRef, type: Exclude<ChatEventType, 'unsupported'>, body: string, refs: Record<string, string>): void {
    if (!this.enabled) return
    const message = this.append(thread, {
      message_ref: `msg_${(++this.counter).toString(36)}_${Date.now().toString(36)}`,
      created_at: new Date().toISOString(),
      author: { kind: 'system' },
      kind: 'event',
      body,
      event: { type, refs },
    })
    this.emitPosted(thread, message)
  }

  createBot(
    snapshot: UiSnapshot,
    input: { displayName: string; job: BotJob; roleSummary?: string; idempotencyKey: string },
  ): { bot: BotProfileItem; snapshot: UiSnapshot; replayed: boolean } {
    const name = input.displayName.trim()
    if (!name || name.length > 80 || !(BOT_JOBS as readonly string[]).includes(input.job)) {
      fail('invalid_argument', 'Bot name or job is invalid.')
    }
    const digest = `${name}|${input.job}|${input.roleSummary ?? ''}`
    const replay = this.ledger.get(`bot:${input.idempotencyKey}`)
    if (replay) {
      if (replay.digest !== digest) fail('idempotency_conflict', 'Same key with a different bot payload.')
      const bot = snapshot.bots.find((b) => b.bot_ref === replay.ref)
      if (bot) return { bot, snapshot, replayed: true }
    }
    if (snapshot.bots.length >= MOCK_BOT_LIMITS.max_bots) fail('bot_limit_reached', 'Bot limit reached.')
    const nowIso = new Date().toISOString()
    const ref = `bot_${input.idempotencyKey.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`
    const bot: BotProfileItem = {
      bot_ref: ref,
      display_name: name,
      role_summary: input.roleSummary?.trim() || JOB_SUMMARY[input.job],
      authority: 'product_run_facade',
      canonical_chat_ref: `chat_${ref}`,
      live_owner_state: 'idle',
      delivery_state: 'completed',
      status_note: '刚创建，还没有收到任何消息。',
      updated_at: nowIso,
      job: input.job,
      avatar_hue: hashHue(ref),
      revision: 1,
      editable: true,
    }
    this.ledger.set(`bot:${input.idempotencyKey}`, { digest, ref })
    this.threads.set(threadKey({ kind: 'bot', ref }), [])
    this.emit('bot.created', { kind: 'bot', ref }, { job: input.job })
    return { bot, snapshot: { ...snapshot, bots: [...snapshot.bots, bot] }, replayed: false }
  }

  updateBot(
    snapshot: UiSnapshot,
    input: {
      botRef: string
      expectedRevision: number
      displayName?: string
      roleSummary?: string
      job?: BotJob
      runtimeRef?: string
      modelTier?: BotModelTier
      modelOverride?: { provider_id?: string; model: string } | null
      fallbackChain?: BotFallbackStep[] | null
      fallbackPolicy?: BotFallbackPolicy | null
      avatarHue?: number
      appearance?: BotAppearance | null
    },
  ): { bot: BotProfileItem; snapshot: UiSnapshot } {
    const bot = snapshot.bots.find((b) => b.bot_ref === input.botRef)
    if (!bot) fail('invalid_argument', 'Bot not found.')
    if (bot.editable !== true) fail('permission_denied', 'This bot is owned by an external authority.', 'use_gateway_ws_attach')
    if ((bot.revision ?? 0) !== input.expectedRevision) fail('revision_conflict', 'Bot was changed elsewhere.')
    const name = input.displayName?.trim()
    if (name !== undefined && (!name || name.length > 80)) fail('invalid_argument', 'Bot name is invalid.')
    if (input.modelTier !== undefined && !(BOT_MODEL_TIERS as readonly string[]).includes(input.modelTier)) {
      fail('invalid_argument', 'Unknown model_tier.')
    }
    if (input.avatarHue !== undefined && !(Number.isInteger(input.avatarHue) && input.avatarHue >= 0 && input.avatarHue <= 359)) fail('invalid_argument', 'avatar_hue must be an integer in [0, 359].')
    // 与控制面一样整体校验：解析结果必须与提交的完全一致（解析器会钳制越界值，钳过就说明越界）
    let look: BotAppearance | undefined
    if (input.appearance) {
      if (JSON.stringify(input.appearance).length > APPEARANCE_LIMITS.maxBytes) fail('invalid_argument', 'appearance is too large.')
      look = parseAppearance(input.appearance)
      if (!look || !covers(input.appearance, look) || Object.keys(input.appearance.bindings ?? {}).length !== Object.keys(look.bindings).length) fail('invalid_argument', 'appearance is invalid.')
    }
    const renamed = name !== undefined && name !== bot.display_name
    const rerole = input.roleSummary !== undefined && input.roleSummary.trim() !== bot.role_summary
    const rejobbed = input.job !== undefined && input.job !== bot.job
    const reruntime = input.runtimeRef !== undefined && input.runtimeRef !== bot.runtime_ref
    const retiered = input.modelTier !== undefined && input.modelTier !== bot.model_tier
    const reoverridden =
      input.modelOverride === null
        ? Boolean(bot.model_override)
        : input.modelOverride !== undefined && JSON.stringify(input.modelOverride) !== JSON.stringify(bot.model_override ?? null)
    const refallback =
      input.fallbackChain === null
        ? Boolean(bot.fallback_chain)
        : input.fallbackChain !== undefined && JSON.stringify(input.fallbackChain) !== JSON.stringify(bot.fallback_chain ?? null)
    const repolicy =
      input.fallbackPolicy === null
        ? Boolean(bot.fallback_policy)
        : input.fallbackPolicy !== undefined && JSON.stringify(input.fallbackPolicy) !== JSON.stringify(bot.fallback_policy ?? null)
    const rehued = input.avatarHue !== undefined && input.avatarHue !== bot.avatar_hue
    const relooked = input.appearance === null ? Boolean(bot.appearance) : look !== undefined && JSON.stringify(look) !== JSON.stringify(bot.appearance ?? null)
    if (!renamed && !rerole && !rejobbed && !reruntime && !retiered && !reoverridden && !refallback && !repolicy && !rehued && !relooked) {
      return { bot, snapshot }
    }
    const next: BotProfileItem = {
      ...bot,
      display_name: renamed ? name : bot.display_name,
      role_summary: rerole ? input.roleSummary!.trim().slice(0, 300) : bot.role_summary,
      job: rejobbed ? input.job : bot.job,
      ...(reruntime ? { runtime_ref: input.runtimeRef } : {}),
      ...(retiered ? { model_tier: input.modelTier } : {}),
      avatar_hue: rehued ? input.avatarHue : bot.avatar_hue,
      revision: (bot.revision ?? 0) + 1,
      updated_at: new Date().toISOString(),
    }
    if (reoverridden) {
      if (input.modelOverride === null) delete next.model_override
      else if (input.modelOverride) next.model_override = { ...input.modelOverride }
    }
    if (refallback) {
      if (input.fallbackChain === null) delete next.fallback_chain
      else if (input.fallbackChain) next.fallback_chain = structuredClone(input.fallbackChain)
    }
    if (repolicy) {
      if (input.fallbackPolicy === null) delete next.fallback_policy
      else if (input.fallbackPolicy) next.fallback_policy = { ...input.fallbackPolicy }
    }
    if (relooked) {
      if (look) next.appearance = look
      else delete next.appearance
    }
    const thread = { kind: 'bot' as const, ref: bot.bot_ref }
    if (renamed) this.postEvent(thread, 'renamed', `改名为「${next.display_name}」`, { bot_ref: bot.bot_ref })
    if (rejobbed) this.postEvent(thread, 'job_changed', `换了工作：${JOB_LABEL_ZH[next.job ?? 'custom']}`, { bot_ref: bot.bot_ref })
    if (reruntime || retiered || reoverridden || refallback || repolicy) {
      this.postEvent(thread, 'job_changed', '更新了模型与故障降级策略。', { bot_ref: bot.bot_ref })
    }
    this.emit('bot.updated', thread, { revision: next.revision })
    const snap = { ...snapshot, bots: snapshot.bots.map((b) => (b.bot_ref === bot.bot_ref ? next : b)) }
    return { bot: this.withLastMessage(next), snapshot: this.touchBots(snap, thread) }
  }

  /** 斜杠命令结果：作为 system / command 消息贴进线程（与控制面 chat.command_executed 同形） */
  postCommand(
    thread: ChatThreadRef,
    command: { name: string; args?: string; status: CommandStatus; run_ref?: string },
    body: string,
  ): ChatMessageItem {
    const message = this.append(thread, {
      message_ref: `msg_cmd_${++this.counter}_${Date.now().toString(36)}`,
      author: { kind: 'system' },
      kind: 'command',
      body,
      command,
      delivery_state: 'delivered',
      created_at: new Date().toISOString(),
    })
    this.emitPosted(thread, message)
    this.emit('chat.command_executed', thread, { message_ref: message.message_ref, name: command.name, status: command.status })
    return message
  }

  private append(thread: ChatThreadRef, partial: Omit<ChatMessageItem, 'schema' | 'seq' | 'thread' | 'event'> & {
    event?: { type: string; refs: Record<string, string> }
  }): ChatMessageItem {
    const k = threadKey(thread)
    const list = this.threads.get(k) ?? []
    const message = normalizeChatMessage({ ...partial, schema: 'assistant.chat_message.v1', seq: list.length + 1, thread })
    list.push(message)
    this.threads.set(k, list)
    return message
  }

  private withLastMessage(bot: BotProfileItem): BotProfileItem {
    const list = this.threads.get(threadKey({ kind: 'bot', ref: bot.bot_ref }))
    const last = list?.[list.length - 1]
    if (!last) return bot
    return {
      ...bot,
      last_message: {
        author_kind: last.author.kind,
        preview: chatPreview(last.body),
        at: last.created_at,
      },
    }
  }

  private touchBots(snapshot: UiSnapshot, thread: ChatThreadRef): UiSnapshot {
    if (thread.kind !== 'bot') return { ...snapshot }
    return {
      ...snapshot,
      bots: snapshot.bots.map((b) => (b.bot_ref === thread.ref ? this.withLastMessage(b) : b)),
    }
  }

  private emitPosted(thread: ChatThreadRef, message: ChatMessageItem) {
    this.emit('chat.message_posted', thread, {
      message_ref: message.message_ref,
      seq: message.seq,
      thread_kind: thread.kind,
      author_kind: message.author.kind,
      kind: message.kind,
      preview: chatPreview(message.body),
    })
  }

  private emit(type: string, thread: ChatThreadRef, data: Record<string, unknown>) {
    const n = ++this.counter
    const event: AssistantEvent = {
      schema: 'assistant.event.v1',
      event_id: `evt_chat_${n}_${Date.now().toString(36)}`,
      aggregate_ref: thread.ref,
      aggregate_revision: n,
      event_type: type,
      source: 'product',
      occurred_at: new Date().toISOString(),
      cursor: `cur_chat_${n}`,
      correlation: thread.kind === 'bot' ? { bot_ref: thread.ref } : { team_ref: thread.ref },
      data: { thread_kind: thread.kind, ...data },
    } as AssistantEvent
    for (const l of this.listeners) l(event)
  }
}

const JOB_SUMMARY: Record<BotJob, string> = {
  chief_of_staff: '统筹你的日常事务，替你盯住优先级。',
  inbox: '整理收件箱，把要回的挑出来。',
  research: '查资料、做复盘，结论都带来源。',
  archivist: '把会议和笔记归档成可检索的记忆。',
  expenses: '收集票据，准备报销材料。',
  scheduler: '排日程、找时间、提醒冲突。',
  custom: '按你的说明做事。',
}

function hashHue(ref: string): number {
  let h = 0
  for (const c of ref) h = (h * 31 + c.charCodeAt(0)) % 360
  return h
}
