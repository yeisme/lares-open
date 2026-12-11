import { AGENT_RUNTIME_IDS, SWARM_CAPABLE_RUNTIMES, type AgentRuntimeId } from '@pa/contracts'
import { ArrowRight, Gauge, Layers, Radio, Users } from 'lucide-react'
import { appStore, useAppState, type ToolId } from '../../app/app-store'
import { StatusPill, UnknownState, type SemanticStatus } from '../../primitives'
import {
  MOCK_HDR_SESSIONS,
  MOCK_SUBAGENT_SUMMARY,
  RUNTIME_DISPLAY_NAME,
  type HerdrSessionState,
} from './mock-data'
import { Card, FailClosedNotice, useMockMode } from './nav-pages-shared'

export interface AgentsWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
}

const SESSION_SPEC: Record<HerdrSessionState, { status: SemanticStatus; label: string }> = {
  working: { status: 'working', label: '运行中' },
  waiting: { status: 'needs_you', label: '等待输入' },
  idle: { status: 'done', label: '空闲' },
  offline: { status: 'failed', label: '离线' },
}

const QUICK_NAV: ReadonlyArray<{ tool: ToolId; label: string; icon: typeof Radio }> = [
  { tool: 'herdr', label: 'Herdr 会话台', icon: Radio },
  { tool: 'swarm', label: 'Swarm 协作面板', icon: Layers },
  { tool: 'quota', label: '配额监控', icon: Gauge },
]

function QuickNav() {
  return (
    <nav aria-label="快速前往工具" className="flex flex-wrap items-center gap-2">
      {QUICK_NAV.map(({ tool, label, icon: Icon }) => (
        <button
          key={tool}
          type="button"
          data-testid={`agents-quicknav-${tool}`}
          onClick={() => appStore.selectTool(tool)}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-control px-3 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          <span>{label}</span>
          <ArrowRight className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
        </button>
      ))}
    </nav>
  )
}

export function AgentsWorkspace({ className = '', mockMode }: AgentsWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const bootstrap = useAppState((s) => s.bootstrap)

  if (!mock) {
    return (
      <FailClosedNotice
        testId="agents-workspace"
        title="多 Agent 总览等待控制面数据"
        description="严格 Fail-Closed 实时模式：未展示任何模拟 Herdr 会话、子代理树或 Swarm 状态。"
      >
        <QuickNav />
        <Card title="子代理会话（控制面快照）" subtitle="仅展示控制面真实上报的汇总数字">
          {bootstrap ? (
            <dl data-testid="agents-live-subagent-counts" className="grid grid-cols-3 gap-3 text-xs">
              <Stat label="会话总数" value={bootstrap.subagents.total_sessions} />
              <Stat label="运行中" value={bootstrap.subagents.working} />
              <Stat label="Swarm 运行时" value={bootstrap.swarm_supported_runtimes.join(', ') || '—'} mono />
            </dl>
          ) : (
            <UnknownState label="未知" detail="控制面尚未推送 /api/v1/mira/bootstrap 快照" />
          )}
        </Card>
      </FailClosedNotice>
    )
  }

  const sessions = MOCK_HDR_SESSIONS
  const working = sessions.filter((s) => s.state === 'working').length
  const waiting = sessions.filter((s) => s.state === 'waiting').length
  const summary = MOCK_SUBAGENT_SUMMARY

  return (
    <section
      data-testid="agents-workspace"
      aria-label="多 Agent 统一指挥总览"
      className={`flex flex-col gap-4 ${className}`}
    >
      <QuickNav />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card
          testId="herdr-sessions-card"
          title={
            <span className="inline-flex items-center gap-1.5">
              <Radio className="h-4 w-4 text-brand" aria-hidden="true" />
              Herdr 实时会话
            </span>
          }
          subtitle={`${sessions.length} 个会话 · ${working} 运行中 · ${waiting} 等待输入`}
          className="lg:col-span-5"
          right={<StatusPill status={working > 0 ? 'working' : waiting > 0 ? 'needs_you' : 'done'} label={`${working + waiting} 活跃`} />}
          bodyClassName="flex flex-col gap-2"
        >
          <ul aria-label="Herdr 会话" className="flex flex-col gap-2">
            {sessions.map((session) => (
              <li
                key={session.id}
                data-testid={`herdr-session-${session.id}`}
                className="flex items-center justify-between gap-3 rounded-md border border-hairline bg-surface-raised px-3 py-2"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="truncate text-xs font-medium text-foreground">{session.title}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    {session.node} · {session.runtime} · {session.turns} turns
                  </span>
                </div>
                <StatusPill status={SESSION_SPEC[session.state].status} label={SESSION_SPEC[session.state].label} />
              </li>
            ))}
          </ul>
        </Card>

        <Card
          testId="subagent-summary-card"
          title={
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-4 w-4 text-brand" aria-hidden="true" />
              子代理执行树
            </span>
          }
          subtitle={`深度上限 ${summary.max_depth} 层（depth ≤ 2，第 3 层一律拒绝）`}
          className="lg:col-span-4"
          right={<StatusPill status={summary.needs_you > 0 ? 'needs_you' : 'working'} label={`${summary.needs_you} 待处理`} />}
        >
          <dl className="grid grid-cols-2 gap-2 text-xs">
            <Stat label="总数" value={summary.total} testId="subagent-count-total" />
            <Stat label="运行中" value={summary.working} testId="subagent-count-working" tone="info" />
            <Stat label="待处理" value={summary.needs_you} testId="subagent-count-needs_you" tone="warning" />
            <Stat label="已完成" value={summary.done} testId="subagent-count-done" tone="success" />
            <Stat label="未知" value={summary.unknown} testId="subagent-count-unknown" tone="muted" />
            <Stat label="根节点" value={summary.roots.length} tone="muted" />
          </dl>
          <ul aria-label="根节点" className="mt-3 flex flex-col gap-1.5">
            {summary.roots.map((root) => (
              <li key={root.id} className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
                <span className="truncate">{root.id}</span>
                <span className="shrink-0">{root.role}</span>
                <span className="shrink-0 text-foreground">{root.runtime}</span>
                <span className="shrink-0 rounded-sm bg-control px-1.5">{root.children} 子</span>
              </li>
            ))}
          </ul>
        </Card>

        <Card
          testId="swarm-card"
          title={
            <span className="inline-flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-brand" aria-hidden="true" />
              Native Swarm 能力
            </span>
          }
          subtitle="能力诚实：仅 agy / kimi 支持 Native Swarm，其余运行时走子代理树"
          className="lg:col-span-3"
        >
          <ul aria-label="运行时 Swarm 能力" className="flex flex-col gap-1.5">
            {AGENT_RUNTIME_IDS.map((rt: AgentRuntimeId) => {
              const capable = (SWARM_CAPABLE_RUNTIMES as readonly string[]).includes(rt)
              return (
                <li
                  key={rt}
                  data-testid={`swarm-runtime-${rt}`}
                  data-swarm-capable={capable ? 'true' : 'false'}
                  className="flex items-center justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-2.5 py-1.5 text-xs"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-foreground">{RUNTIME_DISPLAY_NAME[rt]}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{rt}</span>
                  </span>
                  {capable ? (
                    <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 font-mono text-[10px] text-brand">Swarm</span>
                  ) : (
                    <span className="rounded-sm bg-control px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">子代理树</span>
                  )}
                </li>
              )
            })}
          </ul>
        </Card>
      </div>
    </section>
  )
}

type StatTone = 'default' | 'info' | 'warning' | 'success' | 'muted'

const TONE_CLASS: Record<StatTone, string> = {
  default: 'text-foreground',
  info: 'text-info',
  warning: 'text-warning',
  success: 'text-success',
  muted: 'text-muted-foreground',
}

function Stat({
  label,
  value,
  tone = 'default',
  mono = false,
  testId,
}: {
  label: string
  value: string | number
  tone?: StatTone
  mono?: boolean
  testId?: string
}) {
  return (
    <div className="rounded-md border border-hairline bg-surface-raised px-2.5 py-2">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd data-testid={testId} className={`mt-0.5 truncate font-medium ${mono ? 'font-mono' : ''} ${TONE_CLASS[tone]}`}>
        {value}
      </dd>
    </div>
  )
}
