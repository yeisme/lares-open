import { useEffect } from 'react'
import { RefreshCw } from 'lucide-react'
import { InlineError, StatusPill } from '../../primitives'
import { QuotaRow } from './QuotaRow'
import { quotaStore, useQuotaStore } from './quota-store'

export interface QuotaPanelProps {
  /** Automatically fetch GET /api/v1/quota/agents on mount when not yet loaded. */
  autoFetch?: boolean
  fetchImpl?: typeof fetch
  nowMs?: number
  className?: string
}

export function QuotaPanel({
  autoFetch = true,
  fetchImpl,
  nowMs,
  className = '',
}: QuotaPanelProps) {
  const items = useQuotaStore((s) => s.items)
  const generatedAt = useQuotaStore((s) => s.generatedAt)
  const loading = useQuotaStore((s) => s.loading)
  const error = useQuotaStore((s) => s.error)
  const hasLoaded = useQuotaStore((s) => s.hasLoaded)

  useEffect(() => {
    if (!autoFetch || hasLoaded) return
    const controller = new AbortController()
    void quotaStore.refresh({ fetchImpl, signal: controller.signal })
    return () => controller.abort()
  }, [autoFetch, fetchImpl, hasLoaded])

  const measuredCount = items.filter((item) => item.measurement_state === 'measured').length
  const unknownCount = items.filter((item) => item.measurement_state === 'unknown').length

  const handleRefresh = () => {
    void quotaStore.refresh({ fetchImpl })
  }

  return (
    <section
      data-testid="quota-panel"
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
              <QuotaRow key={item.runtime} item={item} nowMs={nowMs} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
