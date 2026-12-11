import { useState } from 'react'
import { Activity, Check, Copy, RefreshCw, Server } from 'lucide-react'
import { z } from 'zod'
import { StatusPill } from '../../primitives'
import { buildSshCommand, copyTextToClipboard, probeMockLatency, type LatencyProbeResult } from './machines-actions'

export const SshHostEntrySchema = z.object({
  host: z.string().min(1),
  host_name: z.string().optional(),
  user: z.string().optional(),
  port: z.number().int().positive().optional(),
  identity_file: z.string().optional(),
  proxy_jump: z.string().optional(),
  is_wildcard: z.boolean().optional(),
  is_match_block: z.literal(false).optional(),
})
export type SshHostEntry = z.infer<typeof SshHostEntrySchema>

export const SshHostsResponseSchema = z.object({
  schema: z.literal('lares.ssh_hosts.v1'),
  hosts: z.array(SshHostEntrySchema),
  skipped_directives: z.number().int().nonnegative().default(0),
  truncated: z.boolean().default(false),
})
export type SshHostsResponse = z.infer<typeof SshHostsResponseSchema>

export interface MachinePickerProps {
  hosts: readonly SshHostEntry[]
  selectedMachineRef: string
  onSelectMachine: (machineRef: string) => void
  loading: boolean
  skippedDirectives?: number
  truncated?: boolean
  onRefresh: () => void
  /** Enables per-host "copy ssh command" and latency ping quick actions (mock probe). */
  enableQuickActions?: boolean
}

export function MachinePicker({
  hosts,
  selectedMachineRef,
  onSelectMachine,
  loading,
  skippedDirectives = 0,
  truncated = false,
  onRefresh,
  enableQuickActions = false,
}: MachinePickerProps) {
  const [copiedHost, setCopiedHost] = useState<string | null>(null)
  const [latency, setLatency] = useState<Record<string, LatencyProbeResult>>({})

  const handleCopy = async (entry: SshHostEntry) => {
    const ok = await copyTextToClipboard(buildSshCommand(entry))
    if (ok) {
      setCopiedHost(entry.host)
      window.setTimeout(() => setCopiedHost((cur) => (cur === entry.host ? null : cur)), 1600)
    }
  }

  const handlePing = (host: string) => {
    setLatency((prev) => ({ ...prev, [host]: probeMockLatency(host) }))
  }

  const latencyPill = (host: string) => {
    const r = latency[host]
    if (!r) return null
    if (r.status === 'timeout') return <StatusPill status="unknown" label="超时" />
    if (r.status === 'slow') return <StatusPill status="needs_you" label={`${r.latency_ms}ms 慢`} />
    return <StatusPill status="done" label={`${r.latency_ms}ms`} />
  }

  return (
    <section
      data-testid="machine-picker"
      aria-label="SSH 主机选择器"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">SSH 主机拓扑</h3>
          <StatusPill
            status={hosts.length > 0 ? 'done' : 'unknown'}
            label={`${hosts.length} 台主机`}
          />
        </div>

        <button
          type="button"
          data-testid="ssh-hosts-refresh-btn"
          disabled={loading}
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-control px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? '扫描中...' : '刷新主机'}</span>
        </button>
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="machine-ref-input"
          className="text-xs font-medium text-muted-foreground"
        >
          目标机器标识（machine_ref）
        </label>
        <input
          id="machine-ref-input"
          data-testid="machine-ref-input"
          type="text"
          value={selectedMachineRef}
          onChange={(e) => onSelectMachine(e.target.value)}
          placeholder="选择下方 SSH 别名或输入节点标识"
          className="h-8 rounded-md border border-border bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>

      {hosts.length === 0 ? (
        <div
          data-testid="machine-picker-empty"
          className="rounded-md border border-dashed border-border bg-surface-sunken px-3 py-4 text-center text-xs text-muted-foreground"
        >
          {loading
            ? '正在读取 ~/.ssh/config 安全元数据...'
            : '未发现可连接的 SSH 主机别名（仅读取安全连接元数据，不读取私钥内容）。'}
        </div>
      ) : (
        <ul
          data-testid="ssh-hosts-list"
          className="flex flex-col gap-1.5"
        >
          {hosts.map((entry) => {
            const isSelected = selectedMachineRef === entry.host
            const pingResult = latency[entry.host]
            return (
              <li key={entry.host}>
                <button
                  type="button"
                  data-testid={`ssh-host-${entry.host}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectMachine(entry.host)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    isSelected
                      ? 'border-brand/40 bg-selected text-foreground'
                      : 'border-hairline bg-surface-sunken text-foreground hover:bg-control'
                  } ${enableQuickActions ? 'rounded-b-none' : ''}`}
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-mono font-medium text-foreground">
                      {entry.host}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      {entry.user ? <span>user: {entry.user}</span> : null}
                      {entry.port ? <span>port: {entry.port}</span> : null}
                      {entry.identity_file ? (
                        <span className="font-mono">key: {entry.identity_file}</span>
                      ) : null}
                      {entry.proxy_jump ? (
                        <span className="font-mono">jump: {entry.proxy_jump}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {pingResult ? latencyPill(entry.host) : null}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {isSelected ? '已选中' : '选择'}
                    </span>
                  </div>
                </button>
                {enableQuickActions ? (
                  <div
                    data-testid={`ssh-host-actions-${entry.host}`}
                    className="flex items-center justify-between gap-2 rounded-b-md border border-t-0 border-hairline bg-surface-raised px-2 py-1"
                  >
                    <button
                      type="button"
                      data-testid={`ssh-copy-command-${entry.host}`}
                      data-copied={copiedHost === entry.host ? 'true' : 'false'}
                      onClick={() => void handleCopy(entry)}
                      title={`复制：${buildSshCommand(entry)}`}
                      className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {copiedHost === entry.host ? (
                        <Check className="h-3 w-3 text-success" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span className="max-w-56 truncate">{buildSshCommand(entry)}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`ssh-ping-${entry.host}`}
                      data-latency-status={pingResult?.status ?? 'idle'}
                      onClick={() => handlePing(entry.host)}
                      title="测试延迟（mock 探测）"
                      className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-control-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Activity className="h-3 w-3" aria-hidden="true" />
                      <span>{pingResult ? `${pingResult.latency_ms}ms` : '延迟'}</span>
                    </button>
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      {skippedDirectives > 0 || truncated ? (
        <p className="text-[11px] text-muted-foreground">
          安全解析摘要：已跳过 {skippedDirectives} 条非连接指令
          {truncated ? '（已截断超长配置）' : ''}，绝不暴露原始远端地址或私钥。
        </p>
      ) : null}
    </section>
  )
}
