/// <reference types="bun" />
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS, type NativeAgentQuotaSnapshot } from '@pa/contracts'
import {
  QuotaPanel,
  buildMockQuotaSnapshot,
  buildQuotaExportRows,
  projectSevenAgentQuotaRows,
  quotaRowsToCsv,
  quotaRowsToJson,
  quotaStore,
} from '../features/quota'
import {
  MachinesWorkspace,
  buildLoopbackDesktopUrl,
  buildMockSshHosts,
  buildSshCommand,
  buildWolMagicPacketHex,
} from '../features/machines'

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/quota',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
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
const { act, cleanup, fireEvent, render, waitFor } = await import('@testing-library/react')

beforeAll(() => {
  installDomGlobals()
})

beforeEach(() => {
  quotaStore.resetForTests()
})

afterEach(() => {
  cleanup()
  quotaStore.resetForTests()
})

describe('M5 Pure 7-Agent Native Quota Table', () => {
  it('renders strictly 7 rows in exact AGENT_RUNTIME_IDS order, with Native Swarm badge ONLY on agy and kimi', async () => {
    const nowMs = Date.parse('2026-12-11T10:00:00.000Z')
    // Intentionally shuffled + missing 'ollama' + spoofed supports_swarm on 'codex'
    const payload: NativeAgentQuotaSnapshot = {
      schema: 'lares.agent_quota.v1',
      generated_at: '2026-12-11T10:00:00.000Z',
      items: [
        {
          runtime: 'codex',
          display_name: 'Codex',
          machine_ref: 'local',
          account_label: 'owner@local',
          supports_swarm: true, // should be ignored — only agy & kimi are Swarm-capable
          primary_window_label: '5h burst',
          primary_used_pct: 0,
          measurement_state: 'unknown',
          secondary_summary: '',
          today_tokens: 0,
          source: 'native_probe',
        },
        {
          runtime: 'claude_code',
          display_name: 'Claude Code',
          machine_ref: 'local',
          account_label: 'claude-pro',
          supports_swarm: false,
          primary_window_label: '5h burst',
          primary_used_pct: 64,
          measurement_state: 'measured',
          resets_at: '2026-12-11T12:30:00.000Z',
          secondary_summary: '7d 28%',
          today_tokens: 18400,
          source: 'native_probe',
        },
        {
          runtime: 'kimi',
          display_name: 'Kimi Code',
          machine_ref: 'node-gpu',
          account_label: 'kimi-dev',
          supports_swarm: true,
          primary_window_label: 'session',
          primary_used_pct: 22,
          measurement_state: 'estimated',
          secondary_summary: '',
          today_tokens: 4200,
          source: 'session_counter',
        },
        {
          runtime: 'agy',
          display_name: 'Antigravity',
          machine_ref: 'local',
          account_label: 'owner',
          supports_swarm: true,
          primary_window_label: 'daily',
          primary_used_pct: 48,
          measurement_state: 'measured',
          resets_at: '2026-12-11T11:15:00.000Z',
          secondary_summary: '',
          today_tokens: 9100,
          source: 'native_probe',
        },
        {
          runtime: 'gemini',
          display_name: 'Gemini CLI',
          machine_ref: 'local',
          account_label: '',
          supports_swarm: false,
          primary_window_label: 'daily',
          primary_used_pct: 0,
          measurement_state: 'unknown',
          secondary_summary: '',
          today_tokens: 0,
          source: 'native_probe',
        },
        {
          runtime: 'pi',
          display_name: 'Pi',
          machine_ref: 'local',
          account_label: '',
          supports_swarm: false,
          primary_window_label: 'local',
          primary_used_pct: 0,
          measurement_state: 'unknown',
          secondary_summary: '',
          today_tokens: 0,
          source: 'local_runtime',
        },
      ],
    }

    const mockFetch = (async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    const { container, getByTestId, queryByTestId } = render(
      <QuotaPanel fetchImpl={mockFetch} nowMs={nowMs} />,
    )

    await waitFor(() => {
      expect(getByTestId('quota-used-claude_code').textContent).toContain('64%')
    })

    const table = getByTestId('quota-table')
    const rows = Array.from(table.querySelectorAll('tbody tr[data-runtime]'))
    expect(rows.length).toBe(7)
    expect(rows.map((row) => row.getAttribute('data-runtime'))).toEqual([...AGENT_RUNTIME_IDS])

    // Native Swarm badge ONLY on agy and kimi
    expect(queryByTestId('swarm-badge-agy')).not.toBeNull()
    expect(queryByTestId('swarm-badge-kimi')).not.toBeNull()
    for (const nonSwarm of ['claude_code', 'codex', 'pi', 'gemini', 'ollama'] as const) {
      expect(queryByTestId(`swarm-badge-${nonSwarm}`)).toBeNull()
    }

    // measurement_state: 'unknown' MUST render "未知" and NEVER "0%"
    for (const unknownRuntime of ['codex', 'pi', 'gemini', 'ollama'] as const) {
      const cell = getByTestId(`quota-used-${unknownRuntime}`)
      expect(cell.textContent).toContain('未知')
      expect(cell.textContent).not.toContain('0%')
      expect(cell.querySelector('[role="progressbar"]')).toBeNull()
    }

    // Measured rows render progressbar + percentage + countdown
    expect(getByTestId('quota-used-agy').textContent).toContain('48%')
    expect(getByTestId('quota-used-agy').querySelector('[role="progressbar"]')).not.toBeNull()
    expect(getByTestId('quota-row-claude_code').textContent).toContain('2h 30m')

    // Zero Magpie / Upgrade / Pricing / Buy copy
    const fullText = container.textContent ?? ''
    expect(fullText).not.toMatch(/magpie/i)
    expect(fullText).not.toMatch(/\bupgrade\b/i)
    expect(fullText).not.toMatch(/\bpricing\b/i)
    expect(fullText).not.toMatch(/\bbuy\b/i)
    expect(fullText).not.toContain('购买')
    expect(fullText).not.toContain('升级')
  })
})

describe('M5 Machines Workspace: SSH Hosts, Wake, Loopback Remote Desktop, and 423 Locked', () => {
  it('loads SSH hosts, dispatches wake with auto_attach_herdr, and opens loopback-only remote desktop tunnel without exposing raw remote host', async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = []

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ url, method, body })

      if (url.endsWith('/api/v1/mira/devices/ssh-hosts') && method === 'GET') {
        return new Response(
          JSON.stringify({
            schema: 'lares.ssh_hosts.v1',
            hosts: [
              {
                host: 'gpu-studio',
                host_name: '198.51.100.42',
                user: 'yeisme',
                port: 22,
                identity_file: 'id_ed25519',
                is_wildcard: false,
                is_match_block: false,
              },
            ],
            skipped_directives: 2,
            truncated: false,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }

      if (url.endsWith('/api/v1/mira/devices/wake') && method === 'POST') {
        return new Response(
          JSON.stringify({
            schema: 'lares.remote_wake.v1',
            ok: true,
            method: 'wol',
            machine_ref: 'gpu-studio',
            bytes_sent: 102,
            detail: 'WoL magic packet sent (102 bytes); Herdr attach pending',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }

      if (url.endsWith('/api/v1/mira/devices/remote-desktop') && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            schema: 'lares.remote_desktop_tunnel.v1',
            machine_ref: 'gpu-studio',
            protocol: 'vnc',
            target_host: '127.0.0.1',
            target_port: 5900,
            local_host: '127.0.0.1',
            local_port: 15900,
            transport: 'tcp',
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        )
      }

      return new Response(JSON.stringify({ code: 'not_found', message: 'not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }) as unknown as typeof fetch

    const { container, getByTestId } = render(<MachinesWorkspace fetchImpl={mockFetch} />)

    await waitFor(() => {
      expect(getByTestId('ssh-host-gpu-studio')).toBeTruthy()
    })

    // Raw remote IP from host_name must NEVER be exposed in the UI
    expect(container.textContent).not.toContain('198.51.100.42')

    // Dispatch WoL wake with auto_attach_herdr=true
    fireEvent.change(getByTestId('wake-mac-input'), { target: { value: 'aa:bb:cc:dd:ee:ff' } })
    fireEvent.click(getByTestId('wake-submit-btn'))

    await waitFor(() => {
      expect(getByTestId('wake-result').textContent).toContain('102 bytes')
    })

    const wakeCall = requests.find((r) => r.url.endsWith('/api/v1/mira/devices/wake'))
    expect(wakeCall?.body).toMatchObject({
      machine_ref: 'gpu-studio',
      method: 'wol',
      mac_address: 'aa:bb:cc:dd:ee:ff',
      auto_attach_herdr: true,
    })

    // Open loopback-only remote desktop tunnel
    fireEvent.change(getByTestId('rd-local-port-input'), { target: { value: '15900' } })
    fireEvent.click(getByTestId('rd-submit-btn'))

    await waitFor(() => {
      expect(getByTestId('remote-desktop-tunnel-active')).toBeTruthy()
    })

    const tunnelText = getByTestId('remote-desktop-tunnel-active').textContent ?? ''
    expect(tunnelText).toContain('127.0.0.1:15900')
    expect(tunnelText).toContain('127.0.0.1:5900')
    expect(tunnelText).not.toContain('198.51.100.42')

    // Zero commercial/upsell copy
    const fullText = container.textContent ?? ''
    expect(fullText).not.toMatch(/magpie/i)
    expect(fullText).not.toMatch(/\bupgrade\b/i)
    expect(fullText).not.toMatch(/\bpricing\b/i)
  })

  it('displays explicit 423 Locked recovery banner and NEVER auto-retries a locked device', async () => {
    let fetchCount = 0
    const lockedFetch = (async () => {
      fetchCount += 1
      return new Response(
        JSON.stringify({
          code: 'device_locked',
          message: 'Device is locked by owner policy',
          recovery: 'Unlock on local desktop or run lares unlock before reconciling.',
          correlation_id: 'corr_423_locked',
        }),
        { status: 423, headers: { 'content-type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const { getByTestId } = render(<MachinesWorkspace fetchImpl={lockedFetch} />)

    await waitFor(() => {
      expect(getByTestId('device-locked-banner')).toBeTruthy()
    })

    const banner = getByTestId('device-locked-banner')
    expect(banner.textContent).toContain('423')
    expect(banner.textContent).toContain('device_locked')
    expect(banner.textContent).toContain('corr_423_locked')
    expect(banner.textContent).toContain('Unlock on local desktop')

    // Wait a tick and verify there is strictly NO automatic retry
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30))
    })
    expect(fetchCount).toBe(1)

    // Manual reconcile button triggers an explicit user-initiated request
    fireEvent.click(getByTestId('device-locked-reconcile-btn'))
    await waitFor(() => {
      expect(fetchCount).toBe(2)
    })
  })
})

describe('Lane C Polish: Quota window toggle, alert threshold, mock dataset & export', () => {
  it('serves the rich mock dataset ONLY with explicit ?mode=mock, keeps unknown-not-zero, and toggles 5h/7d/Both', async () => {
    const failFetch = (async () =>
      new Response(JSON.stringify({ code: 'control_plane_unavailable', message: 'offline' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch

    // Fail-Closed: without ?mode=mock a 503 surfaces an error and ZERO fake readings
    const live = render(<QuotaPanel fetchImpl={failFetch} search="" />)
    await waitFor(() => {
      expect(live.getByTestId('inline-error')).toBeTruthy()
    })
    expect(live.getByTestId('quota-panel').getAttribute('data-from-mock')).toBe('false')
    expect(live.getByTestId('quota-used-agy').textContent).toContain('未知')
    live.unmount()
    quotaStore.resetForTests()

    // With explicit ?mode=mock: rich dataset with measured AND unknown runtimes
    const mock = render(<QuotaPanel fetchImpl={failFetch} search="?mode=mock" nowMs={Date.parse('2026-12-11T10:00:00.000Z')} />)
    await waitFor(() => {
      expect(mock.getByTestId('quota-used-agy').textContent).toContain('62%')
    })
    expect(mock.getByTestId('quota-panel').getAttribute('data-from-mock')).toBe('true')

    // Unknown runtimes prove unknown-not-zero (never a bar, never "0%")
    for (const rt of ['codex', 'pi', 'ollama']) {
      const cell = mock.getByTestId(`quota-used-${rt}`)
      expect(cell.textContent).toContain('未知')
      expect(cell.textContent).not.toContain('0%')
      expect(cell.querySelector('[role="progressbar"]')).toBeNull()
    }
    // Kimi measured via session_counter, Gemini estimated
    expect(mock.getByTestId('quota-used-kimi').textContent).toContain('88%')
    expect(mock.getByTestId('quota-row-gemini').getAttribute('data-measurement-state')).toBe('estimated')

    // Default Both: each measured row shows a 5h AND a 7d meter
    const agyBoth = mock.getByTestId('quota-used-agy').querySelectorAll('[role="progressbar"]')
    expect(agyBoth.length).toBe(2)

    // 7d-only: only the 7d meter remains
    fireEvent.click(mock.getByTestId('quota-window-7d'))
    expect(mock.getByTestId('quota-table').getAttribute('data-window-mode')).toBe('7d')
    expect(mock.getByTestId('quota-used-agy').querySelectorAll('[role="progressbar"]').length).toBe(1)
    expect(mock.getByTestId('quota-used-agy').textContent).toContain('41%')
    expect(mock.getByTestId('quota-used-agy').textContent).not.toContain('62%')

    // 5h-only
    fireEvent.click(mock.getByTestId('quota-window-5h'))
    expect(mock.getByTestId('quota-used-agy').querySelectorAll('[role="progressbar"]').length).toBe(1)
    expect(mock.getByTestId('quota-used-agy').textContent).toContain('62%')
  })

  it('applies the 70..95% alert threshold slider (clamped to 5% steps) and flags rows at/above it', async () => {
    const failFetch = (async () =>
      new Response(JSON.stringify({ code: 'offline', message: 'offline' }), { status: 503 })) as unknown as typeof fetch
    const { getByTestId, queryByTestId } = render(
      <QuotaPanel fetchImpl={failFetch} search="?mode=mock" />,
    )
    await waitFor(() => {
      expect(getByTestId('quota-used-kimi').textContent).toContain('88%')
    })

    // Default 80%: kimi (88%) alerts, agy (62%) does not
    expect(getByTestId('quota-alert-threshold-value').textContent).toBe('80%')
    expect(getByTestId('quota-used-kimi').querySelectorAll('[data-testid="quota-alert-badge"]').length).toBeGreaterThan(0)
    expect(queryByTestId('quota-alert-count')?.textContent).toContain('1')
    expect(getByTestId('quota-used-agy').querySelector('[data-testid="quota-alert-badge"]')).toBeNull()

    // Raise to 95%: nothing alerts
    fireEvent.change(getByTestId('quota-alert-threshold'), { target: { value: '95' } })
    expect(getByTestId('quota-alert-threshold-value').textContent).toBe('95%')
    expect(queryByTestId('quota-alert-count')).toBeNull()

    // Lower to 70%: agy (62%) still fine, kimi (88%) + claude 7d (58%)... only kimi alerts
    fireEvent.change(getByTestId('quota-alert-threshold'), { target: { value: '70' } })
    expect(getByTestId('quota-alert-threshold-value').textContent).toBe('70%')

    // Clamping: 83 snaps to 85; 10 clamps to 70; 200 clamps to 95
    quotaStore.setAlertThreshold(83)
    expect(quotaStore.getSnapshot().alertThresholdPct).toBe(85)
    quotaStore.setAlertThreshold(10)
    expect(quotaStore.getSnapshot().alertThresholdPct).toBe(70)
    quotaStore.setAlertThreshold(200)
    expect(quotaStore.getSnapshot().alertThresholdPct).toBe(95)
  })

  it('exports Quota CSV/JSON with unknown rows emitted as "unknown" (never 0)', async () => {
    // jsdom has no Blob URL support: define stubs (defineProperty so a missing method is fine).
    const downloads: Array<{ name: string; content: string; mime: string }> = []
    const urlCtor = URL as unknown as Record<string, unknown>
    const hadCreate = Object.prototype.hasOwnProperty.call(urlCtor, 'createObjectURL')
    const hadRevoke = Object.prototype.hasOwnProperty.call(urlCtor, 'revokeObjectURL')
    const origCreate = urlCtor.createObjectURL as typeof URL.createObjectURL | undefined
    const origRevoke = urlCtor.revokeObjectURL as typeof URL.revokeObjectURL | undefined
    Object.defineProperty(URL, 'createObjectURL', {
      value: (blob: Blob) => {
        downloads.push({ name: 'blob', content: '', mime: blob.type })
        return 'blob:mock'
      },
      writable: true,
      configurable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', { value: () => {}, writable: true, configurable: true })
    const AnchorCtor = (window as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement }).HTMLAnchorElement
    const origClick = AnchorCtor.prototype.click
    AnchorCtor.prototype.click = function () {
      const a = this as HTMLAnchorElement
      const last = downloads[downloads.length - 1]
      if (last) last.name = a.download
    }

    try {
      const failFetch = (async () =>
        new Response(JSON.stringify({ code: 'offline', message: 'offline' }), { status: 503 })) as unknown as typeof fetch
      const { getByTestId } = render(<QuotaPanel fetchImpl={failFetch} search="?mode=mock" />)
      await waitFor(() => {
        expect(getByTestId('quota-used-kimi').textContent).toContain('88%')
      })

      fireEvent.click(getByTestId('quota-export-csv'))
      fireEvent.click(getByTestId('quota-export-json'))
      await waitFor(() => {
        expect(downloads.length).toBe(2)
      })
      expect(downloads[0]?.mime).toContain('text/csv')
      expect(downloads[1]?.mime).toContain('application/json')
      expect(downloads[0]?.name).toMatch(/^quota-both-.*\.csv$/)
      expect(downloads[1]?.name).toMatch(/^quota-both-.*\.json$/)
    } finally {
      if (hadCreate && origCreate) Object.defineProperty(URL, 'createObjectURL', { value: origCreate, writable: true, configurable: true })
      else delete urlCtor.createObjectURL
      if (hadRevoke && origRevoke) Object.defineProperty(URL, 'revokeObjectURL', { value: origRevoke, writable: true, configurable: true })
      else delete urlCtor.revokeObjectURL
      AnchorCtor.prototype.click = origClick
    }

    // Pure export builders: unknown rows never become 0
    const items = projectSevenAgentQuotaRows(buildMockQuotaSnapshot(Date.parse('2026-12-11T10:00:00.000Z')).items)
    const rows = buildQuotaExportRows(items, { windowMode: 'both', alertThresholdPct: 80 })
    const codexRows = rows.filter((r) => r.runtime === 'codex')
    expect(codexRows.length).toBe(1)
    expect(codexRows[0]?.used_pct).toBe('unknown')
    expect(codexRows[0]?.alert).toBe(false)

    const kimi5h = rows.find((r) => r.runtime === 'kimi' && r.window === '5h')
    expect(kimi5h).toMatchObject({ used_pct: 88, alert: true })

    const csv = quotaRowsToCsv(rows)
    const csvLines = csv.trim().split('\n')
    const header =
      'runtime,display_name,machine_ref,account_label,supports_native_swarm,window,used_pct,measurement_state,resets_at,today_tokens,source,alert'
    expect(csvLines[0]).toBe(header)
    const cols = header.split(',')
    const usedPctIdx = cols.indexOf('used_pct')
    const stateIdx = cols.indexOf('measurement_state')
    const alertIdx = cols.indexOf('alert')

    // Every row has the same column count as the header (no CSV shape drift)
    for (const line of csvLines.slice(1)) {
      expect(line.split(',').length).toBe(cols.length)
    }

    // Unknown runtimes: used_pct is the literal "unknown" and alert is false — NEVER a numeric 0
    for (const rt of ['codex', 'pi', 'ollama']) {
      const line = csvLines.find((l) => l.startsWith(`${rt},`))
      expect(line).toBeTruthy()
      const cells = line!.split(',')
      expect(cells[usedPctIdx]).toBe('unknown')
      expect(cells[stateIdx]).toBe('unknown')
      expect(cells[alertIdx]).toBe('false')
    }

    // A measured row keeps its real number and flags alert at/above the threshold
    const kimiLine = csvLines.find((l) => l.startsWith('kimi,') && l.includes(',5h,'))
    expect(kimiLine).toBeTruthy()
    const kimiCells = kimiLine!.split(',')
    expect(kimiCells[usedPctIdx]).toBe('88')
    expect(kimiCells[alertIdx]).toBe('true')

    const json = JSON.parse(quotaRowsToJson(rows, '2026-12-11T10:00:00.000Z'))
    expect(json.schema).toBe('lares.agent_quota_export.v1')
    expect(json.rows.length).toBe(rows.length)
  })
})

describe('Lane C Polish: Machines mock topology, copy SSH, ping, WoL hex preview, loopback quick launcher', () => {
  it('serves the 3-host mock topology only with ?mode=mock and never exposes raw remote IPs', async () => {
    const failFetch = (async () =>
      new Response(JSON.stringify({ code: 'offline', message: 'offline' }), { status: 503 })) as unknown as typeof fetch

    // Fail-Closed: no ?mode=mock -> honest error, no fake hosts
    const live = render(<MachinesWorkspace fetchImpl={failFetch} search="" />)
    await waitFor(() => {
      expect(live.getByTestId('inline-error')).toBeTruthy()
    })
    expect(live.queryByTestId('ssh-host-mac-studio-m4')).toBeNull()
    live.unmount()

    const mock = render(<MachinesWorkspace fetchImpl={failFetch} search="?mode=mock" />)
    await waitFor(() => {
      expect(mock.getByTestId('ssh-host-gpu-worker-01')).toBeTruthy()
    })
    expect(mock.getByTestId('machines-mock-badge')).toBeTruthy()
    expect(mock.getByTestId('ssh-host-mac-studio-m4')).toBeTruthy()
    expect(mock.getByTestId('ssh-host-nas-box')).toBeTruthy()
    // Raw remote addresses from host_name must never leak into the UI
    expect(mock.container.textContent).not.toContain('198.51.100.')

    // Copy SSH command: uses only safe connection metadata, never the raw host_name
    let clip = ''
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: (async (t: string) => { clip = t }) as unknown as typeof navigator.clipboard.writeText },
      configurable: true,
    })
    fireEvent.click(mock.getByTestId('ssh-copy-command-gpu-worker-01'))
    await waitFor(() => {
      expect(mock.getByTestId('ssh-copy-command-gpu-worker-01').getAttribute('data-copied')).toBe('true')
    })
    expect(clip).toBe('ssh -p 22 -i id_ed25519_gpu -J mac-studio-m4 dev@gpu-worker-01')
    expect(clip).not.toContain('198.51.100.42')

    // Latency ping: deterministic mock, honest states (gpu-worker-01 is "asleep" -> timeout)
    fireEvent.click(mock.getByTestId('ssh-ping-mac-studio-m4'))
    expect(mock.getByTestId('ssh-ping-mac-studio-m4').getAttribute('data-latency-status')).toBe('reachable')
    fireEvent.click(mock.getByTestId('ssh-ping-gpu-worker-01'))
    expect(mock.getByTestId('ssh-ping-gpu-worker-01').getAttribute('data-latency-status')).toBe('timeout')
    expect(buildSshCommand(buildMockSshHosts()[2])).not.toMatch(/198\.51\.100/)
  })

  it('previews a valid 102-byte WoL magic packet and rejects malformed MACs honestly', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ schema: 'lares.ssh_hosts.v1', hosts: [], skipped_directives: 0, truncated: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    const { getByTestId, queryByTestId } = render(<MachinesWorkspace fetchImpl={mockFetch} search="" autoFetch={false} />)

    // Type a MAC -> live hex preview appears (6 x FF + 16 x MAC = 102 bytes), with no leading '#'
    fireEvent.change(getByTestId('wake-mac-input'), { target: { value: 'aa:bb:cc:dd:ee:ff' } })
    const preview = getByTestId('wol-packet-preview')
    expect(preview.getAttribute('data-bytes')).toBe('102')
    expect(preview.textContent).toContain('FF FF FF FF FF FF')
    expect(preview.textContent).toContain('AA BB CC DD EE FF')
    expect(preview.textContent).not.toContain('#')

    // Malformed MAC -> honest invalid hint instead of a bogus packet
    fireEvent.change(getByTestId('wake-mac-input'), { target: { value: 'not-a-mac' } })
    expect(getByTestId('wol-packet-invalid')).toBeTruthy()
    expect(queryByTestId('wol-packet-preview')).toBeNull()

    // Pure helper invariants
    expect(buildWolMagicPacketHex('AA-BB-CC-DD-EE-FF')?.lines.length).toBe(7)
    expect(buildWolMagicPacketHex('00:11:22:33:44')).toBeNull()
    expect(buildWolMagicPacketHex('aabbccddeeff')?.hex.startsWith('FF FF FF FF FF FF AA BB CC DD EE FF')).toBe(true)
  })

  it('quick-launches a strictly-loopback Remote Desktop URL with a noVNC/VNC/RDP selector and copies it', async () => {
    const mockFetch = (async () =>
      new Response(JSON.stringify({ schema: 'lares.ssh_hosts.v1', hosts: [], skipped_directives: 0, truncated: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    const { getByTestId } = render(<MachinesWorkspace fetchImpl={mockFetch} search="" autoFetch={false} />)

    // No machine selected -> quick copy disabled
    expect((getByTestId('rd-quick-copy') as HTMLButtonElement).disabled).toBe(true)

    fireEvent.change(getByTestId('machine-ref-input'), { target: { value: 'mac-studio-m4' } })
    expect(getByTestId('rd-quick-url').textContent).toMatch(/^http:\/\/127\.0\.0\.1:159\d\d\/vnc\.html$/)

    // VNC -> vnc://127.0.0.1:<port>
    fireEvent.click(getByTestId('rd-quick-vnc'))
    expect(getByTestId('rd-quick-url').textContent).toMatch(/^vnc:\/\/127\.0\.0\.1:159\d\d$/)

    // RDP -> rdp://127.0.0.1:<port>
    fireEvent.click(getByTestId('rd-quick-rdp'))
    expect(getByTestId('rd-quick-url').textContent).toMatch(/^rdp:\/\/127\.0\.0\.1:159\d\d$/)

    // Copy writes exactly the loopback URL
    let clip = ''
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: (async (t: string) => { clip = t }) as unknown as typeof navigator.clipboard.writeText },
      configurable: true,
    })
    fireEvent.click(getByTestId('rd-quick-copy'))
    await waitFor(() => {
      expect(getByTestId('rd-quick-copy').getAttribute('data-copied')).toBe('true')
    })
    expect(clip).toMatch(/^rdp:\/\/127\.0\.0\.1:159\d\d$/)
    expect(clip).toContain('127.0.0.1')

    // Pure helper: loopback only, never a remote host
    expect(buildLoopbackDesktopUrl('novnc', 15901)).toBe('http://127.0.0.1:15901/vnc.html')
    expect(buildLoopbackDesktopUrl('vnc', 15902)).toBe('vnc://127.0.0.1:15902')
    expect(buildLoopbackDesktopUrl('rdp', 15903)).toBe('rdp://127.0.0.1:15903')
  })
})

