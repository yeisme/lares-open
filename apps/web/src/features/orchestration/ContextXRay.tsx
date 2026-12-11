import { Activity } from 'lucide-react'
import { useOrchestrationState } from './subagent-store'

export interface ContextXRayProps {
  className?: string
}

const SEGMENT_TONES = [
  'bg-brand',
  'bg-info',
  'bg-success',
  'bg-warning',
  'bg-muted-foreground',
] as const

export function ContextXRay({ className = '' }: ContextXRayProps) {
  const xray = useOrchestrationState((s) => s.contextXRay)
  const usedPct =
    xray.max_tokens > 0
      ? Math.min(100, Math.round((xray.total_tokens / xray.max_tokens) * 100))
      : 0

  return (
    <section
      data-testid="context-xray"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">Context X-Ray</h3>
        </div>
        <span
          data-testid="context-xray-total"
          className="font-mono text-xs text-muted-foreground"
        >
          {xray.total_tokens.toLocaleString()} / {xray.max_tokens.toLocaleString()} ({usedPct}%)
        </span>
      </header>

      <div
        role="progressbar"
        aria-label="主上下文 Token 占用"
        aria-valuenow={usedPct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="flex h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
      >
        {xray.segments.map((seg, idx) => {
          const widthPct =
            xray.max_tokens > 0 ? (seg.tokens / xray.max_tokens) * 100 : 0
          return (
            <div
              key={seg.label}
              style={{ width: `${Math.max(widthPct, 0)}%` }}
              className={SEGMENT_TONES[idx % SEGMENT_TONES.length]}
              title={`${seg.label}: ${seg.tokens.toLocaleString()} tokens`}
            />
          )
        })}
      </div>

      {xray.segments.length === 0 ? (
        <p className="rounded-md bg-surface-sunken px-3 py-2 text-xs text-muted-foreground">
          暂无主上下文分段数据（/btw 旁路速问不计入此视图）。
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5" role="list">
          {xray.segments.map((seg, idx) => (
            <li
              key={seg.label}
              data-testid="context-xray-segment"
              className="flex items-center justify-between gap-2 text-xs"
            >
              <span className="inline-flex items-center gap-2 text-foreground">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 rounded-full ${SEGMENT_TONES[idx % SEGMENT_TONES.length]}`}
                />
                <span>{seg.label}</span>
              </span>
              <span className="font-mono text-muted-foreground">
                {seg.tokens.toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}

      <p className="text-[11px] text-muted-foreground">
        不变量：/btw 旁路问答始终保持 <span className="font-mono">pollutes_main_context: false</span>，不计入主上下文。
      </p>
    </section>
  )
}
