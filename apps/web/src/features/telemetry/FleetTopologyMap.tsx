import { Cpu, Network, Radio } from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'
import type { FleetNodeInfo, FleetNodeStatus } from './telemetry-types'

export interface FleetTopologyMapProps {
  hubId: string
  hubStatus: 'healthy' | 'degraded'
  nodes: readonly FleetNodeInfo[]
  selectedNodeId: string | null
  onSelectNode: (nodeId: string) => void
  className?: string
}

const NODE_STATUS_MAP: Record<FleetNodeStatus, { semantic: SemanticStatus; label: string; strokeClass: string; fillClass: string }> = {
  online: {
    semantic: 'done',
    label: '在线',
    strokeClass: 'stroke-success',
    fillClass: 'fill-success',
  },
  degraded: {
    semantic: 'needs_you',
    label: '降级',
    strokeClass: 'stroke-warning',
    fillClass: 'fill-warning',
  },
  offline: {
    semantic: 'failed',
    label: '离线',
    strokeClass: 'stroke-destructive',
    fillClass: 'fill-destructive',
  },
  unknown: {
    semantic: 'unknown',
    label: '未知',
    strokeClass: 'stroke-muted-foreground',
    fillClass: 'fill-muted-foreground',
  },
}

const HUB_X = 220
const HUB_Y = 120
const SPOKE_RADIUS_X = 158
const SPOKE_RADIUS_Y = 82

export function FleetTopologyMap({
  hubId,
  hubStatus,
  nodes,
  selectedNodeId,
  onSelectNode,
  className = '',
}: FleetTopologyMapProps) {
  const count = Math.max(nodes.length, 1)

  return (
    <section
      data-testid="fleet-topology-map"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">多机星型拓扑（Lares Hub &amp; lares-node）</h3>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="rounded-md border border-hairline bg-surface-raised px-2 py-0.5 font-mono">
            stdio NDJSON · 0 监听端口
          </span>
          <StatusPill
            status={hubStatus === 'healthy' ? 'done' : 'needs_you'}
            label={hubStatus === 'healthy' ? 'Hub 正常' : 'Hub 部分降级'}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3 rounded-md border border-hairline bg-surface-sunken p-2">
          <svg
            viewBox="0 0 440 240"
            role="img"
            aria-label="Lares Hub 与多机节点拓扑图"
            className="h-56 w-full select-none"
          >
            {nodes.map((node, idx) => {
              const angle = (idx / count) * Math.PI * 2 - Math.PI / 2
              const nx = HUB_X + Math.cos(angle) * SPOKE_RADIUS_X
              const ny = HUB_Y + Math.sin(angle) * SPOKE_RADIUS_Y
              const spec = NODE_STATUS_MAP[node.status]
              const isUnknownOrOffline = node.status === 'unknown' || node.status === 'offline' || node.latency_ms === null
              const isSelected = selectedNodeId === node.node_id

              return (
                <g key={node.node_id}>
                  <line
                    x1={HUB_X}
                    y1={HUB_Y}
                    x2={nx}
                    y2={ny}
                    strokeWidth={isSelected ? 2.5 : 1.5}
                    strokeDasharray={isUnknownOrOffline ? '5 4' : undefined}
                    className={spec.strokeClass}
                  />
                  <text
                    x={(HUB_X + nx) / 2}
                    y={(HUB_Y + ny) / 2 - 4}
                    textAnchor="middle"
                    className="fill-muted-foreground font-mono text-[9px]"
                  >
                    {node.latency_ms !== null && !isUnknownOrOffline ? `${node.latency_ms}ms` : '未知'}
                  </text>
                  <g
                    role="button"
                    tabIndex={0}
                    data-testid={`topology-node-${node.node_id}`}
                    aria-label={`选择节点 ${node.hostname}`}
                    onClick={() => onSelectNode(node.node_id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        onSelectNode(node.node_id)
                      }
                    }}
                    className="cursor-pointer focus:outline-none"
                  >
                    <rect
                      x={nx - 52}
                      y={ny - 18}
                      width={104}
                      height={36}
                      rx={8}
                      strokeWidth={isSelected ? 2 : 1}
                      className={`fill-card ${isSelected ? 'stroke-brand' : 'stroke-hairline'}`}
                    />
                    <circle cx={nx - 38} cy={ny - 4} r={3.5} className={spec.fillClass} />
                    <text
                      x={nx - 29}
                      y={ny - 1}
                      className="fill-foreground font-mono text-[9px] font-semibold"
                    >
                      {node.hostname.slice(0, 14)}
                    </text>
                    <text
                      x={nx - 38}
                      y={ny + 11}
                      className="fill-muted-foreground font-mono text-[8px]"
                    >
                      {`0端口 · ${node.active_ptys !== null ? `${node.active_ptys} PTY` : 'PTY 未知'}`}
                    </text>
                  </g>
                </g>
              )
            })}

            {/* Center Hub Node */}
            <g>
              <circle
                cx={HUB_X}
                cy={HUB_Y}
                r={28}
                strokeWidth={2}
                className="fill-card stroke-brand"
              />
              <text
                x={HUB_X}
                y={HUB_Y - 2}
                textAnchor="middle"
                className="fill-foreground font-mono text-[10px] font-semibold"
              >
                Lares Hub
              </text>
              <text
                x={HUB_X}
                y={HUB_Y + 10}
                textAnchor="middle"
                className="fill-brand font-mono text-[8px]"
              >
                {hubId.slice(0, 14)}
              </text>
            </g>
          </svg>
        </div>

        <div className="lg:col-span-2 flex flex-col gap-2">
          {nodes.map((node) => {
            const spec = NODE_STATUS_MAP[node.status]
            const isSelected = selectedNodeId === node.node_id
            const latencyText =
              node.status === 'offline' || node.status === 'unknown' || node.latency_ms === null
                ? '未知'
                : `${node.latency_ms} ms`

            return (
              <button
                key={node.node_id}
                type="button"
                data-testid={`topology-card-${node.node_id}`}
                onClick={() => onSelectNode(node.node_id)}
                className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isSelected
                    ? 'border-brand bg-selected'
                    : 'border-hairline bg-surface-raised hover:bg-control-hover'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate font-mono text-xs font-semibold text-foreground">
                      {node.hostname}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>{node.os}/{node.arch}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Radio className="h-3 w-3" aria-hidden="true" />
                      {node.listening_ports} 监听端口
                    </span>
                    <span>·</span>
                    <span className="tabular-nums">延迟 {latencyText}</span>
                  </div>
                </div>
                <StatusPill status={spec.semantic} label={spec.label} />
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
