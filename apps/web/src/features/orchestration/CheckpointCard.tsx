import { useState } from 'react'
import { GitBranch, History, RotateCcw } from 'lucide-react'
import { ConfirmDialog, InlineError } from '../../primitives'
import {
  subagentStore,
  useOrchestrationState,
  type CheckpointItem,
} from './subagent-store'

export interface CheckpointCardProps {
  className?: string
}

export function CheckpointCard({ className = '' }: CheckpointCardProps) {
  const checkpoints = useOrchestrationState((s) => s.checkpoints)
  const rewindHistory = useOrchestrationState((s) => s.rewindHistory)
  const rewindLoading = useOrchestrationState((s) => s.rewindLoading)
  const rewindError = useOrchestrationState((s) => s.rewindError)

  const [pendingRewind, setPendingRewind] = useState<CheckpointItem | null>(null)

  const handleConfirmRewind = async () => {
    if (!pendingRewind) return
    const target = pendingRewind
    setPendingRewind(null)
    await subagentStore.executeCheckpointAction(target, 'rewind')
  }

  return (
    <section
      data-testid="checkpoint-card"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">检查点与回退 (Checkpoint)</h3>
        </div>
        <span className="font-mono text-xs text-muted-foreground">
          {checkpoints.length} 个快照
        </span>
      </header>

      {rewindError ? <InlineError error={rewindError} /> : null}

      {checkpoints.length === 0 ? (
        <p className="rounded-md bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
          暂无检查点快照。破坏性 Rewind 始终要求显式二次确认。
        </p>
      ) : (
        <ul className="flex flex-col gap-2" role="list">
          {checkpoints.map((ckpt) => (
            <li
              key={ckpt.checkpoint_ref}
              data-testid={`checkpoint-item-${ckpt.checkpoint_ref}`}
              className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-2.5 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{ckpt.label}</p>
                  <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {ckpt.checkpoint_ref} · {ckpt.branch} · {ckpt.files_changed} files
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`checkpoint-fork-${ckpt.checkpoint_ref}`}
                    disabled={rewindLoading}
                    onClick={() =>
                      void subagentStore.executeCheckpointAction(ckpt, 'fork')
                    }
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground hover:bg-control-hover disabled:opacity-50"
                  >
                    <GitBranch className="h-3 w-3" aria-hidden="true" />
                    <span>Fork</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`checkpoint-rewind-${ckpt.checkpoint_ref}`}
                    disabled={rewindLoading}
                    onClick={() => setPendingRewind(ckpt)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-destructive/40 bg-control px-2 text-xs font-medium text-destructive hover:bg-control-hover disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>Rewind</span>
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      {rewindHistory.length > 0 ? (
        <div className="flex flex-col gap-1 border-t border-hairline pt-2 font-mono text-[11px] text-muted-foreground">
          {rewindHistory.slice(0, 3).map((rec) => (
            <div key={rec.id} data-testid="checkpoint-history-item">
              [{rec.action}] {rec.checkpoint_ref}
              {rec.resulting_ref ? ` → ${rec.resulting_ref}` : ''}
            </div>
          ))}
        </div>
      ) : null}

      <ConfirmDialog
        open={pendingRewind !== null}
        destructive
        title="确认执行破坏性 Rewind？"
        description={
          pendingRewind
            ? `将把运行 ${pendingRewind.run_ref} 回退至检查点 ${pendingRewind.checkpoint_ref}（${pendingRewind.label}）。此操作会丢弃该检查点之后的未提交变更，建议先使用非破坏性 Fork。`
            : ''
        }
        confirmLabel="确认 Rewind"
        cancelLabel="取消"
        onCancel={() => setPendingRewind(null)}
        onConfirm={() => void handleConfirmRewind()}
      />
    </section>
  )
}
