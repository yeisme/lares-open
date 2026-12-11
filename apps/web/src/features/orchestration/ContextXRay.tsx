import { useState } from 'react'
import { Activity, Minimize2, X } from 'lucide-react'
import { Keycap } from '../../primitives'
import {
  estimateCompactSavings,
  subagentStore,
  useOrchestrationState,
} from './subagent-store'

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
  const [previewOpen, setPreviewOpen] = useState(false)
  const usedPct =
    xray.max_tokens > 0
      ? Math.min(100, Math.round((xray.total_tokens / xray.max_tokens) * 100))
      : 0
  const savings = estimateCompactSavings(xray)
  const afterPct =
    xray.max_tokens > 0 ? Math.min(100, Math.round((savings.kept_tokens / xray.max_tokens) * 100)) : 0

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

      {/* Interactive /compact token-savings preview (pure estimate; no server call until run) */}
      <div data-testid="context-xray-compact" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="context-xray-compact-toggle"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen((prev) => !prev)}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Minimize2 className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
            <span>/compact 预估可省 {savings.reclaimable_tokens.toLocaleString()} tokens（{savings.reclaimable_pct}%）</span>
          </button>
        </div>

        {previewOpen ? (
          <div
            data-testid="context-xray-compact-preview"
            className="flex flex-col gap-2 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-[11px] font-medium text-foreground">/compact 预览</span>
              <button
                type="button"
                data-testid="context-xray-compact-close"
                aria-label="关闭 /compact 预览"
                onClick={() => setPreviewOpen(false)}
                className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <dl className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md bg-surface-sunken p-2">
                <dt className="text-[11px] text-muted-foreground">当前占用</dt>
                <dd data-testid="context-xray-compact-before" className="font-mono font-medium text-foreground tabular-nums">
                  {usedPct}%
                </dd>
              </div>
              <div className="rounded-md bg-surface-sunken p-2">
                <dt className="text-[11px] text-muted-foreground">可回收</dt>
                <dd data-testid="context-xray-compact-reclaim" className="font-mono font-medium text-success tabular-nums">
                  −{savings.reclaimable_tokens.toLocaleString()}
                </dd>
              </div>
              <div className="rounded-md bg-surface-sunken p-2">
                <dt className="text-[11px] text-muted-foreground">压缩后</dt>
                <dd data-testid="context-xray-compact-after" className="font-mono font-medium text-info tabular-nums">
                  {afterPct}%
                </dd>
              </div>
            </dl>
            <p className="text-[11px] text-muted-foreground">
              转录与工具输出段将被摘要化，系统/规范上下文保持原样。/btw 永远不计入。
            </p>
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                <Keycap>/compact</Keycap>
                <span>在提示词队列执行</span>
              </span>
              <button
                type="button"
                data-testid="context-xray-run-compact"
                onClick={() => {
                  subagentStore.enqueuePrompt('/compact', 'high')
                  setPreviewOpen(false)
                }}
                className="inline-flex h-7 items-center gap-1.5 rounded-md bg-brand px-2.5 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>加入队列并高优执行</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <p className="text-[11px] text-muted-foreground">
        不变量：/btw 旁路问答始终保持 <span className="font-mono">pollutes_main_context: false</span>，不计入主上下文。
      </p>
    </section>
  )
}
