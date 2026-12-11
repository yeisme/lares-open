import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildWolMagicPacket, dispatchWake, parseMacAddress, formatMacAddress } from './device-wake.js'
import { validateRemoteDesktopTunnel } from './remote-desktop-tunnel.js'
import { parseSshConfig, connectableHosts, tokenize, splitDirective } from './ssh-config-parser.js'
import { parseHerdrTranscript, stripAnsi, parseNumberedPrompt } from './herdr-transcript-parser.js'
import { projectNativeAgentQuota, measurementStateOf, AGENT_QUOTA_SCHEMA } from './quota.js'
import { NativeAgentQuotaSnapshotSchema, AGENT_RUNTIME_IDS } from '../../../packages/contracts/src/mira-orchestration.js'

describe('device-wake', () => {
  test('builds a standard 102-byte WoL magic packet', () => {
    const pkt = buildWolMagicPacket('AA:BB:CC:DD:EE:FF')
    expect(pkt.byteLength).toBe(102)
    expect([...pkt.slice(0, 6)]).toEqual([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    expect([...pkt.slice(6, 12)]).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
    expect([...pkt.slice(96)]).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
    for (const mac of ['aa-bb-cc-dd-ee-ff', 'aabb.ccdd.eeff', 'AA BB CC DD EE FF']) expect([...buildWolMagicPacket(mac)]).toEqual([...pkt])
    expect(formatMacAddress(parseMacAddress('aabbccddeeff'))).toBe('aa:bb:cc:dd:ee:ff')
  })
  test('rejects malformed MACs', () => {
    for (const bad of ['', 'aa:bb', 'zz:bb:cc:dd:ee:ff', 'aa:bb:cc:dd:ee:ff:00', 'abc']) expect(() => buildWolMagicPacket(bad)).toThrow(/invalid MAC/)
  })
  test('dispatchWake sends via the injected sender and reports honestly', async () => {
    const sent: Array<{ host: string; port: number; bytes: number }> = []
    const sender = async (p: Uint8Array, host: string, port: number) => { sent.push({ host, port, bytes: p.byteLength }); return p.byteLength }
    const ok = await dispatchWake({ machine_ref: 'mac-1', method: 'wol', mac_address: '10:20:30:40:50:60', via_relay_machine: 'relay' }, { sender })
    expect(ok).toMatchObject({ ok: true, method: 'wol', machine_ref: 'mac-1', bytes_sent: 102 })
    expect(ok.ok && ok.detail).toContain('via relay relay')
    expect(sent).toEqual([{ host: '255.255.255.255', port: 9, bytes: 102 }])
    const custom = await dispatchWake({ machine_ref: 'm', method: 'wol', mac_address: '10:20:30:40:50:60' }, { sender, broadcast: '10.0.0.255', port: 7 })
    expect(custom.ok && custom.bytes_sent).toBe(102)
    expect(sent.at(-1)).toEqual({ host: '10.0.0.255', port: 7, bytes: 102 })
  })
  test('fail-closed: unsupported methods and bad MACs never report success', async () => {
    let called = 0
    const sender = async (p: Uint8Array) => { called++; return p.byteLength }
    for (const method of ['cloud_vm', 'ssh_probe'] as const) {
      const r = await dispatchWake({ machine_ref: 'm', method, mac_address: '10:20:30:40:50:60' }, { sender })
      expect(r).toMatchObject({ ok: false, error: 'unsupported_method' })
    }
    expect(await dispatchWake({ machine_ref: 'm', method: 'wol', mac_address: 'nope' }, { sender })).toMatchObject({ ok: false, error: 'invalid_mac' })
    expect(await dispatchWake({ machine_ref: '', method: 'wol', mac_address: '10:20:30:40:50:60' }, { sender })).toMatchObject({ ok: false })
    expect(called).toBe(0)
    const failed = await dispatchWake({ machine_ref: 'm', method: 'wol', mac_address: '10:20:30:40:50:60' }, { sender: async () => { throw new Error('net down') } })
    expect(failed).toMatchObject({ ok: false, error: 'send_failed', detail: 'net down' })
  })
})

describe('remote-desktop-tunnel', () => {
  test('accepts loopback only and fills protocol defaults', () => {
    const v = validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'vnc' })
    expect(v.ok && v.descriptor).toEqual({ schema: 'lares.remote_desktop_tunnel.v1', machine_ref: 'm', protocol: 'vnc', target_host: '127.0.0.1', target_port: 5900, local_host: '127.0.0.1', local_port: 0, transport: 'tcp' })
    expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'rdp', host: 'localhost' })).toMatchObject({ ok: true })
    const rdp = validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'rdp', host: 'LOCALHOST ' })
    expect(rdp.ok && rdp.descriptor.target_port).toBe(3389)
    const novnc = validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'novnc' })
    expect(novnc.ok && novnc.descriptor.transport).toBe('http_ws')
  })
  test('refuses non-loopback hosts, bad ports and unknown protocols', () => {
    for (const host of ['192.168.1.10', '10.0.0.5', '::1', '0.0.0.0', 'example.com', '127.0.0.2', '127.0.0.1.evil.com']) {
      expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'vnc', host })).toMatchObject({ ok: false, error: 'invalid_host' })
    }
    expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'vnc', port: 0 })).toMatchObject({ ok: false, error: 'invalid_port' })
    expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'vnc', port: 70000 })).toMatchObject({ ok: false, error: 'invalid_port' })
    expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'vnc', port: 1.5 })).toMatchObject({ ok: false, error: 'invalid_port' })
    expect(validateRemoteDesktopTunnel({ machine_ref: 'm', protocol: 'x11' as never })).toMatchObject({ ok: false, error: 'invalid_protocol' })
    expect(validateRemoteDesktopTunnel({ machine_ref: '', protocol: 'vnc' })).toMatchObject({ ok: false, error: 'invalid_machine_ref' })
  })
})

describe('ssh-config-parser', () => {
  const sample = `# comment
Host box
  HostName 10.0.0.2
  User alice
  Port 2222
  IdentityFile ~/.ssh/id_ed25519_work
  IdentityFile ~/.ssh/id_rsa_second
  ServerAliveInterval 30
  SetEnv TOKEN=secret-value
  ProxyJump bastion

Host bastion
  HostName bastion.example.com
  User bob
  IdentityFile "~/.ssh/id_ed25519"
  CertificateFile ~/.ssh/id_ed25519-cert.pub

Host *.prod
  User deploy

Match host "db-*" user root
  IdentityFile ~/.ssh/root_key

Include ~/.ssh/work_config
HostName ignored-global.example.com
`
  test('extracts connection metadata only, never paths or secrets', () => {
    const r = parseSshConfig(sample)
    const box = r.hosts.find((h) => h.host === 'box')!
    expect(box).toEqual({ host: 'box', host_name: '10.0.0.2', user: 'alice', port: 2222, identity_file: 'id_ed25519_work', proxy_jump: 'bastion', is_wildcard: false, is_match_block: false })
    const bastion = r.hosts.find((h) => h.host === 'bastion')!
    expect(bastion.identity_file).toBe('id_ed25519')
    expect(bastion.user).toBe('bob')
    const prod = r.hosts.find((h) => h.host === '*.prod')!
    expect(prod.is_wildcard).toBe(true)
    expect(prod.user).toBe('deploy')
    expect(r.hosts.some((h) => h.host.startsWith('db-*'))).toBe(false) // Match block swallowed
    expect(r.hosts.find((h) => h.host === 'box')?.host).not.toBe('ignored-global.example.com')
    const json = JSON.stringify(r)
    expect(json).not.toContain('secret-value')
    expect(json).not.toContain('~/.ssh')
    expect(json).not.toContain('cert')
    expect(r.skipped_directives).toBeGreaterThan(0)
    expect(r.truncated).toBe(false)
    expect(connectableHosts(r).map((h) => h.host)).toEqual(['box', 'bastion'])
  })
  test('handles Key=Value, quoted values, CRLF, empty and oversized input', () => {
    const r = parseSshConfig('Host=x\r\n  User="y z"\r\n  Port=2200\r\n')
    expect(r.hosts).toEqual([{ host: 'x', user: 'y z', port: 2200, is_wildcard: false, is_match_block: false }])
    expect(parseSshConfig('').hosts).toEqual([])
    expect(parseSshConfig('# only a comment').hosts).toEqual([])
    expect(parseSshConfig('Host a\n  Port notaport\n').hosts[0]?.port).toBeUndefined()
    const big = 'Host h\n  User u\n' + 'x'.repeat(300 * 1024)
    expect(parseSshConfig(big).truncated).toBe(true)
    expect(tokenize('  IdentityFile "~/.ssh/id key" # trail')).toEqual(['IdentityFile', '~/.ssh/id key'])
    expect(splitDirective(['Port=22'])).toEqual({ key: 'Port', value: '22' })
    expect(splitDirective(['Host', 'a', 'b'])).toEqual({ key: 'Host', value: 'a b' })
  })
})

describe('herdr-transcript-parser', () => {
  const raw = [
    '\x1b[32m● Bash(git status --short)\x1b[0m (exit 0)',
    'Read(src/app.ts)',
    'Edit(src/app.ts)',
    'Do you want to proceed?',
    '❯ 1. Yes',
    '  2. No',
    '  3. Always',
    'Esc to cancel',
    'I updated the file and ran the tests.',
    '❯ please also run typecheck',
  ].join('\n')
  test('projects clean steps, keeps raw untouched, and keeps Flip-to-Terminal intact', () => {
    const t = parseHerdrTranscript(raw, 'pane-7')
    expect(t.schema).toBe('lares.herdr_transcript.v1')
    expect(t.pane_ref).toBe('pane-7')
    expect(t.raw).toBe(raw)
    const kinds = t.steps.map((s) => s.kind)
    expect(kinds).toEqual(['command', 'read_files', 'edited_files', 'cli_prompt', 'message', 'message'])
    const cmd = t.steps[0]!
    expect(cmd.command).toBe('git status --short')
    expect(cmd.exit_code).toBe(0)
    expect(t.steps[1]!.files).toEqual(['src/app.ts'])
    expect(t.steps[2]!.kind).toBe('edited_files')
    const prompt = t.steps[3]!
    expect(prompt.kind).toBe('cli_prompt')
    expect(prompt.prompt!.options).toEqual(['Yes', 'No', 'Always'])
    expect(prompt.prompt!.default_index).toBe(0)
    expect(prompt.prompt!.pane_ref).toBe('pane-7')
    expect(prompt.detail).toBe('1. Yes\n2. No\n3. Always')
    expect(t.awaiting_input).toBe(false) // a later message closed the prompt turn
    for (const s of t.steps) expect(s.span.end).toBeGreaterThan(s.span.start)
    expect(stripAnsi('\x1b[31mred\x1b[0m')).toBe('red')
  })
  test('an open trailing prompt sets awaiting_input and exposes active_prompt', () => {
    const t = parseHerdrTranscript('Working...\nAllow this command?\n1. Allow\n2. Deny\n', 'p')
    expect(t.awaiting_input).toBe(true)
    expect(t.active_prompt?.options).toEqual(['Allow', 'Deny'])
    expect(t.steps.at(-1)?.kind).toBe('cli_prompt')
  })
  test('parseNumberedPrompt detects the Bash command and default marker', () => {
    const r = parseNumberedPrompt(['Bash command: go test ./...', 'Do you want to run this command?', '1. Yes', '❯ 2. Yes, and do not ask again', '3. No', 'Esc'], 'pane', 1)
    expect(r?.prompt.command).toBe('Bash command: go test ./...')
    expect(r?.prompt.kind).toBe('Bash command')
    expect(r?.prompt.default_index).toBe(1)
    expect(r?.prompt.title).toBe('Do you want to run this command?')
    expect(parseNumberedPrompt(['nothing numbered here'], 'p', 1)).toBeUndefined()
  })
  test('clamps oversized raw buffers and validates against the contract', () => {
    const big = 'x'.repeat((1 << 20) + 10)
    const t = parseHerdrTranscript(big, 'p')
    expect(Buffer.byteLength(t.raw, 'utf8')).toBeLessThanOrEqual(1 << 20)
    expect((t as { raw_truncated?: boolean }).raw_truncated).toBe(true)
    expect(t.raw.length).toBeLessThan(big.length)
  })
})

describe('fleet quota: pure 7-agent native quota', () => {
  const rows = [
    { runtime: 'claude_code', status: 'active', account_label: 'claude_code@abcd', window_5h_pct: 40, window_7d_pct: 10, reset_at: '2026-12-10T14:00:00Z', primary_used_pct: 40, primary_window_label: '5h window', source: 'native_probe', tokens_used: 1234 },
    { runtime: 'codex', status: 'active', window_5h_pct: 77.5, primary_used_pct: 77.5, reset_at: '2026-12-10T15:00:00Z', source: 'native_probe' },
    { runtime: 'ollama', status: 'idle', source: 'local_runtime', primary_window_label: 'local' },
    { runtime: 'nope', status: 'active' }, // unknown runtime is dropped, never crashes
  ]
  test('always returns exactly 7 items in contract order and validates against the frozen schema', () => {
    const snap = projectNativeAgentQuota({ items: rows }, { machineRef: 'hub', generatedAt: '2026-12-10T12:00:00.000Z' })
    expect(snap.schema).toBe(AGENT_QUOTA_SCHEMA)
    expect(snap.generated_at).toBe('2026-12-10T12:00:00.000Z')
    expect(snap.items.map((i) => i.runtime)).toEqual([...AGENT_RUNTIME_IDS])
    expect(() => NativeAgentQuotaSnapshotSchema.parse(snap)).not.toThrow()
    const by = Object.fromEntries(snap.items.map((i) => [i.runtime, i]))
    expect(by.claude_code).toMatchObject({ primary_used_pct: 40, resets_at: '2026-12-10T14:00:00Z', today_tokens: 1234, supports_swarm: false, display_name: 'Claude Code' })
    expect(by.codex).toMatchObject({ primary_used_pct: 77.5, secondary_summary: '7d window not reported' })
    expect(by.agy).toMatchObject({ supports_swarm: true, primary_used_pct: 0 })
    expect(by.kimi.supports_swarm).toBe(true)
    expect(by.ollama).toMatchObject({ source: 'local_runtime', primary_window_label: 'local' })
    for (const r of ['gemini', 'pi'] as const) expect(by[r]).toMatchObject({ primary_used_pct: 0, supports_swarm: false, machine_ref: 'hub' })
    expect(JSON.stringify(snap).toLowerCase()).not.toContain('magpie')
  })
  test('unknown-not-zero: only a real reading is measured; missing windows are unknown, never a fake 0%', () => {
    const snap = projectNativeAgentQuota({ items: rows }, { machineRef: 'hub', generatedAt: '2026-12-10T12:00:00.000Z' })
    const state = Object.fromEntries(snap.items.map((i) => [i.runtime, i.measurement_state]))
    // A row that reported a live window is measured.
    expect(state.claude_code).toBe('measured')
    expect(state.codex).toBe('measured')
    // Rows with no reading, an idle local runtime, or no row at all are unknown.
    expect(state.ollama).toBe('unknown')
    for (const r of ['agy', 'kimi', 'gemini', 'pi'] as const) {
      expect(state[r]).toBe('unknown')
      expect(snap.items.find((i) => i.runtime === r)!.primary_used_pct).toBe(0) // still a number for old consumers
    }
    // Every one of the 7 items carries the field.
    expect(snap.items.every((i) => ['measured', 'estimated', 'unknown'].includes(i.measurement_state))).toBe(true)
  })
  test('a session-counter percentage is estimated, and a measured claim without a number fails closed to unknown', () => {
    expect(measurementStateOf(undefined)).toBe('unknown')
    expect(measurementStateOf({ runtime: 'codex' })).toBe('unknown')
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: NaN })).toBe('unknown')
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: null as unknown as number })).toBe('unknown')
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: 0 })).toBe('measured') // a real 0% reading is measured
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: 40, source: 'native_probe' })).toBe('measured')
    expect(measurementStateOf({ runtime: 'pi', primary_used_pct: 12, source: 'session_counter' })).toBe('estimated')
    // The node hint can only narrow measured -> estimated, never manufacture a measurement.
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: 40, measurement_state: 'estimated' })).toBe('estimated')
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: 40, measurement_state: 'measured' })).toBe('measured')
    expect(measurementStateOf({ runtime: 'codex', measurement_state: 'measured' })).toBe('unknown')
    expect(measurementStateOf({ runtime: 'codex', primary_used_pct: undefined, measurement_state: 'estimated' })).toBe('unknown')
    // And the projector agrees with the classifier for the same row.
    const pi = projectNativeAgentQuota([{ runtime: 'pi', primary_used_pct: 12, source: 'session_counter' }]).items.find((i) => i.runtime === 'pi')!
    expect(pi).toMatchObject({ primary_used_pct: 12, measurement_state: 'estimated', source: 'session_counter' })
    const bogus = projectNativeAgentQuota([{ runtime: 'kimi', primary_used_pct: 30, measurement_state: 'measured' }, { runtime: 'agy', measurement_state: 'measured' }]).items
    expect(bogus.find((i) => i.runtime === 'kimi')!.measurement_state).toBe('measured')
    expect(bogus.find((i) => i.runtime === 'agy')!.measurement_state).toBe('unknown')
  })
  test('accepts a bare array, clamps percentages, and fills honest display names', () => {
    const snap = projectNativeAgentQuota([{ runtime: 'gemini', window_5h_pct: 140, window_7d_pct: -3, source: 'weird' }], { machineRef: 'm' })
    const g = snap.items.find((i) => i.runtime === 'gemini')!
    expect(g.primary_used_pct).toBe(0)
    expect(g.source).toBe('native_probe')
    expect(g.display_name).toBe('Gemini CLI')
    expect(projectNativeAgentQuota(undefined).items).toHaveLength(7)
    expect(projectNativeAgentQuota('garbage').items).toHaveLength(7)
  })
})
