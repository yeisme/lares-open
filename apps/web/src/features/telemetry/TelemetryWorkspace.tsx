import { useState } from 'react'
import { Activity, BarChart3, Download, FileSearch, FolderGit2, Network } from 'lucide-react'
import { isExplicitMockMode } from '../../app/api-transport'
import { EmptyLiveState, ScreenShareMaskToggle, StatusPill } from '../../primitives'
import { AuditEventStreamTable } from './AuditEventStreamTable'
import { FleetTopologyMap } from './FleetTopologyMap'
import { IncidentAlertBanner } from './IncidentAlertBanner'
import { NodeResourceTelemetry } from './NodeResourceTelemetry'
import { PortForwardManager } from './PortForwardManager'
import { RateLimitTimeline } from './RateLimitTimeline'
import { SessionReplayScrubber } from './SessionReplayScrubber'
import { SshConfigPreviewer } from './SshConfigPreviewer'
import { TelemetryExportDialog } from './TelemetryExportDialog'
import { TokenUsageAnalytics } from './TokenUsageAnalytics'
import { WorkspaceHealthScorecard } from './WorkspaceHealthScorecard'
import { WorktreeDiskInspector } from './WorktreeDiskInspector'
import { buildMockTelemetrySnapshot } from './telemetry-mock-data'
import type { TelemetrySnapshot } from './telemetry-types'

export type TelemetryTabId = 'topology' | 'analytics' | 'audit' | 'health'

export interface TelemetryWorkspaceProps {
  mockMode?: boolean
  search?: string
  snapshot?: TelemetrySnapshot | null
  initialTab?: TelemetryTabId
  onReconcile?: () => void
  className?: string
}

const TABS: readonly { id: TelemetryTabId; label: string; icon: typeof Network }[] = [
  { id: 'topology', label: '拓扑与隧道', icon: Network },
  { id: 'analytics', label: 'Token 与配额', icon: BarChart3 },
  { id: 'audit', label: '审计与回放', icon: FileSearch },
  { id: 'health', label: 'Worktree 与健康度', icon: FolderGit2 },
]

export function TelemetryWorkspace({
  mockMode = false,
  search,
  snapshot: liveSnapshot = null,
  initialTab = 'topology',
  onReconcile,
  className = '',
}: TelemetryWorkspaceProps) {
  const isMock = mockMode || isExplicitMockMode(search)
  const effectiveSnapshot = liveSnapshot ?? (isMock ? buildMockTelemetrySnapshot() : null)

  const [activeTab, setActiveTab] = useState<TelemetryTabId>(initialTab)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    effectiveSnapshot?.nodes[0]?.node_id ?? null,
  )
  const [exportOpen, setExportOpen] = useState(false)
  const [reconcileCount, setReconcileCount] = useState(0)

  const handleReconcile = () => {
    setReconcileCount((c) => c + 1)
    onReconcile?.()
  }

  // Strict Fail-Closed in Live Mode: never fall back to mock fixtures without explicit mockMode or ?mode=mock
  if (!effectiveSnapshot) {
    return (
      <div data-testid="telemetry-workspace-live-empty" className={`p-4 ${className}`}>
        <EmptyLiveState
          title="多机遥测与审计中心（Live Mode · Fail-Closed）"
          description="当前未连接到控制面实时遥测流。Lares 严格禁止在 Live 模式下静默回退假数据。"
          reconcileReason="控制面尚未返回 lares.telemetry_hub.v2 快照"
          onRetry={handleReconcile}
        />
      </div>
    )
  }

  return (
    <div
      data-testid="telemetry-workspace"
      className={`flex flex-col gap-4 ${className}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-card px-4 py-3">
        <div className="flex items-center gap-2.5">
          <Activity className="h-5 w-5 text-brand" aria-hidden="true" />
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">
                Fleet 遥测、隧道与审计中心
              </h2>
              <StatusPill
                status={isMock && !liveSnapshot ? 'working' : 'done'}
                label={isMock && !liveSnapshot ? 'Mock Fixtures' : 'Live'}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Hub: <span className="font-mono">{effectiveSnapshot.hub_id}</span> · 快照时间{' '}
              <span className="font-mono">{effectiveSnapshot.generated_at}</span>
              {reconcileCount > 0 ? ` · 已触发显式对账 ${reconcileCount} 次` : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ScreenShareMaskToggle />
          <button
            type="button"
            data-testid="open-telemetry-export"
            onClick={() => setExportOpen(true)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出脱敏包</span>
          </button>
        </div>
      </header>

      <nav
        aria-label="遥测工作区标签页"
        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-hairline bg-surface-raised p-1.5"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon
          const isActive = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`telemetry-tab-${tab.id}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                isActive
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
              }`}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </nav>

      {activeTab === 'topology' ? (
        <div data-testid="telemetry-panel-topology" className="flex flex-col gap-4">
          <IncidentAlertBanner
            incidents={effectiveSnapshot.incidents}
            onReconcile={handleReconcile}
          />
          <FleetTopologyMap
            hubId={effectiveSnapshot.hub_id}
            hubStatus={effectiveSnapshot.hub_status}
            nodes={effectiveSnapshot.nodes}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
          />
          <NodeResourceTelemetry
            nodes={effectiveSnapshot.nodes}
            selectedNodeId={selectedNodeId}
          />
          <PortForwardManager tunnels={effectiveSnapshot.tunnels} />
          <SshConfigPreviewer rawConfig={effectiveSnapshot.ssh_config_raw} />
        </div>
      ) : null}

      {activeTab === 'analytics' ? (
        <div data-testid="telemetry-panel-analytics" className="flex flex-col gap-4">
          <TokenUsageAnalytics
            usage7d={effectiveSnapshot.token_usage_7d}
            usage30d={effectiveSnapshot.token_usage_30d}
          />
          <RateLimitTimeline rateLimits={effectiveSnapshot.rate_limits} />
        </div>
      ) : null}

      {activeTab === 'audit' ? (
        <div data-testid="telemetry-panel-audit" className="flex flex-col gap-4">
          <SessionReplayScrubber events={effectiveSnapshot.replay_events} />
          <AuditEventStreamTable events={effectiveSnapshot.audit_events} />
        </div>
      ) : null}

      {activeTab === 'health' ? (
        <div data-testid="telemetry-panel-health" className="flex flex-col gap-4">
          <WorktreeDiskInspector worktrees={effectiveSnapshot.worktrees} />
          <WorkspaceHealthScorecard gates={effectiveSnapshot.hygiene_gates} />
        </div>
      ) : null}

      <TelemetryExportDialog
        open={exportOpen}
        snapshot={effectiveSnapshot}
        onClose={() => setExportOpen(false)}
      />
    </div>
  )
}
