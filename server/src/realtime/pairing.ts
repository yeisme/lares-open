import type { AssistantDb } from '../db/client.js';
import { assistantPairedDevices } from '../db/schema.js';

export interface E2eeEnvelope { companion_id?: string; seq: number; iv: string; ciphertext: string; }
export interface PairingTicketItem { ticket_id: string; pairing_code?: string; expires_at: string; owner: string; claimed: boolean }
export interface PairedCompanionItem { companion_id: string; owner: string; public_key_fingerprint: string; public_key_x25519?: string; label?: string; revoked: boolean; last_seq: number; last_seen_at?: string; platform?: string; transport?: string; }
const b64 = (input: ArrayBuffer | Uint8Array) => { const bytes = input instanceof Uint8Array ? input : new Uint8Array(input); let binary = ''; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''); };
const bytes = (s: string) => { const normalized = s.replaceAll('-', '+').replaceAll('_', '/'); const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4); return Uint8Array.from(atob(padded), (x) => x.charCodeAt(0)); }; 
const randomId = () => crypto.randomUUID().replaceAll('-', '');
export async function generateX25519KeyPair(): Promise<CryptoKeyPair> { return crypto.subtle.generateKey({ name: 'X25519' } as any, true, ['deriveBits']) as Promise<CryptoKeyPair>; }
export async function deriveSharedAesKey(privateKey: CryptoKey, publicKey: CryptoKey): Promise<CryptoKey> { const bits = await crypto.subtle.deriveBits({ name: 'X25519', public: publicKey } as any, privateKey, 256); return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('personal-assistant-e2ee-v1') }, await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); }
export async function exportPublicKey(key: CryptoKey) { return b64(await crypto.subtle.exportKey('raw', key)); }
export async function encryptE2eePayload(key: CryptoKey, payload: unknown, seq = 0): Promise<E2eeEnvelope> { const iv = crypto.getRandomValues(new Uint8Array(12)); const data = new TextEncoder().encode(JSON.stringify(payload)); const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data); return { seq, iv: b64(iv), ciphertext: b64(encrypted) }; }
export async function decryptE2eePayload(key: CryptoKey, envelope: E2eeEnvelope): Promise<unknown> { const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(envelope.iv) }, key, bytes(envelope.ciphertext)); return JSON.parse(new TextDecoder().decode(plain)); }
async function fingerprint(value: string) { const digest = await crypto.subtle.digest('SHA-256', bytes(value)); return [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
export class PairingService {
  private tickets = new Map<string, PairingTicketItem & { code: string }>(); private companions = new Map<string, PairedCompanionItem>(); private seq = new Map<string, number>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  constructor(private readonly now = () => Date.now()) {}
  async attach(db: AssistantDb): Promise<void> {
    this.db = db;
    for (const row of await db.select().from(assistantPairedDevices)) {
      const item: PairedCompanionItem = {
        companion_id: row.deviceRef,
        owner: row.ownerRef,
        public_key_fingerprint: row.fingerprintSha256,
        ...(row.publicKeyX25519 ? { public_key_x25519: row.publicKeyX25519 } : {}),
        ...(row.label ? { label: row.label } : {}),
        revoked: row.state === 'revoked',
        last_seq: row.lastSeq,
        last_seen_at: row.lastSeenAt.toISOString(),
        platform: row.platform,
        transport: row.transport,
      };
      this.companions.set(item.companion_id, item);
      this.seq.set(item.companion_id, item.last_seq);
    }
  }
  async settle(): Promise<void> { const pending = this.pending; this.pending = []; await Promise.all(pending); }
  reset(): void { this.tickets.clear(); this.companions.clear(); this.seq.clear(); this.db = undefined; this.pending = []; }
  private persist(item: PairedCompanionItem): void {
    if (!this.db) return;
    this.pending.push(this.db.insert(assistantPairedDevices).values({
      deviceRef: item.companion_id, ownerRef: item.owner, label: item.label ?? 'Lares companion', platform: item.platform ?? 'mobile',
      transport: item.transport ?? 'e2ee_relay', state: item.revoked ? 'revoked' : 'paired', fingerprintSha256: item.public_key_fingerprint,
      publicKeyX25519: item.public_key_x25519 ?? '', revision: 1, lastSeq: item.last_seq, lastSeenAt: new Date(item.last_seen_at ?? this.now()),
    }).onConflictDoUpdate({ target: assistantPairedDevices.deviceRef, set: {
      label: item.label ?? 'Lares companion', state: item.revoked ? 'revoked' : 'paired', lastSeq: item.last_seq,
      lastSeenAt: new Date(item.last_seen_at ?? this.now()), revision: 1,
    } }));
  }
  createPairingTicket(owner: string, locked = false, ttlMs = 120_000) { const ticket_id = `pair_${randomId()}`, code = String(100000 + Math.floor(Math.random() * 900000)); const item = { ticket_id, pairing_code: locked ? undefined : code, expires_at: new Date(this.now() + ttlMs).toISOString(), owner, claimed: false, code }; this.tickets.set(ticket_id, item); return { ticket_id, pairing_code: item.pairing_code, expires_at: item.expires_at, owner, claimed: false } satisfies PairingTicketItem; }
  async claimPairingTicket(owner: string, ticketId: string, code: string, publicKey: string, label?: string) { const ticket = this.tickets.get(ticketId); if (!ticket || ticket.owner !== owner || ticket.claimed || ticket.code !== code || new Date(ticket.expires_at).getTime() <= this.now()) throw new Error('pairing_ticket_invalid'); if (!publicKey.trim()) throw new Error('public_key_required'); ticket.claimed = true; const companion_id = `comp_${randomId()}`; const public_key_fingerprint = await fingerprint(publicKey); const item: PairedCompanionItem = { companion_id, owner, public_key_fingerprint, public_key_x25519: publicKey, ...(label ? { label } : {}), revoked: false, last_seq: 0, last_seen_at: new Date(this.now()).toISOString(), platform: 'mobile', transport: 'e2ee_relay' }; this.companions.set(companion_id, item); this.seq.set(companion_id, 0); this.persist(item); return { ...item }; }
  acceptEnvelope(owner: string, companionId: string, envelope: E2eeEnvelope) { const c = this.companions.get(companionId); if (!c || c.owner !== owner || c.revoked) throw new Error('companion_revoked'); const current = this.seq.get(companionId) ?? 0; if (envelope.seq <= current) throw new Error('request_replay_rejected'); this.seq.set(companionId, envelope.seq); c.last_seq = envelope.seq; c.last_seen_at = new Date(this.now()).toISOString(); this.persist(c); return true; }
  revokeCompanion(owner: string, id: string) { const c = this.companions.get(id); if (!c || c.owner !== owner) throw new Error('companion_not_found'); c.revoked = true; c.last_seen_at = new Date(this.now()).toISOString(); this.persist(c); return { ...c }; }
  listCompanions(owner: string) { return [...this.companions.values()].filter((c) => c.owner === owner).map((c) => ({ ...c })); }
  touchCompanion(owner: string, id: string) { const c = this.companions.get(id); if (!c || c.owner !== owner || c.revoked) throw new Error('companion_not_found'); c.last_seen_at = new Date(this.now()).toISOString(); this.persist(c); return { ...c }; }
}
export default PairingService;
