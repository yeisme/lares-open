import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { authDevices, authOwners, authPairingCodes } from './schema.js';

export type Device = { device_id: string; name: string; created_at: string; last_seen_at: string; current: boolean };
type DeviceRec = { device_id: string; owner_ref: string; name: string; token_hash: string; created_at: number; last_seen_at: number };

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_TTL_MS = 5 * 60_000;
export const MAX_LIVE_PAIRING_CODES = 5;
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;
const SEEN_INTERVAL_MS = 60_000;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');
const randomCode = (n: number): string => Array.from({ length: n }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

/** Memory-first auth state with optional write-through to Drizzle tables. */
export class AuthStore {
  private owner?: string;
  private readonly devices = new Map<string, DeviceRec>(); // by token hash
  private readonly codes = new Map<string, { owner_ref: string; expires_at: number }>(); // by code hash
  private readonly attempts = new Map<string, number[]>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  setupCode?: string;
  now: () => number = () => Date.now();

  async attach(db: AssistantDb): Promise<void> {
    await db.execute(sql`CREATE TABLE IF NOT EXISTS auth_owners (owner_ref text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS auth_devices (device_id text PRIMARY KEY, owner_ref text NOT NULL, name text NOT NULL, token_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now())`);
    await db.execute(sql`CREATE INDEX IF NOT EXISTS auth_devices_token_idx ON auth_devices (token_hash)`);
    await db.execute(sql`CREATE TABLE IF NOT EXISTS auth_pairing_codes (code_hash text PRIMARY KEY, owner_ref text NOT NULL, expires_at timestamptz NOT NULL)`);
    this.db = db;
    const owners = await db.select().from(authOwners);
    if (owners[0]) this.owner = owners[0].ownerRef;
    for (const r of await db.select().from(authDevices)) {
      this.devices.set(r.tokenHash, { device_id: r.deviceId, owner_ref: r.ownerRef, name: r.name, token_hash: r.tokenHash, created_at: r.createdAt.getTime(), last_seen_at: r.lastSeenAt.getTime() });
    }
    for (const r of await db.select().from(authPairingCodes)) {
      this.codes.set(r.codeHash, { owner_ref: r.ownerRef, expires_at: r.expiresAt.getTime() });
    }
  }

  reset(): void {
    this.owner = undefined; this.devices.clear(); this.codes.clear(); this.attempts.clear();
    this.db = undefined; this.pending = []; this.setupCode = undefined; this.now = () => Date.now();
  }

  async settle(): Promise<void> {
    const p = this.pending; this.pending = [];
    await Promise.all(p);
  }

  hasOwner(): boolean { return this.owner !== undefined; }
  ownerRef(): string | undefined { return this.owner; }
  livePairingCodes(owner: string): number { this.pruneCodes(); return [...this.codes.values()].filter((c) => c.owner_ref === owner).length; }

  /** Ensures a one-time setup code exists while no owner is registered. */
  ensureSetupCode(): string | undefined {
    if (this.owner) return undefined;
    this.setupCode ??= process.env.PA_SETUP_CODE?.trim() || `${randomCode(4)}-${randomCode(4)}`;
    return this.setupCode;
  }

  setupCodeMatches(candidate: unknown): boolean {
    if (typeof candidate !== 'string' || !this.setupCode) return false;
    const a = Buffer.from(candidate.trim().toUpperCase());
    const b = Buffer.from(this.setupCode.toUpperCase());
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Returns true when the attempt is allowed (10 per minute per key). */
  rateLimit(key: string): boolean {
    const now = this.now();
    const recent = (this.attempts.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
    if (recent.length >= RATE_LIMIT) { this.attempts.set(key, recent); return false; }
    recent.push(now); this.attempts.set(key, recent);
    return true;
  }

  private issue(owner: string, name: string): { token: string; device: Device } {
    const token = 'pat_' + randomBytes(32).toString('base64url');
    const now = this.now();
    const rec: DeviceRec = { device_id: 'dev_' + randomBytes(8).toString('hex'), owner_ref: owner, name, token_hash: sha256(token), created_at: now, last_seen_at: now };
    this.devices.set(rec.token_hash, rec);
    if (this.db) {
      this.pending.push(this.db.insert(authDevices).values({ deviceId: rec.device_id, ownerRef: owner, name, tokenHash: rec.token_hash, createdAt: new Date(now), lastSeenAt: new Date(now) }));
    }
    return { token, device: this.view(rec, rec.device_id) };
  }

  bootstrap(owner: string, deviceName: string): { token: string; owner_ref: string; device: Device } {
    this.owner = owner; this.setupCode = undefined;
    if (this.db) this.pending.push(this.db.insert(authOwners).values({ ownerRef: owner }).onConflictDoNothing());
    return { ...this.issue(owner, deviceName), owner_ref: owner };
  }

  createPairingCode(owner: string): { code: string; expires_at: string } | undefined {
    this.pruneCodes();
    const live = [...this.codes.values()].filter((c) => c.owner_ref === owner).length;
    if (live >= MAX_LIVE_PAIRING_CODES) return undefined;
    const code = randomCode(8);
    const expires = this.now() + PAIRING_TTL_MS;
    const hash = sha256(code);
    this.codes.set(hash, { owner_ref: owner, expires_at: expires });
    if (this.db) this.pending.push(this.db.insert(authPairingCodes).values({ codeHash: hash, ownerRef: owner, expiresAt: new Date(expires) }));
    return { code, expires_at: new Date(expires).toISOString() };
  }

  private pruneCodes(): void {
    const now = this.now();
    for (const [h, c] of this.codes) {
      if (c.expires_at <= now) {
        this.codes.delete(h);
        if (this.db) this.pending.push(this.db.delete(authPairingCodes).where(eq(authPairingCodes.codeHash, h)));
      }
    }
  }

  pair(code: string, deviceName: string): { token: string; owner_ref: string; device: Device } | undefined {
    this.pruneCodes();
    const hash = sha256(String(code).trim().toUpperCase());
    const rec = this.codes.get(hash);
    if (!rec) return undefined;
    this.codes.delete(hash);
    if (this.db) this.pending.push(this.db.delete(authPairingCodes).where(eq(authPairingCodes.codeHash, hash)));
    return { ...this.issue(rec.owner_ref, deviceName), owner_ref: rec.owner_ref };
  }

  authenticate(token: string): { owner_ref: string; device: Device } | undefined {
    const rec = this.devices.get(sha256(token));
    if (!rec) return undefined;
    const now = this.now();
    if (now - rec.last_seen_at >= SEEN_INTERVAL_MS) {
      rec.last_seen_at = now;
      if (this.db) this.pending.push(this.db.update(authDevices).set({ lastSeenAt: new Date(now) }).where(eq(authDevices.deviceId, rec.device_id)));
    }
    return { owner_ref: rec.owner_ref, device: this.view(rec, rec.device_id) };
  }

  private view(rec: DeviceRec, currentId?: string): Device {
    return { device_id: rec.device_id, name: rec.name, created_at: new Date(rec.created_at).toISOString(), last_seen_at: new Date(rec.last_seen_at).toISOString(), current: rec.device_id === currentId };
  }

  listDevices(owner: string, currentId: string): Device[] {
    return [...this.devices.values()].filter((d) => d.owner_ref === owner).sort((a, b) => a.created_at - b.created_at).map((d) => this.view(d, currentId));
  }

  revoke(owner: string, deviceId: string): boolean {
    for (const [hash, d] of this.devices) {
      if (d.device_id === deviceId && d.owner_ref === owner) {
        this.devices.delete(hash);
        if (this.db) this.pending.push(this.db.delete(authDevices).where(eq(authDevices.deviceId, deviceId)));
        return true;
      }
    }
    return false;
  }
}

export const authStore = new AuthStore();
export async function attachAuthDb(db: AssistantDb): Promise<void> { await authStore.attach(db); }
