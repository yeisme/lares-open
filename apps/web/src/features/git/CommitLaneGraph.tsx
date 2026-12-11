import { useMemo, useState } from 'react'
import { GitBranch, GitPullRequestArrow, ClipboardCopy, GitCommitHorizontal } from 'lucide-react'
import type { GitCommitGraphNode, GitFileStatus } from '@pa/contracts'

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

export interface CommitFileChange {
  path: string
  status: GitFileStatus
  insertions: number
  deletions: number
}

export interface CommitLaneGraphProps {
  nodes: GitCommitGraphNode[]
  selectedSha?: string | null
  onSelectCommit?: (node: GitCommitGraphNode) => void
  /** Files changed in the selected commit (host fetches `/git/commit-detail`; null while loading / on error). */
  commitFiles?: CommitFileChange[] | null
  commitFilesLoading?: boolean
  /** Live Mode is Fail-Closed: when the detail endpoint is unavailable the inspector says so. */
  commitFilesUnavailable?: boolean
  currentBranch?: string | null
  busy?: boolean
  onCherryPick?: (sha: string) => void
  onCreateWorktree?: (sha: string) => void
  onCopySha?: (sha: string) => void
}

const STATUS_TONE: Record<GitFileStatus, string> = {
  M: 'text-warning',
  A: 'text-success',
  D: 'text-destructive',
  R: 'text-info',
  C: 'text-info',
  U: 'text-destructive',
  '?': 'text-muted-foreground',
}

export function CommitLaneGraph({
  nodes,
  selectedSha = null,
  onSelectCommit,
  commitFiles,
  commitFilesLoading = false,
  commitFilesUnavailable = false,
  currentBranch = null,
  busy = false,
  onCherryPick,
  onCreateWorktree,
  onCopySha,
}: CommitLaneGraphProps) {
  const [copied, setCopied] = useState<string | null>(null)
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

      node.parents.forEach((parentSha: string, pIdx: number) => {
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

  const selected = selectedSha ? nodes.find((n) => n.sha === selectedSha) ?? null : null

  const copySha = async (sha: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) await navigator.clipboard.writeText(sha)
    } catch {
      /* clipboard unavailable */
    }
    setCopied(sha)
    onCopySha?.(sha)
    window.setTimeout(() => setCopied((c) => (c === sha ? null : c)), 1400)
  }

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

  const totals = commitFiles?.reduce((acc, f) => ({ i: acc.i + f.insertions, d: acc.d + f.deletions }), { i: 0, d: 0 })

  return (
    <div className="space-y-3">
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
                node.lane === 0 || node.refs.some((r: string) => r.includes('HEAD'))
              const isSelected = selectedSha === node.sha
              return (
                <g key={node.sha}>
                  {/* Larger invisible hit target so the node is easy to click (rect keeps the circle count == node count) */}
                  <rect
                    x={cx - 10}
                    y={cy - 10}
                    width={20}
                    height={20}
                    fill="transparent"
                    className="cursor-pointer"
                    aria-hidden="true"
                    onClick={() => onSelectCommit?.(node)}
                  />
                  <circle
                    data-testid={`commit-node-${node.short_sha}`}
                    cx={cx}
                    cy={cy}
                    r={isCurrentBranch ? 4 : 3.25}
                    fill={laneStroke(node.lane)}
                    stroke={isSelected ? 'var(--bg-foreground)' : 'var(--bg-sidebar)'}
                    strokeWidth={isSelected ? 2 : 1.5}
                    className="cursor-pointer"
                    onClick={() => onSelectCommit?.(node)}
                  >
                    <title>{`${node.short_sha} ${node.subject}`}</title>
                  </circle>
                </g>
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
                      {node.refs.slice(0, 3).map((ref: string) => {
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

      {/* Node inspector */}
      {selected ? (
        <div
          data-testid="commit-inspector"
          data-sha={selected.sha}
          className="rounded-md border border-hairline bg-sidebar p-3 text-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <GitCommitHorizontal className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                <span data-testid="commit-inspector-sha" className="font-mono text-foreground">{selected.sha}</span>
                <button
                  type="button"
                  data-testid="commit-inspector-copy-sha"
                  onClick={() => void copySha(selected.sha)}
                  className="inline-flex h-6 items-center gap-1 rounded-sm border border-hairline bg-control px-1.5 text-[11px] text-foreground hover:bg-control-hover"
                >
                  <ClipboardCopy className="h-3 w-3" aria-hidden="true" />
                  {copied === selected.sha ? '已复制' : '复制 SHA'}
                </button>
              </div>
              <p className="mt-1 text-foreground">{selected.subject}</p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {selected.author} · {selected.authored_at}
                {selected.parents.length ? <span> · parents {selected.parents.map((p: string) => p.slice(0, 7)).join(', ')}</span> : null}
              </p>
              {selected.refs.length ? (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {selected.refs.map((ref: string) => (
                    <span key={ref} className={`rounded-sm px-1.5 py-0.5 font-mono text-[10px] ${ref.includes('HEAD') ? 'bg-brand-soft text-brand' : 'bg-surface-raised text-muted-foreground'}`}>
                      {ref}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                data-testid="commit-inspector-cherry-pick"
                disabled={busy || !onCherryPick || selected.sha === nodes[0]?.sha}
                onClick={() => onCherryPick?.(selected.sha)}
                title={currentBranch ? `将此提交应用到 ${currentBranch}` : 'Cherry-pick 到当前分支'}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] font-medium text-foreground hover:bg-control-hover disabled:opacity-50"
              >
                <GitPullRequestArrow className="h-3.5 w-3.5" aria-hidden="true" />
                Cherry-pick
              </button>
              <button
                type="button"
                data-testid="commit-inspector-create-worktree"
                disabled={busy || !onCreateWorktree}
                onClick={() => onCreateWorktree?.(selected.sha)}
                title="从此提交创建 Worktree"
                className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-[11px] font-medium text-foreground hover:bg-control-hover disabled:opacity-50"
              >
                <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                Create Worktree
              </button>
            </div>
          </div>

          <div className="mt-3 border-t border-hairline pt-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>变更文件</span>
              {totals ? (
                <span className="font-mono tabular-nums">
                  <span className="text-success">+{totals.i}</span> <span className="text-destructive">−{totals.d}</span>
                </span>
              ) : null}
            </div>
            {commitFilesLoading ? (
              <p data-testid="commit-inspector-loading" className="text-muted-foreground">正在读取提交详情…</p>
            ) : commitFilesUnavailable ? (
              <p data-testid="commit-inspector-unavailable" className="text-muted-foreground">
                控制面未提供提交详情接口（Fail-Closed）：无法展示文件列表。
              </p>
            ) : !commitFiles || commitFiles.length === 0 ? (
              <p data-testid="commit-inspector-empty" className="text-muted-foreground">无文件变更信息</p>
            ) : (
              <ul data-testid="commit-inspector-files" className="divide-y divide-hairline/60">
                {commitFiles.map((f) => (
                  <li key={f.path} data-testid={`commit-file-${f.path}`} className="flex items-center gap-2 py-1 font-mono text-[11px]">
                    <span className={`w-3 shrink-0 font-semibold ${STATUS_TONE[f.status]}`}>{f.status}</span>
                    <span className="min-w-0 flex-1 truncate text-foreground">{f.path}</span>
                    <span className="shrink-0 tabular-nums">
                      <span className="text-success">+{f.insertions}</span> <span className="text-destructive">−{f.deletions}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <p data-testid="commit-inspector-hint" className="rounded-md border border-dashed border-hairline px-3 py-2 text-[11px] text-muted-foreground">
          点击任意 SVG 提交节点或行，查看 SHA / 变更文件并执行 Cherry-pick 或 Create Worktree。
        </p>
      )}
    </div>
  )
}
