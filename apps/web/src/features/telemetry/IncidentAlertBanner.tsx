import { AlertTriangle, Lock, RefreshCw } from 'lucide-react'
import { StatusPill } from '../../primitives'
import type { TelemetryIncident } from './telemetry-types'

export interface IncidentAlertBannerProps {
  incidents: readonly TelemetryIncident[]
  onReconcile?: () => void
  className?: string
}

export function IncidentAlertBanner({
  incidents,
  onReconcile,
  className = '',
}: IncidentAlertBannerProps) {
  if (incidents.length === 0) {
    return (
      <div
        data-testid="incident-alert-banner"
        className={`flex items-center justify-between rounded-lg border border-hairline bg-card px-4 py-2.5 text-xs ${className}`}
      >
        <span className="text-muted-foreground">控制面与节点状态一致，暂无待处理告警。</span>
        <StatusPill status="done" label="无告警" />
      </div>
    )
  }

  return (
    <section
      data-testid="incident-alert-banner"
      className={`flex flex-col gap-2.5 rounded-lg border border-warning/40 bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-warning" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">
            确定性异常与对账聚合（{incidents.length} 项）
          </h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-muted-foreground">
            未知状态绝不自动重试
          </span>
          {onReconcile ? (
            <button
              type="button"
              data-testid="incident-explicit-reconcile"
              onClick={onReconcile}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>显式重新对账</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-3">
        {incidents.map((inc) => (
          <article
            key={inc.id}
            data-testid={`incident-card-${inc.kind}`}
            className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-foreground">
                {inc.kind === 'device_locked_423' ? (
                  <Lock className="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />
                )}
                <span>{inc.title}</span>
              </div>
              <StatusPill
                status={inc.severity === 'critical' ? 'failed' : 'needs_you'}
                label={inc.severity === 'critical' ? '阻断' : '需对账'}
              />
            </div>

            <p className="text-[11px] text-muted-foreground">{inc.summary}</p>

            <ol className="list-inside list-decimal space-y-0.5 rounded bg-surface-sunken p-2 font-mono text-[11px] text-foreground">
              {inc.recovery_steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
          </article>
        ))}
      </div>
    </section>
  )
}
