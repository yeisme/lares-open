import type { UiSnapshot } from '@pa/contracts'

/**
 * 任务追踪：状态栏「待你处理 n · 目标 d/t」与任务板共用。
 * 目标完成只认控制面 goal.status === 'completed'；Run 结束、承诺全部完成都不推导目标完成。
 */
export type NeedsYouKind = 'approval' | 'intent_reconcile' | 'run_approval' | 'run_reconcile' | 'commitment_due'

export interface NeedsYouItem {
  id: string
  kind: NeedsYouKind
  ref: string
  title: string
  goalRef?: string
}

export interface GoalQuest {
  goalRef: string
  title: string
  status: string
  /** 承诺里已完成的数量 / 承诺总数（只作进度提示，不推导目标完成） */
  done: number
  total: number
  completed: boolean
}

export interface QuestLog {
  needsYou: NeedsYouItem[]
  goals: GoalQuest[]
  goalsDone: number
  goalsTotal: number
}

const RECONCILE = new Set(['unknown', 'reconcile_required'])

export function buildQuestLog(snapshot: UiSnapshot | null): QuestLog {
  if (!snapshot) return { needsYou: [], goals: [], goalsDone: 0, goalsTotal: 0 }
  const needsYou: NeedsYouItem[] = []
  for (const a of snapshot.action_intents) {
    if (a.status === 'awaiting_approval') needsYou.push({ id: `intent:${a.resource_id}`, kind: 'approval', ref: a.resource_id, title: a.preview_title, goalRef: a.goal_ref })
    else if (RECONCILE.has(a.status)) needsYou.push({ id: `intent:${a.resource_id}`, kind: 'intent_reconcile', ref: a.resource_id, title: a.preview_title, goalRef: a.goal_ref })
  }
  for (const r of snapshot.runs) {
    const title = r.summary ?? r.step_summary?.current_title ?? r.ref
    if (r.status === 'waiting_approval' || (r.status === 'running' && r.step_summary?.current_kind === 'approval_wait')) {
      needsYou.push({ id: `run:${r.ref}`, kind: 'run_approval', ref: r.ref, title, goalRef: r.goal_ref })
    } else if (RECONCILE.has(r.status)) {
      needsYou.push({ id: `run:${r.ref}`, kind: 'run_reconcile', ref: r.ref, title, goalRef: r.goal_ref })
    }
  }
  for (const c of snapshot.commitment_loops) {
    if (c.status === 'due' || c.status === 'at_risk' || c.status === 'unknown') {
      needsYou.push({ id: `commitment:${c.loop_id}`, kind: 'commitment_due', ref: c.loop_id, title: c.title, goalRef: c.goal_ref })
    }
  }
  const goals: GoalQuest[] = snapshot.goals
    .filter((g) => g.status !== 'cancelled' && g.status !== 'draft')
    .map((g) => {
      const loops = snapshot.commitment_loops.filter((c) => c.goal_ref === g.ref && c.status !== 'cancelled')
      return {
        goalRef: g.ref,
        title: g.title,
        status: g.status,
        done: loops.filter((c) => c.status === 'completed').length,
        total: loops.length,
        completed: g.status === 'completed',
      }
    })
  return { needsYou, goals, goalsDone: goals.filter((g) => g.completed).length, goalsTotal: goals.length }
}
