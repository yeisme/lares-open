import { useEffect, useMemo, useState } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import { Play, Terminal, X } from 'lucide-react'
import type {
  PlaybookDefinition,
  PlaybookWorkspaceMode,
} from './playbooks-mock-data'

export interface PlaybookLaunchPayload {
  playbookId: string
  playbookName: string
  runtime: AgentRuntimeId
  workspaceMode: PlaybookWorkspaceMode
  params: Record<string, string>
  dryRunCommand: string
}

export interface PlaybookRunnerModalProps {
  playbook: PlaybookDefinition | null
  open: boolean
  mockMode?: boolean
  onClose: () => void
  onExecute?: (payload: PlaybookLaunchPayload) => void
}

const RUNTIME_ORDER: readonly AgentRuntimeId[] = [
  'agy',
  'kimi',
  'claude_code',
  'codex',
  'gemini',
  'pi',
  'ollama',
]

const WORKSPACE_MODES: readonly PlaybookWorkspaceMode[] = [
  'worktree',
  'sandbox',
  'inherit',
]

export function PlaybookRunnerModal({
  playbook,
  open,
  mockMode = false,
  onClose,
  onExecute,
}: PlaybookRunnerModalProps) {
  const [runtime, setRuntime] = useState<AgentRuntimeId>(
    playbook?.defaultRuntime ?? AGENT_RUNTIME_IDS[0],
  )
  const [workspaceMode, setWorkspaceMode] = useState<PlaybookWorkspaceMode>(
    playbook?.defaultWorkspaceMode ?? 'worktree',
  )
  const [params, setParams] = useState<Record<string, string>>({})
  const [launchNotice, setLaunchNotice] = useState<string | null>(null)

  useEffect(() => {
    if (!playbook) return
    setRuntime(playbook.defaultRuntime)
    setWorkspaceMode(playbook.defaultWorkspaceMode)
    const initial: Record<string, string> = {}
    for (const p of playbook.parameters) {
      initial[p.key] = p.defaultValue
    }
    setParams(initial)
    setLaunchNotice(null)
  }, [playbook])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const dryRunCommand = useMemo(() => {
    if (!playbook) return ''
    const paramFlags = playbook.parameters
      .map((p) => {
        const val = (params[p.key] ?? p.defaultValue).trim()
        return `--param ${p.key}=${JSON.stringify(val)}`
      })
      .join(' ')
    return `lares playbook run ${playbook.id} --runtime ${runtime} --workspace ${workspaceMode} ${paramFlags} --dry-run`.trim()
  }, [playbook, runtime, workspaceMode, params])

  if (!open || !playbook) return null

  function handleExecute() {
    if (!playbook) return
    if (!mockMode) {
      setLaunchNotice('Fail-Closed：Live Mode 未连接控制面执行器，已阻止真实派发。')
      return
    }
    const payload: PlaybookLaunchPayload = {
      playbookId: playbook.id,
      playbookName: playbook.name,
      runtime,
      workspaceMode,
      params,
      dryRunCommand,
    }
    onExecute?.(payload)
    setLaunchNotice(`已提交模拟执行：${playbook.name} (${runtime} / ${workspaceMode})`)
  }

  return (
    <div
      data-testid="playbook-runner-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="playbook-runner-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
    >
      <div className="flex w-full max-w-xl flex-col gap-4 rounded-lg border border-hairline bg-card p-5 shadow-hud-lift">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="playbook-runner-title"
              className="text-base font-semibold text-foreground"
            >
              启动剧本：{playbook.name}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {playbook.description}
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭启动弹窗"
            data-testid="playbook-runner-close"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-hairline bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">执行运行时 (7 Runtimes)</span>
            <select
              aria-label="选择执行运行时"
              data-testid="runner-runtime-select"
              value={runtime}
              onChange={(e) => setRuntime(e.target.value as AgentRuntimeId)}
              className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {RUNTIME_ORDER.map((rt) => (
                <option key={rt} value={rt}>
                  {rt}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">工作区隔离模式</span>
            <select
              aria-label="选择工作区模式"
              data-testid="runner-workspace-select"
              value={workspaceMode}
              onChange={(e) =>
                setWorkspaceMode(e.target.value as PlaybookWorkspaceMode)
              }
              className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {WORKSPACE_MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>
        </div>

        {playbook.parameters.length > 0 ? (
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-medium text-foreground">剧本参数</span>
            {playbook.parameters.map((param) => (
              <label key={param.key} className="flex flex-col gap-1 text-xs">
                <span className="font-mono text-muted-foreground">
                  {param.label} ({param.key})
                  {param.required ? ' *' : ''}
                </span>
                <input
                  type="text"
                  data-testid={`runner-param-${param.key}`}
                  value={params[param.key] ?? ''}
                  onChange={(e) =>
                    setParams((prev) => ({ ...prev, [param.key]: e.target.value }))
                  }
                  placeholder={param.placeholder}
                  className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
            ))}
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            <Terminal className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>Dry-Run 预览</span>
          </div>
          <pre
            data-testid="playbook-dry-run-preview"
            className="overflow-x-auto rounded-md border border-hairline bg-surface-sunken p-2.5 font-mono text-xs text-foreground"
          >
            {dryRunCommand}
          </pre>
        </div>

        {launchNotice ? (
          <p
            data-testid="playbook-launch-notice"
            className="rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-xs text-brand"
          >
            {launchNotice}
          </p>
        ) : null}

        <div className="flex items-center justify-end gap-2 border-t border-hairline pt-3">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md border border-hairline bg-control px-3 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="playbook-confirm-launch"
            onClick={handleExecute}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
            <span>一键启动</span>
          </button>
        </div>
      </div>
    </div>
  )
}
