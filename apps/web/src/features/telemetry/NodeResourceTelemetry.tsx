import { Activity } from 'lucide-react'
import { MetricSparkline, StatusPill } from '../../primitives'
import type { FleetNodeInfo } from './telemetry-types'

export interface NodeResourceTelemetryProps {
  nodes: readonly FleetNodeInfo[]
  selectedNodeId?: string | null
  className?: string
}

export function NodeResourceTelemetry({
  nodes,
  selectedNodeId,
  className = '',
}: NodeResourceTelemetryProps) {
  return (
    <section
      data-testid="node-resource-telemetry"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">节点资源遥测（CPU / 内存 / 磁盘 / 活跃 PTY）</h3>
        </div>
        <span className="text-xs text-muted-foreground">
          离线或遥测过期节点显示「未知」虚线，绝不归零
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {nodes.map((node) => {
          const isStaleOrOffline =
            node.status === 'offline' || node.status === 'unknown' || Boolean(node.telemetry_stale)
          const isSelected = selectedNodeId === node.node_id

          return (
            <div
              key={node.node_id}
              data-testid={`node-telemetry-${node.node_id}`}
              className={`flex flex-col gap-2.5 rounded-md border p-3 ${
                isSelected ? 'border-brand bg-selected/40' : 'border-hairline bg-surface-raised'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-semibold text-foreground">{node.hostname}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{node.version}</span>
                </div>
                <StatusPill
                  status={
                    node.status === 'online'
                      ? 'done'
                      : node.status === 'degraded'
                        ? 'needs_you'
                        : node.status === 'offline'
                          ? 'failed'
                          : 'unknown'
                  }
                  label={isStaleOrOffline ? '未知 / 遥测断开' : node.status === 'degraded' ? '高负载' : '正常'}
                />
              </div>

              {isStaleOrOffline ? (
                <div
                  data-testid={`node-stale-dashed-${node.node_id}`}
                  className="flex flex-col gap-2 rounded-md border border-dashed border-hairline bg-surface-sunken p-3"
                >
                  <svg viewBox="0 0 240 28" className="h-7 w-full" aria-label={`${node.hostname} 遥测未知虚线`}>
                    <line
                      x1="4"
                      y1="14"
                      x2="236"
                      y2="14"
                      strokeWidth="1.5"
                      strokeDasharray="6 4"
                      className="stroke-muted-foreground"
                    />
                  </svg>
                  <div className="grid grid-cols-4 gap-2 font-mono text-[11px] text-muted-foreground">
                    <span>CPU: 未知</span>
                    <span>MEM: 未知</span>
                    <span>DISK: 未知</span>
                    <span>PTY: 未知</span>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <MetricSparkline
                    label={`${node.hostname} CPU`}
                    values={node.cpu_series}
                    value={node.cpu_pct !== null ? `${node.cpu_pct}%` : '未知'}
                    polarity="lower_is_better"
                    progress={node.cpu_pct !== null ? node.cpu_pct / 100 : null}
                  />
                  <MetricSparkline
                    label={`${node.hostname} 内存`}
                    values={node.mem_series}
                    value={node.mem_pct !== null ? `${node.mem_pct}%` : '未知'}
                    polarity="lower_is_better"
                    progress={node.mem_pct !== null ? node.mem_pct / 100 : null}
                  />
                  <MetricSparkline
                    label={`${node.hostname} 磁盘`}
                    values={node.disk_series}
                    value={node.disk_pct !== null ? `${node.disk_pct}%` : '未知'}
                    polarity="lower_is_better"
                    progress={node.disk_pct !== null ? node.disk_pct / 100 : null}
                  />
                  <MetricSparkline
                    label={`${node.hostname} 活跃 PTY`}
                    values={node.pty_series}
                    value={node.active_ptys !== null ? `${node.active_ptys} PTY` : '未知'}
                    polarity="higher_is_better"
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
