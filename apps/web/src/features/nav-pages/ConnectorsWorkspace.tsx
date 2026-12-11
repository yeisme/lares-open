import { useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_RUNTIME_IDS, type AgentRuntimeId } from '@pa/contracts'
import { KeyRound, Plug, Server } from 'lucide-react'
import { ScreenShareMask, ScreenShareMaskToggle, StatusPill, type SemanticStatus } from '../../primitives'
import {
  MOCK_ACP_PROFILES,
  MOCK_MCP_SERVERS,
  RUNTIME_DISPLAY_NAME,
  type AcpProfileModel,
  type AcpStatus,
  type McpHealth,
  type McpServerId,
  type McpServerModel,
} from './mock-data'
import {
  Card,
  FailClosedNotice,
  btnGhostClass,
  btnPrimaryClass,
  formatStamp,
  panelClass,
  useMockMode,
} from './nav-pages-shared'

export interface ConnectorsWorkspaceProps {
  className?: string
  /** Test-only override; defaults to `isExplicitMockMode()`. */
  mockMode?: boolean
  /** Simulated ping round-trip in mock mode. */
  pingDelayMs?: number
}

const MCP_HEALTH_SPEC: Record<McpHealth, { status: SemanticStatus; label: string }> = {
  ok: { status: 'done', label: '健康' },
  degraded: { status: 'needs_you', label: '降级' },
  down: { status: 'failed', label: '不可用' },
  unknown: { status: 'unknown', label: '未探测' },
}

const ACP_STATUS_SPEC: Record<AcpStatus, { status: SemanticStatus; label: string }> = {
  ready: { status: 'done', label: '就绪' },
  unconfigured: { status: 'needs_you', label: '待配置' },
  error: { status: 'failed', label: '错误' },
  unknown: { status: 'unknown', label: '未知' },
}

/** Deterministic simulated latency so mock pings are stable across renders/tests. */
function simulatedLatency(id: string): number {
  return 14 + (id.length * 7) % 60
}

export function ConnectorsWorkspace({ className = '', mockMode, pingDelayMs = 400 }: ConnectorsWorkspaceProps) {
  const mock = useMockMode(mockMode)
  const [servers, setServers] = useState<McpServerModel[]>(MOCK_MCP_SERVERS)
  const [pinging, setPinging] = useState<Set<McpServerId>>(new Set())
  const [selectedRuntime, setSelectedRuntime] = useState<AgentRuntimeId>(MOCK_ACP_PROFILES[0]?.runtime ?? 'agy')
  const pingTimers = useRef<Set<number>>(new Set())

  const profiles = useMemo(
    () =>
      [...MOCK_ACP_PROFILES].sort(
        (a, b) => AGENT_RUNTIME_IDS.indexOf(a.runtime) - AGENT_RUNTIME_IDS.indexOf(b.runtime),
      ),
    [],
  )
  const selectedProfile = profiles.find((p) => p.runtime === selectedRuntime) ?? null

  // Pending simulated pings are cancelled on unmount so they never touch an unmounted component.
  useEffect(() => {
    const timers = pingTimers.current
    return () => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
  }, [])

  const ping = (server: McpServerModel) => {
    setPinging((prev) => new Set(prev).add(server.id))
    const timer = window.setTimeout(() => {
      setServers((prev) =>
        prev.map((s) =>
          s.id === server.id
            ? { ...s, health: 'ok', latency_ms: simulatedLatency(s.id), last_checked_at: new Date().toISOString() }
            : s,
        ),
      )
      setPinging((prev) => {
        const next = new Set(prev)
        next.delete(server.id)
        return next
      })
    }, pingDelayMs)
    pingTimers.current.add(timer)
  }

  if (!mock) {
    return (
      <FailClosedNotice
        testId="connectors-workspace"
        title="连接器与通道等待控制面数据"
        description="严格 Fail-Closed 实时模式：未展示任何模拟 MCP 服务健康状态或运行时凭据档案。"
      />
    )
  }

  return (
    <section
      data-testid="connectors-workspace"
      aria-label="MCP 服务枢纽与运行时凭据档案"
      className={`flex flex-col gap-4 ${className}`}
    >
      <Card
        testId="mcp-hub-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <Server className="h-4 w-4 text-brand" aria-hidden="true" />
            MCP 服务枢纽
          </span>
        }
        subtitle={`${servers.length} 个服务 · ${servers.filter((s) => s.health === 'ok').length} 健康 · Ping 为 mock 模式模拟`}
        right={
          <span className="font-mono text-[11px] text-muted-foreground">
            工具总数 {servers.reduce((acc, s) => acc + s.tool_count, 0)}
          </span>
        }
        bodyClassName="flex flex-col gap-2"
      >
        <ul aria-label="MCP 服务" className="flex flex-col gap-2">
          {servers.map((server) => {
            const spec = MCP_HEALTH_SPEC[server.health]
            const isPinging = pinging.has(server.id)
            return (
              <li
                key={server.id}
                data-testid={`mcp-server-${server.id}`}
                data-health={server.health}
                className={`flex flex-col gap-2 rounded-md border px-3 py-2.5 ${server.health === 'degraded' ? 'border-warning/40 bg-surface-raised' : 'border-hairline bg-surface-raised'}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <Plug className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                      <span className="font-mono">{server.name}</span>
                    </span>
                    <span className="text-[11px] text-muted-foreground">{server.summary}</span>
                  </div>
                  <StatusPill status={spec.status} label={isPinging ? 'Ping 中' : spec.label} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <dl className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted-foreground">
                    <div><dt className="sr-only">传输</dt><dd className="rounded-sm bg-control px-1.5 py-0.5 uppercase">{server.transport}</dd></div>
                    <div><dt className="sr-only">端点</dt><dd className="truncate">{server.endpoint}</dd></div>
                    <div><dt className="sr-only">工具数</dt><dd>{server.tool_count} tools</dd></div>
                    <div>
                      <dt className="sr-only">延迟</dt>
                      <dd data-testid={`mcp-latency-${server.id}`}>{server.latency_ms === null ? '—' : `${server.latency_ms} ms`}</dd>
                    </div>
                    <div><dt className="sr-only">上次探测</dt><dd>{server.last_checked_at ? formatStamp(server.last_checked_at) : '尚未探测'}</dd></div>
                  </dl>
                  <button
                    type="button"
                    data-testid={`mcp-ping-${server.id}`}
                    disabled={isPinging}
                    onClick={() => ping(server)}
                    className={isPinging ? btnGhostClass : btnPrimaryClass}
                  >
                    <span>{isPinging ? 'Ping 中…' : '测试 Ping'}</span>
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </Card>

      <Card
        testId="acp-inspector-card"
        title={
          <span className="inline-flex items-center gap-1.5">
            <KeyRound className="h-4 w-4 text-brand" aria-hidden="true" />
            BYOK · Local ACP / CLI Runtime 档案
          </span>
        }
        subtitle="凭据仅存本机钥匙串；录屏遮罩开启后全部凭据字段以占位符显示"
        right={<ScreenShareMaskToggle />}
        bodyClassName="grid grid-cols-1 gap-3 lg:grid-cols-12"
      >
        <ul aria-label="运行时档案" className="flex flex-col gap-1.5 lg:col-span-5">
          {profiles.map((profile) => {
            const active = profile.runtime === selectedRuntime
            const spec = ACP_STATUS_SPEC[profile.status]
            return (
              <li key={profile.runtime}>
                <button
                  type="button"
                  data-testid={`acp-profile-${profile.runtime}`}
                  aria-pressed={active}
                  onClick={() => setSelectedRuntime(profile.runtime)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    active ? 'border-brand/40 bg-selected' : 'border-hairline bg-surface-raised hover:bg-control-hover'
                  }`}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-xs font-medium text-foreground">{RUNTIME_DISPLAY_NAME[profile.runtime]}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{profile.runtime} · {profile.kind === 'local_acp' ? 'Local ACP' : 'CLI'}</span>
                  </span>
                  <StatusPill status={spec.status} label={spec.label} />
                </button>
              </li>
            )
          })}
        </ul>

        <div className="lg:col-span-7">
          {selectedProfile ? <AcpDetail profile={selectedProfile} /> : null}
        </div>
      </Card>
    </section>
  )
}

function AcpDetail({ profile }: { profile: AcpProfileModel }) {
  const spec = ACP_STATUS_SPEC[profile.status]
  return (
    <dl data-testid="acp-detail" className={`flex flex-col gap-2 p-3 ${panelClass}`}>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-xs font-semibold text-foreground">
          {RUNTIME_DISPLAY_NAME[profile.runtime]} <span className="font-mono text-[11px] font-normal text-muted-foreground">{profile.runtime}</span>
        </dt>
        <StatusPill status={spec.status} label={spec.label} />
      </div>
      <DetailRow label="接入方式">{profile.kind === 'local_acp' ? 'Local ACP（零端口 stdio）' : 'CLI Runtime（本机进程）'}</DetailRow>
      <DetailRow label="版本" mono>{profile.version}</DetailRow>
      <DetailRow label="端点" mono>{profile.endpoint}</DetailRow>
      <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-[7rem_1fr]">
        <dt className="text-muted-foreground">{profile.credential_label}</dt>
        <dd data-testid="acp-credential-preview" className="break-all font-mono text-foreground">
          <ScreenShareMask placeholder="••••••••••••">{profile.credential_preview}</ScreenShareMask>
        </dd>
      </div>
      <DetailRow label="备注">{profile.notes}</DetailRow>
    </dl>
  )
}

function DetailRow({ label, children, mono = false }: { label: string; children: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-[7rem_1fr]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`break-all text-foreground ${mono ? 'font-mono' : ''}`}>{children}</dd>
    </div>
  )
}
