/**
 * Bot 跨 session 延续（assistant.bot_continuity.v1）。
 * Bot 世界：一个 Bot 的会话谱系、会话交接（continue/handoff/escalate）、记忆授予（read/copy）
 * 以及它在各编队中的席位（只读引用 Team 世界）。后端见 server/src/bots/continuity.ts。
 */
export const BOT_HANDOFF_MODES = ['continue', 'handoff', 'escalate'] as const
export type BotHandoffMode = (typeof BOT_HANDOFF_MODES)[number]
export type BotHandoffState = 'pending' | 'accepted' | 'declined'
export type BotMemoryGrantScope = 'read' | 'copy'

export interface BotSessionHandoff {
  schema: 'assistant.bot_session_handoff.v1'
  handoff_ref: string
  owner_ref: string
  mode: BotHandoffMode
  from: { bot_ref: string; thread: string; message_ref?: string }
  to: { kind: 'bot' | 'team'; ref: string }
  summary: string
  carried_turns: number
  state: BotHandoffState
  revision: number
  created_at: string
  updated_at: string
}

export interface BotMemoryGrant {
  schema: 'assistant.bot_memory_grant.v1'
  grant_ref: string
  owner_ref: string
  memory_ref: string
  from_bot_ref: string
  to_bot_ref: string
  scope: BotMemoryGrantScope
  topic_preview: string
  copied_memory_ref?: string
  created_at: string
  revoked_at?: string
}

export interface BotContinuitySession {
  thread: string
  bot_ref: string
  display_name: string
  relation: 'self' | 'origin' | 'fork'
  forked_from?: { bot_ref: string; message_ref: string; at: string }
  message_count: number
  last_message?: { preview: string; at: string }
  archived: boolean
}

export interface BotTeamSeat {
  team_ref: string
  display_name: string
  role: 'lead' | 'member' | 'reviewer'
  state: string
}

export interface BotContinuityDigest {
  schema: 'assistant.bot_continuity.v1'
  bot_ref: string
  locked: boolean
  sessions: BotContinuitySession[]
  handoffs_in: BotSessionHandoff[]
  handoffs_out: BotSessionHandoff[]
  grants_in: BotMemoryGrant[]
  grants_out: BotMemoryGrant[]
  team_roles: BotTeamSeat[]
}

const rec = (raw: unknown): Record<string, unknown> => (raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {})
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown) => (Array.isArray(v) ? v : [])

export function normalizeBotSessionHandoff(raw: unknown): BotSessionHandoff {
  const r = rec(raw)
  const from = rec(r.from)
  const to = rec(r.to)
  return {
    schema: 'assistant.bot_session_handoff.v1',
    handoff_ref: str(r.handoff_ref),
    owner_ref: str(r.owner_ref),
    mode: BOT_HANDOFF_MODES.includes(r.mode as BotHandoffMode) ? (r.mode as BotHandoffMode) : 'handoff',
    from: { bot_ref: str(from.bot_ref), thread: str(from.thread), ...(typeof from.message_ref === 'string' ? { message_ref: from.message_ref } : {}) },
    to: { kind: to.kind === 'team' ? 'team' : 'bot', ref: str(to.ref) },
    summary: str(r.summary),
    carried_turns: typeof r.carried_turns === 'number' ? r.carried_turns : 0,
    state: r.state === 'accepted' || r.state === 'declined' ? r.state : 'pending',
    revision: typeof r.revision === 'number' ? r.revision : 0,
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
  }
}

export function normalizeBotMemoryGrant(raw: unknown): BotMemoryGrant {
  const r = rec(raw)
  return {
    schema: 'assistant.bot_memory_grant.v1',
    grant_ref: str(r.grant_ref),
    owner_ref: str(r.owner_ref),
    memory_ref: str(r.memory_ref),
    from_bot_ref: str(r.from_bot_ref),
    to_bot_ref: str(r.to_bot_ref),
    scope: r.scope === 'copy' ? 'copy' : 'read',
    topic_preview: str(r.topic_preview),
    ...(typeof r.copied_memory_ref === 'string' ? { copied_memory_ref: r.copied_memory_ref } : {}),
    created_at: str(r.created_at),
    ...(typeof r.revoked_at === 'string' ? { revoked_at: r.revoked_at } : {}),
  }
}

export function normalizeBotContinuityDigest(raw: unknown): BotContinuityDigest {
  const r = rec(raw)
  return {
    schema: 'assistant.bot_continuity.v1',
    bot_ref: str(r.bot_ref),
    locked: r.locked === true,
    sessions: list(r.sessions).map((s) => {
      const x = rec(s)
      const last = rec(x.last_message)
      const ff = rec(x.forked_from)
      return {
        thread: str(x.thread),
        bot_ref: str(x.bot_ref),
        display_name: str(x.display_name),
        relation: x.relation === 'self' || x.relation === 'origin' ? x.relation : 'fork',
        ...(x.forked_from ? { forked_from: { bot_ref: str(ff.bot_ref), message_ref: str(ff.message_ref), at: str(ff.at) } } : {}),
        message_count: typeof x.message_count === 'number' ? x.message_count : 0,
        ...(x.last_message ? { last_message: { preview: str(last.preview), at: str(last.at) } } : {}),
        archived: x.archived === true,
      }
    }),
    handoffs_in: list(r.handoffs_in).map(normalizeBotSessionHandoff),
    handoffs_out: list(r.handoffs_out).map(normalizeBotSessionHandoff),
    grants_in: list(r.grants_in).map(normalizeBotMemoryGrant),
    grants_out: list(r.grants_out).map(normalizeBotMemoryGrant),
    team_roles: list(r.team_roles).map((t) => {
      const x = rec(t)
      return {
        team_ref: str(x.team_ref),
        display_name: str(x.display_name),
        role: x.role === 'lead' || x.role === 'reviewer' ? x.role : 'member',
        state: str(x.state),
      }
    }),
  }
}
