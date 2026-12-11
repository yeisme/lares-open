import { lazy, Suspense } from 'react'
import { AGENT_RUNTIME_IDS } from '@pa/contracts'
import { PanelRight, ShieldCheck } from 'lucide-react'
import { useAppState, type ExtId, type NavId, type ToolId } from '../app/app-store'
import { isExplicitMockMode } from '../app/api-transport'
import { getControlPlaneStream } from '../app/control-plane-stream'
import { runLiveBootstrap } from '../app/live-bootstrap'
import {
  EmptyLiveState,
  Keycap,
  ScreenShareMask,
  ScreenShareMaskToggle,
  StatusPill,
  UnknownState,
} from '../primitives'
import { toggleInspectorDrawer } from './shell-actions'
import type { ViewportTier } from './useViewportTier'

const LazyHerdrWorkspace = lazy(() => import('../features/herdr').then((m) => ({ default: m.HerdrWorkspace })))
const LazyOrchestrationWorkspace = lazy(() => import('../features/orchestration').then((m) => ({ default: m.OrchestrationWorkspace })))
const LazyBtwSheet = lazy(() => import('../features/orchestration').then((m) => ({ default: m.BtwSheet })))
const LazyQuotaPanel = lazy(() => import('../features/quota').then((m) => ({ default: m.QuotaPanel })))
const LazyMachinesWorkspace = lazy(() => import('../features/machines').then((m) => ({ default: m.MachinesWorkspace })))
const LazyIdeWorkbench = lazy(() => import('../features/ide').then((m) => ({ default: m.IdeWorkbench })))
const LazyGitWorkbench = lazy(() => import('../features/git').then((m) => ({ default: m.GitWorkbench })))
const LazyRichDocumentStudio = lazy(() => import('../features/studio').then((m) => ({ default: m.RichDocumentStudio })))
const LazyMediaWorkbench = lazy(() => import('../features/media').then((m) => ({ default: m.MediaWorkbench })))
const LazyInboxWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.InboxWorkspace })))
const LazyBotsWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.BotsWorkspace })))
const LazyAgentsWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.AgentsWorkspace })))
const LazyConnectorsWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.ConnectorsWorkspace })))
const LazyAssetsWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.AssetsWorkspace })))
const LazySystemWorkspace = lazy(() => import('../features/nav-pages').then((m) => ({ default: m.SystemWorkspace })))
const LazyPlaybooksWorkspace = lazy(() => import('../features/playbooks').then((m) => ({ default: m.PlaybooksWorkspace })))
const LazyTelemetryWorkspace = lazy(() => import('../features/telemetry').then((m) => ({ default: m.TelemetryWorkspace })))
const LazyComponentGalleryWorkspace = lazy(() => import('../features/storybook').then((m) => ({ default: m.ComponentGalleryWorkspace })))
const LazyStudioEnhanceBar = lazy(() => import('../features/ux-polish').then((m) => ({ default: m.StudioEnhanceBar })))

function WorkspaceLoading({ label }: { label: string }) {
  return (
    <div className="rounded-lg border border-hairline bg-card p-6 text-meta text-muted-foreground shadow-hud-float">
      正在按需加载 {label}...
    </div>
  )
}

const NAV_META: Record<NavId, { title: string; subtitle: string }> = {
  inbox: { title: '收件箱', subtitle: '待处理审批、注意力分诊与运行通知' },
  bots: { title: 'Bots 工作台', subtitle: '个人助理 Bot 编排、定时例程与长期记忆' },
  agents: { title: 'Agents 编排', subtitle: 'Herdr 会话、子代理执行树（depth ≤ 2）与 Native Swarm' },
  connectors: { title: '连接器与通道', subtitle: 'MCP 服务、外部通道与 Owner 凭据边界' },
  assets: { title: '资产与文档', subtitle: '规范文档、媒体审阅与可验证证据包' },
  system: { title: '系统与控制面', subtitle: '本地 PGlite / PostgreSQL 控制面、SSE 事件流与安全策略' },
}

const TOOL_META: Record<ToolId, { title: string; subtitle: string }> = {
  herdr: { title: 'Herdr 会话工作台', subtitle: '本地与远端 Agent 终端会话、结构化转录与一键回复' },
  swarm: { title: 'Swarm 协作面板', subtitle: '能力诚实：Native Swarm 仅限 agy / kimi，其余运行时走子代理树' },
  quota: { title: '7-Agent 原生配额监控', subtitle: '严格按 AGENT_RUNTIME_IDS 顺序渲染，未知不归零' },
  machines: { title: '多机节点与 SSH 拓扑', subtitle: '本地 ~/.ssh/config 主机发现、唤醒与零端口隧道' },
  ide: { title: '只读代码审阅工作台', subtitle: '轻量只读审阅与一键拉起本地 IDE（零重型编辑器壳）' },
  git: { title: 'Git 变更与 Worktree 租约', subtitle: '真实本地 Git 状态、变更审阅与隔离租约' },
  studio: { title: '文档工作室', subtitle: '轻量块编辑、Markdown 源码模式与按需 Mermaid' },
  media: { title: '媒体审阅台', subtitle: '图像、音频、视频与文档审阅及标注' },
}

const EXT_META: Record<ExtId, { title: string; subtitle: string }> = {
  playbooks: {
    title: 'Playbooks 与自动化工作室',
    subtitle: 'Goal 证据门禁、Plan SVG DAG、Cron 调度、审批策略与 Prompt 模板',
  },
  telemetry: {
    title: 'Fleet 拓扑、隧道与审计分析',
    subtitle: 'lares-node 零监听端口拓扑、127.0.0.1 端口转发、7-Agent 用量与会话回放',
  },
  components: {
    title: '开源 Graphite 组件库画廊',
    subtitle: '零重型依赖的 React 19 + Tailwind v4 原语组件（实时交互与可复制 TSX）',
  },
}

export interface StudioStageProps {
  tier: ViewportTier
}

export function StudioStage({ tier }: StudioStageProps) {
  const surface = useAppState((s) => s.surface)
  const bootstrap = useAppState((s) => s.bootstrap)
  const bootstrapLoading = useAppState((s) => s.bootstrapLoading)
  const bootstrapError = useAppState((s) => s.bootstrapError)
  const connectionState = useAppState((s) => s.connectionState)
  const reconcileReason = useAppState((s) => s.reconcileReason)
  const lastSeq = useAppState((s) => s.lastSeq)

  const header =
    surface.kind === 'fleet'
      ? {
          title: tier === 'mobile' ? '多机节点（只读）' : '多机节点 Fleet',
          subtitle:
            tier === 'mobile'
              ? '移动端严格只读模式，仅展示已连接节点与遥测状态'
              : 'lares-node 零监听端口节点拓扑与健康状态',
        }
      : surface.kind === 'tool'
        ? TOOL_META[surface.tool]
        : surface.kind === 'ext'
          ? EXT_META[surface.ext]
          : NAV_META[surface.nav]

  const handleReconnect = () => {
    getControlPlaneStream().reconcileAndRestart(true)
    void runLiveBootstrap()
  }

  const connectionStatusPill =
    connectionState === 'synced' ? (
      <StatusPill status="done" label="已同步" />
    ) : connectionState === 'reconcile_required' ? (
      <StatusPill status="needs_you" label="需要重新对账" />
    ) : connectionState === 'unavailable' ? (
      <StatusPill status="failed" label="控制面不可用" />
    ) : (
      <StatusPill status="working" label="连接中" />
    )

  return (
    <div data-testid="studio-stage" className="mx-auto flex w-full max-w-[1480px] flex-col gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-display font-semibold text-foreground">{header.title}</h1>
            {connectionStatusPill}
          </div>
          <p className="mt-1 text-meta text-muted-foreground">{header.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ScreenShareMaskToggle />
          <button
            type="button"
            data-testid="open-inspector-drawer"
            title="控制面检查器 I"
            aria-keyshortcuts="I"
            onClick={toggleInspectorDrawer}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <PanelRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span>检查器</span>
            <Keycap>I</Keycap>
          </button>
        </div>
      </header>

      {!isExplicitMockMode() && (connectionState === 'reconcile_required' || (!bootstrap && !bootstrapLoading && bootstrapError)) ? (
        <EmptyLiveState
          title={connectionState === 'reconcile_required' ? '控制面需要重新对账' : '控制面不可用'}
          description="当前为严格 Fail-Closed 实时模式，不会展示任何模拟 Agent、虚假 Git 变更或归零配额。"
          error={bootstrapError}
          reconcileReason={reconcileReason}
          onRetry={handleReconnect}
        />
      ) : surface.kind === 'tool' ? (
        <Suspense fallback={<WorkspaceLoading label={TOOL_META[surface.tool].title} />}>
          {surface.tool === 'herdr' ? <LazyHerdrWorkspace /> : null}
          {surface.tool === 'swarm' ? <LazyOrchestrationWorkspace /> : null}
          {surface.tool === 'quota' ? <LazyQuotaPanel /> : null}
          {surface.tool === 'machines' ? <LazyMachinesWorkspace /> : null}
          {surface.tool === 'ide' ? <LazyIdeWorkbench /> : null}
          {surface.tool === 'git' ? <LazyGitWorkbench /> : null}
          {surface.tool === 'studio' ? <LazyRichDocumentStudio /> : null}
          {surface.tool === 'media' ? <LazyMediaWorkbench /> : null}
        </Suspense>
      ) : surface.kind === 'fleet' ? (
        <Suspense fallback={<WorkspaceLoading label="Herdr 节点" />}>
          {tier === 'mobile' ? <LazyMachinesWorkspace /> : <LazyHerdrWorkspace />}
        </Suspense>
      ) : surface.kind === 'ext' ? (
        <Suspense fallback={<WorkspaceLoading label={EXT_META[surface.ext].title} />}>
          {surface.ext === 'playbooks' ? <LazyPlaybooksWorkspace /> : null}
          {surface.ext === 'telemetry' ? <LazyTelemetryWorkspace /> : null}
          {surface.ext === 'components' ? <LazyComponentGalleryWorkspace /> : null}
        </Suspense>
      ) : surface.kind === 'nav' && (isExplicitMockMode() || bootstrap) ? (
        <Suspense fallback={<WorkspaceLoading label={NAV_META[surface.nav].title} />}>
          {surface.nav === 'inbox' ? <LazyInboxWorkspace /> : null}
          {surface.nav === 'bots' ? <LazyBotsWorkspace /> : null}
          {surface.nav === 'agents' ? <LazyAgentsWorkspace /> : null}
          {surface.nav === 'connectors' ? <LazyConnectorsWorkspace /> : null}
          {surface.nav === 'assets' ? <LazyAssetsWorkspace /> : null}
          {surface.nav === 'system' ? <LazySystemWorkspace /> : null}
        </Suspense>
      ) : bootstrapLoading && !bootstrap ? (
        <section
          data-testid="bootstrap-loading"
          className="rounded-lg border border-hairline bg-card p-6 text-meta text-muted-foreground shadow-hud-float"
        >
          正在连接本地控制面并拉取 <span className="font-mono text-foreground">/api/v1/mira/bootstrap</span> ...
        </section>
      ) : bootstrap ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float lg:col-span-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">工作区与实时遥测</h2>
              <span className="font-mono text-[11px] text-muted-foreground">seq #{lastSeq}</span>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-md border border-hairline bg-surface-raised p-2.5">
                <dt className="text-muted-foreground">工作区目录</dt>
                <dd className="mt-1 truncate font-mono font-medium text-foreground">
                  <ScreenShareMask>{bootstrap.workspace_root}</ScreenShareMask>
                </dd>
              </div>
              <div className="rounded-md border border-hairline bg-surface-raised p-2.5">
                <dt className="text-muted-foreground">Git 分支</dt>
                <dd className="mt-1 truncate font-mono font-medium text-foreground">
                  {bootstrap.is_repository ? (bootstrap.git_summary.branch ?? 'HEAD') : '非 Git 仓库'}
                </dd>
              </div>
              <div className="rounded-md border border-hairline bg-surface-raised p-2.5">
                <dt className="text-muted-foreground">子代理会话 / 运行中</dt>
                <dd className="mt-1 font-mono font-medium text-foreground">
                  {bootstrap.subagents.total_sessions} / {bootstrap.subagents.working}
                </dd>
              </div>
              <div className="rounded-md border border-hairline bg-surface-raised p-2.5">
                <dt className="text-muted-foreground">Worktree 租约 / SSH 主机</dt>
                <dd className="mt-1 font-mono font-medium text-foreground">
                  {bootstrap.worktree_leases} / {bootstrap.ssh_hosts.length}
                </dd>
              </div>
            </dl>
            <div className="flex items-center gap-2 rounded-md border border-hairline bg-sidebar px-3 py-2 text-xs text-muted-foreground">
              <ShieldCheck className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
              <span>
                Native Swarm 支持运行时：
                <span className="ml-1 font-mono text-foreground">
                  {bootstrap.swarm_supported_runtimes.join(', ')}
                </span>
              </span>
            </div>
          </section>

          <section
            data-testid="bootstrap-quota-preview"
            className="flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float lg:col-span-7"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">7-Agent 配额概览（未知不归零）</h2>
              <span className="font-mono text-[11px] text-muted-foreground">
                {AGENT_RUNTIME_IDS.length} runtimes
              </span>
            </div>
            <div className="divide-y divide-hairline rounded-md border border-hairline bg-sidebar">
              {AGENT_RUNTIME_IDS.map((runtimeId) => {
                const item = bootstrap.quota.items.find((q) => q.runtime === runtimeId)
                const isUnknown = !item || item.measurement_state === 'unknown' || item.primary_used_pct === null
                return (
                  <div
                    key={runtimeId}
                    data-testid={`quota-preview-row-${runtimeId}`}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="font-mono font-medium text-foreground">{runtimeId}</span>
                      {item?.supports_swarm ? (
                        <span className="rounded-sm bg-brand-soft px-1.5 py-0.5 font-mono text-[10px] text-brand">
                          Swarm
                        </span>
                      ) : null}
                    </div>
                    <div className="shrink-0">
                      {isUnknown ? (
                        <UnknownState label="未知" />
                      ) : (
                        <span className="font-mono text-foreground">
                          {item.primary_used_pct}% · {item.primary_window_label || '当前窗口'}
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </div>
      ) : null}
      <Suspense fallback={null}>
        <LazyBtwSheet />
        {tier === 'desktop' ? <LazyStudioEnhanceBar position="floating" /> : null}
      </Suspense>
    </div>
  )
}
