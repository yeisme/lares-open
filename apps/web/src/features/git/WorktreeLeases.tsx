import { useState } from 'react'
import type { GitWorktreeOverview } from '@pa/contracts'
import { AlertTriangle, GitBranch, Lock, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'

export interface WorktreeDeleteGateResult {
  canDelete: boolean
  requiresDestructiveConfirm: boolean
  blockedReasons: Array<{
    gate: 'primary' | 'active_lease' | 'dirty' | 'unmerged'
    code: 'primary_protected' | 'worktree_busy' | 'worktree_dirty' | 'worktree_unmerged'
    label: string
  }>
}

/**
 * Evaluates the explicit 3-gate Worktree deletion contract:
 * 1. Active writer lease -> HARD BLOCKED (`worktree_busy`)
 * 2. Dirty working tree -> requires explicit `confirm_destructive: true` (`worktree_dirty`)
 * 3. Unmerged commits (`ahead > 0`) -> HARD BLOCKED (`worktree_unmerged`)
 */
export function evaluateWorktreeDeleteGates(wt: GitWorktreeOverview): WorktreeDeleteGateResult {
  const blockedReasons: WorktreeDeleteGateResult['blockedReasons'] = []

  if (wt.is_primary) {
    blockedReasons.push({
      gate: 'primary',
      code: 'primary_protected',
      label: '主工作区受保护，禁止删除',
    })
  }

  if (wt.lease_status === 'active') {
    blockedReasons.push({
      gate: 'active_lease',
      code: 'worktree_busy',
      label: `活跃写租约阻断（${wt.bound_agent_label ?? 'active writer lease'}）`,
    })
  }

  if (wt.dirty_count > 0) {
    blockedReasons.push({
      gate: 'dirty',
      code: 'worktree_dirty',
      label: `存在 ${wt.dirty_count} 个未提交脏文件，需 confirm_destructive: true 确认`,
    })
  }

  if (wt.ahead > 0) {
    blockedReasons.push({
      gate: 'unmerged',
      code: 'worktree_unmerged',
      label: `存在 ${wt.ahead} 个未合并提交（ahead > 0），禁止销毁`,
    })
  }

  const hardBlocked = blockedReasons.some(
    (r) => r.gate === 'primary' || r.gate === 'active_lease' || r.gate === 'unmerged',
  )
  const requiresDestructiveConfirm = !hardBlocked && wt.dirty_count > 0

  return {
    canDelete: !hardBlocked,
    requiresDestructiveConfirm,
    blockedReasons,
  }
}

function leaseStatusToPill(status: GitWorktreeOverview['lease_status']): {
  semantic: SemanticStatus
  label: string
} {
  switch (status) {
    case 'active':
      return { semantic: 'working', label: '活跃写租约' }
    case 'dirty_held':
      return { semantic: 'needs_you', label: '脏工作区挂起' }
    case 'released':
      return { semantic: 'done', label: '已释放' }
    case 'pruned':
      return { semantic: 'unknown', label: '已清理' }
    default:
      return { semantic: 'unknown', label: '未纳管' }
  }
}

export interface WorktreeLeasesProps {
  worktrees: GitWorktreeOverview[]
  busy?: boolean
  onCreateWorktree: (branch: string, startPoint?: string) => void
  onDeleteCleanWorktree: (wt: GitWorktreeOverview) => void
  onRequestDeleteDirtyWorktree: (wt: GitWorktreeOverview) => void
}

export function WorktreeLeases({
  worktrees,
  busy = false,
  onCreateWorktree,
  onDeleteCleanWorktree,
  onRequestDeleteDirtyWorktree,
}: WorktreeLeasesProps) {
  const [newBranch, setNewBranch] = useState('')
  const [startPoint, setStartPoint] = useState('main')

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault()
    const branch = newBranch.trim()
    if (!branch) return
    onCreateWorktree(branch, startPoint.trim() || undefined)
    setNewBranch('')
  }

  return (
    <div data-testid="git-worktree-leases" className="space-y-3">
      {/* Create isolated worktree */}
      <form
        onSubmit={handleCreate}
        className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-sidebar p-3"
      >
        <input
          type="text"
          data-testid="worktree-new-branch-input"
          value={newBranch}
          onChange={(e) => setNewBranch(e.target.value)}
          placeholder="新建 Worktree 分支名（如 feat/agent-task）"
          className="h-7 min-w-[200px] flex-1 rounded-md border border-hairline bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground"
        />
        <input
          type="text"
          value={startPoint}
          onChange={(e) => setStartPoint(e.target.value)}
          placeholder="基线分支 (main)"
          className="h-7 w-32 rounded-md border border-hairline bg-surface-sunken px-2 font-mono text-xs text-foreground"
        />
        <button
          type="submit"
          data-testid="worktree-create-button"
          disabled={busy || !newBranch.trim()}
          className="inline-flex h-7 items-center gap-1 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>创建 Worktree</span>
        </button>
      </form>

      {/* 3-gate deletion policy legend */}
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface-raised px-3 py-2 text-[11px] text-muted-foreground">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span>
          Worktree 三道删除门：① 活跃写租约硬阻断 ② 脏工作区须显式 confirm_destructive ③ 未合并提交（ahead &gt; 0）禁止销毁
        </span>
      </div>

      {/* Worktree cards */}
      {worktrees.length === 0 ? (
        <p className="rounded-md border border-hairline bg-sidebar p-4 text-xs text-muted-foreground">
          当前仓库未发现 Worktree
        </p>
      ) : (
        <ul className="space-y-2">
          {worktrees.map((wt) => {
            const gate = evaluateWorktreeDeleteGates(wt)
            const pill = leaseStatusToPill(wt.lease_status)
            return (
              <li
                key={`${wt.branch}:${wt.path_label}`}
                data-testid={`worktree-card-${wt.branch}`}
                className="rounded-md border border-hairline bg-sidebar p-3 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <GitBranch className="h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
                      <span className="font-mono font-semibold text-foreground">{wt.branch}</span>
                      {wt.is_primary ? (
                        <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium text-brand">
                          Primary
                        </span>
                      ) : null}
                      <StatusPill status={pill.semantic} label={pill.label} />
                    </div>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
                      <span>{wt.path_label}</span>
                      {wt.bound_agent_label ? (
                        <span className="text-foreground">lease: {wt.bound_agent_label}</span>
                      ) : null}
                      <span>
                        ↑{wt.ahead} / ↓{wt.behind}
                      </span>
                      <span>dirty: {wt.dirty_count}</span>
                      <span>checkpoints: {wt.checkpoint_count}</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid={`worktree-delete-${wt.branch}`}
                    disabled={busy || !gate.canDelete}
                    onClick={() =>
                      gate.requiresDestructiveConfirm
                        ? onRequestDeleteDirtyWorktree(wt)
                        : onDeleteCleanWorktree(wt)
                    }
                    className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      gate.requiresDestructiveConfirm
                        ? 'border-warning/50 bg-control text-warning hover:bg-control-hover'
                        : 'border-destructive/40 bg-control text-destructive hover:bg-control-hover'
                    }`}
                  >
                    {!gate.canDelete ? (
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {!gate.canDelete
                        ? '已阻断销毁'
                        : gate.requiresDestructiveConfirm
                          ? '确认销毁脏工作区'
                          : '删除 Worktree'}
                    </span>
                  </button>
                </div>

                {/* Explicit 3-gate status badges */}
                {gate.blockedReasons.length > 0 ? (
                  <div
                    data-testid={`worktree-gates-${wt.branch}`}
                    className="mt-2.5 flex flex-wrap gap-1.5 border-t border-hairline pt-2"
                  >
                    {gate.blockedReasons.map((reason) => (
                      <span
                        key={reason.code}
                        data-gate-code={reason.code}
                        className={`inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-medium ${
                          reason.gate === 'dirty'
                            ? 'bg-surface-raised text-warning'
                            : 'bg-surface-raised text-destructive'
                        }`}
                      >
                        <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{reason.label}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
