import { Fragment, useMemo, useState } from 'react'
import { ArrowUpDown, ChevronDown, ChevronRight, Download, FileSpreadsheet } from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'
import type { AuditEventRecord, AuditOutcome } from './telemetry-types'

export interface AuditEventStreamTableProps {
  events: readonly AuditEventRecord[]
  className?: string
}

const OUTCOME_BADGE: Record<AuditOutcome, { status: SemanticStatus; label: string }> = {
  ok: { status: 'done', label: 'ok' },
  denied: { status: 'failed', label: 'denied' },
  locked: { status: 'needs_you', label: 'locked (423)' },
  unknown: { status: 'unknown', label: 'unknown' },
}

export function auditEventsToCsv(events: readonly AuditEventRecord[]): string {
  const header = 'seq,timestamp,event_type,actor,correlation_id,outcome,payload'
  const lines = events.map((ev) => {
    const payloadStr = JSON.stringify(ev.payload).replace(/"/g, '""')
    return `${ev.seq},"${ev.timestamp}","${ev.event_type}","${ev.actor}","${ev.correlation_id}","${ev.outcome}","${payloadStr}"`
  })
  return [header, ...lines].join('\n')
}

export function AuditEventStreamTable({
  events,
  className = '',
}: AuditEventStreamTableProps) {
  const [query, setQuery] = useState('')
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | AuditOutcome>('all')
  const [sortAsc, setSortAsc] = useState(false)
  const [expandedSeq, setExpandedSeq] = useState<number | null>(null)
  const [lastCsvExport, setLastCsvExport] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = events.filter((ev) => {
      if (outcomeFilter !== 'all' && ev.outcome !== outcomeFilter) return false
      if (!q) return true
      return (
        ev.event_type.toLowerCase().includes(q) ||
        ev.actor.toLowerCase().includes(q) ||
        ev.correlation_id.toLowerCase().includes(q) ||
        String(ev.seq).includes(q)
      )
    })
    return [...list].sort((a, b) => (sortAsc ? a.seq - b.seq : b.seq - a.seq))
  }, [events, query, outcomeFilter, sortAsc])

  const handleExportCsv = () => {
    const csv = auditEventsToCsv(filtered)
    setLastCsvExport(csv)
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'lares-audit-stream.csv'
      a.click()
      URL.revokeObjectURL(url)
    }
  }

  return (
    <section
      data-testid="audit-event-stream-table"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileSpreadsheet className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">控制面审计事件流（Audit Event Stream）</h3>
        </div>
        <button
          type="button"
          data-testid="audit-export-csv"
          onClick={handleExportCsv}
          className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          <span>导出 CSV</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选 seq / event_type / actor / correlation_id..."
          data-testid="audit-search-input"
          className="h-8 flex-1 min-w-[200px] rounded-md border border-hairline bg-surface-raised px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />
        <select
          value={outcomeFilter}
          onChange={(e) => setOutcomeFilter(e.target.value as 'all' | AuditOutcome)}
          data-testid="audit-outcome-filter"
          aria-label="按结果筛选"
          className="h-8 rounded-md border border-hairline bg-surface-raised px-2 text-xs text-foreground"
        >
          <option value="all">全部结果</option>
          <option value="ok">ok</option>
          <option value="locked">locked (423)</option>
          <option value="denied">denied</option>
          <option value="unknown">unknown</option>
        </select>
        <button
          type="button"
          data-testid="audit-sort-seq"
          onClick={() => setSortAsc((s) => !s)}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-hairline bg-control px-2.5 text-xs font-medium text-foreground hover:bg-control-hover"
        >
          <ArrowUpDown className="h-3.5 w-3.5" aria-hidden="true" />
          <span>seq {sortAsc ? '升序' : '降序'}</span>
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-hairline text-muted-foreground">
              <th className="py-2 pr-2 font-medium">seq</th>
              <th className="py-2 pr-3 font-medium">event_type</th>
              <th className="py-2 pr-3 font-medium">actor</th>
              <th className="py-2 pr-3 font-medium">correlation_id</th>
              <th className="py-2 pr-3 font-medium">outcome</th>
              <th className="py-2 text-right font-medium">Payload</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {filtered.map((ev) => {
              const isOpen = expandedSeq === ev.seq
              const badge = OUTCOME_BADGE[ev.outcome]
              return (
                <Fragment key={ev.seq}>
                  <tr data-testid={`audit-row-${ev.seq}`} className="hover:bg-control/40">
                    <td className="py-2 pr-2 font-mono tabular-nums text-muted-foreground">#{ev.seq}</td>
                    <td className="py-2 pr-3 font-mono font-medium text-foreground">{ev.event_type}</td>
                    <td className="py-2 pr-3 font-mono text-muted-foreground">{ev.actor}</td>
                    <td className="py-2 pr-3 font-mono text-muted-foreground">{ev.correlation_id}</td>
                    <td className="py-2 pr-3">
                      <StatusPill status={badge.status} label={badge.label} />
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        data-testid={`audit-expand-${ev.seq}`}
                        onClick={() => setExpandedSeq(isOpen ? null : ev.seq)}
                        className="inline-flex items-center gap-1 rounded border border-hairline bg-control px-2 py-0.5 text-[11px] text-foreground hover:bg-control-hover"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>JSON</span>
                      </button>
                    </td>
                  </tr>
                  {isOpen ? (
                    <tr data-testid={`audit-payload-${ev.seq}`}>
                      <td colSpan={6} className="bg-surface-sunken p-2.5">
                        <pre className="overflow-x-auto font-mono text-[11px] text-foreground">
                          {JSON.stringify(ev.payload, null, 2)}
                        </pre>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {lastCsvExport ? (
        <div data-testid="audit-csv-ready" className="text-[11px] text-success">
          已生成 CSV 导出（{filtered.length} 条记录）。
        </div>
      ) : null}
    </section>
  )
}
