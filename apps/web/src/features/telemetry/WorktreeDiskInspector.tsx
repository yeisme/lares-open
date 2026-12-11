import { FolderGit2, HardDrive, ShieldAlert, Trash2 } from 'lucide-react'
import { StatusPill } from '../../primitives'
import { evaluateWorktreePrune, type WorktreeDiskEntry } from './telemetry-types'

export interface WorktreeDiskInspectorProps {
  worktrees: readonly WorktreeDiskEntry[]
  className?: string
}

export function WorktreeDiskInspector({
  worktrees,
  className = '',
}: WorktreeDiskInspectorProps) {
  const totalDiskMb = worktrees.reduce((sum, w) => sum + (w.disk_mb ?? 0), 0)
  const hasUnknownDisk = worktrees.some((w) => w.disk_mb === null)

  return (
    <section
      data-testid="worktree-disk-inspector"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderGit2 className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">Git Worktree 磁盘与三闸门安全清理检查</h3>
        </div>
        <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-muted-foreground">
          <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
          总占用: {hasUnknownDisk ? '含未知' : `${totalDiskMb} MB`}
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        {worktrees.map((wt) => {
          const evalResult = evaluateWorktreePrune(wt)
          return (
            <div
              key={wt.id}
              data-testid={`worktree-row-${wt.id}`}
              className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-foreground">{wt.branch}</span>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {wt.disk_mb !== null ? `${wt.disk_mb} MB` : '磁盘未知'}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{wt.path}</div>
                </div>
                <StatusPill
                  status={evalResult.eligible ? 'done' : 'needs_you'}
                  label={evalResult.eligible ? '三闸门通过 · 可安全清理' : '受保护 · 禁止清理'}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span
                  className={`rounded border border-hairline px-2 py-0.5 font-mono ${
                    evalResult.gates.clean_tree ? 'bg-control text-success' : 'bg-control text-destructive'
                  }`}
                >
                  Gate 1 工作区洁净: {wt.dirty_files === 0 ? '通过 (0 dirty)' : `阻塞 (${wt.dirty_files} dirty)`}
                </span>
                <span
                  className={`rounded border border-hairline px-2 py-0.5 font-mono ${
                    evalResult.gates.no_active_lease ? 'bg-control text-success' : 'bg-control text-warning'
                  }`}
                >
                  Gate 2 无活跃租约: {wt.lease_owner ? `阻塞 (${wt.lease_owner})` : '通过 (空闲)'}
                </span>
                <span
                  className={`rounded border border-hairline px-2 py-0.5 font-mono ${
                    evalResult.gates.merged_or_archived ? 'bg-control text-success' : 'bg-control text-warning'
                  }`}
                >
                  Gate 3 已合入/归档: {evalResult.gates.merged_or_archived ? '通过' : '阻塞 (未合入)'}
                </span>
              </div>

              {evalResult.eligible ? (
                <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1 text-success">
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    可执行 git worktree remove（只读检查面板不自动删盘）
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-[11px] text-warning">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>阻塞原因：{evalResult.blocking_reasons.join('；')}</span>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
