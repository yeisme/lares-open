import { useCallback, useEffect, useState } from 'react'
import { Lock } from 'lucide-react'
import { apiRequest, isExplicitMockMode, type ApiErrorView } from '../../app/api-transport'
import { InlineError, StatusPill } from '../../primitives'
import { MachinePicker, SshHostsResponseSchema, type SshHostEntry } from './MachinePicker'
import { buildMockSshHosts } from './machines-actions'
import { RemoteDesktopStatus } from './RemoteDesktopStatus'
import { WakeMachineCard } from './WakeMachineCard'

export const SSH_HOSTS_ENDPOINT = '/mira/devices/ssh-hosts'

export interface MachinesWorkspaceProps {
  autoFetch?: boolean
  fetchImpl?: typeof fetch
  className?: string
  /** Optional query string override (e.g. `?mode=mock`) for deterministic testing. */
  search?: string
}

export function MachinesWorkspace({
  autoFetch = true,
  fetchImpl,
  className = '',
  search,
}: MachinesWorkspaceProps) {
  const [hosts, setHosts] = useState<SshHostEntry[]>([])
  const [skippedDirectives, setSkippedDirectives] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [selectedMachineRef, setSelectedMachineRef] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<ApiErrorView | null>(null)
  const [lockedError, setLockedError] = useState<ApiErrorView | null>(null)
  const [fromMock, setFromMock] = useState(false)

  const loadSshHosts = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true)
      setError(null)
      setLockedError(null)

      const res = await apiRequest(SSH_HOSTS_ENDPOINT, {
        method: 'GET',
        schema: SshHostsResponseSchema,
        fetchImpl,
        signal,
      })

      setLoading(false)

      if (res.ok) {
        setHosts(res.data.hosts)
        setSkippedDirectives(res.data.skipped_directives)
        setTruncated(res.data.truncated)
        setFromMock(false)
        setSelectedMachineRef((prev) => prev || res.data.hosts[0]?.host || '')
        return
      }

      // Strictly never auto-retry 423 Locked; surface explicit recovery banner instead.
      if (res.error.status === 423 || res.error.code === 'device_locked') {
        setLockedError(res.error)
        return
      }

      // Strictly Fail-Closed: only an explicit ?mode=mock may fall back to the mock topology.
      if (isExplicitMockMode(search)) {
        const mockHosts = buildMockSshHosts()
        setHosts(mockHosts)
        setSkippedDirectives(0)
        setTruncated(false)
        setFromMock(true)
        setError(null)
        setSelectedMachineRef((prev) => prev || mockHosts[0]?.host || '')
        return
      }

      setError(res.error)
    },
    [fetchImpl, search],
  )

  useEffect(() => {
    if (!autoFetch) return
    const controller = new AbortController()
    void loadSshHosts(controller.signal)
    return () => controller.abort()
  }, [autoFetch, loadSshHosts])

  const handleManualReconcile = () => {
    void loadSshHosts()
  }

  return (
    <section
      data-testid="machines-workspace"
      aria-label="多机节点与 SSH 拓扑工作台"
      className={`flex flex-col gap-4 ${className}`}
    >
      {lockedError ? (
        <div
          role="alert"
          data-testid="device-locked-banner"
          className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-surface-raised px-4 py-3 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-warning">
              <Lock className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>设备已锁定（423 Locked）— 已暂停自动重试</span>
            </div>
            <span className="font-mono text-[11px] text-muted-foreground">
              {lockedError.status} · {lockedError.code}
            </span>
          </div>
          <p className="text-foreground">{lockedError.message}</p>
          <p className="text-muted-foreground">
            {lockedError.recovery}（请先在本地桌面客户端或 CLI 解锁设备后，再手动点击下方按钮重新对账。）
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="font-mono text-[11px] text-muted-foreground">
              correlation_id: {lockedError.correlation_id}
            </span>
            <button
              type="button"
              data-testid="device-locked-reconcile-btn"
              onClick={handleManualReconcile}
              className="rounded-md bg-control px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              重新对账
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <InlineError
          error={error}
          actionLabel="重新加载"
          onAction={handleManualReconcile}
        />
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="lg:col-span-5">
          {fromMock ? (
            <div data-testid="machines-mock-badge" className="mb-2">
              <StatusPill status="working" label="mock SSH 拓扑（?mode=mock）" />
            </div>
          ) : null}
          <MachinePicker
            hosts={hosts}
            selectedMachineRef={selectedMachineRef}
            onSelectMachine={setSelectedMachineRef}
            loading={loading}
            skippedDirectives={skippedDirectives}
            truncated={truncated}
            onRefresh={handleManualReconcile}
            enableQuickActions={hosts.length > 0}
          />
        </div>

        <div className="flex flex-col gap-4 lg:col-span-7">
          <WakeMachineCard
            machineRef={selectedMachineRef}
            fetchImpl={fetchImpl}
            onDeviceLocked={setLockedError}
          />
          <RemoteDesktopStatus
            machineRef={selectedMachineRef}
            fetchImpl={fetchImpl}
            onDeviceLocked={setLockedError}
          />
        </div>
      </div>
    </section>
  )
}
