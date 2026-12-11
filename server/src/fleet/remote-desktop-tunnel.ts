/**
 * Loopback-only remote-desktop tunnel descriptors for the Mira Remote Devices picker.
 *
 * Invariant: a VNC / RDP / noVNC forward may only target 127.0.0.1 or localhost on the
 * machine that hosts the desktop. This mirrors the lares-node tunnel rule ("tunnel
 * target host must be loopback") so a compromised or mistaken descriptor can never
 * open a forward into a LAN address.
 */

export type RemoteDesktopProtocol = 'vnc' | 'rdp' | 'novnc'

export const REMOTE_DESKTOP_DEFAULT_PORTS: Record<RemoteDesktopProtocol, number> = { vnc: 5900, rdp: 3389, novnc: 6080 }

export type RemoteDesktopTunnelRequest = {
  machine_ref: string
  protocol: RemoteDesktopProtocol
  host?: string
  port?: number
  /** Local port on the hub to bind; must also be loopback. */
  local_port?: number
}

export type RemoteDesktopTunnelDescriptor = {
  schema: 'lares.remote_desktop_tunnel.v1'
  machine_ref: string
  protocol: RemoteDesktopProtocol
  target_host: '127.0.0.1'
  target_port: number
  local_host: '127.0.0.1'
  local_port: number
  /** http only for noVNC (websocket upgrade); raw TCP otherwise. */
  transport: 'tcp' | 'http_ws'
}

export type RemoteDesktopTunnelValidation =
  | { ok: true; descriptor: RemoteDesktopTunnelDescriptor }
  | { ok: false; error: 'invalid_host' | 'invalid_port' | 'invalid_protocol' | 'invalid_machine_ref'; detail: string }

/** The only two host spellings that are accepted; everything else (IPv6 ::1 included, by policy) is refused. */
export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase())
}

export function validateRemoteDesktopTunnel(req: RemoteDesktopTunnelRequest): RemoteDesktopTunnelValidation {
  if (!req.machine_ref || typeof req.machine_ref !== 'string') {
    return { ok: false, error: 'invalid_machine_ref', detail: 'machine_ref is required' }
  }
  if (!(req.protocol in REMOTE_DESKTOP_DEFAULT_PORTS)) {
    return { ok: false, error: 'invalid_protocol', detail: `unsupported protocol: ${String(req.protocol)}` }
  }
  const host = (req.host ?? '127.0.0.1').trim()
  if (!isLoopbackHost(host)) {
    return { ok: false, error: 'invalid_host', detail: `remote desktop target must be 127.0.0.1 or localhost, got ${host}` }
  }
  const port = req.port ?? REMOTE_DESKTOP_DEFAULT_PORTS[req.protocol]
  const localPort = req.local_port ?? 0
  for (const [name, p] of [['port', port], ['local_port', localPort]] as const) {
    if (!Number.isInteger(p) || p < 0 || p > 65535 || (name === 'port' && p === 0)) {
      return { ok: false, error: 'invalid_port', detail: `${name} must be an integer in 1..65535` }
    }
  }
  return {
    ok: true,
    descriptor: {
      schema: 'lares.remote_desktop_tunnel.v1',
      machine_ref: req.machine_ref,
      protocol: req.protocol,
      target_host: '127.0.0.1',
      target_port: port,
      local_host: '127.0.0.1',
      local_port: localPort,
      transport: req.protocol === 'novnc' ? 'http_ws' : 'tcp',
    },
  }
}
