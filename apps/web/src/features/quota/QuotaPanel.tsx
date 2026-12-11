import { useEffect } from 'react'
import { AlertTriangle, Download, RefreshCw } from 'lucide-react'
import { InlineError, StatusPill } from '../../primitives'
import { QuotaRow } from './QuotaRow'
import { copyTextToClipboard } from '../herdr/HerdrTranscript'
import {
  QUOTA_ALERT_THRESHOLD_MAX,
  QUOTA_ALERT_THRESHOLD_MIN,
  QUOTA_ALERT_THRESHOLD_STEP,
  QUOTA_WINDOW_MODES,
  buildQuotaExportRows,
  quotaRowsToCsv,
  quotaRowsToJson,
  quotaStore,
  useQuotaStore,
  type QuotaWindowMode,
} from './quota-store'

export interface QuotaPanelProps {
  /** Automatically fetch GET /api/v1/quota/agents on mount when not yet loaded. */
  autoFetch?: boolean
  fetchImpl?: typeof fetch
  nowMs?: number
  className?: string
  /** Optional query string override (e.g. `?mode=mock`) for deterministic testing. */
  search?: string
}

const WINDOW_LABELS: Record<QuotaWindowMode, string> = { '5h': '5h', '7d': '7d', both: 'Both' }

/** Triggers a client-side download of a text blob (no server round-trip, no credentials). */
export function downloadTextFile(filename: string, content: string, mime: string): boolean {
  if (typeof document === 'undefined') return false
  try {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    return true
  } catch {
    return false
  }
}

export function QuotaPanel({
  autoFetch = true,
  fetchImpl,
  nowMs,
  className = '',
  search,
}: QuotaPanelProps) {
  const items = useQuotaStore((s) => s.items)
  const generatedAt = useQuotaStore((s) => s.generatedAt)
  const loading = useQuotaStore((s) => s.loading)
  const error = useQuotaStore((s) => s.error)
  const hasLoaded = useQuotaStore((s) => s.hasLoaded)
  const windowMode = useQuotaStore((s) => s.windowMode)
  const alertThresholdPct = useQuotaStore((s) => s.alertThresholdPct)
  const fromMock = useQuotaStore((s) => s.fromMock)

  useEffect(() => {
    if (!autoFetch || hasLoaded) return
    const controller = new AbortController()
    void quotaStore.refresh({ fetchImpl, signal: controller.signal, search })
    return () => controller.abort()
  }, [autoFetch, fetchImpl, hasLoaded, search])

  const measuredCount = items.filter((item) => item.measurement_state === 'measured').length
  const unknownCount = items.filter((item) => item.measurement_state === 'unknown').length
  const alertCount = items.filter(
    (item) =>
      item.measurement_state !== 'unknown' && Math.round(item.primary_used_pct) >= alertThresholdPct,
  ).length

  const handleRefresh = () => {
    void quotaStore.refresh({ fetchImpl, search })
  }

  const handleExport = (format: 'csv' | 'json') => {
    const rows = buildQuotaExportRows(items, { windowMode, alertThresholdPct })
    const stamp = (generatedAt ?? new Date().toISOString()).slice(0, 19).replace(/[:T]/g, '-')
    const content = format === 'csv' ? quotaRowsToCsv(rows) : quotaRowsToJson(rows, generatedAt)
    const ok = downloadTextFile(
      `quota-${windowMode}-${stamp}.${format}`,
      content,
      format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
    )
    // jsdom / environments without download support: fall back to the clipboard so nothing is lost.
    if (!ok) void copyTextToClipboard(content)
  }

  return (
    <section
      data-testid="quota-panel"
      data-from-mock={fromMock ? 'true' : 'false'}
      aria-label="7-Agent 原生配额对账表"
      className={`flex flex-col gap-3 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">7-Agent 原生配额对账表</h2>
          <StatusPill
            status={unknownCount === items.length ? 'unknown' : 'done'}
            label={`已观测 ${measuredCount}/7`}
          />
          {fromMock ? <StatusPill status="working" label="mock 数据集" /> : null}
          {unknownCount > 0 ? (
            <span className="text-xs text-muted-foreground">
              未知 {unknownCount} 项（未知不归零）
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {generatedAt ? (
            <span className="font-mono text-[11px] text-muted-foreground">
              快照 {generatedAt}
            </span>
          ) : null}
          <button
            type="button"
            data-testid="quota-refresh-btn"
            disabled={loading}
            onClick={handleRefresh}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? '对账中...' : '刷新对账'}</span>
          </button>
        </div>
      </div>

      {/* Window toggle + alert threshold slider + export */}
      <div
        data-testid="quota-controls"
        className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-hairline bg-sidebar px-3 py-2"
      >
        <div className="flex flex-wrap items-center gap-3">
          <div
            data-testid="quota-window-toggle"
            role="tablist"
            aria-label="配额窗口"
            className="inline-flex items-center gap-0.5 rounded-md border border-hairline bg-control p-0.5"
          >
            {QUOTA_WINDOW_MODES.map((mode) => {
              const active = windowMode === mode
              return (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`quota-window-${mode}`}
                  onClick={() => quotaStore.setWindowMode(mode)}
                  className={`inline-flex h-6 items-center rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active ? 'bg-selected text-brand' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {WINDOW_LABELS[mode]}
                </button>
              )
            })}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
            <span>告警阈值</span>
            <input
              type="range"
              aria-label="配额告警阈值"
              data-testid="quota-alert-threshold"
              min={QUOTA_ALERT_THRESHOLD_MIN}
              max={QUOTA_ALERT_THRESHOLD_MAX}
              step={QUOTA_ALERT_THRESHOLD_STEP}
              value={alertThresholdPct}
              onChange={(e) => quotaStore.setAlertThreshold(Number(e.target.value))}
              className="w-28 accent-brand"
            />
            <span
              data-testid="quota-alert-threshold-value"
              className="w-9 font-mono text-xs font-medium text-foreground tabular-nums"
            >
              {alertThresholdPct}%
            </span>
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {alertCount > 0 ? (
            <span
              data-testid="quota-alert-count"
              className="inline-flex items-center gap-1 text-[11px] font-medium text-destructive"
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              {alertCount} 项告警
            </span>
          ) : null}
          <button
            type="button"
            data-testid="quota-export-csv"
            onClick={() => handleExport('csv')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出 CSV</span>
          </button>
          <button
            type="button"
            data-testid="quota-export-json"
            onClick={() => handleExport('json')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>导出 JSON</span>
          </button>
        </div>
      </div>

      {error ? (
        <InlineError
          error={error}
          actionLabel="重新对账"
          onAction={handleRefresh}
        />
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <table
          data-testid="quota-table"
          data-window-mode={windowMode}
          className="w-full border-collapse text-left"
        >
          <thead>
            <tr className="border-b border-border bg-surface-sunken text-[11px] font-medium text-muted-foreground">
              <th scope="col" className="px-3 py-2">Runtime</th>
              <th scope="col" className="px-3 py-2">Machine</th>
              <th scope="col" className="px-3 py-2">Account</th>
              <th scope="col" className="px-3 py-2">Window</th>
              <th scope="col" className="px-3 py-2">Used</th>
              <th scope="col" className="px-3 py-2">Reset</th>
              <th scope="col" className="px-3 py-2">Source</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <QuotaRow
                key={item.runtime}
                item={item}
                nowMs={nowMs}
                windowMode={windowMode}
                alertThresholdPct={alertThresholdPct}
              />
            ))}
          </tbody>
        </table>
      </div>

      <p className="text-[11px] text-muted-foreground">
        Fail-Closed：无 <span className="font-mono">?mode=mock</span> 时绝不回退到模拟数据；未知项显示「未知」，永不归零。
      </p>
    </section>
  )
}
