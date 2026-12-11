import * as React from 'react'
import { FOCUS_RING, TRANSITION_FAST, cn } from './primitives'
import { SURFACE_VOCAB, TRUST_TIER_VOCAB, WAKE_DECISION_VOCAB, reasonLabel } from './vocab'

export interface ArbitrationDevice {
  device_id: string
  device_label: string
  surface: string
  status: string
  trust_tier: string
}

const NODE_W = 172
const NODE_H = 56
const RING_MIN_WIDTH = 420
const RING_MAX_DEVICES = 8

function DeviceNode({ dev, winner, className, style }: { dev: ArbitrationDevice; winner: boolean; className?: string; style?: React.CSSProperties }) {
  return (
    <div
      data-testid={`arbitration-device-${dev.device_id}`}
      data-winner={winner ? 'true' : 'false'}
      title={`${dev.device_label} · ${dev.device_id} · ${dev.surface} · ${dev.trust_tier} · ${dev.status}`}
      style={style}
      className={cn(
        'flex min-w-0 flex-col justify-center gap-0.5 rounded-md border border-hairline px-2.5 py-1.5 text-left',
        winner ? 'bg-card ring-2 ring-success shadow-float' : 'bg-card shadow-float',
        className,
      )}
    >
      <span className="truncate text-xs font-semibold text-foreground">{dev.device_label}</span>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={cn('shrink-0 rounded-sm px-1.5 py-px text-[10px] font-medium', winner ? 'bg-success text-card' : 'bg-muted text-muted-foreground')}>
          {winner ? '已授权' : '静默'}
        </span>
        <span className="min-w-0 flex-1 truncate text-[10px] text-muted-foreground">
          {SURFACE_VOCAB[dev.surface] ?? dev.surface} · {TRUST_TIER_VOCAB[dev.trust_tier] ?? dev.trust_tier}
        </span>
      </div>
    </div>
  )
}

function WakeSource({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return (
    <div
      style={style}
      className={cn('flex flex-col items-center justify-center rounded-full bg-primary/12 text-primary ring-2 ring-primary/40', className)}
      data-testid="arbitration-source"
    >
      <span className="text-[11px] font-semibold">唤醒词</span>
    </div>
  )
}

/**
 * 多设备唤醒仲裁：唤醒源在中心，所有设备按容器实测宽度排布（宽屏环形、窄屏纵向列表）。
 * 标签只截断不溢出；被授予 WakeGrant 的设备用成功色边框 + 「已授权」文字标出，不依赖动画。
 */
export function DeviceArbitration({
  devices,
  winningDeviceId,
  decision,
  reasonCode,
  onSimulateWake,
}: {
  devices: ArbitrationDevice[]
  winningDeviceId: string | null
  decision: string
  reasonCode: string
  onSimulateWake?: () => void
}) {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(0)
  React.useEffect(() => {
    const el = hostRef.current
    if (!el) return
    setWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w) setWidth(Math.round(w))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isWinner = (d: ArbitrationDevice) => decision === 'granted' && winningDeviceId === d.device_id
  const ring = width >= RING_MIN_WIDTH && devices.length > 0 && devices.length <= RING_MAX_DEVICES
  const n = devices.length
  const H = n <= 2 ? 150 : n <= 4 ? 230 : 280
  const cx = width / 2
  const cy = H / 2
  const rx = Math.max(60, (width - NODE_W) / 2 - 4)
  const ry = Math.max(40, (H - NODE_H) / 2 - 4)
  // 从正上方顺时针；2 台设备放在左右两侧
  const pos = devices.map((_, i) => {
    const a = n === 2 ? (i === 0 ? Math.PI : 0) : -Math.PI / 2 + (i / n) * Math.PI * 2
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }
  })

  return (
    <div className="space-y-2 rounded-lg border border-hairline bg-muted/50 p-4" data-testid="device-arbitration">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-semibold text-foreground">唤醒仲裁 · 唯一响应设备</div>
          <div className="truncate text-xs text-muted-foreground" title={`${decision} · ${reasonCode}`} data-testid="arbitration-verdict">
            裁决：<span className="text-foreground">{WAKE_DECISION_VOCAB[decision] ?? '无法识别的裁决'}</span> · 原因：{reasonLabel(reasonCode)}
          </div>
        </div>
        {onSimulateWake ? (
          <button
            type="button"
            onClick={onSimulateWake}
            className={cn('cursor-pointer rounded-md bg-key px-4 py-1 text-xs font-medium text-key-ink shadow-key active:scale-[0.96] motion-reduce:active:scale-100', TRANSITION_FAST, FOCUS_RING)}
            data-testid="radar-simulate-wake-btn"
          >
            触发唤醒裁决演练
          </button>
        ) : null}
      </div>

      <div ref={hostRef} className="w-full" data-layout={ring ? 'ring' : 'list'}>
        {n === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">没有已登记的设备。</p>
        ) : ring ? (
          <div className="relative w-full" style={{ height: H }}>
            <svg className="absolute inset-0" width={width} height={H} viewBox={`0 0 ${width} ${H}`} aria-hidden="true">
              {devices.map((d, i) => (
                <line
                  key={d.device_id}
                  x1={cx}
                  y1={cy}
                  x2={pos[i]!.x}
                  y2={pos[i]!.y}
                  stroke="currentColor"
                  strokeWidth={isWinner(d) ? 2.5 : 1.5}
                  strokeDasharray={isWinner(d) ? undefined : '4 4'}
                  className={isWinner(d) ? 'text-success' : 'text-border'}
                />
              ))}
            </svg>
            <WakeSource className="absolute size-14 -translate-x-1/2 -translate-y-1/2" style={{ left: cx, top: cy }} />
            {devices.map((d, i) => (
              <DeviceNode
                key={d.device_id}
                dev={d}
                winner={isWinner(d)}
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: pos[i]!.x, top: pos[i]!.y, width: NODE_W, height: NODE_H }}
              />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-stretch gap-2">
            <WakeSource className="h-9 self-start px-4" />
            <ul className="flex flex-col gap-2 border-l-2 border-dashed border-border pl-3">
              {devices.map((d) => (
                <li key={d.device_id} className="min-w-0">
                  <DeviceNode dev={d} winner={isWinner(d)} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  )
}
