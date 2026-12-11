import { useMemo, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import { EmptyLiveState, StatusPill, type SemanticStatus } from '../../primitives'
import {
  MOCK_PLAN_DAG,
  isPlaybookMockMode,
  type PlanDagNode,
  type PlanDagSpec,
  type PlanNodeStatus,
} from './playbooks-mock-data'

export interface PlanDagViewerProps {
  mockMode?: boolean
  queryOverride?: string
  plan?: PlanDagSpec | null
  onReconcileNode?: (nodeId: string) => void
  className?: string
}

const NODE_W = 196
const NODE_H = 62
const COL_GAP = 64
const ROW_GAP = 28
const PAD_X = 24
const PAD_Y = 24

const STATUS_STROKE_CLASS: Record<PlanNodeStatus, string> = {
  done: 'stroke-success',
  working: 'stroke-brand',
  pending: 'stroke-hairline',
  blocked: 'stroke-destructive',
  unknown: 'stroke-warning',
}

const STATUS_TO_SEMANTIC: Record<PlanNodeStatus, SemanticStatus> = {
  done: 'done',
  working: 'working',
  pending: 'working',
  blocked: 'failed',
  unknown: 'unknown',
}

const STATUS_LABEL: Record<PlanNodeStatus, string> = {
  done: '已完成',
  working: '执行中',
  pending: '待执行',
  blocked: '已阻塞',
  unknown: '状态未知',
}

interface PositionedNode {
  node: PlanDagNode
  col: number
  row: number
  x: number
  y: number
}

function computeDagLayout(nodes: PlanDagNode[]): {
  positioned: PositionedNode[]
  width: number
  height: number
} {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const depthMemo = new Map<string, number>()

  function getCol(id: string, visiting = new Set<string>()): number {
    const cached = depthMemo.get(id)
    if (cached !== undefined) return cached
    if (visiting.has(id)) return 0
    visiting.add(id)
    const node = byId.get(id)
    if (!node || node.dependsOn.length === 0) {
      depthMemo.set(id, 0)
      return 0
    }
    const maxParent = Math.max(...node.dependsOn.map((dep) => getCol(dep, visiting)))
    const col = maxParent + 1
    depthMemo.set(id, col)
    return col
  }

  const colBuckets = new Map<number, PlanDagNode[]>()
  for (const node of nodes) {
    const col = getCol(node.id)
    const list = colBuckets.get(col) ?? []
    list.push(node)
    colBuckets.set(col, list)
  }

  const maxCol = Math.max(0, ...Array.from(colBuckets.keys()))
  let maxRows = 1
  const positioned: PositionedNode[] = []

  for (let c = 0; c <= maxCol; c++) {
    const bucket = colBuckets.get(c) ?? []
    maxRows = Math.max(maxRows, bucket.length)
    bucket.forEach((node, row) => {
      positioned.push({
        node,
        col: c,
        row,
        x: PAD_X + c * (NODE_W + COL_GAP),
        y: PAD_Y + row * (NODE_H + ROW_GAP),
      })
    })
  }

  const width = PAD_X * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP
  const height = PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP
  return { positioned, width, height }
}

export function PlanDagViewer({
  mockMode,
  queryOverride,
  plan,
  onReconcileNode,
  className = '',
}: PlanDagViewerProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const [localPlan, setLocalPlan] = useState<PlanDagSpec | null>(() =>
    plan !== undefined ? plan : isMock ? MOCK_PLAN_DAG : null,
  )

  const activePlan = plan !== undefined ? plan : localPlan
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    () => activePlan?.nodes[0]?.id ?? null,
  )

  const layout = useMemo(
    () => computeDagLayout(activePlan?.nodes ?? []),
    [activePlan],
  )

  if (!isMock && !plan) {
    return (
      <EmptyLiveState
        title="执行计划 DAG（Live Mode 未连接）"
        description="Fail-Closed：未加载实时执行计划 DAG，绝不捏造节点拓扑；追加 ?mode=mock 可预览交互 DAG。"
        className={className}
      />
    )
  }

  if (!activePlan || activePlan.nodes.length === 0) {
    return (
      <EmptyLiveState
        title="暂无执行计划节点"
        description="当前目标尚未生成可执行的多阶段 DAG。"
        className={className}
      />
    )
  }

  const posMap = new Map(layout.positioned.map((p) => [p.node.id, p]))
  const selectedNode =
    activePlan.nodes.find((n) => n.id === selectedNodeId) ?? activePlan.nodes[0]

  function handleReconcile(nodeId: string) {
    onReconcileNode?.(nodeId)
    setLocalPlan((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                status: 'done',
                durationMs: 920,
                reconcileHint: '已完成显式对账，状态已同步。',
              }
            : n,
        ),
      }
    })
  }

  return (
    <section
      data-testid="plan-dag-viewer"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">{activePlan.title}</h2>
            <p className="font-mono text-xs text-muted-foreground">
              plan: {activePlan.id} · {activePlan.nodes.length} nodes
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {(['done', 'working', 'pending', 'blocked', 'unknown'] as const).map((st) => (
            <span key={st} className="inline-flex items-center gap-1 font-mono">
              <span className="h-2 w-2 rounded-full border border-hairline bg-surface-raised" />
              {STATUS_LABEL[st]}
            </span>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-hairline bg-surface-sunken p-2">
        <svg
          data-testid="plan-dag-svg"
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          className="min-w-full"
          style={{ minHeight: `${Math.max(220, layout.height)}px` }}
          role="img"
          aria-label="执行计划依赖有向无环图"
        >
          {layout.positioned.map((target) =>
            target.node.dependsOn.map((depId) => {
              const source = posMap.get(depId)
              if (!source) return null
              const x1 = source.x + NODE_W
              const y1 = source.y + NODE_H / 2
              const x2 = target.x
              const y2 = target.y + NODE_H / 2
              const cx1 = x1 + COL_GAP * 0.5
              const cx2 = x2 - COL_GAP * 0.5
              return (
                <path
                  key={`${depId}->${target.node.id}`}
                  d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  strokeWidth={1.5}
                  className="stroke-border"
                />
              )
            }),
          )}

          {layout.positioned.map(({ node, x, y }) => {
            const isSelected = selectedNode?.id === node.id
            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                data-testid={`dag-node-${node.id}`}
                aria-label={`${node.title} (${STATUS_LABEL[node.status]})`}
                onClick={() => setSelectedNodeId(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setSelectedNodeId(node.id)
                  }
                }}
                className="cursor-pointer focus:outline-none"
              >
                <rect
                  x={x}
                  y={y}
                  width={NODE_W}
                  height={NODE_H}
                  rx={8}
                  strokeWidth={isSelected ? 2.2 : 1.4}
                  className={`fill-card ${STATUS_STROKE_CLASS[node.status]}`}
                />
                <text
                  x={x + 12}
                  y={y + 24}
                  className="fill-foreground text-xs font-medium"
                >
                  {node.title.length > 16 ? `${node.title.slice(0, 15)}…` : node.title}
                </text>
                <text
                  x={x + 12}
                  y={y + 44}
                  className="fill-muted-foreground font-mono text-xs"
                >
                  {node.runtime} · {STATUS_LABEL[node.status]}
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      {selectedNode ? (
        <div
          data-testid="plan-dag-node-detail"
          className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                {selectedNode.title}
              </span>
              <StatusPill
                status={STATUS_TO_SEMANTIC[selectedNode.status]}
                label={STATUS_LABEL[selectedNode.status]}
              />
            </div>
            {selectedNode.status === 'unknown' ? (
              <button
                type="button"
                data-testid={`dag-node-reconcile-${selectedNode.id}`}
                onClick={() => handleReconcile(selectedNode.id)}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>对账 (Reconcile)</span>
              </button>
            ) : null}
          </div>

          <p className="text-xs text-muted-foreground">{selectedNode.detail}</p>

          {selectedNode.reconcileHint ? (
            <p className="rounded border border-hairline bg-surface-sunken px-2.5 py-1.5 text-xs text-warning">
              {selectedNode.reconcileHint}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-4 font-mono text-xs text-muted-foreground">
            <span>id: {selectedNode.id}</span>
            <span>runtime: {selectedNode.runtime}</span>
            <span>owner: {selectedNode.owner}</span>
            <span className="tabular-nums">
              duration: {selectedNode.durationMs !== null ? `${selectedNode.durationMs} ms` : '未知'}
            </span>
            <span>
              deps:{' '}
              {selectedNode.dependsOn.length > 0
                ? selectedNode.dependsOn.join(', ')
                : 'none'}
            </span>
          </div>
        </div>
      ) : null}
    </section>
  )
}
