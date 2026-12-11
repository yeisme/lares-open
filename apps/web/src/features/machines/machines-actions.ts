import type { SshHostEntry } from './MachinePicker'

/**
 * Explicit-mock SSH host topology. Only ever served when the URL carries ?mode=mock.
 * `host_name` values are documentation-range placeholders and are NEVER rendered raw.
 */
export function buildMockSshHosts(): SshHostEntry[] {
  return [
    {
      host: 'mac-studio-m4',
      host_name: '198.51.100.21',
      user: 'yeisme',
      port: 22,
      identity_file: 'id_ed25519_macstudio',
      is_wildcard: false,
      is_match_block: false,
    },
    {
      host: 'nas-box',
      host_name: '198.51.100.10',
      user: 'admin',
      port: 2222,
      identity_file: 'id_ed25519',
      is_wildcard: false,
      is_match_block: false,
    },
    {
      host: 'gpu-worker-01',
      host_name: '198.51.100.42',
      user: 'dev',
      port: 22,
      identity_file: 'id_ed25519_gpu',
      proxy_jump: 'mac-studio-m4',
      is_wildcard: false,
      is_match_block: false,
    },
  ]
}

/** Builds the exact \`ssh\` invocation for a host entry using only safe connection metadata. */
export function buildSshCommand(entry: SshHostEntry): string {
  const parts: string[] = ['ssh']
  if (entry.port) parts.push('-p', String(entry.port))
  if (entry.identity_file) parts.push('-i', entry.identity_file)
  if (entry.proxy_jump) parts.push('-J', entry.proxy_jump)
  parts.push(entry.user ? `${entry.user}@${entry.host}` : entry.host)
  return parts.join(' ')
}

/** Copies text via the Async Clipboard API with a legacy `execCommand` fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to legacy path
  }
  try {
    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = document.execCommand?.('copy') ?? false
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export interface LatencyProbeResult {
  host: string
  latency_ms: number
  status: 'reachable' | 'slow' | 'timeout'
  probed_at: string
}

/**
 * Deterministic mock latency probe (no network). Latency is derived from a stable hash of the
 * host alias so repeated clicks are consistent per host, with a small deterministic jitter.
 * Marks > 300ms as slow and a fixed "asleep" host as timeout to demonstrate honest states.
 */
export function probeMockLatency(host: string, nowMs = Date.now()): LatencyProbeResult {
  const SLEEPING = new Set(['gpu-worker-01'])
  let hash = 0
  for (const ch of host) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const base = 12 + (hash % 70)
  const jitter = Math.floor((nowMs % 1000) / 250) * 3
  const latency_ms = base + jitter
  const status: LatencyProbeResult['status'] = SLEEPING.has(host)
    ? 'timeout'
    : latency_ms > 300
      ? 'slow'
      : 'reachable'
  return { host, latency_ms: status === 'timeout' ? 0 : latency_ms, status, probed_at: new Date(nowMs).toISOString() }
}

/** Normalizes any MAC-like input into 6 lowercase hex octets, or null when invalid. */
export function normalizeMacAddress(input: string): string[] | null {
  const clean = input.replace(/[^0-9a-fA-F]/g, '')
  if (clean.length !== 12) return null
  const octets: string[] = []
  for (let i = 0; i < 12; i += 2) octets.push(clean.slice(i, i + 2).toLowerCase())
  return octets
}

/**
 * Builds the 102-byte WoL magic packet as upper-case hex bytes (6×0xFF + 16×MAC) and formats it
 * 16 bytes per line. Returns null for an invalid MAC. No leading `#` so it can never be mistaken
 * for (or flagged as) a hardcoded hex color by the UI token gate.
 */
export function buildWolMagicPacketHex(macAddress: string): { bytes: number; hex: string; lines: string[] } | null {
  const octets = normalizeMacAddress(macAddress)
  if (!octets) return null
  const packet: string[] = []
  for (let i = 0; i < 6; i += 1) packet.push('FF')
  for (let i = 0; i < 16; i += 1) packet.push(...octets.map((o) => o.toUpperCase()))
  const lines: string[] = []
  for (let i = 0; i < packet.length; i += 16) lines.push(packet.slice(i, i + 16).join(' '))
  return { bytes: packet.length, hex: packet.join(' '), lines }
}

export type RemoteDesktopQuickProtocol = 'novnc' | 'vnc' | 'rdp'

export const REMOTE_DESKTOP_QUICK_DEFAULTS: Record<
  RemoteDesktopQuickProtocol,
  { port: number; suffix: string; urlScheme: 'http' | 'vnc' | 'rdp' }
> = {
  novnc: { port: 6080, suffix: '/vnc.html', urlScheme: 'http' },
  vnc: { port: 5900, suffix: '', urlScheme: 'vnc' },
  rdp: { port: 3389, suffix: '', urlScheme: 'rdp' },
}

/** Local loopback URL for a quick-launched tunnel. Strictly 127.0.0.1 — never a remote host. */
export function buildLoopbackDesktopUrl(protocol: RemoteDesktopQuickProtocol, localPort: number): string {
  const spec = REMOTE_DESKTOP_QUICK_DEFAULTS[protocol]
  return `${spec.urlScheme}://127.0.0.1:${localPort}${spec.suffix}`
}

/** Stable deterministic mock local loopback port for a host+protocol pair (15900..15999). */
export function mockLoopbackPort(host: string, protocol: RemoteDesktopQuickProtocol): number {
  let hash = 7
  for (const ch of `${host}:${protocol}`) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0
  return 15900 + (hash % 100)
}
