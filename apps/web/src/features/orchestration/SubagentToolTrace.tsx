import { useState, type FormEvent } from 'react'
import { Activity, Send, X } from 'lucide-react'
import { Keycap, StatusPill } from '../../primitives'
import {
  buildToolTrace,
  isReconcileOnlyStatus,
  type OrchestrationSubagent,
} from './subagent-store'

export interface SubagentToolTraceProps {
  node: OrchestrationSubagent
  onClose: () => void
  /** Inline Steer composer submit; disabled for reconcile-only (unknown/stale/lost) nodes. */
  onSteer: (text: string) => Promise<boolean> | boolean | void
}

/**
 * Tool-trace detail view for the selected subagent node. Shows a deterministic trace derived
 * from the node's tools_summary / diff / steer notes, plus an inline Steer composer.
 * Fail-Closed: Steer is disabled for unknown/stale/lost nodes (those are reconcile-only).
 */
export function SubagentToolTrace({ node, onClose, onSteer }: SubagentToolTraceProps) {
  const [steerText, setSteerText] = useState('')
  const [sending, setSending] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const trace = buildToolTrace(node)
  const reconcileOnly = isReconcileOnlyStatus(node.status)

  const handleSteerSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = steerText.trim()
    if (!trimmed || reconcileOnly || sending) return
    setSending(true)
    setFeedback(null)
    const ok = await onSteer(trimmed)
    setSending(false)
    if (ok) {
      setSteerText('')
      setFeedback('纠偏指令已发送。')
    }
  }

  return (
    <section
      data-testid="subagent-tool-trace"
      data-node-id={node.id}
      aria-label={`子代理 ${node.id} 工具轨迹`}
      className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline pb-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Activity className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-foreground">
              工具轨迹 · {node.id}
            </h3>
            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {node.runtime} · {node.model} · depth {node.depth}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Keycap>Esc</Keycap>
          <button
            type="button"
            data-testid="subagent-tool-trace-close"
            aria-label="关闭工具轨迹"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <ol data-testid="subagent-tool-trace-list" className="flex flex-col gap-1.5" role="list">
        {trace.length === 0 ? (
          <li className="rounded-md bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
            暂无工具调用记录。
          </li>
        ) : (
          trace.map((entry) => (
            <li
              key={entry.seq}
              data-testid="subagent-tool-trace-entry"
              data-tool={entry.tool}
              className="flex items-start justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-2.5 py-1.5 text-xs"
            >
              <span className="flex min-w-0 items-start gap-2">
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  #{entry.seq}
                </span>
                <span className="shrink-0 rounded-sm bg-control px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                  {entry.tool}
                </span>
                <span className="min-w-0 truncate text-foreground">{entry.summary}</span>
              </span>
              {typeof entry.elapsed_ms === 'number' ? (
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                  {(entry.elapsed_ms / 1000).toFixed(1)}s
                </span>
              ) : null}
            </li>
          ))
        )}
      </ol>

      <form
        data-testid="subagent-tool-trace-steer"
        onSubmit={(e) => void handleSteerSubmit(e)}
        className="flex flex-col gap-1.5"
      >
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={`tool-trace-steer-${node.id}`} className="text-xs font-medium text-foreground">
            内联 Steer 纠偏
          </label>
          <StatusPill
            status={reconcileOnly ? 'unknown' : 'working'}
            label={reconcileOnly ? '仅对账 · 禁止 Steer' : '可发送纠偏'}
          />
        </div>
        <div className="flex items-center gap-2">
          <input
            id={`tool-trace-steer-${node.id}`}
            type="text"
            data-testid="subagent-tool-trace-steer-input"
            value={steerText}
            disabled={reconcileOnly || sending}
            onChange={(e) => setSteerText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !steerText) onClose()
            }}
            placeholder={
              reconcileOnly
                ? '状态未知/陈旧/失联：仅允许对账，禁止盲目 Steer。'
                : '输入纠偏指令，例如：改用语义令牌，不要硬编码颜色...'
            }
            className="h-8 flex-1 rounded-md border border-hairline bg-surface-sunken px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          />
          <button
            type="submit"
            data-testid="subagent-tool-trace-steer-submit"
            disabled={reconcileOnly || sending || steerText.trim().length === 0}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{sending ? '发送中...' : 'Steer'}</span>
          </button>
        </div>
        {feedback ? (
          <p data-testid="subagent-tool-trace-feedback" className="text-xs text-success">
            {feedback}
          </p>
        ) : null}
      </form>
    </section>
  )
}
