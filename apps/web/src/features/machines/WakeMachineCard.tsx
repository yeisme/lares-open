import { useState, type FormEvent } from 'react'
import { Power } from 'lucide-react'
import { RemoteMachineWakeRequestSchema, type RemoteMachineWakeRequest } from '@pa/contracts'
import { apiRequest, type ApiErrorView } from '../../app/api-transport'
import { InlineError, StatusPill } from '../../primitives'
import { buildWolMagicPacketHex } from './machines-actions'

export const WAKE_DEVICE_ENDPOINT = '/mira/devices/wake'

export type WakeMethod = RemoteMachineWakeRequest['method']

export interface WakeDispatchResponse {
  schema?: string
  ok: boolean
  method: WakeMethod
  machine_ref: string
  bytes_sent?: number
  error?: string
  detail?: string
}

export interface WakeMachineCardProps {
  machineRef: string
  fetchImpl?: typeof fetch
  onDeviceLocked?: (error: ApiErrorView) => void
}

const METHOD_OPTIONS: ReadonlyArray<{ id: WakeMethod; label: string; hint: string }> = [
  { id: 'wol', label: 'WoL 魔术包', hint: 'UDP 端口 9 广播唤醒' },
  { id: 'cloud_vm', label: 'Cloud VM', hint: '云主机电源唤醒' },
  { id: 'ssh_probe', label: 'SSH 探测', hint: 'SSH 连通性唤醒探测' },
]

export function WakeMachineCard({
  machineRef,
  fetchImpl,
  onDeviceLocked,
}: WakeMachineCardProps) {
  const [method, setMethod] = useState<WakeMethod>('wol')
  const [macAddress, setMacAddress] = useState('')
  const [viaRelayMachine, setViaRelayMachine] = useState('')
  const [autoAttachHerdr, setAutoAttachHerdr] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<WakeDispatchResponse | null>(null)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const wolPreview = method === 'wol' ? buildWolMagicPacketHex(macAddress) : null

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setResult(null)

    const parsed = RemoteMachineWakeRequestSchema.safeParse({
      machine_ref: machineRef.trim(),
      method,
      ...(method === 'wol' && macAddress.trim() ? { mac_address: macAddress.trim() } : {}),
      ...(viaRelayMachine.trim() ? { via_relay_machine: viaRelayMachine.trim() } : {}),
      auto_attach_herdr: autoAttachHerdr,
    })

    if (!parsed.success) {
      setError({
        status: 400,
        code: 'invalid_wake_request',
        message: parsed.error.issues[0]?.message ?? '请先选择目标机器标识后再发起唤醒。',
        recovery: '请填写有效的 machine_ref 与对应唤醒参数。',
        correlation_id: `client_wake_${Date.now().toString(36)}`,
      })
      return
    }

    setSubmitting(true)
    const res = await apiRequest<WakeDispatchResponse>(WAKE_DEVICE_ENDPOINT, {
      method: 'POST',
      body: parsed.data,
      fetchImpl,
    })
    setSubmitting(false)

    if (res.ok) {
      setResult(res.data)
      return
    }

    if (res.error.status === 423 || res.error.code === 'device_locked') {
      onDeviceLocked?.(res.error)
    }
    setError(res.error)
  }

  return (
    <section
      data-testid="wake-machine-card"
      aria-label="远端机器唤醒"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Power className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">机器唤醒与 Herdr 附着</h3>
        </div>
        {result?.ok ? (
          <StatusPill status="done" label="已下发" />
        ) : (
          <StatusPill status="unknown" label={machineRef ? `目标: ${machineRef}` : '未选择目标'} />
        )}
      </div>

      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="唤醒方式">
          {METHOD_OPTIONS.map((opt) => {
            const active = method === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`wake-method-${opt.id}`}
                onClick={() => setMethod(opt.id)}
                className={`flex flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active
                    ? 'border-brand/40 bg-selected text-foreground'
                    : 'border-hairline bg-surface-sunken text-muted-foreground hover:bg-control hover:text-foreground'
                }`}
              >
                <span className="font-medium text-foreground">{opt.label}</span>
                <span className="text-[11px] text-muted-foreground">{opt.hint}</span>
              </button>
            )
          })}
        </div>

        {method === 'wol' ? (
          <div className="flex flex-col gap-1">
            <label htmlFor="wake-mac-input" className="text-xs font-medium text-muted-foreground">
              MAC 地址
            </label>
            <input
              id="wake-mac-input"
              data-testid="wake-mac-input"
              type="text"
              value={macAddress}
              onChange={(e) => setMacAddress(e.target.value)}
              placeholder="aa:bb:cc:dd:ee:ff"
              className="h-8 rounded-md border border-border bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            {/* Live WoL magic-packet hex preview (6×FF + 16×MAC = 102 bytes) */}
            {macAddress.trim() ? (
              wolPreview ? (
                <div
                  data-testid="wol-packet-preview"
                  data-bytes={wolPreview.bytes}
                  className="flex flex-col gap-1 rounded-md border border-hairline bg-surface-sunken px-2.5 py-2"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground">魔术包预览</span>
                    <span className="font-mono">{wolPreview.bytes} bytes · UDP :9</span>
                  </div>
                  <pre className="overflow-x-auto font-mono text-[11px] leading-4 text-foreground">
                    {wolPreview.lines.join('\n')}
                  </pre>
                </div>
              ) : (
                <p data-testid="wol-packet-invalid" className="text-[11px] text-warning">
                  MAC 地址需为 12 位十六进制（如 aa:bb:cc:dd:ee:ff）才能生成魔术包。
                </p>
              )
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-col gap-1">
          <label htmlFor="wake-relay-input" className="text-xs font-medium text-muted-foreground">
            中继节点（可选）
          </label>
          <input
            id="wake-relay-input"
            data-testid="wake-relay-input"
            type="text"
            value={viaRelayMachine}
            onChange={(e) => setViaRelayMachine(e.target.value)}
            placeholder="例如 office-gateway"
            className="h-8 rounded-md border border-border bg-surface-sunken px-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
          <input
            type="checkbox"
            data-testid="wake-auto-attach-checkbox"
            checked={autoAttachHerdr}
            onChange={(e) => setAutoAttachHerdr(e.target.checked)}
            className="h-3.5 w-3.5 rounded-sm border border-border bg-surface-sunken accent-brand"
          />
          <span>唤醒后自动附着 Herdr 会话（auto_attach_herdr）</span>
        </label>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            目标：{machineRef.trim() || '未指定'}
          </span>
          <button
            type="submit"
            data-testid="wake-submit-btn"
            disabled={submitting || !machineRef.trim()}
            className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
          >
            <Power className="h-3.5 w-3.5" />
            <span>{submitting ? '唤醒中...' : '发送唤醒指令'}</span>
          </button>
        </div>
      </form>

      {result ? (
        <div
          data-testid="wake-result"
          className="rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-xs text-foreground"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {result.ok ? '✓ 唤醒指令已下发' : '× 唤醒未执行'}
            </span>
            <span className="font-mono text-[11px] text-muted-foreground">
              {result.method}
              {typeof result.bytes_sent === 'number' ? ` · ${result.bytes_sent} bytes` : ''}
            </span>
          </div>
          {result.detail ? (
            <p className="mt-1 text-muted-foreground">{result.detail}</p>
          ) : null}
        </div>
      ) : null}

      {error && error.status !== 423 && error.code !== 'device_locked' ? (
        <InlineError error={error} />
      ) : null}
    </section>
  )
}
