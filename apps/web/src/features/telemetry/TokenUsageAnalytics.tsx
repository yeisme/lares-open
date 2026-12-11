import { useState } from 'react'
import { BarChart3 } from 'lucide-react'
import {
  projectSevenAgentTokenUsage,
  type AgentTokenUsage,
  type TokenWindow,
} from './telemetry-types'

export interface TokenUsageAnalyticsProps {
  usage7d: readonly AgentTokenUsage[]
  usage30d: readonly AgentTokenUsage[]
  className?: string
}

function formatTokenCompact(value: number | null): string {
  if (value === null) return '未知'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return `${value}`
}

export function TokenUsageAnalytics({
  usage7d,
  usage30d,
  className = '',
}: TokenUsageAnalyticsProps) {
  const [windowMode, setWindowMode] = useState<TokenWindow>('7d')

  const rawRows = windowMode === '7d' ? usage7d : usage30d
  const rows = projectSevenAgentTokenUsage(rawRows, windowMode)

  const measuredTotals = rows.map((r) =>
    r.measurement_state === 'measured' &&
    r.input_tokens !== null &&
    r.output_tokens !== null &&
    r.cache_read_tokens !== null
      ? r.input_tokens + r.output_tokens + r.cache_read_tokens
      : 0,
  )
  const maxTotal = Math.max(...measuredTotals, 1)

  const sumInput = rows.reduce((acc, r) => acc + (r.input_tokens ?? 0), 0)
  const sumOutput = rows.reduce((acc, r) => acc + (r.output_tokens ?? 0), 0)
  const sumCache = rows.reduce((acc, r) => acc + (r.cache_read_tokens ?? 0), 0)
  const hasUnknown = rows.some((r) => r.measurement_state === 'unknown')

  const chartHeight = 140
  const barWidth = 34
  const gap = 24
  const svgWidth = rows.length * (barWidth + gap) + 24

  return (
    <section
      data-testid="token-usage-analytics"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">7-Agent Token 消耗分布（Input / Output / Cache Read）</h3>
        </div>
        <div className="inline-flex rounded-md border border-hairline bg-surface-raised p-0.5">
          {(['7d', '30d'] as const).map((win) => (
            <button
              key={win}
              type="button"
              data-testid={`token-window-${win}`}
              onClick={() => setWindowMode(win)}
              className={`rounded px-2.5 py-1 font-mono text-xs font-medium transition-colors ${
                windowMode === win
                  ? 'bg-selected text-brand'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {win}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-md border border-hairline bg-surface-raised px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Input ({windowMode})</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {formatTokenCompact(sumInput)}
          </div>
        </div>
        <div className="rounded-md border border-hairline bg-surface-raised px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Output ({windowMode})</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {formatTokenCompact(sumOutput)}
          </div>
        </div>
        <div className="rounded-md border border-hairline bg-surface-raised px-3 py-2">
          <div className="text-[11px] text-muted-foreground">Cache Read ({windowMode})</div>
          <div className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-foreground">
            {formatTokenCompact(sumCache)}
          </div>
        </div>
        <div className="rounded-md border border-hairline bg-surface-raised px-3 py-2">
          <div className="text-[11px] text-muted-foreground">计量完整性</div>
          <div className="mt-0.5 font-mono text-sm font-semibold text-foreground">
            {hasUnknown ? '含未知节点' : '7/7 已计量'}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-md border border-hairline bg-surface-sunken p-3">
        <svg
          viewBox={`0 0 ${svgWidth} ${chartHeight + 34}`}
          role="img"
          aria-label={`7-Agent ${windowMode} Token 堆叠柱状图`}
          className="h-48 w-full min-w-[420px]"
        >
          {rows.map((row, idx) => {
            const x = 16 + idx * (barWidth + gap)
            const isUnknown =
              row.measurement_state === 'unknown' ||
              row.input_tokens === null ||
              row.output_tokens === null ||
              row.cache_read_tokens === null

            if (isUnknown) {
              return (
                <g key={row.runtime} data-testid={`token-bar-${row.runtime}`} data-measurement="unknown">
                  <rect
                    x={x}
                    y={chartHeight - 54}
                    width={barWidth}
                    height={54}
                    rx={4}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    className="fill-control stroke-muted-foreground"
                  />
                  <text
                    x={x + barWidth / 2}
                    y={chartHeight - 24}
                    textAnchor="middle"
                    className="fill-muted-foreground font-mono text-[10px] font-medium"
                  >
                    未知
                  </text>
                  <text
                    x={x + barWidth / 2}
                    y={chartHeight + 16}
                    textAnchor="middle"
                    className="fill-foreground font-mono text-[10px]"
                  >
                    {row.runtime}
                  </text>
                </g>
              )
            }

            const inputH = ((row.input_tokens ?? 0) / maxTotal) * (chartHeight - 16)
            const outputH = ((row.output_tokens ?? 0) / maxTotal) * (chartHeight - 16)
            const cacheH = ((row.cache_read_tokens ?? 0) / maxTotal) * (chartHeight - 16)
            const yCache = chartHeight - cacheH
            const yOutput = yCache - outputH
            const yInput = yOutput - inputH

            return (
              <g key={row.runtime} data-testid={`token-bar-${row.runtime}`} data-measurement="measured">
                <rect x={x} y={yInput} width={barWidth} height={Math.max(inputH, 2)} rx={2} className="fill-brand" />
                <rect x={x} y={yOutput} width={barWidth} height={Math.max(outputH, 2)} className="fill-info" />
                <rect x={x} y={yCache} width={barWidth} height={Math.max(cacheH, 2)} rx={2} className="fill-success" />
                <text
                  x={x + barWidth / 2}
                  y={chartHeight + 16}
                  textAnchor="middle"
                  className="fill-foreground font-mono text-[10px]"
                >
                  {row.runtime}
                </text>
                <text
                  x={x + barWidth / 2}
                  y={chartHeight + 29}
                  textAnchor="middle"
                  className="fill-muted-foreground font-mono text-[9px] tabular-nums"
                >
                  {formatTokenCompact((row.input_tokens ?? 0) + (row.output_tokens ?? 0) + (row.cache_read_tokens ?? 0))}
                </text>
              </g>
            )
          })}
        </svg>

        <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-brand" />
            Input
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-info" />
            Output
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-success" />
            Cache Read
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm border border-dashed border-muted-foreground bg-control" />
            未知（未计量，绝不归零）
          </span>
        </div>
      </div>
    </section>
  )
}
