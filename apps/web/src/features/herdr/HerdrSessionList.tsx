import {
  FolderGit2,
  Laptop,
  Moon,
  RefreshCw,
  Server,
  TerminalSquare,
  Unplug,
} from 'lucide-react'
import { InlineError, StatusPill, type SemanticStatus } from '../../primitives'
import type { ApiErrorView } from '../../app/api-transport'
import {
  sortHerdrSessions,
  workspaceKeyOf,
  type HerdrMachineOption,
  type HerdrUnavailableReason,
  type MiraHerdrSession,
  type MiraSessionAttention,
} from './herdr-store'

export interface HerdrSessionListProps {
  machines: readonly HerdrMachineOption[]
  selectedMachineId: string
  onSelectMachine: (machineId: string) => void
  workspaceFilter: string
  onSelectWorkspace: (workspace: string) => void
  sessions: readonly MiraHerdrSession[]
  selectedSessionId: string | null
  onSelectSession: (sessionId: string) => void
  available: boolean | null
  unavailableReason: HerdrUnavailableReason | null
  loading: boolean
  error: ApiErrorView | null
  onRefresh: () => void
}

const ATTENTION_META: Record<
  MiraSessionAttention,
  { heading: string; pillStatus: SemanticStatus; pillLabel: string }
> = {
  needs_you: {
    heading: 'Needs you',
    pillStatus: 'needs_you',
    pillLabel: '等你处理',
  },
  working: {
    heading: 'Working',
    pillStatus: 'working',
    pillLabel: '工作中',
  },
  settled: {
    heading: 'Settled',
    pillStatus: 'done',
    pillLabel: '已结束',
  },
}

const ATTENTION_ORDER: readonly MiraSessionAttention[] = ['needs_you', 'working', 'settled']

function MachineIcon({ kind }: { kind: HerdrMachineOption['kind'] }) {
  if (kind === 'local') return <Laptop className="h-4 w-4 shrink-0" aria-hidden="true" />
  if (kind === 'sleeping') return <Moon className="h-4 w-4 shrink-0" aria-hidden="true" />
  return <Server className="h-4 w-4 shrink-0" aria-hidden="true" />
}

export function HerdrSessionList({
  machines,
  selectedMachineId,
  onSelectMachine,
  workspaceFilter,
  onSelectWorkspace,
  sessions,
  selectedSessionId,
  onSelectSession,
  available,
  unavailableReason,
  loading,
  error,
  onRefresh,
}: HerdrSessionListProps) {
  const sortedSessions = sortHerdrSessions(sessions)
  const selectedMachine =
    machines.find((m) => m.id === selectedMachineId) ?? machines[0] ?? {
      id: 'local',
      label: 'This computer',
      kind: 'local' as const,
    }

  const workspaces = Array.from(new Set(sortedSessions.map(workspaceKeyOf)))
  const visibleSessions =
    workspaceFilter === 'all'
      ? sortedSessions
      : sortedSessions.filter((s) => workspaceKeyOf(s) === workspaceFilter)

  const grouped: Record<MiraSessionAttention, MiraHerdrSession[]> = {
    needs_you: [],
    working: [],
    settled: [],
  }
  for (const session of visibleSessions) {
    grouped[session.attention].push(session)
  }

  return (
    <aside
      data-testid="herdr-session-list"
      className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-3.5 shadow-hud-float"
    >
      {/* Header & Machine Picker */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <TerminalSquare className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <span>Herdr 会话</span>
          <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[11px] font-normal text-muted-foreground">
            {sortedSessions.length}
          </span>
        </div>
        <button
          type="button"
          data-testid="herdr-refresh-sessions"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 text-muted-foreground ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>刷新</span>
        </button>
      </div>

      {/* Machine Picker: This computer, SSH hosts, sleeping devices */}
      <div
        data-testid="herdr-machine-picker"
        role="group"
        aria-label="选择目标机器"
        className="flex flex-col gap-1 rounded-md border border-hairline bg-sidebar p-1.5"
      >
        {machines.map((machine) => {
          const isSelected = machine.id === selectedMachine.id
          return (
            <button
              key={machine.id}
              type="button"
              data-testid={`herdr-machine-${machine.id}`}
              aria-pressed={isSelected}
              onClick={() => onSelectMachine(machine.id)}
              className={`flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isSelected
                  ? 'bg-selected font-medium text-foreground ring-1 ring-brand/40'
                  : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <MachineIcon kind={machine.kind} />
                <span className="truncate">{machine.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {machine.kind === 'local'
                  ? 'local'
                  : machine.kind === 'sleeping'
                    ? 'sleeping'
                    : 'ssh'}
              </span>
            </button>
          )
        })}
      </div>

      {/* Workspace Filter Strip */}
      {selectedMachine.kind === 'local' && workspaces.length > 0 ? (
        <div
          data-testid="herdr-workspace-filter"
          role="tablist"
          aria-label="按工作区筛选"
          className="flex flex-wrap items-center gap-1 border-b border-hairline pb-2.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceFilter === 'all'}
            data-testid="herdr-workspace-all"
            onClick={() => onSelectWorkspace('all')}
            className={`inline-flex h-6 items-center gap-1 rounded-sm px-2 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              workspaceFilter === 'all'
                ? 'bg-brand-soft font-medium text-brand'
                : 'bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            <span>全部</span>
          </button>
          {workspaces.map((ws) => {
            const active = workspaceFilter === ws
            return (
              <button
                key={ws}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`herdr-workspace-${ws}`}
                onClick={() => onSelectWorkspace(ws)}
                className={`inline-flex h-6 items-center gap-1 rounded-sm px-2 font-mono text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'bg-brand-soft font-medium text-brand'
                    : 'bg-control text-muted-foreground hover:bg-control-hover hover:text-foreground'
                }`}
              >
                <FolderGit2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="max-w-[110px] truncate">{ws}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Non-local machine honest states */}
      {selectedMachine.kind === 'sleeping' ? (
        <div
          data-testid="herdr-machine-sleeping"
          className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{selectedMachine.label} 处于休眠</span>
            <StatusPill status="unknown" label="休眠中" />
          </div>
          <p className="text-muted-foreground">
            该设备当前未唤醒，无法直连 Herdr 会话。请前往「机器工作台」通过 WoL / SSH 探测唤醒后自动挂载。
          </p>
        </div>
      ) : selectedMachine.kind === 'ssh' ? (
        <div
          data-testid="herdr-machine-remote"
          className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">远端主机：{selectedMachine.label}</span>
            <StatusPill status="unknown" label="未挂载" />
          </div>
          <p className="text-muted-foreground">
            {selectedMachine.subtitle
              ? `${selectedMachine.subtitle} · `
              : ''}
            远端 SSH 主机尚未建立活跃 Herdr 通道，未展示任何本地或模拟会话。
          </p>
        </div>
      ) : error ? (
        <InlineError error={error} onAction={onRefresh} actionLabel="重新连接" />
      ) : available === false ? (
        <div
          data-testid="herdr-unavailable-state"
          data-reason={unavailableReason ?? 'unavailable'}
          className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <Unplug className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span>
                {unavailableReason === 'not_installed'
                  ? 'Herdr 未安装（not_installed）'
                  : 'Herdr 不可用（unavailable）'}
              </span>
            </span>
            <StatusPill
              status={unavailableReason === 'not_installed' ? 'unknown' : 'failed'}
              label={unavailableReason === 'not_installed' ? '未安装' : '不可用'}
            />
          </div>
          <p className="text-muted-foreground">
            {unavailableReason === 'not_installed'
              ? '本机未检测到 herdr CLI，当前诚实展示空会话列表（无任何模拟会话）。安装 herdr 并启动会话后点击刷新即可发现。'
              : '无法从本机 herdr CLI 读取会话列表（可能未启动或输出异常）。请确认 herdr 服务运行后手动刷新。'}
          </p>
        </div>
      ) : visibleSessions.length === 0 ? (
        <div
          data-testid="herdr-empty-sessions"
          className="rounded-md border border-hairline bg-surface-raised p-3.5 text-xs text-muted-foreground"
        >
          {loading ? '正在探测本机 Herdr 会话...' : '当前工作区暂无活跃 Herdr 会话。'}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {ATTENTION_ORDER.map((bucket) => {
            const list = grouped[bucket]
            if (list.length === 0) return null
            const meta = ATTENTION_META[bucket]
            return (
              <section
                key={bucket}
                data-testid={`herdr-bucket-${bucket}`}
                className="flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  <span>{meta.heading}</span>
                  <span className="font-mono">{list.length}</span>
                </div>
                <ul className="flex flex-col gap-1">
                  {list.map((session) => {
                    const selected = session.id === selectedSessionId
                    return (
                      <li key={session.id}>
                        <button
                          type="button"
                          data-testid="herdr-session-item"
                          data-session-id={session.id}
                          data-attention={session.attention}
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => onSelectSession(session.id)}
                          className={`flex w-full flex-col gap-1.5 rounded-md border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            selected
                              ? 'border-brand/50 bg-selected text-foreground'
                              : 'border-hairline bg-sidebar text-foreground hover:bg-control-hover'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {session.title}
                            </span>
                            <StatusPill
                              status={meta.pillStatus}
                              label={meta.pillLabel}
                              className="shrink-0"
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[11px] text-muted-foreground">
                            <span className="truncate">
                              {session.display_agent}
                              {session.cwd_label ? ` · ${session.cwd_label}` : ''}
                            </span>
                            <span className="shrink-0">{session.id}</span>
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      )}
    </aside>
  )
}
