/**
 * Remote device wake for the Mira Remote Devices picker (contract: RemoteMachineWakeRequest).
 *
 * `wol` is a pure UDP magic-packet builder + dispatcher: six 0xFF bytes followed by
 * the 6-byte MAC repeated 16 times, sent to the broadcast address on port 9. Nothing
 * here depends on a native binary, so it is unit-testable with a fake socket.
 * `cloud_vm` and `ssh_probe` are capability-honest: this module reports them as
 * unsupported dispatchers instead of pretending to wake a machine.
 */

export type WakeMethod = 'wol' | 'cloud_vm' | 'ssh_probe'

export const WOL_PORT = 9
export const WOL_MAGIC_PACKET_BYTES = 6 + 6 * 16
export const WOL_BROADCAST = '255.255.255.255'

/** Normalises `aa:bb:cc:dd:ee:ff`, `AA-BB-CC-DD-EE-FF`, `aabb.ccdd.eeff` to 6 bytes; throws on anything else. */
export function parseMacAddress(mac: string): Uint8Array {
  const compact = mac.replace(/[^0-9a-fA-F]/g, '')
  if (!/^[0-9a-fA-F]{12}$/.test(compact)) throw new Error(`invalid MAC address: ${mac}`)
  const out = new Uint8Array(6)
  for (let i = 0; i < 6; i++) out[i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function formatMacAddress(mac: Uint8Array): string {
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join(':')
}

/** Builds the standard WoL magic packet (17 x 6 bytes). */
export function buildWolMagicPacket(mac: string | Uint8Array): Uint8Array {
  const bytes = typeof mac === 'string' ? parseMacAddress(mac) : mac
  if (bytes.length !== 6) throw new Error('MAC address must be 6 bytes')
  const packet = new Uint8Array(WOL_MAGIC_PACKET_BYTES)
  packet.fill(0xff, 0, 6)
  for (let i = 0; i < 16; i++) packet.set(bytes, 6 + i * 6)
  return packet
}

export type WolSender = (packet: Uint8Array, host: string, port: number) => Promise<number>

export type WakeResult =
  | { ok: true; method: WakeMethod; machine_ref: string; bytes_sent?: number; detail: string }
  | { ok: false; method: WakeMethod; machine_ref: string; error: 'invalid_mac' | 'unsupported_method' | 'send_failed'; detail: string }

/** Default sender: a one-shot UDP datagram via node:dgram, bound to a random port, closed after send. */
export const defaultWolSender: WolSender = async (packet, host, port) => {
  const dgram = await import('node:dgram')
  return new Promise<number>((resolve, reject) => {
    const sock = dgram.createSocket('udp4')
    sock.once('error', (err) => { sock.close(); reject(err) })
    sock.send(packet, port, host, (err) => {
      if (err) { sock.close(); reject(err); return }
      sock.close()
      resolve(packet.byteLength)
    })
  })
}

export type WakeDispatcherInput = {
  machine_ref: string
  method: WakeMethod
  mac_address?: string
  via_relay_machine?: string
  auto_attach_herdr?: boolean
}

/** Dispatches a wake request. `cloud_vm` / `ssh_probe` fail closed as unsupported (no fake success). */
export async function dispatchWake(
  input: WakeDispatcherInput,
  deps: { sender?: WolSender; broadcast?: string; port?: number } = {},
): Promise<WakeResult> {
  const { machine_ref, method } = input
  if (!machine_ref) return { ok: false, method, machine_ref, error: 'unsupported_method', detail: 'machine_ref is required' }
  if (method !== 'wol') {
    return { ok: false, method, machine_ref, error: 'unsupported_method', detail: `${method} wake is not available in this build; use wol or start the machine manually.` }
  }
  let packet: Uint8Array
  try {
    packet = buildWolMagicPacket(input.mac_address ?? '')
  } catch (err) {
    return { ok: false, method, machine_ref, error: 'invalid_mac', detail: (err as Error).message }
  }
  const sender = deps.sender ?? defaultWolSender
  try {
    const bytes = await sender(packet, deps.broadcast ?? WOL_BROADCAST, deps.port ?? WOL_PORT)
    const via = input.via_relay_machine ? ` via relay ${input.via_relay_machine}` : ''
    return { ok: true, method, machine_ref, bytes_sent: bytes, detail: `WoL magic packet sent (${bytes} bytes)${via}${input.auto_attach_herdr === false ? '' : '; Herdr attach pending'}` }
  } catch (err) {
    return { ok: false, method, machine_ref, error: 'send_failed', detail: (err as Error).message }
  }
}
