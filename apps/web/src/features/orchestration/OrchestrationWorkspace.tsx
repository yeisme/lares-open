import { useEffect, useRef } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import { RefreshCw, Sparkles } from 'lucide-react'
import { EmptyLiveState, InlineError, Keycap, StatusPill } from '../../primitives'
import { BtwSheet } from './BtwSheet'
import { CheckpointCard } from './CheckpointCard'
import { ContextXRay } from './ContextXRay'
import { HandoffCard } from './HandoffCard'
import { NativeSwarmBoard } from './NativeSwarmBoard'
import { PromptQueue } from './PromptQueue'
import {
  subagentStore,
  useOrchestrationState,
} from './subagent-store'
import { SubagentTree } from './SubagentTree'

export interface OrchestrationWorkspaceProps {
  sessionId?: string
  autoLoad?: boolean
  className?: string
}

export function OrchestrationWorkspace({
  sessionId = 'sess-main',
  autoLoad = true,
  className = '',
}: OrchestrationWorkspaceProps) {
  const activeRuntime = useOrchestrationState((s) => s.activeRuntime)
  const nodes = useOrchestrationState((s) => s.nodes)
  const loading = useOrchestrationState((s) => s.loading)
  const error = useOrchestrationState((s) => s.error)
  const reconcileReason = useOrchestrationState((s) => s.reconcileReason)
  const mainTranscript = useOrchestrationState((s) => s.mainTranscript)

  const subagentTreeRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    subagentStore.setSessionId(sessionId)
    if (autoLoad) {
      void subagentStore.loadSubagents(sessionId)
    }
  }, [sessionId, autoLoad])

  const workingCount = nodes.filter((n) => n.status === 'working').length
  const needsYouCount = nodes.filter((n) => n.status === 'needs_you').length
  const showFailClosedEmpty = Boolean(error) && nodes.length === 0

  return (
    <div
      data-testid="orchestration-workspace"
      className={`flex flex-col gap-5 ${className}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-card px-4 py-3 shadow-hud-float">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base font-semibold text-foreground">
            多 Agent 编排工作台
          </h1>
          <StatusPill
            status={needsYouCount > 0 ? 'needs_you' : workingCount > 0 ? 'working' : 'done'}
            label={
              needsYouCount > 0
                ? `${needsYouCount} 待处理`
                : workingCount > 0
                  ? `${workingCount} 运行中`
                  : `${nodes.length} 子代理`
            }
          />
          <span
            data-testid="main-transcript-count"
            className="font-mono text-xs text-muted-foreground"
          >
            主转录: {mainTranscript.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>运行时</span>
            <select
              aria-label="当前编排运行时"
              data-testid="orchestration-runtime-select"
              value={activeRuntime}
              onChange={(e) =>
                subagentStore.setActiveRuntime(e.target.value as AgentRuntimeId)
              }
              className="h-7 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {AGENT_RUNTIME_IDS.map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            data-testid="open-btw-button"
            onClick={() => subagentStore.setBtwOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Sparkles className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>/btw 速问</span>
            <Keycap>⌘/</Keycap>
          </button>

          <button
            type="button"
            data-testid="reconcile-subagents-button"
            disabled={loading}
            onClick={() => void subagentStore.loadSubagents(sessionId)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>{loading ? '对账中...' : '对账刷新'}</span>
          </button>
        </div>
      </header>

      {error && nodes.length > 0 ? (
        <InlineError
          error={error}
          actionLabel="重新对账"
          onAction={() => void subagentStore.loadSubagents(sessionId)}
        />
      ) : null}

      {showFailClosedEmpty ? (
        <EmptyLiveState
          title="编排控制面不可用"
          description="Fail-Closed 实时模式：未展示任何模拟子代理或伪造状态，请检查控制面后显式重新对账。"
          error={error}
          reconcileReason={reconcileReason}
          onRetry={() => void subagentStore.loadSubagents(sessionId)}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="flex flex-col gap-5 lg:col-span-8">
          <div ref={subagentTreeRef}>
            <SubagentTree />
          </div>
          <NativeSwarmBoard
            onFocusSubagentTree={() => {
              subagentTreeRef.current?.scrollIntoView?.({ behavior: 'smooth' })
            }}
          />
        </div>

        <aside className="flex flex-col gap-4 lg:col-span-4">
          <ContextXRay />
          <PromptQueue />
          <HandoffCard />
          <CheckpointCard />
        </aside>
      </div>

      <BtwSheet />
    </div>
  )
}
