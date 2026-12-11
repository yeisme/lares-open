/** Social WorkOS v2 纯函数核心（无 React）：块级 diff、编排护栏、舞台投影。 */
import {
  clampMaxAutoTurns,
  type CanvasDiffHunk,
  type GenUiBlock,
  type GroupOrchestration,
  type LiveStage,
  type OrchState,
  type StageActivity,
  type StageActor,
  type StageMode,
  type StageZone,
} from '@pa/contracts'

// ---------------------------------------------------------------- 块级 diff（LCS 最短编辑脚本）
const HTML_TAG = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i
/** 在块级元素开标签前切开（整份 HTML 常常没有空行，不切就是一个巨大的 hunk） */
const HTML_BLOCK_OPEN = /(?=<(?:h[1-6]|p|ul|ol|li|blockquote|pre|table|section|article|div)\b)/i
export const isHtmlText = (t: string): boolean => HTML_TAG.test(t)
const splitHtml = (b: string): string[] => {
  const out: string[] = []
  let carry = ''
  for (const piece of b.split(HTML_BLOCK_OPEN)) {
    const cur = carry + piece
    // 只有标签、没有可见文字的块（<main>、<ul>）并进下一块，免得出现点不中的空块
    if (!htmlToText(cur)) carry = cur
    else { out.push(cur); carry = '' }
  }
  if (carry) {
    if (out.length) out[out.length - 1] += carry
    else out.push(carry)
  }
  return out
}
export const splitBlocks = (t: string): string[] =>
  t.split(/\n{2,}/).flatMap((b) => (HTML_TAG.test(b) ? splitHtml(b) : [b])).map((b) => b.trim()).filter(Boolean)

/** 去掉标签后的可读文字（给差异视图的“文字”模式用） */
export function htmlToText(t: string): string {
  return t.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim()
}

export interface WordSeg { text: string; kind: 'same' | 'del' | 'ins' }
const TOKEN = /\s+|[\u3400-\u9fff]|[A-Za-z0-9_]+|[^\s]/g
/** 词级 diff：中文按字、英文按词；返回 before 侧与 after 侧各自带标记的片段 */
export function wordDiff(before: string, after: string): { before: WordSeg[]; after: WordSeg[] } {
  const a = before.match(TOKEN) ?? []
  const b = after.match(TOKEN) ?? []
  if (a.length * b.length > 160_000) return { before: [{ text: before, kind: 'del' }], after: [{ text: after, kind: 'ins' }] }
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => Array.from<number>({ length: m + 1 }).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const L: WordSeg[] = []
  const R: WordSeg[] = []
  const push = (arr: WordSeg[], text: string, kind: WordSeg['kind']) => {
    const last = arr[arr.length - 1]
    if (last && last.kind === kind) last.text += text
    else arr.push({ text, kind })
  }
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { push(L, a[i]!, 'same'); push(R, b[j]!, 'same'); i++; j++ }
    else if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) push(L, a[i++]!, 'del')
    else push(R, b[j++]!, 'ins')
  }
  return { before: L, after: R }
}
export const joinBlocks = (b: string[]): string => b.join('\n\n')

/** 以空行分块做 LCS diff；连续的非相等编辑合成一个 hunk，index 为原文块下标 */
export function diffBlocks(before: string, after: string, author_ref = 'bot_unknown'): CanvasDiffHunk[] {
  const a = splitBlocks(before)
  const b = splitBlocks(after)
  const n = a.length
  const m = b.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => Array.from({ length: m + 1 }, () => 0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
    }
  }
  const hunks: CanvasDiffHunk[] = []
  let i = 0
  let j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i++; j++; continue }
    const start = i
    const del: string[] = []
    const ins: string[] = []
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) break
      if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) del.push(a[i++]!)
      else ins.push(b[j++]!)
    }
    hunks.push({
      hunk_id: `h${hunks.length + 1}`,
      index: start,
      op: del.length === 0 ? 'insert' : ins.length === 0 ? 'delete' : 'replace',
      before: joinBlocks(del),
      after: joinBlocks(ins),
      author_ref,
      status: 'pending',
    })
  }
  return hunks
}

/** 只应用 accepted 的 hunk；pending/rejected 保留原文。从后往前应用以避免下标位移 */
export function applyHunkDecisions(before: string, hunks: CanvasDiffHunk[]): string {
  const blocks = splitBlocks(before)
  for (const h of [...hunks].filter((x) => x.status === 'accepted').sort((x, y) => y.index - x.index)) {
    blocks.splice(h.index, splitBlocks(h.before).length, ...splitBlocks(h.after))
  }
  return joinBlocks(blocks)
}
export function decideHunk(hunks: CanvasDiffHunk[], hunk_id: string, status: 'accepted' | 'rejected', reason?: string): CanvasDiffHunk[] {
  return hunks.map((h) => {
    if (h.hunk_id !== hunk_id) return h
    const { reject_reason: _r, ...rest } = h
    void _r
    return status === 'rejected' && reason?.trim() ? { ...rest, status, reject_reason: reason.trim().slice(0, 200) } : { ...rest, status }
  })
}
/** ] / [ 跳转：返回下一个/上一个 pending hunk 下标（环绕），无则 -1 */
export function jumpHunk(hunks: CanvasDiffHunk[], from: number, dir: 1 | -1): number {
  const n = hunks.length
  for (let k = 1; k <= n; k++) {
    const idx = (((from + dir * k) % n) + n) % n
    if (hunks[idx]?.status === 'pending') return idx
  }
  return -1
}
/** 被拒绝且带理由的 hunk -> 偏好提示（taste 捕获） */
export function nudgeFromRejections(hunks: CanvasDiffHunk[]): Extract<GenUiBlock, { type: 'preference_nudge' }> | null {
  const rej = hunks.filter((h) => h.status === 'rejected' && h.reject_reason)
  if (!rej.length) return null
  return { type: 'preference_nudge', block_id: 'nudge_from_reject', title: '记住这次的取舍？', rule_text: rej.map((h) => h.reject_reason).join('；').slice(0, 200), evidence_hunk_ids: rej.map((h) => h.hunk_id) }
}

// ---------------------------------------------------------------- 群聊编排护栏（镜像后端断路器）
export interface OrchGuardState { max_auto_turns: number; auto_turn_count: number; state: OrchState }
export type OrchEvent =
  | { type: 'human_message'; lead_moderated?: boolean }
  | { type: 'bot_turn'; closing?: boolean }
  | { type: 'ruling' }
  | { type: 'budget_exhausted' }
export interface OrchStep { state: OrchGuardState; allowed: boolean; needs_ruling: boolean }
export const initOrchestration = (max?: unknown): OrchGuardState => ({ max_auto_turns: clampMaxAutoTurns(max), auto_turn_count: 0, state: 'idle' })

/** 连续 bot-to-bot 轮次永不超过 max_auto_turns：到顶立刻挂起，第 cap+1 轮一律拒绝 */
export function reduceOrchestration(s: OrchGuardState, ev: OrchEvent): OrchStep {
  const keep = (state: OrchGuardState, allowed = true, needs = false): OrchStep => ({ state, allowed, needs_ruling: needs })
  switch (ev.type) {
    case 'human_message':
      if (s.state === 'budget_exhausted') return keep(s, false)
      return keep({ ...s, auto_turn_count: 0, state: ev.lead_moderated === false ? 'members_answering' : 'lead_planning' })
    case 'ruling':
      return s.state === 'suspended_for_ruling' ? keep({ ...s, auto_turn_count: 0, state: 'idle' }) : keep(s, false)
    case 'budget_exhausted':
      return keep({ ...s, state: 'budget_exhausted' }, false)
    case 'bot_turn': {
      if (s.state === 'budget_exhausted') return keep(s, false)
      if (s.state === 'suspended_for_ruling' || s.auto_turn_count >= s.max_auto_turns) {
        return keep({ ...s, auto_turn_count: Math.min(s.auto_turn_count, s.max_auto_turns), state: 'suspended_for_ruling' }, false, true)
      }
      const count = s.auto_turn_count + 1
      if (count >= s.max_auto_turns) return keep({ ...s, auto_turn_count: count, state: 'suspended_for_ruling' }, true, true)
      const state: OrchState = ev.closing ? 'idle' : s.state === 'lead_planning' ? 'members_answering' : s.state
      return keep({ ...s, auto_turn_count: count, state })
    }
  }
}
export const nextTurn = (s: OrchGuardState, closing = false): OrchStep => reduceOrchestration(s, { type: 'bot_turn', closing })
export const toOrchestration = (group_ref: string, s: OrchGuardState, lead_ref?: string): GroupOrchestration => ({ schema: 'assistant.group_orchestration.v1', group_ref, mode: 'lead_moderated', ...(lead_ref ? { lead_ref } : {}), ...s })
/** 到顶挂起时 Lead 发出的一键裁决卡 */
export function rulingMatrix(topic: string, reason: 'turn_cap' | 'disagreement' | 'over_authority' = 'turn_cap'): Extract<GenUiBlock, { type: 'decision_matrix' }> {
  return {
    type: 'decision_matrix', block_id: 'ruling_matrix', title: topic.slice(0, 80), reason,
    options: [
      { option_id: 'continue', label: '继续讨论（再给 4 轮）', pros: ['保留自主推进'], cons: ['增加花费'], cost_units: null },
      { option_id: 'adopt_lead', label: '采纳 Lead 方案', pros: ['最快收口'], cons: ['不再讨论分歧'], cost_units: null },
      { option_id: 'stop', label: '到此为止', pros: ['零追加花费'], cons: ['结论未定'], cost_units: 0 },
    ],
    recommended_option_id: 'adopt_lead',
  }
}

// ---------------------------------------------------------------- 舞台投影
export type BotStageStatus = 'working' | 'needs_you' | 'blocked' | 'unknown' | 'idle' | 'off_duty' | 'discussing' | 'archiving'
export const ZONE_FOR_STATUS: Record<BotStageStatus, StageZone> = {
  working: 'work_desks', needs_you: 'needs_you_counter', blocked: 'reconcile_bay', unknown: 'reconcile_bay',
  idle: 'cozy_lounge', off_duty: 'cozy_lounge', discussing: 'roundtable', archiving: 'archive_shelf',
}
const ACTIVITY_FOR_STATUS: Record<BotStageStatus, StageActivity> = {
  working: 'typing', needs_you: 'holding_sign', blocked: 'reconciling', unknown: 'reconciling',
  idle: 'idle', off_duty: 'napping', discussing: 'talking', archiving: 'archiving',
}
export function deriveStage(space_ref: string, bots: Array<{ bot_ref: string; status: string; bubble?: StageActor['bubble'] }>, mode: StageMode = 'split'): LiveStage {
  const seats = new Map<StageZone, number>()
  const actors = bots.map((b): StageActor => {
    const status = (b.status in ZONE_FOR_STATUS ? b.status : 'unknown') as BotStageStatus // 未知状态 -> 对账区
    const zone = ZONE_FOR_STATUS[status]
    const index = seats.get(zone) ?? 0
    seats.set(zone, index + 1)
    return { bot_ref: b.bot_ref, zone, activity: ACTIVITY_FOR_STATUS[status], ...(b.bubble ? { bubble: b.bubble } : {}), seat: { zone, index } }
  })
  return { schema: 'assistant.live_stage.v1', space_ref, mode, actors }
}
/** 咖啡机偶遇：只在两位都空闲且当日预算 > 0 时触发 */
export const serendipityPair = (stage: LiveStage, budget_units: number): [string, string] | null => {
  if (budget_units <= 0) return null
  const idle = stage.actors.filter((a) => a.zone === 'cozy_lounge' && a.activity === 'idle')
  return idle.length >= 2 ? [idle[0]!.bot_ref, idle[1]!.bot_ref] : null
}
