import type { AgentTeamItem, BotProfileItem, ProductRunItem, RunApprovalItem } from '@pa/contracts'
import { runLiveState, type AgentLiveState } from './agent-monitor'
import type { CockpitEvent, CockpitSemantic } from './cockpit-events'

/**
 * 驾驶舱投影：纯函数状态机。
 * 事件只驱动「瞬时动效」（活动、胶囊飞行），每个动效都带截止时间，tick 到期即清除——
 * 网络抖动或丢事件时动画不会卡在半途；节点的真实状态以快照对账为准（快照赢）。
 */

export const COCKPIT_FLIGHT_TTL_MS = 1400
export const COCKPIT_ACTIVITY_TTL_MS = 30_000
export const COCKPIT_MERGE_GLOW_MS = 1600
/** 同一步骤持续这么久视为疑似死循环 / 卡死 */
export const COCKPIT_STUCK_MS = 5 * 60_000
const MAX_FRAMES = 600
const MAX_SEEN = 800

export interface CockpitActivity {
  semantic: CockpitSemantic
  stepRef?: string
  title?: string
  since: number
  deadline: number
}

export interface CockpitNode {
  id: string
  kind: 'bot' | 'run' | 'subagent'
  label: string
  role?: string
  botRef?: string
  runRef?: string
  parentId?: string
  depth: number
  live: AgentLiveState
  activity?: CockpitActivity
  heartbeatAt?: number
  /** Herdr 可观测性断开：只做标记，不改 Run 状态 */
  observabilityGap?: boolean
  /** 0..1；未知为 null（不显示为 0） */
  contextPct: number | null
}

export interface CockpitLink {
  from: string
  to: string
  kind: 'delegates' | 'handoff'
}

export interface CockpitFlight {
  id: string
  from: string
  to: string
  label?: string
  startedAt: number
  deadline: number
}

export interface CockpitPendingApproval {
  ref: string
  runRef?: string
  at: number
}

export interface CockpitFrame {
  index: number
  at: number
  eventId: string
  kind: CockpitEvent['kind']
  runRef?: string
  ref?: string
  title?: string
  semantic?: CockpitSemantic
  liveBefore?: AgentLiveState
  liveAfter?: AgentLiveState
  /** 截至这一帧累计出现的成果 */
  artifactRefs: string[]
}

export interface CockpitState {
  nodes: Record<string, CockpitNode>
  order: string[]
  links: CockpitLink[]
  flights: CockpitFlight[]
  pendingApprovals: Record<string, CockpitPendingApproval>
  frames: CockpitFrame[]
  seenIds: string[]
  lastSeq: number
  /** 发现跳号、乱序或流重置：需要重新对账 */
  stale: boolean
  lastMergeAt: number
}

export function createCockpitState(): CockpitState {
  return { nodes: {}, order: [], links: [], flights: [], pendingApprovals: {}, frames: [], seenIds: [], lastSeq: 0, stale: false, lastMergeAt: 0 }
}

export interface CockpitReconcileInput {
  runs: readonly ProductRunItem[]
  bots: readonly BotProfileItem[]
  team?: AgentTeamItem
  approvals?: readonly RunApprovalItem[]
  /** 线程只有一个 Bot 时作为锚点 */
  botRef?: string
}

const botNodeId = (ref: string) => `bot:${ref}`

/** 用快照重建节点与连线；保留仍存在节点上的瞬时活动，丢掉快照不承认的一切 */
export function reconcileCockpit(prev: CockpitState, input: CockpitReconcileInput): CockpitState {
  const botName = new Map(input.bots.map((b) => [b.bot_ref, b.display_name]))
  const nodes: Record<string, CockpitNode> = {}
  const order: string[] = []
  const links: CockpitLink[] = []
  const add = (n: CockpitNode) => {
    const old = prev.nodes[n.id]
    nodes[n.id] = old ? { ...n, activity: old.activity, heartbeatAt: old.heartbeatAt, observabilityGap: old.observabilityGap, contextPct: n.contextPct ?? old.contextPct } : n
    order.push(n.id)
  }
  const anchorBots = input.team ? input.team.members.filter((m) => m.kind === 'bot').map((m) => m.member_ref) : input.botRef ? [input.botRef] : []
  for (const ref of anchorBots) {
    const member = input.team?.members.find((m) => m.member_ref === ref)
    add({
      id: botNodeId(ref),
      kind: 'bot',
      label: botName.get(ref) ?? ref,
      role: member?.role,
      botRef: ref,
      depth: 0,
      live: 'idle',
      contextPct: null,
    })
  }
  const runs = [...input.runs].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0) || a.created_at.localeCompare(b.created_at))
  const runIds = new Set(runs.map((r) => r.ref))
  for (const r of runs) {
    const parent = r.parent_run_ref && runIds.has(r.parent_run_ref) ? r.parent_run_ref : r.bot_ref && nodes[botNodeId(r.bot_ref)] ? botNodeId(r.bot_ref) : undefined
    add({
      id: r.ref,
      kind: r.parent_run_ref ? 'subagent' : 'run',
      label: runLabel(r, r.bot_ref ? botName.get(r.bot_ref) : undefined),
      role: r.role,
      botRef: r.bot_ref,
      runRef: r.ref,
      parentId: parent,
      // 层级跟着实际父节点走：Bot 锚点 0 层，根 Run 1 层，子 Run 逐层往下
      depth: parent ? (nodes[parent]?.depth ?? 0) + 1 : (r.depth ?? 0),
      live: runLiveState(r.status),
      contextPct: null,
    })
    if (parent) links.push({ from: parent, to: r.ref, kind: 'delegates' })
  }
  // Bot 锚点的状态取它名下最「需要人看」的 Run
  for (const id of order) {
    const n = nodes[id]!
    if (n.kind !== 'bot') continue
    const child = order.map((x) => nodes[x]!).filter((x) => x.parentId === id)
    n.live = pickAttention(child.map((c) => c.live)) ?? 'idle'
  }
  // 历史 handoff 连线：两端都还在才保留
  for (const l of prev.links) if (l.kind === 'handoff' && nodes[l.from] && nodes[l.to]) links.push(l)
  const pendingApprovals: Record<string, CockpitPendingApproval> = {}
  for (const a of input.approvals ?? []) {
    if (a.status !== 'pending' || !runIds.has(a.run_ref)) continue
    pendingApprovals[a.approval_ref] = { ref: a.approval_ref, runRef: a.run_ref, at: Date.parse(a.created_at) || 0 }
  }
  const flights = prev.flights.filter((f) => nodes[f.from] && nodes[f.to])
  return { ...prev, nodes, order, links, flights, pendingApprovals, stale: false }
}

/** Run 节点标题：模板名 > 安全摘要的标题段（「：」之前，最多 14 字）> 执行 Bot > 角色 */
export function runLabel(r: Pick<ProductRunItem, 'ref' | 'role' | 'summary' | 'template_name'>, botName?: string): string {
  const head = r.summary?.split(/[：:。\n]/)[0]?.trim()
  const short = head && head.length <= 14 ? head : head ? `${head.slice(0, 13)}…` : undefined
  return r.template_name || short || botName || r.role || r.ref
}

const ATTENTION_ORDER: AgentLiveState[] = ['blocked', 'lost', 'unknown', 'waiting', 'working', 'done', 'idle', 'offline']
export function pickAttention(states: readonly AgentLiveState[]): AgentLiveState | undefined {
  for (const s of ATTENTION_ORDER) if (states.includes(s)) return s
  return undefined
}

const KNOWN_RUN_STATUSES = new Set(['running', 'accepted', 'waiting_approval', 'completed', 'cancelled', 'failed', 'permission_denied', 'unknown'])

function patchNode(state: CockpitState, id: string | undefined, patch: (n: CockpitNode) => CockpitNode): CockpitState {
  if (!id) return state
  const n = state.nodes[id]
  if (!n) return state
  return { ...state, nodes: { ...state.nodes, [id]: patch(n) } }
}

function ensureChild(state: CockpitState, parentId: string | undefined, childId: string | undefined, label: string | undefined): CockpitState {
  if (!childId || state.nodes[childId]) return state
  const parent = parentId ? state.nodes[parentId] : undefined
  const node: CockpitNode = {
    id: childId,
    kind: 'subagent',
    label: label ?? childId,
    runRef: childId,
    parentId: parent?.id,
    depth: (parent?.depth ?? 0) + 1,
    live: 'working',
    contextPct: null,
  }
  return {
    ...state,
    nodes: { ...state.nodes, [childId]: node },
    order: [...state.order, childId],
    links: parent ? [...state.links, { from: parent.id, to: childId, kind: 'delegates' }] : state.links,
  }
}

/** 应用一条原子事件；同一事件重复投递是无操作 */
export function reduceCockpit(state: CockpitState, ev: CockpitEvent, now: number): CockpitState {
  if (state.seenIds.includes(ev.id)) return state
  let s: CockpitState = { ...state, seenIds: [...state.seenIds, ev.id].slice(-MAX_SEEN) }
  if (typeof ev.seq === 'number') {
    if (s.lastSeq && ev.seq <= s.lastSeq) s.stale = true
    s.lastSeq = Math.max(s.lastSeq, ev.seq)
  }
  const liveBefore = ev.runRef ? s.nodes[ev.runRef]?.live : undefined
  switch (ev.kind) {
    case 'stream.reset': {
      const nodes: Record<string, CockpitNode> = {}
      for (const [id, n] of Object.entries(s.nodes)) nodes[id] = n.activity ? { ...n, activity: undefined } : n
      return { ...s, nodes, flights: [], stale: true }
    }
    case 'tool.started':
      s = patchNode(s, ev.runRef, (n) => ({
        ...n,
        live: n.live === 'blocked' ? n.live : 'working',
        heartbeatAt: now,
        activity: { semantic: ev.semantic ?? 'tool', stepRef: ev.ref, title: ev.title, since: now, deadline: now + COCKPIT_ACTIVITY_TTL_MS },
      }))
      break
    case 'tool.finished':
      s = patchNode(s, ev.runRef, (n) => ({
        ...n,
        heartbeatAt: now,
        activity: n.activity && (!ev.ref || n.activity.stepRef === ev.ref) ? undefined : n.activity,
      }))
      break
    case 'handoff.created':
    case 'subagent.spawned': {
      s = ensureChild(s, ev.runRef, ev.targetRunRef, ev.title)
      const from = ev.runRef && s.nodes[ev.runRef] ? ev.runRef : undefined
      const to = ev.targetRunRef && s.nodes[ev.targetRunRef] ? ev.targetRunRef : undefined
      if (from && to) {
        s = { ...s, flights: [...s.flights, { id: ev.id, from, to, label: ev.title, startedAt: now, deadline: now + COCKPIT_FLIGHT_TTL_MS }] }
        if (ev.kind === 'handoff.created' && !s.links.some((l) => l.from === from && l.to === to)) s = { ...s, links: [...s.links, { from, to, kind: 'handoff' }] }
      }
      s = patchNode(s, ev.runRef, (n) => ({ ...n, heartbeatAt: now }))
      break
    }
    case 'subagent.blocked':
      s = patchNode(s, ev.targetRunRef, (n) => ({ ...n, live: 'blocked' }))
      break
    case 'subagent.settled':
      s = patchNode(s, ev.targetRunRef, (n) => ({ ...n, live: ev.status && KNOWN_RUN_STATUSES.has(ev.status) ? runLiveState(ev.status) : 'done', activity: undefined }))
      s = { ...s, lastMergeAt: now }
      if (ev.targetRunRef && ev.runRef && s.nodes[ev.targetRunRef] && s.nodes[ev.runRef]) {
        s = { ...s, flights: [...s.flights, { id: `${ev.id}:back`, from: ev.targetRunRef, to: ev.runRef, startedAt: now, deadline: now + COCKPIT_FLIGHT_TTL_MS }] }
      }
      break
    case 'approval.requested':
      if (ev.ref) s = { ...s, pendingApprovals: { ...s.pendingApprovals, [ev.ref]: { ref: ev.ref, runRef: ev.runRef, at: now } } }
      s = patchNode(s, ev.runRef, (n) => ({ ...n, live: 'waiting', heartbeatAt: now }))
      break
    case 'approval.resolved':
      if (ev.ref && s.pendingApprovals[ev.ref]) {
        const { [ev.ref]: _gone, ...rest } = s.pendingApprovals
        s = { ...s, pendingApprovals: rest }
      }
      break
    case 'run.status':
      if (ev.status && KNOWN_RUN_STATUSES.has(ev.status)) {
        const live = runLiveState(ev.status)
        s = patchNode(s, ev.runRef, (n) => ({ ...n, live, heartbeatAt: now, activity: live === 'done' ? undefined : n.activity }))
      }
      break
    case 'run.steered':
      s = patchNode(s, ev.runRef, (n) => ({ ...n, heartbeatAt: now, live: n.live === 'done' ? n.live : 'working' }))
      break
    case 'observability.gap':
      s = patchNode(s, ev.runRef, (n) => ({ ...n, observabilityGap: true }))
      break
    default:
      if (ev.runRef) s = patchNode(s, ev.runRef, (n) => ({ ...n, heartbeatAt: now }))
  }
  const prevArtifacts = s.frames[s.frames.length - 1]?.artifactRefs ?? []
  const frame: CockpitFrame = {
    index: s.frames.length,
    at: ev.at || now,
    eventId: ev.id,
    kind: ev.kind,
    runRef: ev.runRef,
    ref: ev.ref,
    title: ev.title,
    semantic: ev.semantic,
    liveBefore,
    liveAfter: ev.runRef ? s.nodes[ev.runRef]?.live : undefined,
    artifactRefs: ev.kind === 'artifact.created' && ev.ref && !prevArtifacts.includes(ev.ref) ? [...prevArtifacts, ev.ref] : prevArtifacts,
  }
  const frames = [...s.frames, frame].slice(-MAX_FRAMES).map((f, i) => (f.index === i ? f : { ...f, index: i }))
  return { ...s, frames }
}

/** 到期清除瞬时动效；没有变化时返回同一对象（便于 useSyncExternalStore 跳过渲染） */
export function tickCockpit(state: CockpitState, now: number): CockpitState {
  let changed = false
  const flights = state.flights.filter((f) => f.deadline > now)
  if (flights.length !== state.flights.length) changed = true
  let nodes = state.nodes
  for (const [id, n] of Object.entries(state.nodes)) {
    if (n.activity && n.activity.deadline <= now) {
      if (nodes === state.nodes) nodes = { ...state.nodes }
      nodes[id] = { ...n, activity: undefined }
      changed = true
    }
  }
  return changed ? { ...state, flights, nodes } : state
}

export function cockpitHasMotion(state: CockpitState, now: number): boolean {
  return state.flights.length > 0 || (state.lastMergeAt > 0 && now - state.lastMergeAt < COCKPIT_MERGE_GLOW_MS) || Object.values(state.nodes).some((n) => n.activity)
}

/** 全局健康度：驱动视口边缘呼吸光与微声场 */
export type CockpitHealth = 'stuck' | 'merge' | 'flow' | 'idle'

export function cockpitHealth(state: CockpitState, now: number): CockpitHealth {
  const nodes = Object.values(state.nodes)
  if (nodes.some((n) => n.live === 'blocked' || n.live === 'lost' || n.live === 'unknown')) return 'stuck'
  if (nodes.some((n) => n.activity && now - n.activity.since > COCKPIT_STUCK_MS)) return 'stuck'
  if (Object.values(state.pendingApprovals).some((a) => a.at && now - a.at > 60_000)) return 'stuck'
  if ((state.lastMergeAt > 0 && now - state.lastMergeAt < COCKPIT_MERGE_GLOW_MS)) return 'merge'
  if (nodes.some((n) => n.live === 'working' || n.activity) || state.flights.length > 0) return 'flow'
  return 'idle'
}

/** 时间轴：t 时刻（含）之前的最后一帧；早于第一帧返回 -1 */
export function frameAt(frames: readonly CockpitFrame[], t: number): number {
  let lo = 0
  let hi = frames.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (frames[mid]!.at <= t) {
      ans = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  return ans
}

export interface CockpitFrameDiff {
  frame: CockpitFrame
  liveChanged: boolean
  artifactsAdded: string[]
  /** 同一 Run 上一帧（用于「之前」侧） */
  previous?: CockpitFrame
}

export function diffFrame(frames: readonly CockpitFrame[], index: number): CockpitFrameDiff | undefined {
  const frame = frames[index]
  if (!frame) return undefined
  const before = index > 0 ? frames[index - 1]!.artifactRefs : []
  let previous: CockpitFrame | undefined
  for (let i = index - 1; i >= 0; i--) {
    if (frames[i]!.runRef === frame.runRef) {
      previous = frames[i]
      break
    }
  }
  return {
    frame,
    previous,
    liveChanged: frame.liveBefore !== frame.liveAfter,
    artifactsAdded: frame.artifactRefs.filter((r) => !before.includes(r)),
  }
}
