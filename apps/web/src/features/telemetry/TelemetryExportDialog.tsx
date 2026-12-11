import { useMemo, useState } from 'react'
import { Check, Copy, Download, ShieldCheck, X } from 'lucide-react'
import { copyTextToClipboard } from '../../primitives'
import { redactTelemetryText, type TelemetrySnapshot } from './telemetry-types'

export interface TelemetryExportDialogProps {
  open: boolean
  snapshot: TelemetrySnapshot
  onClose: () => void
}

export type ExportFormat = 'json' | 'markdown'

export function buildRedactedTelemetryBundle(
  snapshot: TelemetrySnapshot,
  format: ExportFormat,
): string {
  if (format === 'json') {
    const raw = JSON.stringify(
      {
        schema: snapshot.schema,
        generated_at: snapshot.generated_at,
        hub_id: snapshot.hub_id,
        hub_status: snapshot.hub_status,
        nodes: snapshot.nodes.map((n) => ({
          node_id: n.node_id,
          hostname: n.hostname,
          status: n.status,
          listening_ports: n.listening_ports,
          latency_ms: n.latency_ms,
        })),
        audit_events: snapshot.audit_events,
        incidents: snapshot.incidents,
        hygiene_gates: snapshot.hygiene_gates,
      },
      null,
      2,
    )
    return redactTelemetryText(raw)
  }

  const lines = [
    `# Lares Telemetry & Audit Bundle (${snapshot.hub_id})`,
    `- Generated: ${snapshot.generated_at}`,
    `- Hub Status: ${snapshot.hub_status}`,
    `- Nodes: ${snapshot.nodes.length}`,
    `- Audit Events: ${snapshot.audit_events.length}`,
    `- Incidents: ${snapshot.incidents.length}`,
    '',
    '## Audit Events',
    ...snapshot.audit_events.map(
      (ev) => `- #${ev.seq} [${ev.outcome}] ${ev.event_type} by ${ev.actor} (${ev.correlation_id}) payload=${JSON.stringify(ev.payload)}`,
    ),
    '',
    '## Hygiene Gates',
    ...snapshot.hygiene_gates.map((g) => `- [${g.status}] ${g.category}: ${g.metric_label} (${g.evidence_path})`),
  ]
  return redactTelemetryText(lines.join('\n'))
}

export function TelemetryExportDialog({
  open,
  snapshot,
  onClose,
}: TelemetryExportDialogProps) {
  const [format, setFormat] = useState<ExportFormat>('json')
  const [copied, setCopied] = useState(false)

  const redactedContent = useMemo(
    () => buildRedactedTelemetryBundle(snapshot, format),
    [snapshot, format],
  )

  if (!open) return null

  const handleCopy = async () => {
    await copyTextToClipboard(redactedContent)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const handleDownload = () => {
    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8'
      const ext = format === 'json' ? 'json' : 'md'
      const blob = new Blob([redactedContent], { type: mime })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `lares-telemetry-redacted.${ext}`
      a.click()
      URL.revokeObjectURL(url)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="导出脱敏遥测与审计包"
      data-testid="telemetry-export-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col gap-3 rounded-lg border border-hairline bg-card p-4 shadow-hud-lift">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-success" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-foreground">导出脱敏遥测与审计包（DLP Redacted）</h3>
          </div>
          <button
            type="button"
            data-testid="export-dialog-close"
            onClick={onClose}
            aria-label="关闭导出弹窗"
            className="inline-flex h-7 w-7 items-center justify-center rounded border border-hairline bg-control text-muted-foreground hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">
            已自动脱敏 Bearer Token、API Key、SSH 私钥名与本机用户主目录路径
          </span>
          <div className="inline-flex rounded-md border border-hairline bg-surface-raised p-0.5">
            {(['json', 'markdown'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                data-testid={`export-format-${fmt}`}
                onClick={() => setFormat(fmt)}
                className={`rounded px-2.5 py-1 font-mono text-xs font-medium ${
                  format === fmt ? 'bg-selected text-brand' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {fmt.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <pre
          data-testid="export-redacted-preview"
          className="max-h-72 overflow-auto rounded-md border border-hairline bg-surface-sunken p-3 font-mono text-[11px] text-foreground"
        >
          {redactedContent}
        </pre>

        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="export-copy-btn"
            onClick={handleCopy}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-hairline bg-control px-3 text-xs font-medium text-foreground hover:bg-control-hover"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>{copied ? '已复制脱敏内容' : '复制'}</span>
          </button>
          <button
            type="button"
            data-testid="export-download-btn"
            onClick={handleDownload}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>下载文件</span>
          </button>
        </div>
      </div>
    </div>
  )
}
