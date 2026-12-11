import { useState } from 'react'
import { Check, Copy, Lock, Power, ShieldCheck } from 'lucide-react'
import { copyTextToClipboard, StatusPill } from '../../primitives'
import {
  buildLoopbackTunnelUrl,
  isLoopbackBindHost,
  type PortForwardTunnel,
} from './telemetry-types'

export interface PortForwardManagerProps {
  tunnels: readonly PortForwardTunnel[]
  onToggleTunnel?: (tunnelId: string) => void
  className?: string
}

export function PortForwardManager({
  tunnels,
  onToggleTunnel,
  className = '',
}: PortForwardManagerProps) {
  const [localActive, setLocalActive] = useState<Record<string, boolean>>({})
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const handleToggle = (tunnel: PortForwardTunnel) => {
    if (!isLoopbackBindHost(tunnel.bind_host)) return
    setLocalActive((prev) => ({
      ...prev,
      [tunnel.id]: !(prev[tunnel.id] ?? tunnel.active),
    }))
    onToggleTunnel?.(tunnel.id)
  }

  const handleCopy = async (tunnel: PortForwardTunnel) => {
    const url = buildLoopbackTunnelUrl(tunnel)
    if (!url) return
    await copyTextToClipboard(url)
    setCopiedId(tunnel.id)
    setTimeout(() => {
      setCopiedId((cur) => (cur === tunnel.id ? null : cur))
    }, 1500)
  }

  return (
    <section
      data-testid="port-forward-manager"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">回环端口发现与隧道管理（127.0.0.1 Only）</h3>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-raised px-2 py-0.5 font-mono text-xs text-muted-foreground">
          <Lock className="h-3 w-3 text-success" aria-hidden="true" />
          预览 Origin 隔离 · 禁传 pa_session
        </span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-hairline text-muted-foreground">
              <th className="py-2 pr-3 font-medium">本地绑定</th>
              <th className="py-2 pr-3 font-medium">目标端口</th>
              <th className="py-2 pr-3 font-medium">进程标签</th>
              <th className="py-2 pr-3 font-medium">Origin 隔离</th>
              <th className="py-2 pr-3 font-medium">吞吐</th>
              <th className="py-2 pr-3 font-medium">状态</th>
              <th className="py-2 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {tunnels.map((tunnel) => {
              const isLoopback = isLoopbackBindHost(tunnel.bind_host)
              const active = localActive[tunnel.id] ?? tunnel.active
              const url = buildLoopbackTunnelUrl(tunnel)

              return (
                <tr key={tunnel.id} data-testid={`tunnel-row-${tunnel.id}`} className="hover:bg-control/50">
                  <td className="py-2 pr-3 font-mono tabular-nums text-foreground">
                    {isLoopback ? `${tunnel.bind_host}:${tunnel.local_port}` : `已拦截(${tunnel.bind_host})`}
                  </td>
                  <td className="py-2 pr-3 font-mono tabular-nums text-muted-foreground">
                    :{tunnel.target_port} ({tunnel.node_id})
                  </td>
                  <td className="py-2 pr-3 font-medium text-foreground">{tunnel.process_label}</td>
                  <td className="py-2 pr-3">
                    {tunnel.origin_isolated ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-hairline bg-control px-2 py-0.5 text-[11px] text-success">
                        Origin 隔离
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-md border border-hairline bg-control px-2 py-0.5 text-[11px] text-destructive">
                        未隔离（禁止开放）
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-3 font-mono tabular-nums text-muted-foreground">
                    {tunnel.bytes_tx_kb !== null ? `${tunnel.bytes_tx_kb} KB` : '未知'}
                  </td>
                  <td className="py-2 pr-3">
                    <StatusPill
                      status={!isLoopback ? 'failed' : active ? 'done' : 'unknown'}
                      label={!isLoopback ? '非回环拦截' : active ? '转发中' : '已暂停'}
                    />
                  </td>
                  <td className="py-2 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`tunnel-toggle-${tunnel.id}`}
                        disabled={!isLoopback}
                        onClick={() => handleToggle(tunnel)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground transition-colors hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Power className="h-3 w-3" aria-hidden="true" />
                        <span>{active ? '暂停' : '启用'}</span>
                      </button>
                      <button
                        type="button"
                        data-testid={`tunnel-copy-${tunnel.id}`}
                        disabled={!url}
                        onClick={() => handleCopy(tunnel)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-control px-2 text-xs font-medium text-foreground transition-colors hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {copiedId === tunnel.id ? (
                          <Check className="h-3 w-3 text-success" aria-hidden="true" />
                        ) : (
                          <Copy className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{copiedId === tunnel.id ? '已复制' : '复制 URL'}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
