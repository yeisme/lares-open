import { type BotContinuityDigest, type BotMemoryGrant, type BotSessionHandoff } from '@pa/contracts'
import { BotMemoryApiError } from '@pa/api-client/bot-memory-api'
import { type CreateBotHandoffInput, type GrantBotMemoryInput, type BotContinuityTransport } from '@pa/api-client/bot-continuity-api'

/** ?mode=mock：内存里的交接与授予；谱系只有自己，团队席位为空 */
export class MockBotContinuityTransport implements BotContinuityTransport {
  readonly mode = 'mock' as const
  private readonly handoffs = new Map<string, BotSessionHandoff>()
  private readonly grants = new Map<string, BotMemoryGrant>()
  private readonly replays = new Map<string, string>()
  private seq = 0

  constructor(private readonly names: Record<string, string> = {}) {}

  private at = () => new Date().toISOString()

  async digest(botRef: string): Promise<BotContinuityDigest> {
    const hs = [...this.handoffs.values()]
    const gs = [...this.grants.values()].filter((g) => !g.revoked_at)
    return {
      schema: 'assistant.bot_continuity.v1',
      bot_ref: botRef,
      locked: false,
      sessions: [{ thread: `bot:${botRef}`, bot_ref: botRef, display_name: this.names[botRef] ?? botRef, relation: 'self', message_count: 0, archived: false }],
      handoffs_in: hs.filter((h) => h.to.kind === 'bot' && h.to.ref === botRef),
      handoffs_out: hs.filter((h) => h.from.bot_ref === botRef),
      grants_in: gs.filter((g) => g.to_bot_ref === botRef),
      grants_out: gs.filter((g) => g.from_bot_ref === botRef),
      team_roles: [],
    }
  }
  async handoff(botRef: string, input: CreateBotHandoffInput) {
    const replay = this.replays.get(`${botRef}:${input.idempotencyKey}`)
    if (replay) return { ...this.handoffs.get(replay)! }
    if ((input.mode === 'escalate') !== (input.to.kind === 'team')) throw new BotMemoryApiError(400, 'invalid_argument', 'escalate 只能交给编队。')
    if (input.to.kind === 'bot' && input.to.ref === botRef) throw new BotMemoryApiError(400, 'invalid_argument', '不能交接给自己。')
    const at = this.at()
    const h: BotSessionHandoff = {
      schema: 'assistant.bot_session_handoff.v1',
      handoff_ref: `bho_mock_${++this.seq}`,
      owner_ref: 'mock',
      mode: input.mode,
      from: { bot_ref: botRef, thread: `bot:${botRef}`, ...(input.fromMessageRef ? { message_ref: input.fromMessageRef } : {}) },
      to: { ...input.to },
      summary: input.summary?.trim() || `${this.names[botRef] ?? botRef} 的会话`,
      carried_turns: 0,
      state: input.mode === 'handoff' ? 'pending' : 'accepted',
      revision: 1,
      created_at: at,
      updated_at: at,
    }
    this.handoffs.set(h.handoff_ref, h)
    this.replays.set(`${botRef}:${input.idempotencyKey}`, h.handoff_ref)
    return { ...h }
  }
  async decide(botRef: string, handoffRef: string, decision: 'accept' | 'decline') {
    const h = this.handoffs.get(handoffRef)
    if (!h || h.to.kind !== 'bot' || h.to.ref !== botRef) throw new BotMemoryApiError(404, 'not_found', '没有这条交接。')
    const next = decision === 'accept' ? 'accepted' : 'declined'
    if (h.state !== 'pending' && h.state !== next) throw new BotMemoryApiError(409, 'handoff_settled', '这条交接已经处理过了。')
    if (h.state === 'pending') Object.assign(h, { state: next, revision: h.revision + 1, updated_at: this.at() })
    return { ...h }
  }
  async grant(botRef: string, input: GrantBotMemoryInput) {
    if (input.toBotRef === botRef) throw new BotMemoryApiError(400, 'invalid_argument', '不能授予给自己。')
    const dup = [...this.grants.values()].find((g) => !g.revoked_at && g.from_bot_ref === botRef && g.to_bot_ref === input.toBotRef && g.memory_ref === input.memoryRef && g.scope === input.scope)
    if (dup) return { ...dup }
    const g: BotMemoryGrant = {
      schema: 'assistant.bot_memory_grant.v1',
      grant_ref: `mgr_mock_${++this.seq}`,
      owner_ref: 'mock',
      memory_ref: input.memoryRef,
      from_bot_ref: botRef,
      to_bot_ref: input.toBotRef,
      scope: input.scope,
      topic_preview: input.memoryRef,
      ...(input.scope === 'copy' ? { copied_memory_ref: `mem_mock_copy_${this.seq}` } : {}),
      created_at: this.at(),
    }
    this.grants.set(g.grant_ref, g)
    return { ...g }
  }
  async revoke(botRef: string, grantRef: string) {
    const g = this.grants.get(grantRef)
    if (!g || (g.from_bot_ref !== botRef && g.to_bot_ref !== botRef)) throw new BotMemoryApiError(404, 'not_found', '没有这条授予。')
    g.revoked_at ??= this.at()
    return { ...g }
  }
}
