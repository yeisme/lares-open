import { useState, type FormEvent } from 'react'
import { Monitor, ShieldCheck } from 'lucide-react'
import { z } from 'zod'
import { apiRequest, type ApiErrorView } from '../../app/api-transport'
import { InlineError, StatusPill } from '../../primitives'

export const REMOTE_DESKTOP_ENDPOINT = '/mira/devices/remote-desktop'

export type RemoteDesktopProtocol = 'vnc' | 'rdp' | 'novnc'

export const RemoteDesktopTunnelResponseSchema = z.object({
  ok: z.literal(true),
  schema: z.literal('lares.remote_desktop_tunnel.v1'),
  machine_ref: z.string(),
  protocol: z.enum(['vnc', 'rdp', 'novnc']),
  target_host: z.literal('127.0.0.1'),
  target_port: z.number().int(),
  local_host: z.literal('127.0.0.1'),
  local_port: z.number().int(),
  transport: z.enum(['tcp', 'http_ws']),
})
export type RemoteDesktopTunnelResponse = z.infer<typeof RemoteDesktopTunnelResponseSchema>

const PROTOCOL_DEFAULTS: Record<RemoteDesktopProtocol, { label: string; port: number }> = {
  vnc: { label: 'VNC', port: 5900 },
  rdp: { label: 'RDP', port: 3389 },
  novnc: { label: 'noVNC (WS)', port: 6080 },
}

export interface RemoteDesktopStatusProps {
  machineRef: string
  fetchImpl?: typeof fetch
  onDeviceLocked?: (error: ApiErrorView) => void
}

export function RemoteDesktopStatus({
  machineRef,
  fetchImpl,
  onDeviceLocked,
}: RemoteDesktopStatusProps) {
  const [protocol, setProtocol] = useState<RemoteDesktopProtocol>('vnc')
  const [localPort, setLocalPort] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [tunnel, setTunnel] = useState<RemoteDesktopTunnelResponse | null>(null)
  const [error, setError] = useState<ApiErrorView | null>(null)

  const handleOpenTunnel = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setTunnel(null)

    const trimmedMachine = machineRef.trim()
    if (!trimmedMachine) {
      setError({
        status: 400,
        code: 'invalid_machine_ref',
        message: '请先选择目标机器标识后再建立回环桌面隧道。',
        recovery: '在左侧 SSH 主机拓扑中选择主机或输入节点标识。',
        correlation_id: `client_rd_${Date.now().toString(36)}`,
      })
      return
    }

    const parsedLocalPort = localPort.trim() ? Number(localPort.trim()) : undefined
    if (
      parsedLocalPort !== undefined &&
      (!Number.isInteger(parsedLocalPort) || parsedLocalPort < 0 || parsedLocalPort > 65535)
    ) {
      setError({
        status: 422,
        code: 'invalid_port',
        message: '本地绑定端口必须是 0..65535 之间的整数。',
        recovery: '留空自动分配或填写有效的本机回环端口。',
        correlation_id: `client_rd_port_${Date.now().toString(36)}`,
      })
      return
    }

    setSubmitting(true)
    const res = await apiRequest<RemoteDesktopTunnelResponse>(REMOTE_DESKTOP_ENDPOINT, {
      method: 'POST',
      body: {
        machine_ref: trimmedMachine,
        protocol,
        host: '127.0.0.1',
        port: PROTOCOL_DEFAULTS[protocol].port,
        ...(parsedLocalPort !== undefined ? { local_port: parsedLocalPort } : {}),
      },
      schema: RemoteDesktopTunnelResponseSchema,
      fetchImpl,
    })
    setSubmitting(false)

    if (res.ok) {
      setTunnel(res.data)
      return
    }

    if (res.error.status === 423 || res.error.code === 'device_locked') {
      onDeviceLocked?.(res.error)
    }
    setError(res.error)
  }

  return (
    <section
      data-testid="remote-desktop-status"
      aria-label="仅回环远程桌面隧道"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Monitor className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">远程桌面回环隧道</h3>
        </div>
        <span className="inline-flex items-center gap-1 rounded-md border border-hairline bg-surface-sunken px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <ShieldCheck className="h-3 w-3 text-success" aria-hidden="true" />
          <span>仅限回环 127.0.0.1</span>
        </span>
      </div>

      <form onSubmit={handleOpenTunnel} className="flex flex-col gap-3">
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="远程桌面协议">
          {(Object.keys(PROTOCOL_DEFAULTS) as RemoteDesktopProtocol[]).map((proto) => {
            const active = protocol === proto
            const spec = PROTOCOL_DEFAULTS[proto]
            return (
              <button
                key={proto}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`rd-protocol-${proto}`}
                onClick={() => setProtocol(proto)}
                className={`flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'border-brand/40 bg-selected text-foreground'
                    : 'border-hairline bg-surface-sunken text-muted-foreground hover:bg-control hover:text-foreground'
                }`}
              >
                <span className="font-medium text-foreground">{spec.label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  127.0.0.1:{spec.port}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="rd-local-port-input" className="text-xs font-medium text-muted-foreground">
            本机回环绑定端口（留空自动分配）
          </label>
          <input
            id="rd-local-port-input"
            data-testid="rd-local-port-input"
            type="text"
            inputMode="numeric"
            value={localPort}
            onChange={(e) => setLocalPort(e.target.value)}
            placeholder="例如 15900（仅绑定 127.0.0.1）"
            className="h-8 rounded-md border border-border bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            严格禁止直连公网/局域网地址，不暴露远端原始主机。
          </span>
          <button
            type="submit"
            data-testid="rd-submit-btn"
            disabled={submitting || !machineRef.trim()}
            className="inline-flex items-center gap-1.5 rounded-md border border-hairline bg-control px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
          >
            <span>{submitting ? '校验隧道中...' : '建立回环隧道'}</span>
          </button>
        </div>
      </form>

      {tunnel ? (
        <div
          data-testid="remote-desktop-tunnel-active"
          className="flex flex-col gap-1.5 rounded-md border border-hairline bg-surface-sunken px-3 py-2.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusPill status="done" label="回环隧道就绪" />
            <span className="font-mono text-[11px] text-muted-foreground">
              {tunnel.protocol.toUpperCase()} · {tunnel.transport}
            </span>
          </div>
          <div className="font-mono text-xs text-foreground">
            {tunnel.local_host}:{tunnel.local_port === 0 ? 'auto' : tunnel.local_port} →{' '}
            {tunnel.target_host}:{tunnel.target_port}
          </div>
          <p className="text-[11px] text-muted-foreground">
            节点别名：{tunnel.machine_ref}（仅本机回环可达，零原始远端主机暴露）
          </p>
        </div>
      ) : null}

      {error && error.status !== 423 && error.code !== 'device_locked' ? (
        <InlineError error={error} />
      ) : null}
    </section>
  )
}
