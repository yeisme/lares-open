// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ActionIntentItem, AgentQuestionPrompt, E2eeEnvelope } from '@pa/contracts'
import {
  MobileCompanionApp,
  ReplayWindow,
  createMobileCompanionClient,
  createMobileIdentity,
  decodeBase64,
  decryptEnvelope,
  deriveSessionKey,
  encodeBase64,
  encryptEnvelope,
  selectTransport,
  verifyTicketFingerprint,
  type MobileIdentity,
  type NeedsYouItem,
  type PairedHostSession,
  type TerminalKey,
} from '../src/index'

afterEach(() => {
  cleanup()
})

function ticketFor(host: MobileIdentity, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'assistant.pairing_ticket.v1',
    ticket_id: 'ticket-1',
    pairing_code: '482913',
    host_label: '我的 Mac',
    public_key_x25519: host.public_key_x25519,
    fingerprint_sha256: host.fingerprint_sha256,
    lan_endpoints: ['http://192.168.1.10:28878'],
    relay_url: 'wss://relay.personal-assistant.local/ws',
    status: 'pending',
    expires_at: new Date(Date.now() + 120_000).toISOString(),
    ...overrides,
  }
}

function intent(overrides: Partial<ActionIntentItem> = {}): ActionIntentItem {
  return {
    resource_id: 'intent-1',
    assistant_session_id: 'session-1',
    revision: 3,
    status: 'awaiting_approval',
    origin: 'assistant',
    effect: 'calendar.update',
    explicitness: 'explicit',
    target_owner: 'calendar',
    risk_tier: 2,
    sensitivity: 'private',
    payload_digest: 'a'.repeat(64),
    preview_title: '把周会改到周四 10:00',
    preview_summary: '日历「产品周会」时间调整',
    redacted_preview: '日历变更（已脱敏）',
    required_authentication: 'device_unlock',
    grounding_state: 'grounded',
    source_refs: [],
    idempotency_key: 'idem-1',
    correlation_id: 'corr-1',
    created_at: '2026-11-11T08:00:00.000Z',
    updated_at: '2026-11-11T08:00:00.000Z',
    ...overrides,
  }
}

function question(overrides: Partial<AgentQuestionPrompt> = {}): AgentQuestionPrompt {
  return {
    question_id: 'q-1',
    prompt: '周会改到周四还是周五？',
    redacted_prompt: 'Agent 正在等待你的选择',
    sensitivity: 'private',
    options: [
      { option_id: 'thu', label: '周四 10:00', recommended: true },
      { option_id: 'fri', label: '周五 10:00', recommended: false },
    ],
    allow_freeform: true,
    status: 'pending',
    ...overrides,
  }
}

function session(deviceRef: string, label: string): PairedHostSession {
  return {
    device_ref: deviceRef,
    host_label: label,
    transport: 'lan_direct',
    endpoint: 'http://192.168.1.10:28878',
    fingerprint_sha256: 'b'.repeat(64),
    fingerprint_verified: true,
    seq: 0,
  }
}

async function pairedClient() {
  const host = await createMobileIdentity()
  const mobile = await createMobileIdentity()
  const client = await createMobileCompanionClient({ identity: mobile })
  const paired = await client.pairHost(ticketFor(host))
  return { host, mobile, client, paired }
}

describe('WebCrypto E2EE pairing', () => {
  it('X25519 + HKDF-SHA256 + AES-256-GCM roundtrips in both directions', async () => {
    const { host, mobile, client, paired } = await pairedClient()
    expect(paired.fingerprint_verified).toBe(true)
    expect(paired.transport).toBe('lan_direct')

    const hostKey = await deriveSessionKey(host, mobile.publicKeyRaw)
    const inbound = await encryptEnvelope({
      key: hostKey,
      senderDeviceRef: paired.device_ref,
      seq: 1,
      payload: { kind: 'snapshot.delta', sessions: 3 },
    })
    expect(inbound.schema).toBe('assistant.e2ee_envelope.v1')
    await expect(client.decryptFrom(inbound)).resolves.toEqual({ kind: 'snapshot.delta', sessions: 3 })

    const sent: E2eeEnvelope[] = []
    const mobileIdentity = await createMobileIdentity()
    const sendClient = await createMobileCompanionClient({
      identity: mobileIdentity,
      openTransport: async (selection) => ({
        kind: selection.kind,
        endpoint: selection.endpoint,
        send: async (envelope) => {
          sent.push(envelope)
        },
        close: () => undefined,
      }),
    })
    await sendClient.pairHost(ticketFor(host))
    await sendClient.send({ kind: 'answer', option_id: 'thu' })
    expect(sent).toHaveLength(1)
    const hostSideKey = await deriveSessionKey(host, mobileIdentity.publicKeyRaw)
    const decoded = await decryptEnvelope({
      key: hostSideKey,
      envelope: sent[0],
      expectedSender: sendClient.deviceRef,
    })
    expect(decoded).toEqual({ kind: 'answer', option_id: 'thu' })
  })

  it('rejects a tampered ciphertext (AES-GCM authentication)', async () => {
    const { host, mobile, client, paired } = await pairedClient()
    const hostKey = await deriveSessionKey(host, mobile.publicKeyRaw)
    const envelope = await encryptEnvelope({
      key: hostKey,
      senderDeviceRef: paired.device_ref,
      seq: 1,
      payload: { ok: true },
    })
    const bytes = decodeBase64(envelope.ciphertext_b64)
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff
    const tampered = { ...envelope, ciphertext_b64: encodeBase64(bytes) }
    await expect(client.decryptFrom(tampered)).rejects.toMatchObject({ code: 'decrypt_failed' })
  })

  it('rejects replayed / stale seq values with a monotonic anti-replay window', async () => {
    const { host, mobile, client, paired } = await pairedClient()
    const hostKey = await deriveSessionKey(host, mobile.publicKeyRaw)
    const envelope = await encryptEnvelope({
      key: hostKey,
      senderDeviceRef: paired.device_ref,
      seq: 1,
      payload: { n: 1 },
    })
    await expect(client.decryptFrom(envelope)).resolves.toEqual({ n: 1 })
    await expect(client.decryptFrom(envelope)).rejects.toMatchObject({ code: 'replay_rejected' })

    const window = new ReplayWindow(4)
    expect(window.accept('host', 5)).toBe(true)
    expect(window.accept('host', 2)).toBe(true)
    expect(window.accept('host', 2)).toBe(false)
    expect(window.accept('host', 0)).toBe(false)
    expect(window.accept('host', 6)).toBe(true)
  })

  it('verifies the SHA-256 public key fingerprint and fails closed on mismatch', async () => {
    const host = await createMobileIdentity()
    const other = await createMobileIdentity()
    const good = ticketFor(host) as never
    expect(await verifyTicketFingerprint(good)).toBe(true)

    const client = await createMobileCompanionClient()
    const forged = ticketFor(host, { fingerprint_sha256: other.fingerprint_sha256 })
    await expect(client.pairHost(forged)).rejects.toMatchObject({ code: 'fingerprint_mismatch' })
    await expect(client.pairHost({ ticket_id: 'x' })).rejects.toMatchObject({ code: 'invalid_ticket' })
  })

  it('switches between multiple paired computers and keeps per-host keys', async () => {
    const hostA = await createMobileIdentity()
    const hostB = await createMobileIdentity()
    const mobile = await createMobileIdentity()
    const opened: string[] = []
    const client = await createMobileCompanionClient({
      identity: mobile,
      openTransport: async (selection) => {
        opened.push(selection.kind)
        return { kind: selection.kind, endpoint: selection.endpoint, send: async () => undefined, close: () => undefined }
      },
    })
    const a = await client.pairHost(ticketFor(hostA, { ticket_id: 'ticket-a', host_label: '办公室 Mac' }))
    const b = await client.pairHost(ticketFor(hostB, { ticket_id: 'ticket-b', host_label: '家里的 Mac' }))
    expect(client.hosts()).toHaveLength(2)
    expect(client.current()?.device_ref).toBe(b.device_ref)

    expect(client.switchHost(a.device_ref).host_label).toBe('办公室 Mac')
    expect(client.current()?.device_ref).toBe(a.device_ref)

    const keyA = await deriveSessionKey(hostA, mobile.publicKeyRaw)
    const keyB = await deriveSessionKey(hostB, mobile.publicKeyRaw)
    const forA = await client.encryptFor(a.device_ref, { to: 'a' })
    await expect(
      decryptEnvelope({ key: keyA, envelope: forA, expectedSender: client.deviceRef }),
    ).resolves.toEqual({ to: 'a' })
    await expect(
      decryptEnvelope({ key: keyB, envelope: forA, expectedSender: client.deviceRef }),
    ).rejects.toMatchObject({ code: 'decrypt_failed' })
    expect(opened).toEqual(['lan_direct', 'lan_direct'])
  })

  it('prefers LAN direct and seamlessly falls back to the E2EE relay', async () => {
    const host = await createMobileIdentity()
    const ticket = ticketFor(host)
    const reachable = await selectTransport(ticket as never, { lanReachable: async () => true })
    expect(reachable).toEqual({ kind: 'lan_direct', endpoint: 'http://192.168.1.10:28878' })
    const relayed = await selectTransport(ticket as never, { lanReachable: async () => false })
    expect(relayed).toEqual({ kind: 'e2ee_relay', endpoint: 'wss://relay.personal-assistant.local/ws' })

    const kinds: string[] = []
    const mobile = await createMobileIdentity()
    const client = await createMobileCompanionClient({
      identity: mobile,
      lanReachable: () => false,
      openTransport: async (selection) => {
        kinds.push(selection.kind)
        return selection.kind === 'e2ee_relay'
          ? { kind: selection.kind, endpoint: selection.endpoint, send: async () => undefined, close: () => undefined }
          : undefined
      },
    })
    const paired = await client.pairHost(ticket)
    expect(kinds[0]).toBe('e2ee_relay')
    expect(paired.transport).toBe('e2ee_relay')
  })
})

describe('MobileCompanionApp pocket desk', () => {
  it('pairs from a pasted ticket, shows the fingerprint badge, and switches computers in one tap', async () => {
    const host = await createMobileIdentity()
    const onPair = vi.fn(async () => session('ticket-1', '我的 Mac'))
    render(
      <MobileCompanionApp
        pairedHosts={[session('ticket-0', '旧电脑')]}
        onPair={onPair}
        onVerifyFingerprint={async () => true}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: '添加电脑' }))
    fireEvent.change(screen.getByLabelText('粘贴配对票据 JSON'), {
      target: { value: JSON.stringify(ticketFor(host)) },
    })
    await waitFor(() => expect(screen.getByTestId('fingerprint-badge')).toBeTruthy())
    expect(within(screen.getByTestId('fingerprint-badge')).getByText('指纹已验证')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '确认配对' }))
    await waitFor(() => expect(onPair).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByTestId('switch-host-ticket-1').getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(screen.getByTestId('switch-host-ticket-0'))
    expect(screen.getByTestId('switch-host-ticket-0').getAttribute('aria-pressed')).toBe('true')
  })

  it('rises reconcile -> approval -> question and submits a tapped answer option', async () => {
    const onAnswer = vi.fn()
    const items: NeedsYouItem[] = [
      {
        item_id: 'question-1',
        kind: 'question',
        title: '周会时间',
        updated_at: '2026-11-11T08:00:00.000Z',
        question: question(),
      },
      {
        item_id: 'approval-1',
        kind: 'approval',
        title: '日历变更',
        updated_at: '2026-11-11T09:00:00.000Z',
        intent: intent(),
      },
      {
        item_id: 'unknown-1',
        kind: 'reconcile_required',
        title: '发送邮件的执行结果未知',
        updated_at: '2026-11-11T07:00:00.000Z',
        intent: intent({ status: 'unknown', resource_id: 'intent-unknown' }),
      },
    ]
    const { container } = render(<MobileCompanionApp needsYou={items} onAnswer={onAnswer} />)
    const rows = [...container.querySelectorAll('li[data-testid^="needs-you-"]')]
    expect(rows.map((row) => row.getAttribute('data-kind'))).toEqual([
      'reconcile_required',
      'approval',
      'question',
    ])

    fireEvent.click(within(rows[2] as HTMLElement).getByRole('button', { name: '点按回答' }))
    fireEvent.click(screen.getByTestId('answer-option-thu'))
    expect(onAnswer).toHaveBeenCalledWith('q-1', 'thu')
  })

  it('locks Tier 2 approval when the payload digest or revision goes stale', async () => {
    const onApprove = vi.fn()
    const item: NeedsYouItem = {
      item_id: 'approval-1',
      kind: 'approval',
      title: '日历变更',
      updated_at: '2026-11-11T09:00:00.000Z',
      intent: intent(),
    }
    const { rerender } = render(<MobileCompanionApp needsYou={[item]} onApprove={onApprove} />)
    fireEvent.click(screen.getByRole('button', { name: 'Tier 2 审批' }))
    expect((screen.getByTestId('approve-intent') as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId('approve-intent'))
    expect(onApprove).toHaveBeenCalledWith(item.intent)

    rerender(
      <MobileCompanionApp
        needsYou={[{ ...item, intent: intent({ payload_digest: 'c'.repeat(64) }) }]}
        onApprove={onApprove}
      />,
    )
    expect((screen.getByTestId('approve-intent') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('approval-blocked').textContent).toContain('预览已过期')
  })

  it('blocks Tier 2 approval while the device is locked', () => {
    const item: NeedsYouItem = {
      item_id: 'approval-locked',
      kind: 'approval',
      title: '发送外部邮件',
      updated_at: '2026-11-11T09:00:00.000Z',
      intent: intent({ required_authentication: 'device_unlock' }),
    }
    render(<MobileCompanionApp needsYou={[item]} deviceLocked />)
    fireEvent.click(screen.getByRole('button', { name: 'Tier 2 审批' }))
    expect((screen.getByTestId('approve-intent') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('approval-blocked').textContent).toContain('设备已锁定')
  })

  it('exposes ONLY reconcile for unknown mutations (never a blind retry)', () => {
    const onReconcile = vi.fn()
    const items: NeedsYouItem[] = [
      {
        item_id: 'unknown-1',
        kind: 'reconcile_required',
        title: '发送邮件的执行结果未知',
        updated_at: '2026-11-11T07:00:00.000Z',
        status: 'unknown',
        intent: intent({ status: 'unknown', reconcile_outcome: undefined }),
      },
      {
        item_id: 'unknown-question',
        kind: 'question',
        title: '状态未知的回答',
        updated_at: '2026-11-11T06:00:00.000Z',
        status: 'reconcile_required',
        question: question(),
      },
    ]
    const { container } = render(<MobileCompanionApp needsYou={items} onReconcile={onReconcile} />)
    // The copy itself says "禁止重试"; what must not exist is a tappable retry control.
    expect(screen.queryByRole('button', { name: /重试|retry/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /重新提交|resubmit/i })).toBeNull()
    const rows = [...container.querySelectorAll('li[data-testid^="needs-you-"]')]
    for (const row of rows) {
      expect(within(row as HTMLElement).queryByRole('button', { name: '点按回答' })).toBeNull()
      expect(within(row as HTMLElement).queryByRole('button', { name: 'Tier 2 审批' })).toBeNull()
      expect(within(row as HTMLElement).getByRole('button', { name: '发起对账' })).toBeTruthy()
    }
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: '发起对账' }))
    expect(onReconcile).toHaveBeenCalledTimes(1)
    expect(onReconcile).toHaveBeenCalledWith(items[0])
    expect(screen.queryByTestId('approve-intent')).toBeNull()
    expect(screen.queryByTestId('answer-sheet')).toBeNull()
  })

  it('opens a reconcile-only sheet when no reconcile handler is wired', () => {
    const items: NeedsYouItem[] = [
      {
        item_id: 'unknown-2',
        kind: 'reconcile_required',
        title: '发送邮件的执行结果未知',
        updated_at: '2026-11-11T07:00:00.000Z',
        status: 'unknown',
        intent: intent({ status: 'unknown', resource_id: 'intent-unknown-2' }),
      },
    ]
    render(<MobileCompanionApp needsYou={items} />)
    fireEvent.click(screen.getByRole('button', { name: '发起对账' }))
    expect(screen.getByTestId('reconcile-sheet')).toBeTruthy()
    expect(screen.getByTestId('reconcile-intent')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /重试|retry/i })).toBeNull()
    expect(screen.queryByTestId('approve-intent')).toBeNull()
    expect(screen.queryByTestId('answer-sheet')).toBeNull()
  })

  it('flips the transcript into a phone terminal bar with tactile keys', () => {
    const onTerminalKey = vi.fn<(key: TerminalKey) => void>()
    render(
      <MobileCompanionApp
        transcript={[{ id: 'line-1', role: 'assistant', text: '已安排周会。' }]}
        onTerminalKey={onTerminalKey}
      />,
    )
    expect(screen.getByTestId('transcript').textContent).toContain('已安排周会。')
    fireEvent.click(screen.getByTestId('view-terminal'))
    expect(screen.queryByTestId('transcript')).toBeNull()
    for (const key of ['esc', 'ctrl_c', 'tab', 'left', 'up', 'down', 'right'] as const) {
      fireEvent.click(screen.getByTestId(`terminal-key-${key}`))
    }
    expect(onTerminalKey.mock.calls.map(([key]) => key)).toEqual(['esc', 'ctrl_c', 'tab', 'left', 'up', 'down', 'right'])
    fireEvent.click(screen.getByTestId('view-transcript'))
    expect(screen.getByTestId('transcript').textContent).toContain('已安排周会。')
  })

  it('renders English labels when language is en', () => {
    const items: NeedsYouItem[] = [
      { item_id: 'u1', kind: 'reconcile_required', title: 'Unknown send', updated_at: '2026-11-11T07:00:00.000Z', status: 'unknown' },
    ]
    render(<MobileCompanionApp language="en" needsYou={items} />)
    expect(screen.getByText('My Assistant · Pocket Desk')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Reconcile' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /retry|resubmit/i })).toBeNull()
  })
})
