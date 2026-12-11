import type { AgentTeamItem, BotProfileItem, UiSnapshot } from '@pa/contracts'
import { MENTION_SCOPES, matchRank, type MentionKind } from './command-menu'

/**
 * 通用引用模型：`@` 菜单、「+」引用面板、页面按钮与拖放都按这一份判定。
 * - 「对谁说」（Bot / 编队 / 待办）是正文里的提及 token（inline）
 * - 「带上什么」（资产 / 文件 / 引用消息）进输入框上方的芯片条（tray）
 */
export type RefKind = MentionKind | 'quote'
export type RefPlacement = 'inline' | 'tray'

export const REF_PLACEMENT: Record<RefKind, RefPlacement> = { bot: 'inline', team: 'inline', todo: 'inline', artifact: 'tray', quote: 'tray' }

export function placementOf(kind: string): RefPlacement {
  return REF_PLACEMENT[kind as RefKind] ?? 'inline'
}

const SCOPE_LABEL: Record<string, string> = { bot: 'Bot', team: '编队', artifact: '资产' }

export type ReferenceScopeId = 'all' | 'bot' | 'team' | 'artifact' | 'todo'

/** 范围标签：「+」面板的标签与 `@` 的前缀共用一张表（todo 走 `#`） */
export const REFERENCE_SCOPES: { id: ReferenceScopeId; label: string; trigger: '@' | '#'; prefix: string }[] = [
  { id: 'all', label: '全部', trigger: '@', prefix: '' },
  ...MENTION_SCOPES.map((s) => ({ id: s.scope as ReferenceScopeId, label: SCOPE_LABEL[s.scope], trigger: '@' as const, prefix: s.prefix })),
  { id: 'todo', label: '待办', trigger: '#', prefix: '' },
]

/** 范围 + 搜索词 → mentionSource 的 (trigger, query) */
export function scopeQuery(scope: ReferenceScopeId, q: string): { trigger: '@' | '#'; query: string } {
  const s = REFERENCE_SCOPES.find((x) => x.id === scope) ?? REFERENCE_SCOPES[0]!
  return { trigger: s.trigger, query: `${s.prefix}${q.trim()}` }
}

export type TargetCandidate =
  | { kind: 'bot'; ref: string; label: string; detail: string; hue?: number; bot: BotProfileItem }
  | { kind: 'team'; ref: string; label: string; detail: string; team: AgentTeamItem; paused: boolean }

export interface TargetCandidateOptions {
  /** active：只要能对话的编队（会话目标）；open：未归档（指派、派发） */
  teams?: 'active' | 'open' | 'none'
  /** 排除的 `kind:ref`（例如当前会话） */
  exclude?: string[]
}

/** 会话 / 指派 / 派发目标：Bot + 编队，统一过滤与顺序 */
export function targetCandidates(snapshot: Pick<UiSnapshot, 'bots' | 'agent_teams'>, opts: TargetCandidateOptions = {}): TargetCandidate[] {
  const ex = new Set(opts.exclude ?? [])
  const mode = opts.teams ?? 'open'
  const bots: TargetCandidate[] = snapshot.bots.map((b) => ({ kind: 'bot', ref: b.bot_ref, label: b.display_name, detail: b.role_summary, hue: b.avatar_hue, bot: b }))
  const teams: TargetCandidate[] =
    mode === 'none'
      ? []
      : (snapshot.agent_teams ?? [])
          .filter((t) => (mode === 'active' ? t.state === 'active' : t.state !== 'archived'))
          .map((t) => ({ kind: 'team', ref: t.team_ref, label: t.display_name, detail: t.purpose, team: t, paused: t.state === 'paused' }))
  return [...bots, ...teams].filter((c) => !ex.has(`${c.kind}:${c.ref}`))
}

/** 目标候选按搜索词筛选排序：和 `@` 菜单同一个 matchRank（含拼音首字母）；空词保持原顺序 */
export function rankTargets(cands: TargetCandidate[], q: string): TargetCandidate[] {
  const query = q.trim()
  if (!query) return cands
  return cands
    .map((c, i) => ({ c, i, r: matchRank(c.label, query, c.detail) }))
    .filter((x): x is { c: TargetCandidate; i: number; r: number } => x.r !== null)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c)
}
