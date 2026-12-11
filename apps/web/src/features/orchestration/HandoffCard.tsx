import { useState } from 'react'
import {
  AGENT_RUNTIME_IDS,
  supportsNativeSwarm,
  type AgentRuntimeId,
} from '@pa/contracts'
import { ArrowRight, Send, ShieldCheck } from 'lucide-react'
import { InlineError } from '../../primitives'
import {
  SWARM_UNSUPPORTED_COPY,
  subagentStore,
  useOrchestrationState,
} from './subagent-store'

export interface HandoffCardProps {
  className?: string
}

export function HandoffCard({ className = '' }: HandoffCardProps) {
  const activeRuntime = useOrchestrationState((s) => s.activeRuntime)
  const handoffs = useOrchestrationState((s) => s.handoffs)
  const handoffLoading = useOrchestrationState((s) => s.handoffLoading)
  const handoffError = useOrchestrationState((s) => s.handoffError)

  const [toRuntime, setToRuntime] = useState<AgentRuntimeId>('codex')
  const [summary, setSummary] = useState('')
  const [nativeSwarm, setNativeSwarm] = useState(false)

  const targetSupportsSwarm = supportsNativeSwarm(toRuntime)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!summary.trim() || handoffLoading) return
    const record = await subagentStore.createHandoff({
      from_runtime: activeRuntime,
      to_runtime: toRuntime,
      summary,
      native_swarm: targetSupportsSwarm && nativeSwarm,
    })
    if (record) {
      setSummary('')
    }
  }

  return (
    <section
      data-testid="handoff-card"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ArrowRight className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">跨运行时交接 (Handoff)</h3>
        </div>
        <span className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
          <ShieldCheck className="h-3 w-3 text-success" aria-hidden="true" />
          自动 DLP 脱敏
        </span>
      </header>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md border border-hairline bg-surface-raised px-2 py-1 font-mono text-foreground">
            {activeRuntime}
          </span>
          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
          <select
            aria-label="目标运行时"
            data-testid="handoff-target-runtime"
            value={toRuntime}
            onChange={(e) => {
              const next = e.target.value as AgentRuntimeId
              setToRuntime(next)
              if (!supportsNativeSwarm(next)) setNativeSwarm(false)
            }}
            className="h-7 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {AGENT_RUNTIME_IDS.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              disabled={!targetSupportsSwarm}
              checked={targetSupportsSwarm && nativeSwarm}
              onChange={(e) => setNativeSwarm(e.target.checked)}
              className="rounded-sm border-hairline"
            />
            <span>携带 Native Swarm</span>
          </label>
        </div>

        {!targetSupportsSwarm ? (
          <p className="text-[11px] text-muted-foreground">
            目标 {toRuntime}：{SWARM_UNSUPPORTED_COPY}，将降级为 Subagent Tree 交接包。
          </p>
        ) : null}

        <textarea
          rows={2}
          aria-label="交接摘要"
          data-testid="handoff-summary-input"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          placeholder="填写已完成进度、关键决策与未决问题..."
          className="rounded-md border border-hairline bg-surface-raised p-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />

        <div className="flex justify-end">
          <button
            type="submit"
            data-testid="handoff-submit-button"
            disabled={handoffLoading || !summary.trim()}
            className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-3 w-3" aria-hidden="true" />
            <span>{handoffLoading ? '打包中...' : '生成交接包'}</span>
          </button>
        </div>
      </form>

      {handoffError ? <InlineError error={handoffError} /> : null}

      {handoffs.length > 0 ? (
        <ul className="flex flex-col gap-1.5 border-t border-hairline pt-2" role="list">
          {handoffs.slice(0, 3).map((item) => (
            <li
              key={item.id}
              data-testid="handoff-record"
              className="rounded-md border border-hairline bg-surface-raised px-2.5 py-2 text-xs"
            >
              <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                <span>
                  {item.from_runtime} → {item.to_runtime}
                </span>
                <span>{item.native_swarm ? 'swarm' : 'subagent-tree'}</span>
              </div>
              <p className="mt-1 text-foreground">{item.summary}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
