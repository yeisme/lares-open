import { useMemo, useState } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import {
  AlertTriangle,
  ChevronsDownUp,
  ChevronsUpDown,
  GitFork,
  Plus,
  Search,
  X,
} from 'lucide-react'
import { RoleLane } from './RoleLane'
import { SubagentToolTrace } from './SubagentToolTrace'
import {
  MAX_SUBAGENT_DEPTH,
  ROLE_LANE_ORDER,
  TREE_STATUS_FILTERS,
  matchesTreeSearch,
  matchesTreeStatusFilter,
  resolveRoleLane,
  subagentStore,
  useOrchestrationState,
  type OrchestrationSubagent,
  type RoleLaneId,
  type TreeStatusFilter,
} from './subagent-store'

export interface SubagentTreeProps {
  className?: string
}

const TREE_FILTER_LABELS: Record<TreeStatusFilter, string> = {
  all: 'All',
  working: 'Working',
  needs_you: 'Needs you',
  done: 'Done',
  unknown: 'Unknown',
}

const FILTER_PILL_BASE =
  'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
const FILTER_PILL_ACTIVE = 'border-brand/50 bg-brand-soft font-medium text-brand'
const FILTER_PILL_IDLE =
  'border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'

export function SubagentTree({ className = '' }: SubagentTreeProps) {
  const nodes = useOrchestrationState((s) => s.nodes)
  const activeRuntime = useOrchestrationState((s) => s.activeRuntime)
  const selectedNodeId = useOrchestrationState((s) => s.selectedNodeId)
  const validationError = useOrchestrationState((s) => s.validationError)
  const treeSearchQuery = useOrchestrationState((s) => s.treeSearchQuery)
  const treeStatusFilter = useOrchestrationState((s) => s.treeStatusFilter)
  const collapsedLanes = useOrchestrationState((s) => s.collapsedLanes)
  const toolTraceOpen = useOrchestrationState((s) => s.toolTraceOpen)

  const [role, setRole] = useState<RoleLaneId>('worker')
  const [runtime, setRuntime] = useState<AgentRuntimeId>(activeRuntime)
  const [depth, setDepth] = useState<number>(1)
  const [model, setModel] = useState('auto')
  const [brief, setBrief] = useState('')
  const [workspaceMode, setWorkspaceMode] = useState<'inherit' | 'worktree' | 'branch'>('inherit')

  // Filter pipeline: search -> status, then group by role lane.
  const filteredNodes = useMemo(
    () =>
      nodes.filter(
        (node) =>
          matchesTreeSearch(node, treeSearchQuery) &&
          matchesTreeStatusFilter(node.status, treeStatusFilter),
      ),
    [nodes, treeSearchQuery, treeStatusFilter],
  )

  const statusCounts = useMemo(() => {
    const counts: Record<TreeStatusFilter, number> = {
      all: 0,
      working: 0,
      needs_you: 0,
      done: 0,
      unknown: 0,
    }
    for (const node of nodes) {
      if (!matchesTreeSearch(node, treeSearchQuery)) continue
      for (const filter of TREE_STATUS_FILTERS) {
        if (matchesTreeStatusFilter(node.status, filter)) counts[filter] += 1
      }
    }
    return counts
  }, [nodes, treeSearchQuery])

  const grouped = useMemo(() => {
    const map: Record<RoleLaneId, OrchestrationSubagent[]> = {
      lead: [],
      worker: [],
      reviewer: [],
      research: [],
    }
    for (const node of filteredNodes) {
      map[resolveRoleLane(node.role)].push(node)
    }
    return map
  }, [filteredNodes])

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) ?? null,
    [nodes, selectedNodeId],
  )
  const allLanesCollapsed = collapsedLanes.length === ROLE_LANE_ORDER.length
  const anyLaneCollapsed = collapsedLanes.length > 0
  const isFiltering = treeSearchQuery.trim().length > 0 || treeStatusFilter !== 'all'

  const handleSpawnSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const result = await subagentStore.spawnSubagent({
      depth,
      role,
      runtime,
      model,
      brief,
      workspace_mode: workspaceMode,
    })
    if (result.ok) {
      setBrief('')
    }
  }

  const handleSpawnChild = (parent: OrchestrationSubagent) => {
    void subagentStore.spawnSubagent({
      parent_node_id: parent.id,
      depth: parent.depth + 1,
      role: parent.role,
      runtime: parent.runtime,
      model: parent.model,
      brief: `子任务（派生自 ${parent.id}）`,
      workspace_mode: parent.workspace_mode,
    })
  }

  return (
    <section
      data-testid="subagent-tree"
      className={`flex flex-col gap-4 ${className}`}
    >
      <div className="rounded-lg border border-hairline bg-card p-4 shadow-hud-float">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitFork className="h-4 w-4 text-brand" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-foreground">
              子代理执行树（Subagent Tree · 严格 depth 1..{MAX_SUBAGENT_DEPTH}）
            </h2>
          </div>
          <span className="font-mono text-xs text-muted-foreground">
            共 {nodes.length} 个子代理{isFiltering ? ` · 匹配 ${filteredNodes.length}` : ''} · 按角色泳道分组
          </span>
        </div>

        {/* Live search + status filter + bulk expand/collapse */}
        <div
          data-testid="subagent-tree-toolbar"
          className="mt-3 flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <div className="relative w-full min-w-44 sm:w-56">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="搜索子代理"
                data-testid="subagent-tree-search"
                value={treeSearchQuery}
                onChange={(e) => subagentStore.setTreeSearchQuery(e.target.value)}
                placeholder="搜索 id / 任务 / 角色 / 模型..."
                className="h-8 w-full rounded-md border border-hairline bg-surface-sunken pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              {treeSearchQuery ? (
                <button
                  type="button"
                  data-testid="subagent-tree-search-clear"
                  aria-label="清除搜索"
                  onClick={() => subagentStore.setTreeSearchQuery('')}
                  className="absolute top-1/2 right-1.5 inline-flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              ) : null}
            </div>

            <div
              data-testid="subagent-tree-status-filter"
              role="tablist"
              aria-label="按状态筛选"
              className="flex flex-wrap items-center gap-1"
            >
              {TREE_STATUS_FILTERS.map((filter) => {
                const active = treeStatusFilter === filter
                return (
                  <button
                    key={filter}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`subagent-tree-status-${filter}`}
                    onClick={() => subagentStore.setTreeStatusFilter(filter)}
                    className={`${FILTER_PILL_BASE} ${active ? FILTER_PILL_ACTIVE : FILTER_PILL_IDLE}`}
                  >
                    <span>{TREE_FILTER_LABELS[filter]}</span>
                    <span
                      data-testid={`subagent-tree-status-count-${filter}`}
                      className="font-mono text-[10px] tabular-nums opacity-80"
                    >
                      {statusCounts[filter]}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1" role="group" aria-label="批量展开或折叠泳道">
            <button
              type="button"
              data-testid="subagent-tree-expand-all"
              aria-pressed={!anyLaneCollapsed}
              disabled={!anyLaneCollapsed}
              onClick={() => subagentStore.setAllLanesCollapsed(false)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>全部展开</span>
            </button>
            <button
              type="button"
              data-testid="subagent-tree-collapse-all"
              aria-pressed={allLanesCollapsed}
              disabled={allLanesCollapsed}
              onClick={() => subagentStore.setAllLanesCollapsed(true)}
              className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>全部折叠</span>
            </button>
          </div>
        </div>

        <form
          data-testid="spawn-subagent-form"
          onSubmit={(e) => void handleSpawnSubmit(e)}
          className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-6"
        >
          <select
            aria-label="角色泳道"
            data-testid="spawn-role-select"
            value={role}
            onChange={(e) => setRole(e.target.value as RoleLaneId)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="lead">Lead</option>
            <option value="worker">Worker</option>
            <option value="reviewer">Reviewer</option>
            <option value="research">Research</option>
          </select>

          <select
            aria-label="运行时"
            data-testid="spawn-runtime-select"
            value={runtime}
            onChange={(e) => setRuntime(e.target.value as AgentRuntimeId)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {AGENT_RUNTIME_IDS.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </select>

          <select
            aria-label="层级深度"
            data-testid="spawn-depth-select"
            value={depth}
            onChange={(e) => setDepth(Number(e.target.value))}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value={1}>depth = 1</option>
            <option value={2}>depth = 2</option>
          </select>

          <select
            aria-label="工作区模式"
            value={workspaceMode}
            onChange={(e) =>
              setWorkspaceMode(e.target.value as 'inherit' | 'worktree' | 'branch')
            }
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="inherit">inherit</option>
            <option value="worktree">worktree</option>
            <option value="branch">branch</option>
          </select>

          <input
            type="text"
            aria-label="模型"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="模型（如 auto）"
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />

          <button
            type="submit"
            data-testid="spawn-subagent-submit"
            className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>派生子代理</span>
          </button>

          <input
            type="text"
            aria-label="任务简述"
            data-testid="spawn-brief-input"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            placeholder="输入子代理任务简述（depth 严格限制 1..2，拒绝 depth=3）..."
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:col-span-2 lg:col-span-6"
          />
        </form>

        {validationError ? (
          <div
            role="alert"
            data-testid="depth-error"
            className="mt-2.5 flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-surface-raised px-3 py-2 text-xs text-destructive"
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {validationError}
            </span>
            <button
              type="button"
              onClick={() => subagentStore.clearValidationError()}
              className="rounded-sm bg-control px-2 py-0.5 text-xs text-foreground hover:bg-control-hover"
            >
              关闭
            </button>
          </div>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {ROLE_LANE_ORDER.map((lane) => (
          <RoleLane
            key={lane}
            lane={lane}
            nodes={grouped[lane]}
            totalCount={nodes.filter((n) => resolveRoleLane(n.role) === lane).length}
            collapsed={collapsedLanes.includes(lane)}
            onToggleCollapsed={() => subagentStore.toggleLaneCollapsed(lane)}
            selectedNodeId={selectedNodeId}
            onSelectNode={(id) => subagentStore.selectNode(id)}
            onShowToolTrace={(id) => {
              subagentStore.selectNode(id)
              subagentStore.openToolTrace(true)
            }}
            onSteer={(id, text) => subagentStore.steerSubagent(id, text)}
            onHandleNeedsYou={(id) => subagentStore.resumeSubagent(id)}
            onViewResult={(id) => subagentStore.selectNode(id)}
            onRerunFailed={(id) => subagentStore.rerunFailedSubagent(id)}
            onReconcile={(id) => subagentStore.reconcileSubagent(id)}
            onModelSwap={(id, nextModel, reason) =>
              subagentStore.modelSwapSubagent(id, nextModel, reason)
            }
            onRequestSpawnChild={handleSpawnChild}
          />
        ))}
      </div>

      {isFiltering && filteredNodes.length === 0 ? (
        <div
          data-testid="subagent-tree-filtered-empty"
          className="rounded-md border border-hairline bg-surface-raised p-4 text-xs text-muted-foreground"
        >
          没有匹配当前搜索 / 状态筛选的子代理。
        </div>
      ) : null}

      {toolTraceOpen && selectedNode ? (
        <SubagentToolTrace
          node={selectedNode}
          onClose={() => subagentStore.openToolTrace(false)}
          onSteer={(text) => subagentStore.steerSubagent(selectedNode.id, text)}
        />
      ) : null}
    </section>
  )
}
