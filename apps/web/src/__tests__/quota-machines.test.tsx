/// <reference types="bun" />
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS, type NativeAgentQuotaSnapshot } from '@pa/contracts'
import { QuotaPanel, quotaStore } from '../features/quota'
import { MachinesWorkspace } from '../features/machines'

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
