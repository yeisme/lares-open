import { AlertTriangle } from 'lucide-react'
import { supportsNativeSwarm } from '@pa/contracts'
import { ScreenShareMask, StatusPill } from '../../primitives'
import {
  formatResetCountdown,
  parseSecondaryWindowPct,
  type QuotaRowModel,
  type QuotaWindowMode,
} from './quota-store'

export interface QuotaRowProps {
  item: QuotaRowModel
  nowMs?: number
  /** Which window(s) to render in the Used cell. */
  windowMode?: QuotaWindowMode
  /** Rows with a reading at/above this get an alert badge. */
  alertThresholdPct?: number
}

const SOURCE_LABELS: Record<QuotaRowModel['source'], string> = {
  native_probe: '原生探测',
  session_counter: '会话计数',
  local_runtime: '本地运行时',
}

function meterFillClass(pct: number): string {
  if (pct >= 90) return 'bg-destructive'
  if (pct >= 75) return 'bg-warning'
  return 'bg-brand'
}

function Meter({
  label,
  pct,
  alert,
  estimated,
  nowMs,
  resetsAt,
}: {
  label: string
  pct: number | null
  alert: boolean
  estimated: boolean
  nowMs?: number
  resetsAt?: string
}) {
  if (pct === null) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <StatusPill status="unknown" label="未知" />
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-2" data-window={label}>
      <div
        role="progressbar"
        aria-label={`${label} 已用配额`}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-sunken"
      >
        <div
          className={`h-full rounded-full transition-all ${meterFillClass(pct)}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-9 text-right font-mono font-medium text-foreground tabular-nums">
        {pct}%
      </span>
      {estimated ? <span className="text-[10px] text-muted-foreground">估算</span> : null}
      {alert ? (
        <span
          data-testid="quota-alert-badge"
          className="inline-flex items-center gap-0.5 text-[10px] font-medium text-destructive"
        >
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          告警
        </span>
      ) : null}
      {resetsAt && label === '5h' ? (
        <span className="sr-only">{formatResetCountdown(resetsAt, nowMs)}</span>
      ) : null}
    </span>
  )
}

export function QuotaRow({ item, nowMs, windowMode = 'both', alertThresholdPct = 80 }: QuotaRowProps) {
  const isSwarmCapable = supportsNativeSwarm(item.runtime)
  const isUnknown = item.measurement_state === 'unknown'
  const roundedPct = Math.round(item.primary_used_pct)
  const resetText = formatResetCountdown(item.resets_at, nowMs)
  const sec7d = parseSecondaryWindowPct(item.secondary_summary)
  const show5h = windowMode !== '7d'
  const show7d = windowMode !== '5h'

  return (
    <tr
      data-testid={`quota-row-${item.runtime}`}
      data-runtime={item.runtime}
      data-measurement-state={item.measurement_state}
      className="border-b border-hairline text-xs transition-colors last:border-b-0 hover:bg-control"
    >
      <td className="px-3 py-2 align-middle">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-medium text-foreground">{item.display_name}</span>
          <span className="font-mono text-[11px] text-muted-foreground">{item.runtime}</span>
          {isSwarmCapable ? (
            <span
              data-testid={`swarm-badge-${item.runtime}`}
              className="inline-flex items-center rounded-sm border border-brand/30 bg-brand-soft px-1.5 py-0.5 text-[10px] font-medium leading-3 text-info"
            >
              Native Swarm
            </span>
          ) : null}
        </div>
      </td>

      <td className="px-3 py-2 align-middle font-mono text-muted-foreground">
        <ScreenShareMask placeholder="node-***">{item.machine_ref}</ScreenShareMask>
      </td>

      <td className="px-3 py-2 align-middle text-muted-foreground">
        {item.account_label ? (
          <ScreenShareMask placeholder="account-***">{item.account_label}</ScreenShareMask>
        ) : (
          <span>—</span>
        )}
      </td>

      <td className="px-3 py-2 align-middle text-foreground">
        <div className="flex flex-col">
          <span>{item.primary_window_label || '—'}</span>
          {item.secondary_summary ? (
            <span className="text-[11px] text-muted-foreground">{item.secondary_summary}</span>
          ) : null}
        </div>
      </td>

      <td
        data-testid={`quota-used-${item.runtime}`}
        data-window-mode={windowMode}
        className="px-3 py-2 align-middle"
      >
        <div className="flex flex-col gap-1">
          {isUnknown ? (
            <Meter label={show5h ? '5h' : '7d'} pct={null} alert={false} estimated={false} />
          ) : (
            <>
              {show5h ? (
                <Meter
                  label="5h"
                  pct={roundedPct}
                  alert={roundedPct >= alertThresholdPct}
                  estimated={item.measurement_state === 'estimated'}
                  nowMs={nowMs}
                  resetsAt={item.resets_at}
                />
              ) : null}
              {show7d ? (
                <Meter
                  label="7d"
                  pct={sec7d}
                  alert={sec7d !== null && sec7d >= alertThresholdPct}
                  estimated
                />
              ) : null}
            </>
          )}
        </div>
      </td>

      <td className="px-3 py-2 align-middle font-mono text-muted-foreground tabular-nums">
        {resetText}
      </td>

      <td className="px-3 py-2 align-middle text-muted-foreground">
        <span className="inline-flex items-center rounded-sm border border-hairline bg-surface-sunken px-1.5 py-0.5 text-[11px]">
          {SOURCE_LABELS[item.source]}
        </span>
      </td>
    </tr>
  )
}
