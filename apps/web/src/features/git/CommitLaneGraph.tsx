import { useMemo } from 'react'
import type { GitCommitGraphNode } from '@pa/contracts'

const ROW_HEIGHT = 32
const LANE_WIDTH = 16
const GRAPH_PAD_X = 12

/**
 * Semantic lane color tokens (zero hardcoded hex):
 * Lane 0 (current branch) uses brand blue (`--bg-brand`),
 * secondary lanes use subtle muted agent palette tokens.
 */
const LANE_COLOR_TOKENS = [
  'var(--bg-brand)',
  'var(--bg-agent-3)',
  'var(--bg-agent-5)',
  'var(--bg-agent-7)',
  'var(--bg-agent-4)',
  'var(--bg-agent-8)',
  'var(--bg-agent-6)',
  'var(--bg-agent-1)',
] as const

function laneStroke(lane: number): string {
  return LANE_COLOR_TOKENS[Math.max(0, lane) % LANE_COLOR_TOKENS.length]
}

export interface CommitLaneGraphProps {
  nodes: GitCommitGraphNode[]
  selectedSha?: string | null
  onSelectCommit?: (node: GitCommitGraphNode) => void
}

export function CommitLaneGraph({
  nodes,
  selectedSha = null,
  onSelectCommit,
}: CommitLaneGraphProps) {
  const layout = useMemo(() => {
    const rowBySha = new Map<string, { row: number; lane: number }>()
    let maxLane = 0
    nodes.forEach((node, row) => {
      rowBySha.set(node.sha, { row, lane: node.lane })
      if (node.lane > maxLane) maxLane = node.lane
    })

    const edges: Array<{ key: string; d: string; color: string }> = []
    nodes.forEach((node, row) => {
      const x1 = GRAPH_PAD_X + node.lane * LANE_WIDTH
      const y1 = row * ROW_HEIGHT + ROW_HEIGHT / 2

      node.parents.forEach((parentSha, pIdx) => {
        const parentPos = rowBySha.get(parentSha)
        if (!parentPos) {
          // Off-page parent continuation stub
          const yEnd = Math.min(nodes.length * ROW_HEIGHT - 4, y1 + ROW_HEIGHT * 0.85)
          edges.push({
            key: `${node.sha}->${parentSha}:${pIdx}`,
            d: `M ${x1} ${y1} L ${x1} ${yEnd}`,
            color: laneStroke(node.lane),
          })
          return
        }

        const x2 = GRAPH_PAD_X + parentPos.lane * LANE_WIDTH
        const y2 = parentPos.row * ROW_HEIGHT + ROW_HEIGHT / 2
        const color = laneStroke(pIdx === 0 ? node.lane : parentPos.lane)

        if (x1 === x2) {
          edges.push({
            key: `${node.sha}->${parentSha}:${pIdx}`,
            d: `M ${x1} ${y1} L ${x2} ${y2}`,
            color,
          })
        } else {
          const midY = (y1 + y2) / 2
          edges.push({
            key: `${node.sha}->${parentSha}:${pIdx}`,
            d: `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`,
            color,
          })
        }
      })
    })

    const svgWidth = Math.max(40, GRAPH_PAD_X * 2 + (maxLane + 1) * LANE_WIDTH)
    const svgHeight = Math.max(ROW_HEIGHT, nodes.length * ROW_HEIGHT)
    return { edges, svgWidth, svgHeight }
  }, [nodes])

  if (nodes.length === 0) {
    return (
      <div
        data-testid="commit-lane-graph-empty"
        className="rounded-md border border-hairline bg-sidebar p-4 text-xs text-muted-foreground"
      >
        暂无提交历史记录
      </div>
    )
  }

  return (
    <div
      data-testid="commit-lane-graph"
      className="overflow-x-auto rounded-md border border-hairline bg-sidebar"
    >
      <div className="flex min-w-[540px]">
        {/* Native SVG multi-lane graph column */}
        <svg
          data-testid="commit-lane-graph-svg"
          role="img"
          aria-label="Git 多泳道提交图"
          width={layout.svgWidth}
          height={layout.svgHeight}
          viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
          className="shrink-0"
        >
          {layout.edges.map((edge) => (
            <path
              key={edge.key}
              d={edge.d}
              fill="none"
              stroke={edge.color}
              strokeWidth={1.75}
              strokeLinecap="round"
            />
          ))}
          {nodes.map((node, row) => {
            const cx = GRAPH_PAD_X + node.lane * LANE_WIDTH
            const cy = row * ROW_HEIGHT + ROW_HEIGHT / 2
            const isCurrentBranch =
              node.lane === 0 || node.refs.some((r) => r.includes('HEAD'))
            return (
              <circle
                key={node.sha}
                data-testid={`commit-node-${node.short_sha}`}
                cx={cx}
                cy={cy}
                r={isCurrentBranch ? 4 : 3.25}
                fill={laneStroke(node.lane)}
                stroke="var(--bg-sidebar)"
                strokeWidth={1.5}
              />
            )
          })}
        </svg>

        {/* Commit metadata rows aligned 1:1 with SVG ROW_HEIGHT */}
        <div className="min-w-0 flex-1 divide-y divide-hairline/60">
          {nodes.map((node) => {
            const isSelected = selectedSha === node.sha
            return (
              <button
                key={node.sha}
                type="button"
                data-testid={`commit-row-${node.short_sha}`}
                onClick={() => onSelectCommit?.(node)}
                style={{ height: ROW_HEIGHT }}
                className={`flex w-full items-center gap-2 px-2.5 text-left text-xs transition-colors ${
                  isSelected ? 'bg-selected' : 'hover:bg-control-hover'
                }`}
              >
                <span className="w-16 shrink-0 font-mono text-[11px] text-brand">
                  {node.short_sha}
                </span>

                {node.refs.length > 0 ? (
                  <span className="flex shrink-0 items-center gap-1">
                    {node.refs.slice(0, 3).map((ref) => {
                      const isHead = ref.includes('HEAD')
                      return (
                        <span
                          key={ref}
                          className={`rounded-sm px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                            isHead
                              ? 'bg-brand-soft text-brand'
                              : 'bg-surface-raised text-muted-foreground'
                          }`}
                        >
                          {ref}
                        </span>
                      )
                    })}
                  </span>
                ) : null}

                <span className="min-w-0 flex-1 truncate text-foreground">{node.subject}</span>
                <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">
                  {node.author}
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                  {node.authored_at.slice(0, 10)}
                </span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
