import { useMemo, useState } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import { AlertTriangle, GitFork, Plus } from 'lucide-react'
import { RoleLane } from './RoleLane'
import {
  MAX_SUBAGENT_DEPTH,
  ROLE_LANE_ORDER,
  resolveRoleLane,
  subagentStore,
  useOrchestrationState,
  type OrchestrationSubagent,
  type RoleLaneId,
} from './subagent-store'

export interface SubagentTreeProps {
  className?: string
}

export function SubagentTree({ className = '' }: SubagentTreeProps) {
  const nodes = useOrchestrationState((s) => s.nodes)
  const activeRuntime = useOrchestrationState((s) => s.activeRuntime)
  const selectedNodeId = useOrchestrationState((s) => s.selectedNodeId)
  const validationError = useOrchestrationState((s) => s.validationError)

  const [role, setRole] = useState<RoleLaneId>('worker')
  const [runtime, setRuntime] = useState<AgentRuntimeId>(activeRuntime)
  const [depth, setDepth] = useState<number>(1)
  const [model, setModel] = useState('auto')
  const [brief, setBrief] = useState('')
  const [workspaceMode, setWorkspaceMode] = useState<'inherit' | 'worktree' | 'branch'>('inherit')

  const grouped = useMemo(() => {
    const map: Record<RoleLaneId, OrchestrationSubagent[]> = {
      lead: [],
      worker: [],
      reviewer: [],
      research: [],
    }
    for (const node of nodes) {
      map[resolveRoleLane(node.role)].push(node)
    }
    return map
  }, [nodes])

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
            共 {nodes.length} 个子代理 · 按角色泳道分组
          </span>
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
            selectedNodeId={selectedNodeId}
            onSelectNode={(id) => subagentStore.selectNode(id)}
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
    </section>
  )
}
