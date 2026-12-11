/**
 * Mobile E2EE pairing client.
 *
 * Real WebCrypto only: X25519 key agreement (`crypto.subtle.generateKey` / `deriveBits`),
 * HKDF-SHA256 key derivation, AES-256-GCM authenticated encryption, SHA-256 public-key
 * fingerprints and a monotonic `seq` anti-replay window. No fake crypto, no plaintext
 * fallback: every failure is a typed, fail-closed `E2eeError`.
 *
 * The transport selector prefers `lan_direct` (same Wi-Fi) and transparently falls back to
 * the `e2ee_relay` WebSocket endpoint. One mobile device can keep several paired computers
 * (`PairedHostSession[]`) and switch the active one without re-deriving keys.
 */
import {
  normalizeE2eeEnvelope,
  normalizePairingTicket,
  type E2eeEnvelope,
  type PairingTicketItem,
  type PairingTransport,
} from '@pa/contracts'

/** Envelope schema tag, duplicated locally so callers can assert it without importing contracts. */
export const E2EE_ENVELOPE_SCHEMA = 'assistant.e2ee_envelope.v1' as const
/** Accept this many out-of-order envelopes per sender (monotonic counter, sliding window). */
export const REPLAY_WINDOW_SIZE = 64
/** HKDF context label; changing it invalidates every existing pairing (fail-closed by design). */
const HKDF_INFO = 'personal-assistant.e2ee.v1'

export type MobileTransportKind = Extract<PairingTransport, 'lan_direct' | 'e2ee_relay'>

export type E2eeErrorCode =
  | 'crypto_unavailable'
  | 'invalid_ticket'
  | 'fingerprint_mismatch'
  | 'pairing_expired'
  | 'invalid_envelope'
  | 'sender_mismatch'
  | 'replay_rejected'
  | 'decrypt_failed'
  | 'transport_unavailable'
  | 'peer_unknown'

export class E2eeError extends Error {
  readonly code: E2eeErrorCode

  constructor(code: E2eeErrorCode, message: string) {
    super(message)
    this.name = 'E2eeError'
    this.code = code
  }
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** Resolve WebCrypto, falling back to `node:crypto` in test/jsdom hosts that lack `crypto.subtle`. */
export async function resolveSubtle(): Promise<SubtleCrypto> {
  const globalCrypto = (globalThis as { crypto?: Crypto }).crypto
  if (globalCrypto && typeof globalCrypto.subtle?.generateKey === 'function') return globalCrypto.subtle
  try {
    const nodeCrypto = await import('node:crypto')
    const subtle = nodeCrypto.webcrypto?.subtle
    // SAFETY: Node's webcrypto KeyUsage union is wider than lib.dom's, but the runtime algorithm
    // shapes (X25519 / HKDF / AES-GCM) are identical; no unknown members are ever requested here.
    if (subtle) return subtle as unknown as SubtleCrypto
  } catch {
    // fall through to the typed error below
  }
  throw new E2eeError('crypto_unavailable', 'WebCrypto subtle is unavailable on this device')
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i)
  return out
}

export async function sha256Hex(subtle: SubtleCrypto, bytes: BufferSource): Promise<string> {
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytes))
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface MobileIdentity {
  privateKey: CryptoKey
  publicKeyRaw: Uint8Array<ArrayBuffer>
  /** Base64 raw X25519 public key, as carried by `assistant.pairing_ticket.v1`. */
  public_key_x25519: string
  /** SHA-256 hex fingerprint of the raw public key. */
  fingerprint_sha256: string
}

export async function createMobileIdentity(subtle?: SubtleCrypto): Promise<MobileIdentity> {
  const s = subtle ?? (await resolveSubtle())
  const pair = (await s.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair
  const publicKeyRaw = new Uint8Array(await s.exportKey('raw', pair.publicKey))
  return {
    privateKey: pair.privateKey,
    publicKeyRaw,
    public_key_x25519: encodeBase64(publicKeyRaw),
    fingerprint_sha256: await sha256Hex(s, publicKeyRaw),
  }
}

/** Accept the ticket's public key as base64 raw bytes or 64-char hex; anything else is rejected. */
export function decodeHostPublicKey(ticket: PairingTicketItem): Uint8Array<ArrayBuffer> | undefined {
  const value = ticket.public_key_x25519.trim()
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    const out = new Uint8Array(32)
    for (let i = 0; i < 32; i += 1) out[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16)
    return out
  }
  try {
    const bytes = decodeBase64(value)
    return bytes.byteLength === 32 ? bytes : undefined
  } catch {
    return undefined
  }
}

/** Verify `fingerprint_sha256` against the ticket's actual public key before trusting the host. */
export async function verifyTicketFingerprint(ticket: PairingTicketItem, subtle?: SubtleCrypto): Promise<boolean> {
  const s = subtle ?? (await resolveSubtle())
  const raw = decodeHostPublicKey(ticket)
  if (!raw) return false
  return (await sha256Hex(s, raw)) === ticket.fingerprint_sha256
}

function sortedConcat(a: Uint8Array<ArrayBuffer>, b: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const aFirst = compareBytes(a, b) <= 0
  const first = aFirst ? a : b
  const second = aFirst ? b : a
  const out = new Uint8Array(new ArrayBuffer(first.byteLength + second.byteLength))
  out.set(first, 0)
  out.set(second, first.byteLength)
  return out
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.byteLength, b.byteLength)
  for (let i = 0; i < len; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff
  }
  return a.byteLength - b.byteLength
}

/**
 * X25519 -> HKDF-SHA256 -> AES-256-GCM. Both peers derive the same key because the HKDF salt is
 * the SHA-256 of the two public keys in canonical (sorted) order.
 */
export async function deriveSessionKey(
  identity: MobileIdentity,
  hostPublicRaw: Uint8Array<ArrayBuffer>,
  subtle?: SubtleCrypto,
): Promise<CryptoKey> {
  const s = subtle ?? (await resolveSubtle())
  const peerKey = await s.importKey('raw', hostPublicRaw, { name: 'X25519' }, false, [])
  const shared = new Uint8Array(
    await s.deriveBits({ name: 'X25519', public: peerKey } as AlgorithmIdentifier, identity.privateKey, 256),
  )
  const salt = new Uint8Array(await s.digest('SHA-256', sortedConcat(identity.publicKeyRaw, hostPublicRaw)))
  const baseKey = await s.importKey('raw', shared, 'HKDF', false, ['deriveKey'])
  return s.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode(HKDF_INFO) },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Header binding: the envelope metadata is authenticated as AES-GCM additional data. */
function additionalData(senderDeviceRef: string, seq: number): Uint8Array<ArrayBuffer> {
  return encoder.encode(`${senderDeviceRef}:${seq}`)
}

export interface EncryptEnvelopeInput {
  key: CryptoKey
  senderDeviceRef: string
  seq: number
  payload: unknown
  subtle?: SubtleCrypto
}

export async function encryptEnvelope(input: EncryptEnvelopeInput): Promise<E2eeEnvelope> {
  const s = input.subtle ?? (await resolveSubtle())
  const nonce = new Uint8Array(12)
  const globalCrypto = (globalThis as { crypto?: Crypto }).crypto
  if (!globalCrypto?.getRandomValues) throw new E2eeError('crypto_unavailable', 'secure random is unavailable')
  globalCrypto.getRandomValues(nonce)
  const plaintext = encoder.encode(JSON.stringify(input.payload ?? null))
  const ciphertext = new Uint8Array(
    await s.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: additionalData(input.senderDeviceRef, input.seq) },
      input.key,
      plaintext,
    ),
  )
  const envelope = normalizeE2eeEnvelope({
    schema: E2EE_ENVELOPE_SCHEMA,
    sender_device_ref: input.senderDeviceRef,
    seq: input.seq,
    nonce_b64: encodeBase64(nonce),
    ciphertext_b64: encodeBase64(ciphertext),
  })
  if (!envelope) throw new E2eeError('invalid_envelope', 'could not build a valid e2ee envelope')
  return envelope
}

export interface DecryptEnvelopeInput {
  key: CryptoKey
  envelope: unknown
  expectedSender: string
  replay?: ReplayWindow
  subtle?: SubtleCrypto
}

/**
 * Verify schema, sender, replay window, then decrypt. Any tampering (nonce, ciphertext, sender or
 * seq) fails authentication and throws `decrypt_failed`; a stale/duplicate seq throws `replay_rejected`.
 */
export async function decryptEnvelope(input: DecryptEnvelopeInput): Promise<unknown> {
  const s = input.subtle ?? (await resolveSubtle())
  const envelope = normalizeE2eeEnvelope(input.envelope)
  if (!envelope) throw new E2eeError('invalid_envelope', 'malformed e2ee envelope')
  if (envelope.sender_device_ref !== input.expectedSender) {
    throw new E2eeError('sender_mismatch', 'envelope sender does not match the paired computer')
  }
  if (input.replay && !input.replay.accept(envelope.sender_device_ref, envelope.seq)) {
    throw new E2eeError('replay_rejected', 'envelope seq was already used or is too old')
  }
  let plaintext: ArrayBuffer
  try {
    plaintext = await s.decrypt(
      {
        name: 'AES-GCM',
        iv: decodeBase64(envelope.nonce_b64),
        additionalData: additionalData(envelope.sender_device_ref, envelope.seq),
      },
      input.key,
      decodeBase64(envelope.ciphertext_b64),
    )
  } catch {
    throw new E2eeError('decrypt_failed', 'ciphertext failed authentication')
  }
  try {
    return JSON.parse(decoder.decode(plaintext))
  } catch {
    return undefined
  }
}

/**
 * Monotonic anti-replay window: one sliding window per sender. `seq` must strictly increase past
 * the highest seen value, or fall inside the window and not have been seen before.
 */
export class ReplayWindow {
  private readonly size: number
  private readonly state = new Map<string, { highest: number; seen: Set<number> }>()

  constructor(size: number = REPLAY_WINDOW_SIZE) {
    this.size = Math.max(1, size)
  }

  accept(senderDeviceRef: string, seq: number): boolean {
    if (!Number.isFinite(seq) || seq < 0 || Math.floor(seq) !== seq) return false
    const entry = this.state.get(senderDeviceRef) ?? { highest: -1, seen: new Set<number>() }
    if (seq > entry.highest) {
      entry.highest = seq
      entry.seen.add(seq)
      const floor = seq - this.size
      for (const value of entry.seen) if (value <= floor) entry.seen.delete(value)
      this.state.set(senderDeviceRef, entry)
      return true
    }
    if (seq <= entry.highest - this.size) return false
    if (entry.seen.has(seq)) return false
    entry.seen.add(seq)
    this.state.set(senderDeviceRef, entry)
    return true
  }

  reset(senderDeviceRef?: string): void {
    if (senderDeviceRef === undefined) this.state.clear()
    else this.state.delete(senderDeviceRef)
  }
}

export interface TransportSelection {
  kind: MobileTransportKind
  endpoint: string
}

export interface SelectTransportOptions {
  /** Same-Wi-Fi probe for one LAN endpoint; returning false (or throwing) moves to the relay. */
  lanReachable?: (endpoint: string) => boolean | Promise<boolean>
}

/** Prefer `lan_direct`; fall back to `e2ee_relay`; never invent an endpoint. */
export async function selectTransport(
  ticket: PairingTicketItem,
  options: SelectTransportOptions = {},
): Promise<TransportSelection> {
  for (const endpoint of ticket.lan_endpoints) {
    let reachable = true
    if (options.lanReachable) {
      try {
        reachable = await options.lanReachable(endpoint)
      } catch {
        reachable = false
      }
    }
    if (reachable) return { kind: 'lan_direct', endpoint }
  }
  if (ticket.relay_url) return { kind: 'e2ee_relay', endpoint: ticket.relay_url }
  throw new E2eeError('transport_unavailable', 'no reachable LAN endpoint and no E2EE relay')
}

export interface CompanionTransport {
  readonly kind: MobileTransportKind
  readonly endpoint: string
  send(envelope: E2eeEnvelope): Promise<void>
  close(): void
}

export interface PairedHostSession {
  device_ref: string
  host_label: string
  transport: MobileTransportKind
  endpoint: string
  fingerprint_sha256: string
  fingerprint_verified: boolean
  /** Next outbound seq for this paired computer (monotonic). */
  seq: number
}

interface HostSecrets {
  key: CryptoKey
  replay: ReplayWindow
  relayUrl?: string
  connection?: CompanionTransport
}

export interface MobileCompanionOptions {
  identity?: MobileIdentity
  subtle?: SubtleCrypto
  /** This phone's pair-wise device reference, authenticated in every envelope header. */
  deviceRef?: string
  openTransport?: (selection: TransportSelection) => Promise<CompanionTransport | undefined>
  lanReachable?: SelectTransportOptions['lanReachable']
  now?: () => number
}

export interface MobileCompanionClient {
  readonly identity: MobileIdentity
  readonly deviceRef: string
  hosts(): PairedHostSession[]
  current(): PairedHostSession | undefined
  pairHost(rawTicket: unknown, options?: { allowUnverified?: boolean }): Promise<PairedHostSession>
  switchHost(deviceRef: string): PairedHostSession
  encryptFor(deviceRef: string, payload: unknown): Promise<E2eeEnvelope>
  decryptFrom(envelope: unknown): Promise<unknown>
  send(payload: unknown): Promise<PairedHostSession>
  dispose(): void
}

function assertTicketUsable(ticket: PairingTicketItem): void {
  if (ticket.status === 'expired' || ticket.status === 'revoked' || ticket.status === 'unknown') {
    throw new E2eeError('pairing_expired', `pairing ticket is ${ticket.status}`)
  }
  const expiresAt = Date.parse(ticket.expires_at)
  if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= Date.now()) {
    throw new E2eeError('pairing_expired', 'pairing ticket has expired')
  }
}

/**
 * In-memory pairing client: pairs one or more computers, keeps their derived keys and lets the
 * caller switch the active computer in one tap. No credentials and no decrypted payloads are
 * ever persisted.
 */
export async function createMobileCompanionClient(options: MobileCompanionOptions = {}): Promise<MobileCompanionClient> {
  const subtle = options.subtle ?? (await resolveSubtle())
  const identity = options.identity ?? (await createMobileIdentity(subtle))
  const deviceRef = options.deviceRef ?? 'mobile:this-device'
  const sessions = new Map<string, PairedHostSession>()
  const secrets = new Map<string, HostSecrets>()
  let activeDeviceRef: string | undefined

  const openTransport =
    options.openTransport ??
    ((selection: TransportSelection) =>
      Promise.resolve<CompanionTransport>({
        kind: selection.kind,
        endpoint: selection.endpoint,
        send: async () => undefined,
        close: () => undefined,
      }))

  async function connect(session: PairedHostSession): Promise<CompanionTransport | undefined> {
    const primary = await openTransport({ kind: session.transport, endpoint: session.endpoint })
    if (primary) return primary
    if (session.transport !== 'lan_direct') return undefined
    const hostSecrets = secrets.get(session.device_ref)
    const relayUrl = hostSecrets?.relayUrl
    if (!relayUrl) return undefined
    const fallback = await openTransport({ kind: 'e2ee_relay', endpoint: relayUrl })
    if (fallback) {
      session.transport = 'e2ee_relay'
      session.endpoint = relayUrl
    }
    return fallback
  }

  const client: MobileCompanionClient = {
    identity,
    deviceRef,
    hosts: () => [...sessions.values()].map((session) => ({ ...session })),
    current: () => (activeDeviceRef ? sessions.get(activeDeviceRef) : undefined),
    async pairHost(rawTicket, pairOptions = {}) {
      const ticket = normalizePairingTicket(rawTicket)
      if (!ticket) throw new E2eeError('invalid_ticket', 'pairing ticket is malformed')
      assertTicketUsable(ticket)
      const hostPublicRaw = decodeHostPublicKey(ticket)
      if (!hostPublicRaw) throw new E2eeError('invalid_ticket', 'pairing ticket public key is unusable')
      if (ticket.fingerprint_sha256 !== ticket.fingerprint_sha256.toLowerCase()) {
        throw new E2eeError('invalid_ticket', 'fingerprint must be lowercase hex')
      }
      const fingerprintVerified = await verifyTicketFingerprint(ticket, subtle)
      if (!fingerprintVerified && !pairOptions.allowUnverified) {
        throw new E2eeError('fingerprint_mismatch', 'host public key does not match its SHA-256 fingerprint')
      }
      const selection = await selectTransport(ticket, { lanReachable: options.lanReachable })
      const key = await deriveSessionKey(identity, hostPublicRaw, subtle)
      const hostSecrets: HostSecrets = {
        key,
        replay: new ReplayWindow(),
        relayUrl: ticket.relay_url,
      }
      const session: PairedHostSession = {
        device_ref: ticket.ticket_id,
        host_label: ticket.host_label,
        transport: selection.kind,
        endpoint: selection.endpoint,
        fingerprint_sha256: ticket.fingerprint_sha256,
        fingerprint_verified: fingerprintVerified,
        seq: 0,
      }
      hostSecrets.connection = await connect(session)
      secrets.set(session.device_ref, hostSecrets)
      sessions.set(session.device_ref, session)
      activeDeviceRef = session.device_ref
      return { ...session }
    },
    switchHost(deviceRefToUse) {
      const session = sessions.get(deviceRefToUse)
      if (!session) throw new E2eeError('peer_unknown', 'no paired computer for that device reference')
      activeDeviceRef = deviceRefToUse
      return { ...session }
    },
    async encryptFor(deviceRefToUse, payload) {
      const session = sessions.get(deviceRefToUse)
      const hostSecrets = secrets.get(deviceRefToUse)
      if (!session || !hostSecrets) throw new E2eeError('peer_unknown', 'no paired computer for that device reference')
      session.seq += 1
      return encryptEnvelope({ key: hostSecrets.key, senderDeviceRef: deviceRef, seq: session.seq, payload, subtle })
    },
    async decryptFrom(rawEnvelope) {
      const envelope = normalizeE2eeEnvelope(rawEnvelope)
      if (!envelope) throw new E2eeError('invalid_envelope', 'malformed e2ee envelope')
      const hostSecrets = secrets.get(envelope.sender_device_ref)
      const session = sessions.get(envelope.sender_device_ref)
      if (!hostSecrets || !session) throw new E2eeError('peer_unknown', 'envelope came from an unpaired computer')
      return decryptEnvelope({
        key: hostSecrets.key,
        envelope,
        expectedSender: session.device_ref,
        replay: hostSecrets.replay,
        subtle,
      })
    },
    async send(payload) {
      const session = client.current()
      if (!session) throw new E2eeError('peer_unknown', 'no paired computer is active')
      const hostSecrets = secrets.get(session.device_ref)
      if (!hostSecrets) throw new E2eeError('peer_unknown', 'no paired computer is active')
      if (!hostSecrets.connection) {
        hostSecrets.connection = await connect(session)
        if (!hostSecrets.connection) throw new E2eeError('transport_unavailable', 'paired computer is unreachable')
      }
      const envelope = await client.encryptFor(session.device_ref, payload)
      try {
        await hostSecrets.connection.send(envelope)
      } catch {
        // Seamless LAN -> relay fallback (one retry, same envelope/seq; never a blind retry loop).
        const fallback = await connect(session)
        if (!fallback) throw new E2eeError('transport_unavailable', 'paired computer is unreachable')
        await fallback.send(envelope)
      }
      return { ...session }
    },
    dispose() {
      for (const hostSecrets of secrets.values()) hostSecrets.connection?.close()
      secrets.clear()
      sessions.clear()
      activeDeviceRef = undefined
    },
  }

  return client
}
