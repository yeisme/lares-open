import { QueueApiError } from '@pa/api-client/queue-api'
import type {
  AssigneeSuggestion,
  BulkDispatchResult,
  QueueLane,
  QueueLanes,
  QueuePriority,
  QueueRunItem,
  QueueTransport,
  ReassignResult,
  SuggestAssignees,
} from '@pa/api-client/queue-api'

const AGO = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const run = (n: number, status: 'running' | 'queued', priority: number, title: string, ageMin: number, todo_ref?: string): QueueRunItem => ({
  run_ref: `run_q_${n}`,
  status,
  queue_state: status,
  priority,
  enqueued_at: AGO(ageMin),
  ...(status === 'running' ? { started_at: AGO(Math.max(0, ageMin - 1)) } : {}),
  created_at: AGO(ageMin + 1),
  ...(todo_ref ? { todo_ref } : {}),
  title,
})

const seedLanes = (): QueueLane[] => [
  {
    bot_ref: 'bot_drama_writer',
    display_name: '内容与文档助手',
    max_concurrent_runs: 3,
    queue_limit: 8,
    paused: false,
    running: [run(1, 'running', 80, 'Q4 发布说明与变更摘要', 22), run(2, 'running', 70, '客户常见问题更新', 9), run(3, 'running', 70, '产品更新公告润色', 3)],
    queued: [run(4, 'queued', 80, '下周产品路线图大纲', 2), run(5, 'queued', 40, '帮助中心入门文案', 1)],
    free_slots: 0,
    queue_room: 6,
  },
  {
    bot_ref: 'bot_media_producer',
    display_name: '发布与交付助手',
    max_concurrent_runs: 2,
    queue_limit: 6,
    paused: false,
    running: [run(6, 'running', 80, '版本交付包校验与归档', 14)],
    queued: [run(7, 'queued', 100, '发布渠道推送准备（紧急）', 4), run(8, 'queued', 70, '发布头图 3 选 1', 3), run(9, 'queued', 40, '复盘材料整理', 2)],
    free_slots: 1,
    queue_room: 3,
  },
  {
    bot_ref: 'bot_hermes_steward',
    display_name: '日常管家',
    max_concurrent_runs: 1,
    queue_limit: 8,
    paused: false,
    running: [run(10, 'running', 70, '整理本周运行复盘周报', 31, 'todo_weekly_brief')],
    queued: [],
    free_slots: 0,
    queue_room: 8,
  },
  {
    bot_ref: 'bot_research_lead',
    display_name: '研究组长',
    max_concurrent_runs: 2,
    queue_limit: 8,
    paused: false,
    running: [],
    queued: [],
    free_slots: 2,
    queue_room: 8,
  },
  {
    bot_ref: 'bot_pinax_archivist',
    display_name: '归档助手',
    max_concurrent_runs: 1,
    queue_limit: 4,
    paused: true,
    running: [],
    queued: [run(11, 'queued', 70, '解决周三下午的日程冲突', 40, 'todo_calendar_conflict')],
    free_slots: 1,
    queue_room: 3,
  },
]

const refresh = (l: QueueLane): QueueLane => ({
  ...l,
  free_slots: Math.max(0, l.max_concurrent_runs - l.running.length),
  queue_room: Math.max(0, l.queue_limit - l.queued.length),
})

/** 演示：内存里五个 Agent 的泳道（一个并行满载、一个暂停）；写操作只改内存，不会真的运行任何东西 */
export class MockQueueTransport implements QueueTransport {
  private laneList = seedLanes()
  private globalCap: number | null = 6

  private lane(botRef: string): QueueLane {
    const l = this.laneList.find((x) => x.bot_ref === botRef)
    if (!l) throw new QueueApiError(404, 'not_found', '没有这个 Agent。')
    return l
  }
  private snapshot(): QueueLanes {
    return {
      lanes: this.laneList.map((l) => structuredClone(refresh(l))),
      global: { max_concurrent_runs: this.globalCap, active_runs: this.laneList.reduce((n, l) => n + l.running.length, 0) },
      limits: { max_bot_concurrency: 8, max_bot_queue_limit: 64, priorities: [100, 80, 70, 40, 20] },
    }
  }
  private apply(botRef: string, fn: (l: QueueLane) => void): QueueLane {
    const l = this.lane(botRef)
    fn(l)
    Object.assign(l, refresh(l))
    return structuredClone(l)
  }
  private find(runRef: string): { lane: QueueLane; idx: number } {
    for (const lane of this.laneList) {
      const idx = lane.queued.findIndex((r) => r.run_ref === runRef)
      if (idx >= 0) return { lane, idx }
    }
    throw new QueueApiError(409, 'not_queued', '这条已经不在排队了。')
  }

  async lanes() {
    return this.snapshot()
  }
  async setGlobalCap(cap: number | null) {
    if (cap !== null && (cap < 1 || cap > 64)) throw new QueueApiError(400, 'invalid_argument', '全局上限在 1 到 64 之间。')
    this.globalCap = cap
  }
  async setConcurrency(botRef: string, patch: { max_concurrent_runs?: number; queue_limit?: number }) {
    if (patch.max_concurrent_runs !== undefined && (patch.max_concurrent_runs < 1 || patch.max_concurrent_runs > 8)) throw new QueueApiError(400, 'invalid_argument', '并行数在 1 到 8 之间。')
    if (patch.queue_limit !== undefined && (patch.queue_limit < 1 || patch.queue_limit > 64)) throw new QueueApiError(400, 'invalid_argument', '队列上限在 1 到 64 之间。')
    return this.apply(botRef, (l) => {
      if (patch.max_concurrent_runs !== undefined) l.max_concurrent_runs = patch.max_concurrent_runs
      if (patch.queue_limit !== undefined) l.queue_limit = patch.queue_limit
      // 并行位变多时，排队里最靠前的补上来（演示 resume / 扩容后自动出队）
      while (!l.paused && l.running.length < l.max_concurrent_runs && l.queued.length > 0) {
        const next = l.queued.shift()!
        l.running.push({ ...next, status: 'running', queue_state: 'running', started_at: AGO(0) })
      }
    })
  }
  async setPaused(botRef: string, paused: boolean) {
    return this.apply(botRef, (l) => {
      l.paused = paused
      while (!paused && l.running.length < l.max_concurrent_runs && l.queued.length > 0) {
        const next = l.queued.shift()!
        l.running.push({ ...next, status: 'running', queue_state: 'running', started_at: AGO(0) })
      }
    })
  }
  async reorder(runRef: string, input: { priority?: QueuePriority; position?: 'front' | 'back' }) {
    const { lane, idx } = this.find(runRef)
    const [item] = lane.queued.splice(idx, 1)
    if (input.priority !== undefined) item!.priority = input.priority
    if (input.position === 'front') lane.queued.unshift(item!)
    else lane.queued.push(item!)
    // 同优先级内保持前后顺序，高优先级排前面
    lane.queued.sort((a, b) => b.priority - a.priority)
    if (input.position === 'front') {
      const at = lane.queued.findIndex((r) => r.run_ref === runRef)
      const first = lane.queued.findIndex((r) => r.priority === item!.priority)
      if (at > first) lane.queued.splice(first, 0, ...lane.queued.splice(at, 1))
    }
    return structuredClone(item!)
  }
  async cancelQueued(runRef: string) {
    const { lane, idx } = this.find(runRef)
    const [item] = lane.queued.splice(idx, 1)
    Object.assign(lane, refresh(lane))
    return { ...item!, status: 'cancelled', queue_state: 'cancelled' }
  }

  private detach(todoRef: string, runRef?: string) {
    for (const lane of this.laneList) {
      const q = lane.queued.findIndex((r) => (todoRef && r.todo_ref === todoRef) || r.run_ref === runRef)
      if (q >= 0) return { item: lane.queued.splice(q, 1)[0]!, lane, where: 'queued' as const }
      const r = lane.running.findIndex((x) => (todoRef && x.todo_ref === todoRef) || x.run_ref === runRef)
      if (r >= 0) return { item: lane.running.splice(r, 1)[0]!, lane, where: 'running' as const }
    }
    return null
  }
  async reassign(todoRef: string, input: { assignee: { kind: 'bot' | 'team'; ref: string }; cancelPrevious?: boolean; cancelRunning?: boolean }): Promise<ReassignResult> {
    const target = input.assignee.kind === 'bot' ? this.lane(input.assignee.ref) : null
    if (target && target.queued.length >= target.queue_limit) throw new QueueApiError(409, 'queue_capacity_exceeded', `${target.display_name} 的队列已满。`)
    const prev = this.detach(todoRef)
    if (prev) Object.assign(prev.lane, refresh(prev.lane))
    const runRef = `run_q_${Date.now() % 100000}`
    if (target) {
      const free = !target.paused && target.running.length < target.max_concurrent_runs
      const item: QueueRunItem = { run_ref: runRef, status: free ? 'running' : 'queued', queue_state: free ? 'running' : 'queued', ...(free ? { started_at: AGO(0) } : {}), priority: prev?.item.priority ?? 70, enqueued_at: AGO(0), todo_ref: todoRef, title: prev?.item.title ?? todoRef }
      ;(free ? target.running : target.queued).push(item)
      Object.assign(target, refresh(target))
    }
    return {
      assignee: input.assignee,
      previous_run: prev ? { run_ref: prev.item.run_ref, action: prev.where === 'queued' || input.cancelPrevious !== false ? 'cancelled' : 'detached' } : null,
      run_ref: runRef,
      status: 'queued',
    }
  }
  async bulkDispatch(todoRefs: string[], assignee: { kind: 'bot' | 'team'; ref: string }): Promise<BulkDispatchResult> {
    const out: BulkDispatchResult = { assignee, dispatched: [], skipped: [] }
    const target = assignee.kind === 'bot' ? this.lane(assignee.ref) : null
    for (const ref of todoRefs) {
      if (target && target.queued.length >= target.queue_limit) {
        out.skipped.push({ todo_ref: ref, reason: 'queue_full' })
        continue
      }
      const res = await this.reassign(ref, { assignee })
      out.dispatched.push({ todo_ref: ref, ...(res.run_ref ? { run_ref: res.run_ref } : {}) })
    }
    return out
  }
  async suggest(todoRef: string, limit = 6): Promise<SuggestAssignees> {
    const rows: AssigneeSuggestion[] = this.laneList.map((l) => {
      const load = (l.running.length + l.queued.length) / (l.max_concurrent_runs + l.queue_limit)
      const room = l.queued.length < l.queue_limit
      const available = room && !l.paused
      return {
        bot_ref: l.bot_ref,
        display_name: l.display_name,
        score: Math.round((1 - load) * 100) / 100 - (l.paused ? 0.5 : 0),
        available,
        lifecycle: 'active',
        success_rate: 0.9,
        running: l.running.length,
        queued: l.queued.length,
        max_concurrent_runs: l.max_concurrent_runs,
        queue_limit: l.queue_limit,
        reasons: [l.running.length < l.max_concurrent_runs ? '有空闲并行位' : '并行位已满', ...(l.paused ? ['队列已暂停'] : [])],
      }
    })
    return { todo_ref: todoRef, current: null, suggestions: rows.sort((a, b) => b.score - a.score).slice(0, limit) }
  }
}
