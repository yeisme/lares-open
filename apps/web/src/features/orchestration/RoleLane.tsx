import { useState } from 'react'
import {
  ArrowRightLeft,
  ChevronRight,
  GitBranch,
  Layers,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'
import {
  isReconcileOnlyStatus,
  MAX_SUBAGENT_DEPTH,
  type ExtendedSubagentStatus,
  type OrchestrationSubagent,
  type RoleLaneId,
} from './subagent-store'

export const ROLE_LANE_META: Record<
  RoleLaneId,
  { title: string; subtitle: string }
> = {
  lead: { title: 'Lead', subtitle: '架构拆解与协调泳道' },
  worker: { title: 'Worker', subtitle: '并行编码与实现泳道' },
  reviewer: { title: 'Reviewer', subtitle: '静态门禁与代码审阅泳道' },
  research: { title: 'Research', subtitle: '只读调研与上下文探针泳道' },
}

export interface PrimaryActionSpec {
  kind: 'steer' | 'handle' | 'view_result' | 'rerun' | 'reconcile'
  label: string
}

export function getPrimaryActionForStatus(
  status: ExtendedSubagentStatus,
): PrimaryActionSpec {
  switch (status) {
    case 'working':
      return { kind: 'steer', label: 'Steer' }
    case 'needs_you':
      return { kind: 'handle', label: '处理' }
    case 'done':
      return { kind: 'view_result', label: '查看结果' }
    case 'failed':
      return { kind: 'rerun', label: '重新运行' }
    case 'unknown':
    case 'stale':
    case 'lost':
    default:
      return { kind: 'reconcile', label: '对账' }
  }
}

function toSemanticStatus(status: ExtendedSubagentStatus): {
  semantic: SemanticStatus
  label?: string
} {
  if (status === 'stale') return { semantic: 'unknown', label: '状态陈旧' }
  if (status === 'lost') return { semantic: 'unknown', label: '心跳失联' }
  return { semantic: status }
}

export interface RoleLaneProps {
  lane: RoleLaneId
  nodes: readonly OrchestrationSubagent[]
  selectedNodeId: string | null
  onSelectNode: (id: string) => void
  onSteer: (id: string, text: string) => Promise<boolean> | void
  onHandleNeedsYou: (id: string) => Promise<boolean> | void
  onViewResult: (id: string) => void
  onRerunFailed: (id: string) => Promise<unknown> | void
  onReconcile: (id: string) => Promise<void> | void
  onModelSwap: (id: string, nextModel: string, reason: string) => Promise<unknown> | void
  onRequestSpawnChild: (parent: OrchestrationSubagent) => void
}

export function RoleLane({
  lane,
  nodes,
  selectedNodeId,
  onSelectNode,
  onSteer,
  onHandleNeedsYou,
  onViewResult,
  onRerunFailed,
  onReconcile,
  onModelSwap,
  onRequestSpawnChild,
}: RoleLaneProps) {
  const meta = ROLE_LANE_META[lane]
  const [activeSteerId, setActiveSteerId] = useState<string | null>(null)
  const [steerInput, setSteerInput] = useState('')
  const [activeSwapId, setActiveSwapId] = useState<string | null>(null)
  const [swapModel, setSwapModel] = useState('')
  const [swapReason, setSwapReason] = useState('升级模型继续推理')
  const [expandedResultId, setExpandedResultId] = useState<string | null>(null)

  const handlePrimaryClick = (node: OrchestrationSubagent) => {
    const action = getPrimaryActionForStatus(node.status)
    switch (action.kind) {
      case 'steer':
        setActiveSwapId(null)
        setActiveSteerId((prev) => (prev === node.id ? null : node.id))
        break
      case 'handle':
        void onHandleNeedsYou(node.id)
        break
      case 'view_result':
        onViewResult(node.id)
        setExpandedResultId((prev) => (prev === node.id ? null : node.id))
        break
      case 'rerun':
        void onRerunFailed(node.id)
        break
      case 'reconcile':
        void onReconcile(node.id)
        break
    }
  }

  return (
    <section
      data-testid={`role-lane-${lane}`}
      aria-label={`${meta.title} 泳道`}
      className="flex flex-col gap-2.5 rounded-lg border border-hairline bg-card p-3.5 shadow-hud-float"
    >
      <header className="flex items-center justify-between gap-2 border-b border-hairline pb-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-surface-raised text-muted-foreground">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-foreground">{meta.title}</h3>
            <p className="truncate text-xs text-muted-foreground">{meta.subtitle}</p>
          </div>
        </div>
        <span
          data-testid={`role-lane-count-${lane}`}
          className="rounded-md bg-surface-raised px-2 py-0.5 font-mono text-xs text-muted-foreground"
        >
          {nodes.length}
        </span>
      </header>

      {nodes.length === 0 ? (
        <p className="rounded-md bg-surface-sunken px-3 py-3 text-xs text-muted-foreground">
          当前 {meta.title} 泳道暂无子代理。
        </p>
      ) : (
        <ul className="flex flex-col gap-2" role="list">
          {nodes.map((node) => {
            const action = getPrimaryActionForStatus(node.status)
            const statusSpec = toSemanticStatus(node.status)
            const isSelected = selectedNodeId === node.id
            const reconcileOnly = isReconcileOnlyStatus(node.status)
            const isDepthTwo = node.depth >= MAX_SUBAGENT_DEPTH

            return (
              <li
                key={node.id}
                data-testid="subagent-node"
                data-node-id={node.id}
                data-depth={node.depth}
                data-status={node.status}
                style={{
                  contentVisibility: 'auto',
                  containIntrinsicSize: 'auto 88px',
                }}
                className={`rounded-md border p-3 transition-colors ${
                  isDepthTwo ? 'ml-5 border-l-2 border-l-brand/40' : ''
                } ${
                  isSelected
                    ? 'border-brand/50 bg-selected'
                    : 'border-hairline bg-surface-raised'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    className="flex min-w-0 flex-1 flex-col items-start gap-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                        D{node.depth}
                      </span>
                      <span className="font-mono text-xs font-medium text-foreground">
                        {node.runtime}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {node.model}
                      </span>
                      <StatusPill
                        status={statusSpec.semantic}
                        label={statusSpec.label}
                      />
                    </div>
                    <p className="line-clamp-2 text-xs text-foreground">
                      {node.brief}
                    </p>
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`subagent-primary-action-${node.id}`}
                      data-action-kind={action.kind}
                      onClick={() => handlePrimaryClick(node)}
                      className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                        action.kind === 'reconcile'
                          ? 'border border-hairline bg-control text-foreground hover:bg-control-hover'
                          : action.kind === 'rerun'
                            ? 'bg-destructive text-primary-foreground hover:opacity-90'
                            : action.kind === 'handle'
                              ? 'bg-warning text-primary-foreground hover:opacity-90'
                              : 'bg-brand text-brand-foreground hover:opacity-90'
                      }`}
                    >
                      {action.kind === 'reconcile' ? (
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      ) : null}
                      <span>{action.label}</span>
                    </button>

                    {!reconcileOnly ? (
                      <button
                        type="button"
                        data-testid={`subagent-model-swap-${node.id}`}
                        onClick={() => {
                          setActiveSteerId(null)
                          setSwapModel(node.model)
                          setActiveSwapId((prev) => (prev === node.id ? null : node.id))
                        }}
                        title="非破坏性 Model Swap（保留原节点谱系）"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ArrowRightLeft className="h-3 w-3" aria-hidden="true" />
                        <span>换模</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      data-testid={`subagent-spawn-child-${node.id}`}
                      onClick={() => onRequestSpawnChild(node)}
                      title={
                        isDepthTwo
                          ? '已达最大深度 depth=2（尝试创建 depth=3 将被拒绝）'
                          : '在此节点下派生 depth=2 子代理'
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Plus className="h-3 w-3" aria-hidden="true" />
                      <span>D{node.depth + 1}</span>
                    </button>
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                  <span>id: {node.id}</span>
                  <span>ws: {node.workspace_mode}</span>
                  {node.worktree_branch ? (
                    <span className="inline-flex items-center gap-1">
                      <GitBranch className="h-3 w-3" aria-hidden="true" />
                      {node.worktree_branch}
                    </span>
                  ) : null}
                  <span>tokens: {node.tokens_used.toLocaleString()}</span>
                  {node.diff_stat ? <span>diff: {node.diff_stat}</span> : null}
                </div>

                {node.previous_id ? (
                  <div
                    data-testid={`subagent-lineage-${node.id}`}
                    className="mt-2 flex flex-wrap items-center gap-1.5 rounded-sm border border-hairline bg-surface-sunken px-2 py-1 font-mono text-[11px] text-muted-foreground"
                  >
                    <ChevronRight className="h-3 w-3 text-brand" aria-hidden="true" />
                    <span>非破坏性谱系：</span>
                    <span>{node.previous_id}</span>
                    {node.previous_model ? (
                      <span>
                        ({node.previous_model} → {node.model})
                      </span>
                    ) : null}
                    {node.swap_reason ? <span>· {node.swap_reason}</span> : null}
                  </div>
                ) : null}

                {reconcileOnly ? (
                  <p className="mt-2 text-[11px] text-muted-foreground">
                    Fail-Closed：状态未知/陈旧/失联仅允许「对账」，禁止盲目重试。
                  </p>
                ) : null}

                {activeSteerId === node.id ? (
                  <form
                    className="mt-2.5 flex items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!steerInput.trim()) return
                      void onSteer(node.id, steerInput)
                      setSteerInput('')
                      setActiveSteerId(null)
                    }}
                  >
                    <input
                      type="text"
                      value={steerInput}
                      onChange={(e) => setSteerInput(e.target.value)}
                      placeholder="输入纠偏指令（Steer）..."
                      className="h-7 flex-1 rounded-md border border-hairline bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <button
                      type="submit"
                      className="h-7 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90"
                    >
                      发送
                    </button>
                  </form>
                ) : null}

                {activeSwapId === node.id ? (
                  <form
                    data-testid={`model-swap-form-${node.id}`}
                    className="mt-2.5 flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-background p-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!swapModel.trim()) return
                      void onModelSwap(node.id, swapModel, swapReason)
                      setActiveSwapId(null)
                    }}
                  >
                    <input
                      type="text"
                      aria-label="目标模型"
                      value={swapModel}
                      onChange={(e) => setSwapModel(e.target.value)}
                      placeholder="新模型名称（如 claude-opus-4）"
                      className="h-7 min-w-40 flex-1 rounded-md border border-hairline bg-surface-raised px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <input
                      type="text"
                      aria-label="切换原因"
                      value={swapReason}
                      onChange={(e) => setSwapReason(e.target.value)}
                      placeholder="原因"
                      className="h-7 min-w-36 flex-1 rounded-md border border-hairline bg-surface-raised px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                    <button
                      type="submit"
                      className="h-7 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90"
                    >
                      确认非破坏性换模
                    </button>
                  </form>
                ) : null}

                {expandedResultId === node.id && node.result_summary ? (
                  <div
                    data-testid={`subagent-result-${node.id}`}
                    className="mt-2 rounded-md border border-hairline bg-surface-sunken px-2.5 py-2 text-xs text-foreground"
                  >
                    {node.result_summary}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
