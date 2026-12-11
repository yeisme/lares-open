/// <reference types="bun" />
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS } from '@pa/contracts'
import { appStore } from '../app/app-store'
import {
  AuditEventStreamTable,
  FleetTopologyMap,
  IncidentAlertBanner,
  NodeResourceTelemetry,
  PortForwardManager,
  RateLimitTimeline,
  SessionReplayScrubber,
  SshConfigPreviewer,
  TelemetryExportDialog,
  TelemetryWorkspace,
  TokenUsageAnalytics,
  WorkspaceHealthScorecard,
  WorktreeDiskInspector,
  auditEventsToCsv,
  buildLoopbackTunnelUrl,
  buildMockTelemetrySnapshot,
  buildRedactedTelemetryBundle,
  evaluateWorktreePrune,
  isLoopbackBindHost,
  parseSshConfig,
  redactTelemetryText,
} from '../features/telemetry'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/telemetry',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.InputEvent = dom.window.InputEvent
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

installDomGlobals()
const { cleanup, fireEvent, render } = await import('@testing-library/react')

beforeAll(() => {
  installDomGlobals()
})

beforeEach(() => {
  if (appStore.getSnapshot().screenShareMasked) {
    appStore.toggleScreenShareMask()
  }
})

afterEach(() => {
  cleanup()
  if (appStore.getSnapshot().screenShareMasked) {
    appStore.toggleScreenShareMask()
  }
})

describe('Lane 3: Multi-Machine Fleet, Tunnels, Audit & Analytics Hub (13 Features)', () => {
  it('enforces strict Fail-Closed in Live Mode when ?mode=mock is absent and no live snapshot is provided', () => {
    let reconcileClicks = 0
    const { getByTestId, queryByTestId } = render(
      <TelemetryWorkspace search="" onReconcile={() => { reconcileClicks += 1 }} />,
    )

    expect(getByTestId('telemetry-workspace-live-empty')).toBeTruthy()
    expect(getByTestId('empty-live-state')).toBeTruthy()
    expect(queryByTestId('telemetry-workspace')).toBeNull()

    fireEvent.click(getByTestId('retry-live-bootstrap'))
    expect(reconcileClicks).toBe(1)
  })

  it('renders unified 4-tab TelemetryWorkspace in ?mode=mock and switches cleanly between all 4 tabs', () => {
    const { getByTestId, queryByTestId } = render(
      <TelemetryWorkspace search="?mode=mock" />,
    )

    expect(getByTestId('telemetry-workspace')).toBeTruthy()
    expect(getByTestId('telemetry-panel-topology')).toBeTruthy()
    expect(getByTestId('incident-alert-banner')).toBeTruthy()
    expect(getByTestId('fleet-topology-map')).toBeTruthy()
    expect(getByTestId('node-resource-telemetry')).toBeTruthy()
    expect(getByTestId('port-forward-manager')).toBeTruthy()
    expect(getByTestId('ssh-config-previewer')).toBeTruthy()

    fireEvent.click(getByTestId('telemetry-tab-analytics'))
    expect(queryByTestId('telemetry-panel-topology')).toBeNull()
    expect(getByTestId('telemetry-panel-analytics')).toBeTruthy()
    expect(getByTestId('token-usage-analytics')).toBeTruthy()
    expect(getByTestId('rate-limit-timeline')).toBeTruthy()

    fireEvent.click(getByTestId('telemetry-tab-audit'))
    expect(getByTestId('telemetry-panel-audit')).toBeTruthy()
    expect(getByTestId('session-replay-scrubber')).toBeTruthy()
    expect(getByTestId('audit-event-stream-table')).toBeTruthy()

    fireEvent.click(getByTestId('telemetry-tab-health'))
    expect(getByTestId('telemetry-panel-health')).toBeTruthy()
    expect(getByTestId('worktree-disk-inspector')).toBeTruthy()
    expect(getByTestId('workspace-health-scorecard')).toBeTruthy()
  })

  it('Feature 1 & 6: FleetTopologyMap & NodeResourceTelemetry show 0 listening ports and 未知 dashed state for offline/stale nodes (never 0%)', () => {
    const snap = buildMockTelemetrySnapshot()
    let selected = ''
    const { getByTestId } = render(
      <div>
        <FleetTopologyMap
          hubId={snap.hub_id}
          hubStatus={snap.hub_status}
          nodes={snap.nodes}
          selectedNodeId="node-mbp-m4"
          onSelectNode={(id) => { selected = id }}
        />
        <NodeResourceTelemetry nodes={snap.nodes} selectedNodeId="node-edge-02" />
      </div>,
    )

    expect(getByTestId('fleet-topology-map').textContent).toContain('0 监听端口')
    fireEvent.click(getByTestId('topology-card-node-gpu-01'))
    expect(selected).toBe('node-gpu-01')

    const offlineCard = getByTestId('topology-card-node-edge-02')
    expect(offlineCard.textContent).toContain('延迟 未知')

    const staleDashed = getByTestId('node-stale-dashed-node-edge-02')
    expect(staleDashed.textContent).toContain('CPU: 未知')
    expect(staleDashed.textContent).toContain('MEM: 未知')
    expect(staleDashed.textContent).not.toContain('0%')
  })

  it('Feature 2: PortForwardManager enforces 127.0.0.1 loopback, Origin isolation, and blocks non-loopback binds', () => {
    expect(isLoopbackBindHost('127.0.0.1')).toBe(true)
    expect(isLoopbackBindHost('0.0.0.0')).toBe(false)
    expect(
      buildLoopbackTunnelUrl({ bind_host: '0.0.0.0', local_port: 8080, protocol: 'http' }),
    ).toBeNull()
    expect(
      buildLoopbackTunnelUrl({ bind_host: '127.0.0.1', local_port: 15173, protocol: 'http' }),
    ).toBe('http://127.0.0.1:15173')

    const snap = buildMockTelemetrySnapshot()
    const badTunnel = {
      ...snap.tunnels[0],
      id: 'tun-bad-0000',
      bind_host: '0.0.0.0',
      origin_isolated: false,
    }
    const { getByTestId } = render(
      <PortForwardManager tunnels={[...snap.tunnels, badTunnel]} />,
    )

    expect(getByTestId('tunnel-row-tun-web-vite').textContent).toContain('Origin 隔离')
    const badRow = getByTestId('tunnel-row-tun-bad-0000')
    expect(badRow.textContent).toContain('非回环拦截')
    expect((getByTestId('tunnel-toggle-tun-bad-0000') as HTMLButtonElement).disabled).toBe(true)
  })

  it('Feature 3: TokenUsageAnalytics renders 7-Agent stacked bars in AGENT_RUNTIME_IDS order, toggles 7d/30d, and keeps unknown as 未知', () => {
    const snap = buildMockTelemetrySnapshot()
    const { getByTestId } = render(
      <TokenUsageAnalytics usage7d={snap.token_usage_7d} usage30d={snap.token_usage_30d} />,
    )

    for (const rt of AGENT_RUNTIME_IDS) {
      expect(getByTestId(`token-bar-${rt}`)).toBeTruthy()
    }
    const ollamaBar = getByTestId('token-bar-ollama')
    expect(ollamaBar.getAttribute('data-measurement')).toBe('unknown')
    expect(ollamaBar.textContent).toContain('未知')

    const beforeText = getByTestId('token-usage-analytics').textContent ?? ''
    fireEvent.click(getByTestId('token-window-30d'))
    const afterText = getByTestId('token-usage-analytics').textContent ?? ''
    expect(afterText).toContain('Input (30d)')
    expect(afterText).not.toBe(beforeText)
  })

  it('Feature 4: SessionReplayScrubber steps through recorded events and updates inspector', () => {
    const snap = buildMockTelemetrySnapshot()
    const { getByTestId } = render(<SessionReplayScrubber events={snap.replay_events} />)

    expect(getByTestId('replay-inspector').textContent).toContain('#1 · agy')
    fireEvent.click(getByTestId('replay-step-forward'))
    expect(getByTestId('replay-inspector').textContent).toContain('#2 · claude_code')
    fireEvent.click(getByTestId('replay-step-back'))
    expect(getByTestId('replay-inspector').textContent).toContain('#1 · agy')

    fireEvent.change(getByTestId('replay-slider'), { target: { value: '4' } })
    expect(getByTestId('replay-inspector').textContent).toContain('#5 · codex')
  })

  it('Feature 5: AuditEventStreamTable filters, sorts, expands JSON payload, and exports CSV', () => {
    const snap = buildMockTelemetrySnapshot()
    const csv = auditEventsToCsv(snap.audit_events)
    expect(csv).toContain('seq,timestamp,event_type,actor,correlation_id,outcome,payload')
    expect(csv).toContain('tunnel.loopback.opened')

    const { getByTestId, queryByTestId } = render(
      <AuditEventStreamTable events={snap.audit_events} />,
    )

    fireEvent.click(getByTestId('audit-expand-1042'))
    expect(getByTestId('audit-payload-1042').textContent).toContain('pa_session_exposed')

    fireEvent.change(getByTestId('audit-outcome-filter'), { target: { value: 'locked' } })
    expect(queryByTestId('audit-row-1042')).toBeNull()
    expect(getByTestId('audit-row-1040')).toBeTruthy()

    fireEvent.click(getByTestId('audit-export-csv'))
    expect(getByTestId('audit-csv-ready')).toBeTruthy()
  })

  it('Feature 7: WorktreeDiskInspector evaluates 3-gate safe-prune eligibility accurately', () => {
    const snap = buildMockTelemetrySnapshot()
    const dirtyEval = evaluateWorktreePrune(snap.worktrees[0])
    expect(dirtyEval.eligible).toBe(false)
    expect(dirtyEval.gates.clean_tree).toBe(false)

    const cleanMergedEval = evaluateWorktreePrune(snap.worktrees[1])
    expect(cleanMergedEval.eligible).toBe(true)

    const { getByTestId } = render(<WorktreeDiskInspector worktrees={snap.worktrees} />)
    expect(getByTestId('worktree-row-wt-quota-cleanup').textContent).toContain('三闸门通过')
    expect(getByTestId('worktree-row-wt-fleet-telemetry-v2').textContent).toContain('受保护 · 禁止清理')
  })

  it('Feature 8: SshConfigPreviewer parses ~/.ssh/config, blurs IdentityFile & ProxyJump by default, and toggles session reveal', () => {
    const snap = buildMockTelemetrySnapshot()
    const parsed = parseSshConfig(snap.ssh_config_raw)
    expect(parsed.length).toBe(3)
    expect(parsed[1].proxy_jump).toBe('bastion.internal.lares:22')

    const { getByTestId } = render(<SshConfigPreviewer rawConfig={snap.ssh_config_raw} />)
    const identityEl = getByTestId('ssh-identity-gpu-worker-01')
    expect(identityEl.innerHTML).toContain('blur-[3px]')

    fireEvent.click(getByTestId('ssh-session-reveal-toggle'))
    expect(getByTestId('ssh-identity-gpu-worker-01').innerHTML).not.toContain('blur-[3px]')
  })

  it('Feature 9: RateLimitTimeline renders strictly 7 rows in AGENT_RUNTIME_IDS order with zero upsell copy', () => {
    const snap = buildMockTelemetrySnapshot()
    const { container, getByTestId } = render(
      <RateLimitTimeline rateLimits={[...snap.rate_limits].reverse()} />,
    )

    const rows = Array.from(container.querySelectorAll('[data-runtime]'))
    expect(rows.map((r) => r.getAttribute('data-runtime'))).toEqual([...AGENT_RUNTIME_IDS])
    expect(getByTestId('rate-limit-row-ollama').textContent).toContain('未知')
    expect(getByTestId('rate-limit-timeline').textContent).not.toMatch(/upgrade|pricing|billing|订阅升级/i)
  })

  it('Feature 10 & 11: IncidentAlertBanner & WorkspaceHealthScorecard render deterministic recovery & hygiene evidence', () => {
    const snap = buildMockTelemetrySnapshot()
    let reconciled = 0
    const { getByTestId } = render(
      <div>
        <IncidentAlertBanner incidents={snap.incidents} onReconcile={() => { reconciled += 1 }} />
        <WorkspaceHealthScorecard gates={snap.hygiene_gates} />
      </div>,
    )

    expect(getByTestId('incident-card-device_locked_423')).toBeTruthy()
    expect(getByTestId('incident-card-sse_cursor_expired')).toBeTruthy()
    expect(getByTestId('incident-card-node_heartbeat_stale')).toBeTruthy()
    fireEvent.click(getByTestId('incident-explicit-reconcile'))
    expect(reconciled).toBe(1)

    expect(getByTestId('hygiene-gate-gate-ui-selectors').textContent).toContain('scripts/check-ui-selectors.mjs')
    expect(getByTestId('hygiene-gate-gate-bundle').textContent).toContain('未知')
  })

  it('Feature 12: TelemetryExportDialog redacts Bearer tokens, SSH keys, and user home paths before export', () => {
    const rawSample = 'Bearer lares_pat_abc123 ~/.ssh/id_ed25519_owner /Users/yeisme/repo'
    const redacted = redactTelemetryText(rawSample)
    expect(redacted).not.toContain('lares_pat_abc123')
    expect(redacted).not.toContain('id_ed25519_owner')
    expect(redacted).not.toContain('/Users/yeisme')
    expect(redacted).toContain('[REDACTED_TOKEN]')
    expect(redacted).toContain('/Users/[REDACTED_USER]')

    const snap = buildMockTelemetrySnapshot()
    const bundleJson = buildRedactedTelemetryBundle(snap, 'json')
    expect(bundleJson).not.toContain('lares_pat_demoSecretToken12345')
    expect(bundleJson).not.toContain('/Users/yeisme')

    const { getByTestId } = render(
      <TelemetryExportDialog open={true} snapshot={snap} onClose={() => {}} />,
    )
    expect(getByTestId('export-redacted-preview').textContent).toContain('[REDACTED_TOKEN]')
    fireEvent.click(getByTestId('export-format-markdown'))
    expect(getByTestId('export-redacted-preview').textContent).toContain('# Lares Telemetry & Audit Bundle')
  })
})
