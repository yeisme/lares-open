import { Clock, Gauge } from 'lucide-react'
import { StatusPill } from '../../primitives'
import { projectSevenAgentRateLimits, type AgentRateLimitWindow } from './telemetry-types'

export interface RateLimitTimelineProps {
  rateLimits: readonly AgentRateLimitWindow[]
  className?: string
}

export function RateLimitTimeline({
  rateLimits,
  className = '',
}: RateLimitTimelineProps) {
  const rows = projectSevenAgentRateLimits(rateLimits)

  return (
    <section
      data-testid="rate-limit-timeline"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Gauge className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">7-Agent 速率限制与配额重置时间线</h3>
        </div>
        <span className="text-xs text-muted-foreground">
          严格按 AGENT_RUNTIME_IDS 顺序 · 未知不归零
        </span>
      </div>

      <div className="flex flex-col gap-2">
        {rows.map((item) => {
          const isUnknown = item.measurement_state === 'unknown' || item.used_pct === null
          const pct = isUnknown ? null : Math.max(0, Math.min(100, item.used_pct ?? 0))

          return (
            <div
              key={item.runtime}
              data-testid={`rate-limit-row-${item.runtime}`}
              data-runtime={item.runtime}
              className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-raised p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-foreground">{item.runtime}</span>
                  <span className="text-muted-foreground">{item.display_name}</span>
                  {item.bottleneck ? (
                    <StatusPill status="needs_you" label="瓶颈预警" />
                  ) : isUnknown ? (
                    <StatusPill status="unknown" label="未知" />
                  ) : (
                    <StatusPill status="done" label="正常" />
                  )}
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-muted-foreground">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  <span>{item.window_label}</span>
                  <span className="font-semibold text-foreground">
                    {pct !== null ? `${pct}%` : '未知'}
                  </span>
                </div>
              </div>

              <div className="h-2 w-full overflow-hidden rounded-full bg-surface-sunken">
                {pct !== null ? (
                  <div
                    className={`h-full rounded-full transition-all ${
                      pct >= 85 ? 'bg-destructive' : pct >= 70 ? 'bg-warning' : 'bg-brand'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                ) : (
                  <div className="h-full w-full border border-dashed border-muted-foreground bg-control" />
                )}
              </div>

              <div className="text-[11px] text-muted-foreground">{item.note}</div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
