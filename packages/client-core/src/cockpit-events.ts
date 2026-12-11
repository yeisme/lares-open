import type { AssistantEvent, RunStepKind } from '@pa/contracts'

/**
 * 驾驶舱原子生命周期事件：把 assistant.event.v1 收敛成与 assistant.run_event.v1 对齐的少量 kind。
 * 只携带元数据（ref、状态、时间），不携带正文、diff、提示词或推理。
 * 认不出的事件一律丢弃（返回 null），绝不当作「完成」。
 */

export const COCKPIT_EVENT_KINDS = [
  'tool.started',
  'tool.finished',
  'approval.requested',
  'approval.resolved',
  'handoff.created',
  'subagent.spawned',
  'subagent.blocked',
  'subagent.settled',
  'checkpoint.created',
  'checkpoint.restored',
  'memory.changed',
  'artifact.created',
  'team.changed',
  'run.status',
  'run.steered',
  'observability.gap',
  'stream.reset',
] as const
export type CockpitEventKind = (typeof COCKPIT_EVENT_KINDS)[number]

/** 语义动作：决定舞台上的微交互形态 */
export type CockpitSemantic = 'retrieval' | 'reasoning' | 'tool' | 'handoff' | 'write' | 'wait'

export interface CockpitEvent {
  id: string
  kind: CockpitEventKind
  /** epoch ms */
  at: number
  seq?: number
  runRef?: string
  parentRunRef?: string
  teamRef?: string
  botRef?: string
  /** handoff / subagent 的目标 Run */
  targetRunRef?: string
  semantic?: CockpitSemantic
  /** step_ref / approval_ref / checkpoint_ref / memory_ref / artifact_ref */
  ref?: string
  status?: string
  /** 控制面给的安全摘要标题（截断） */
  title?: string
  source: AssistantEvent['source']
}

export function semanticOfStep(kind: RunStepKind | string | undefined): CockpitSemantic {
  switch (kind) {
    case 'search':
    case 'read':
      return 'retrieval'
    case 'plan':
    case 'think':
      return 'reasoning'
    case 'handoff':
    case 'subagent':
      return 'handoff'
    case 'write':
    case 'output':
      return 'write'
    case 'approval_wait':
      return 'wait'
    default:
      return 'tool'
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

function at(e: AssistantEvent): number {
  const t = Date.parse(e.occurred_at)
  return Number.isFinite(t) ? t : 0
}

export function normalizeAssistantEvent(e: AssistantEvent): CockpitEvent | null {
  const c = e.correlation ?? {}
  const d = e.data ?? {}
  const base = {
    id: e.event_id,
    at: at(e),
    ...(typeof e.seq === 'number' ? { seq: e.seq } : {}),
    source: e.source,
    ...(str(c.team_ref) ?? str(d.team_ref) ? { teamRef: str(c.team_ref) ?? str(d.team_ref) } : {}),
    ...(str(c.parent_run_ref) ?? str(d.parent_run_ref) ? { parentRunRef: str(c.parent_run_ref) ?? str(d.parent_run_ref) } : {}),
    ...(str(c.bot_ref) ?? str(d.bot_ref) ? { botRef: str(c.bot_ref) ?? str(d.bot_ref) } : {}),
  }
  const runRef = str(c.run_ref) ?? (e.event_type.startsWith('run.') ? str(e.aggregate_ref) : undefined)
  const title = str(d.title)?.slice(0, 120)
  const t = e.event_type
  switch (t) {
    case 'run.step_started':
    case 'run.step_finished':
      return {
        ...base,
        kind: t === 'run.step_started' ? 'tool.started' : 'tool.finished',
        runRef,
        ref: str(d.step_ref),
        semantic: semanticOfStep(str(d.kind)),
        status: str(d.status),
        ...(title ? { title } : {}),
      }
    case 'run.handoff_created':
      return { ...base, kind: 'handoff.created', runRef, ref: str(d.handoff_ref), targetRunRef: str(d.to_run_ref), semantic: 'handoff', ...(str(d.to_role) ? { title: str(d.to_role) } : {}) }
    case 'run.subagent_spawned':
      return { ...base, kind: 'subagent.spawned', runRef, targetRunRef: str(d.child_run_ref) ?? str(c.child_run_ref), semantic: 'handoff', status: str(d.child_status) }
    case 'run.subagent_blocked':
      return { ...base, kind: 'subagent.blocked', runRef, targetRunRef: str(d.child_run_ref) ?? str(c.child_run_ref), status: 'blocked' }
    case 'run.subagent_settled':
      return { ...base, kind: 'subagent.settled', runRef, targetRunRef: str(d.child_run_ref) ?? str(c.child_run_ref), status: str(d.child_status) ?? str(d.status) }
    case 'approval.created':
    case 'approval.decided':
      return {
        ...base,
        kind: t === 'approval.created' ? 'approval.requested' : 'approval.resolved',
        runRef,
        ref: str(e.aggregate_ref),
        status: str(d.status) ?? str(d.decision),
        semantic: 'wait',
      }
    case 'checkpoint.created':
    case 'checkpoint.restored':
      return { ...base, kind: t === 'checkpoint.created' ? 'checkpoint.created' : 'checkpoint.restored', runRef, ref: str(d.checkpoint_ref) ?? str(e.aggregate_ref) }
    case 'memory.created':
    case 'memory.updated':
    case 'memory.extracted':
    case 'memory.forgotten':
      return { ...base, kind: 'memory.changed', runRef, ref: str(d.memory_ref) ?? str(e.aggregate_ref), status: t.slice('memory.'.length) }
    case 'artifact.created':
      return { ...base, kind: 'artifact.created', runRef, ref: str(d.artifact_ref) ?? str(e.aggregate_ref), semantic: 'write', ...(title ? { title } : {}) }
    case 'run.status_changed':
    case 'run.stopped':
    case 'run.settled':
    case 'run.finalized':
    case 'run.reconciled':
    case 'run.queued':
    case 'run.claimed':
      return { ...base, kind: 'run.status', runRef, status: str(d.status) ?? t.slice('run.'.length) }
    case 'run.steered':
      return { ...base, kind: 'run.steered', runRef }
    case 'herdr.observability_disconnected':
      return { ...base, kind: 'observability.gap', runRef }
    case 'cursor_expired':
    case 'herdr.events_lost':
      return { ...base, kind: 'stream.reset' }
    default:
      if (t.startsWith('team.')) return { ...base, kind: 'team.changed', teamRef: base.teamRef ?? str(e.aggregate_ref), status: t.slice('team.'.length) }
      if (t.startsWith('stream.')) return { ...base, kind: 'stream.reset' }
      return null
  }
}

/** 历史回填：排序 + 按 event_id 去重，丢弃认不出的事件 */
export function normalizeRunEvents(list: readonly AssistantEvent[]): CockpitEvent[] {
  const seen = new Set<string>()
  const out: CockpitEvent[] = []
  for (const e of list) {
    if (seen.has(e.event_id)) continue
    seen.add(e.event_id)
    const n = normalizeAssistantEvent(e)
    if (n) out.push(n)
  }
  return out.sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0))
}

/** 驾驶舱作用域：一个编队线程或一个 Bot 线程，加上它当前已知的 Run 集合 */
export interface CockpitScope {
  teamRef?: string
  botRef?: string
  runRefs: ReadonlySet<string>
}

/** 没有关联信息的事件不猜归属；stream.reset 对所有作用域都生效 */
export function eventInScope(ev: CockpitEvent, scope: CockpitScope): boolean {
  if (ev.kind === 'stream.reset') return true
  if (scope.teamRef && ev.teamRef === scope.teamRef) return true
  if (scope.botRef && ev.botRef === scope.botRef) return true
  if (ev.runRef && scope.runRefs.has(ev.runRef)) return true
  if (ev.parentRunRef && scope.runRefs.has(ev.parentRunRef)) return true
  return false
}
