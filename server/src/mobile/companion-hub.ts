import { createHash, randomBytes } from 'node:crypto';
import type { ControlPlane, Event } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';

export const DEFAULT_EVENT_RING_CAPACITY = 500;
export const DEFAULT_PAIRING_TTL_SECONDS = 300;
export const MIN_PAIRING_TTL_SECONDS = 30;
export const MAX_PAIRING_TTL_SECONDS = 900;
export const MAX_IDEMPOTENCY_RECORDS = 1000;

export const DEFAULT_INTERRUPT_EVENTS = [
  'approval_required',
  'agent_blocked',
  'plan_ready',
  'task_completed',
] as const;

export type InterruptEventKind = (typeof DEFAULT_INTERRUPT_EVENTS)[number];

export type MobileEventKind =
  | InterruptEventKind
  | 'agent_status'
  | 'plan_step'
  | 'swarm_message'
  | 'command_applied';

export const ALL_MOBILE_EVENT_KINDS: ReadonlySet<string> = new Set<MobileEventKind>([
  'approval_required',
  'agent_blocked',
  'plan_ready',
  'task_completed',
  'agent_status',
  'plan_step',
  'swarm_message',
  'command_applied',
]);

export type MobilePushProvider = 'web_push' | 'apns' | 'fcm';

export interface MobileCompanionEvent {
  seq: number;
  event_id: string;
  kind: MobileEventKind;
  source_event_type: string;
  occurred_at: string;
  owner_ref: string;
  priority: 'interrupt' | 'normal';
  title: string;
  summary: string;
  aggregate_ref?: string;
  data: Record<string, unknown>;
}

export interface PublishMobileEventInput {
  kind: MobileEventKind;
  source_event_type?: string;
  occurred_at?: string;
  title: string;
  summary: string;
  aggregate_ref?: string;
  data?: Record<string, unknown>;
  event_id?: string;
}

export interface MobileEventsQueryResult {
  events: MobileCompanionEvent[];
  since_seq: number;
  head_seq: number;
  oldest_seq: number;
  next_seq: number;
  gap_detected: boolean;
  truncated: boolean;
}

export interface MobilePushSubscription {
  subscription_id: string;
  owner_ref: string;
  provider: MobilePushProvider;
  endpoint?: string;
  device_token?: string;
  keys?: { p256dh: string; auth: string };
  device_label?: string;
  events: string[];
  interrupt_only: boolean;
  created_at: string;
  updated_at: string;
}

export interface UpsertMobilePushSubscriptionInput {
  provider: MobilePushProvider;
  endpoint?: string;
  device_token?: string;
  keys?: { p256dh: string; auth: string };
  device_label?: string;
  events?: string[];
  interrupt_only?: boolean;
}

export interface MobilePairingTicket {
  ticket_id: string;
  one_time: true;
  status: 'active' | 'expired' | 'used';
  created_at: string;
  expires_at: string;
  ttl_seconds: number;
  lan_direct: string;
  e2ee_relay: string;
  fingerprint: string;
  e2ee_public_key: string;
  host_label: string;
}

interface StoredPairingTicket extends MobilePairingTicket {
  owner_ref: string;
  expires_at_ms: number;
  used: boolean;
}

export type MobileCommandAction = 'approve' | 'reject' | 'voice_followup' | 'pause' | 'resume';

export interface MobileCommandResult {
  command_id: string;
  idempotency_key: string;
  action: MobileCommandAction;
  target_ref?: string;
  status: 'applied';
  replayed: boolean;
  executed_at: string;
  event_seq: number;
  outcome: Record<string, unknown>;
}

interface StoredIdempotencyRecord {
  digest: string;
  result: Omit<MobileCommandResult, 'replayed'>;
  created_at: string;
}

interface OwnerEventRing {
  headSeq: number;
  events: MobileCompanionEvent[];
  listeners: Set<(event: MobileCompanionEvent) => void>;
}

const INTERRUPT_KIND_SET: ReadonlySet<string> = new Set<string>(DEFAULT_INTERRUPT_EVENTS);

function nowIso(nowMs?: number): string {
  return new Date(nowMs ?? Date.now()).toISOString();
}

function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString('hex')}`;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/**
 * Strips any accidental absolute host filesystem path (POSIX or Windows) from labels/URLs
 * so pairing tickets and host status never leak local directory layout.
 */
export function sanitizeHostLabel(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return 'Lares Host';
  if (/^(\/|[A-Za-z]:\\|\\\\)/.test(trimmed) || trimmed.includes('/Users/') || trimmed.includes('/home/')) {
    return 'Lares Host';
  }
  return trimmed.slice(0, 64);
}

export function sanitizeTransportUrl(raw: string | undefined, fallback: string): string {
  const candidate = (raw ?? '').trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
      return fallback;
    }
    // Never allow file paths or userinfo credentials in transport addresses
    parsed.username = '';
    parsed.password = '';
    if (parsed.pathname.includes('/Users/') || parsed.pathname.includes('/home/')) {
      parsed.pathname = '/';
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return fallback;
  }
}

export function mapControlPlaneEvent(event: Event): Omit<PublishMobileEventInput, 'event_id'> & { owner_ref: string; event_id: string } | null {
  const owner = event.correlation.owner_ref;
  if (!owner) return null;
  const data = event.data ?? {};
  const t = event.event_type;

  if (t === 'approval.created') {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'approval_required',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Approval required',
      summary: typeof data.preview_title === 'string' && data.preview_title ? data.preview_title : 'Tier 2 action awaiting approval',
      aggregate_ref: event.aggregate_ref,
      data: {
        approval_ref: event.aggregate_ref,
        risk_tier: data.risk_tier ?? 2,
        run_ref: event.correlation.run_ref,
      },
    };
  }

  if (t === 'run.status_changed') {
    const status = typeof data.status === 'string' ? data.status : 'unknown';
    const runRef = event.correlation.run_ref ?? event.aggregate_ref;
    if (status === 'completed') {
      return {
        owner_ref: owner,
        event_id: event.event_id,
        kind: 'task_completed',
        source_event_type: t,
        occurred_at: event.occurred_at,
        title: 'Task completed',
        summary: `Run ${runRef} completed`,
        aggregate_ref: runRef,
        data: { run_ref: runRef, status },
      };
    }
    if (
      status === 'waiting_approval' ||
      status === 'failed' ||
      status === 'permission_denied' ||
      status === 'blocked' ||
      status === 'unknown' ||
      status === 'reconcile_required'
    ) {
      return {
        owner_ref: owner,
        event_id: event.event_id,
        kind: 'agent_blocked',
        source_event_type: t,
        occurred_at: event.occurred_at,
        title: 'Agent needs attention',
        summary: `Run ${runRef} entered ${status}`,
        aggregate_ref: runRef,
        data: { run_ref: runRef, status },
      };
    }
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'agent_status',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Agent status updated',
      summary: `Run ${runRef} is ${status}`,
      aggregate_ref: runRef,
      data: { run_ref: runRef, status },
    };
  }

  if (t === 'goal.completed' || t === 'resident.run_completed' || t === 'todo.completed') {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'task_completed',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Task completed',
      summary: `${event.aggregate_ref} completed`,
      aggregate_ref: event.aggregate_ref,
      data: { ...data },
    };
  }

  if (t === 'fleet.thread.needs_you') {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'agent_blocked',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Agent thread needs input',
      summary: 'A running agent thread is waiting for your confirmation',
      aggregate_ref: event.aggregate_ref,
      data: { ...data },
    };
  }

  if (t === 'plan.created' || t === 'plan.proposed' || t === 'plan.ready') {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'plan_ready',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Plan ready for review',
      summary: typeof data.title === 'string' && data.title ? data.title : `Plan ${event.aggregate_ref} is ready`,
      aggregate_ref: event.aggregate_ref,
      data: { ...data },
    };
  }

  if (t.startsWith('plan.')) {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'plan_step',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Plan updated',
      summary: `Plan ${event.aggregate_ref} (${t})`,
      aggregate_ref: event.aggregate_ref,
      data: { ...data },
    };
  }

  if (t === 'chat.message_posted' || t.startsWith('swarm.') || t.startsWith('team.')) {
    return {
      owner_ref: owner,
      event_id: event.event_id,
      kind: 'swarm_message',
      source_event_type: t,
      occurred_at: event.occurred_at,
      title: 'Swarm activity',
      summary: typeof data.preview === 'string' && data.preview ? data.preview : `New message on ${event.aggregate_ref}`,
      aggregate_ref: event.aggregate_ref,
      data: {
        author_kind: data.author_kind,
        thread_kind: data.thread_kind,
      },
    };
  }

  return null;
}

export class MobileCompanionHub {
  readonly capacity: number;
  readonly startedAtMs: number;
  readonly hostId: string;

  private readonly rings = new Map<string, OwnerEventRing>();
  private readonly subscriptions = new Map<string, Map<string, MobilePushSubscription>>();
  private readonly tickets = new Map<string, StoredPairingTicket>();
  private readonly idempotency = new Map<string, StoredIdempotencyRecord>();
  private readonly pausedOwners = new Set<string>();
  private attached = false;

  constructor(options?: { capacity?: number; hostId?: string; nowMs?: number }) {
    const cap = options?.capacity ?? DEFAULT_EVENT_RING_CAPACITY;
    this.capacity = Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_EVENT_RING_CAPACITY;
    this.startedAtMs = options?.nowMs ?? Date.now();
    this.hostId = options?.hostId ?? `hub_${sha256Hex(`${this.startedAtMs}:${randomBytes(8).toString('hex')}`).slice(0, 12)}`;
  }

  attach(control: ControlPlane): void {
    if (this.attached) return;
    this.attached = true;
    control.store.subscribers.add((event: Event) => {
      const mapped = mapControlPlaneEvent(event);
      if (!mapped) return;
      this.publish(mapped.owner_ref, mapped);
    });
  }

  private ringFor(owner: string): OwnerEventRing {
    let ring = this.rings.get(owner);
    if (!ring) {
      ring = { headSeq: 0, events: [], listeners: new Set() };
      this.rings.set(owner, ring);
    }
    return ring;
  }

  headSeq(owner: string): number {
    return this.rings.get(owner)?.headSeq ?? 0;
  }

  isOwnerPaused(owner: string): boolean {
    return this.pausedOwners.has(owner);
  }

  setOwnerPaused(owner: string, paused: boolean): void {
    if (paused) this.pausedOwners.add(owner);
    else this.pausedOwners.delete(owner);
  }

  publish(owner: string, input: PublishMobileEventInput): MobileCompanionEvent {
    const ring = this.ringFor(owner);
    const seq = ++ring.headSeq;
    const event: MobileCompanionEvent = {
      seq,
      event_id: input.event_id ?? randomId('mev'),
      kind: input.kind,
      source_event_type: input.source_event_type ?? `mobile.${input.kind}`,
      occurred_at: input.occurred_at ?? nowIso(),
      owner_ref: owner,
      priority: INTERRUPT_KIND_SET.has(input.kind) ? 'interrupt' : 'normal',
      title: input.title,
      summary: input.summary,
      ...(input.aggregate_ref ? { aggregate_ref: input.aggregate_ref } : {}),
      data: input.data ? { ...input.data } : {},
    };
    ring.events.push(event);
    if (ring.events.length > this.capacity) {
      ring.events.splice(0, ring.events.length - this.capacity);
    }
    for (const listener of ring.listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so one broken SSE stream never affects others.
      }
    }
    return event;
  }

  eventsSince(owner: string, sinceSeq: number, limit = this.capacity): MobileEventsQueryResult {
    const normalizedSince = Number.isFinite(sinceSeq) && sinceSeq > 0 ? Math.floor(sinceSeq) : 0;
    const normalizedLimit = Number.isFinite(limit) && limit > 0 ? Math.min(this.capacity, Math.floor(limit)) : this.capacity;
    const ring = this.rings.get(owner);
    if (!ring || ring.events.length === 0) {
      const head = ring?.headSeq ?? 0;
      return {
        events: [],
        since_seq: normalizedSince,
        head_seq: head,
        oldest_seq: head,
        next_seq: head,
        gap_detected: false,
        truncated: false,
      };
    }

    const oldestSeq = ring.events[0]!.seq;
    const gapDetected = normalizedSince > 0 && oldestSeq > normalizedSince + 1;
    const matched = ring.events.filter((ev) => ev.seq > normalizedSince);
    const truncated = matched.length > normalizedLimit;
    const selected = truncated ? matched.slice(0, normalizedLimit) : matched;
    const nextSeq = selected.length > 0 ? selected[selected.length - 1]!.seq : Math.max(normalizedSince, ring.headSeq);

    return {
      events: selected,
      since_seq: normalizedSince,
      head_seq: ring.headSeq,
      oldest_seq: oldestSeq,
      next_seq: nextSeq,
      gap_detected: gapDetected,
      truncated,
    };
  }

  subscribe(owner: string, listener: (event: MobileCompanionEvent) => void): () => void {
    const ring = this.ringFor(owner);
    ring.listeners.add(listener);
    return () => {
      ring.listeners.delete(listener);
    };
  }

  // --- Interrupt-first Push Subscriptions ---

  upsertPushSubscription(owner: string, input: UpsertMobilePushSubscriptionInput): MobilePushSubscription {
    let ownerSubs = this.subscriptions.get(owner);
    if (!ownerSubs) {
      ownerSubs = new Map();
      this.subscriptions.set(owner, ownerSubs);
    }

    const targetKey = input.endpoint ?? input.device_token ?? '';
    const existing = [...ownerSubs.values()].find(
      (sub) => sub.provider === input.provider && (sub.endpoint === targetKey || sub.device_token === targetKey),
    );

    const now = nowIso();
    const events =
      input.events && input.events.length > 0
        ? [...new Set(input.events)]
        : [...DEFAULT_INTERRUPT_EVENTS];
    const interruptOnly = input.interrupt_only ?? events.every((e) => INTERRUPT_KIND_SET.has(e));

    const record: MobilePushSubscription = {
      subscription_id: existing?.subscription_id ?? randomId('mps'),
      owner_ref: owner,
      provider: input.provider,
      ...(input.endpoint ? { endpoint: input.endpoint } : {}),
      ...(input.device_token ? { device_token: input.device_token } : {}),
      ...(input.keys ? { keys: { p256dh: input.keys.p256dh, auth: input.keys.auth } } : {}),
      ...(input.device_label ? { device_label: input.device_label.slice(0, 80) } : {}),
      events,
      interrupt_only: interruptOnly,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    };

    ownerSubs.set(record.subscription_id, record);
    return record;
  }

  removePushSubscription(owner: string, selector: { subscription_id?: string; endpoint?: string; device_token?: string }): boolean {
    const ownerSubs = this.subscriptions.get(owner);
    if (!ownerSubs) return false;
    if (selector.subscription_id && ownerSubs.delete(selector.subscription_id)) {
      return true;
    }
    for (const [subId, sub] of ownerSubs.entries()) {
      if (
        (selector.endpoint && sub.endpoint === selector.endpoint) ||
        (selector.device_token && sub.device_token === selector.device_token)
      ) {
        ownerSubs.delete(subId);
        return true;
      }
    }
    return false;
  }

  listPushSubscriptions(owner: string): MobilePushSubscription[] {
    const ownerSubs = this.subscriptions.get(owner);
    if (!ownerSubs) return [];
    return [...ownerSubs.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  // --- One-time E2EE Pairing Tickets ---

  createPairingTicket(
    owner: string,
    options?: {
      ttl_seconds?: number;
      host_label?: string;
      request_origin?: string;
      nowMs?: number;
    },
  ): MobilePairingTicket {
    const nowMs = options?.nowMs ?? Date.now();
    const rawTtl = options?.ttl_seconds ?? DEFAULT_PAIRING_TTL_SECONDS;
    const ttlSeconds = Math.min(
      MAX_PAIRING_TTL_SECONDS,
      Math.max(MIN_PAIRING_TTL_SECONDS, Number.isFinite(rawTtl) ? Math.floor(rawTtl) : DEFAULT_PAIRING_TTL_SECONDS),
    );
    const expiresAtMs = nowMs + ttlSeconds * 1000;
    const ticketId = randomId('ptk');
    const e2eePublicKey = randomBytes(32).toString('base64url');
    const fingerprint = `sha256:${sha256Hex(`${ticketId}:${e2eePublicKey}:${this.hostId}`).slice(0, 32)}`;

    const lanDirect = sanitizeTransportUrl(
      process.env.LARES_LAN_DIRECT_URL ?? options?.request_origin,
      'http://127.0.0.1:4310',
    );
    const relayBase = sanitizeTransportUrl(
      process.env.LARES_E2EE_RELAY_URL,
      'https://relay.lares.local',
    );
    const e2eeRelay = `${relayBase}/e2ee/${ticketId}`;
    const hostLabel = sanitizeHostLabel(options?.host_label ?? process.env.LARES_HOST_LABEL);

    const stored: StoredPairingTicket = {
      ticket_id: ticketId,
      owner_ref: owner,
      one_time: true,
      status: 'active',
      created_at: nowIso(nowMs),
      expires_at: nowIso(expiresAtMs),
      expires_at_ms: expiresAtMs,
      ttl_seconds: ttlSeconds,
      lan_direct: lanDirect,
      e2ee_relay: e2eeRelay,
      fingerprint,
      e2ee_public_key: e2eePublicKey,
      host_label: hostLabel,
      used: false,
    };
    this.tickets.set(ticketId, stored);
    return this.projectTicket(stored, nowMs);
  }

  getPairingTicket(owner: string, ticketId: string, nowMs = Date.now()): MobilePairingTicket | undefined {
    const stored = this.tickets.get(ticketId);
    if (!stored || stored.owner_ref !== owner) return undefined;
    return this.projectTicket(stored, nowMs);
  }

  consumePairingTicket(owner: string, ticketId: string, nowMs = Date.now()): MobilePairingTicket {
    const stored = this.tickets.get(ticketId);
    if (!stored || stored.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'pairing_ticket_not_found', 'Pairing ticket was not found.');
    }
    if (stored.used) {
      throw new ControlPlaneApiError(409, 'pairing_ticket_used', 'Pairing ticket has already been consumed.');
    }
    if (nowMs >= stored.expires_at_ms) {
      throw new ControlPlaneApiError(410, 'pairing_ticket_expired', 'Pairing ticket has expired.');
    }
    stored.used = true;
    return this.projectTicket(stored, nowMs);
  }

  private projectTicket(stored: StoredPairingTicket, nowMs: number): MobilePairingTicket {
    const status: MobilePairingTicket['status'] = stored.used
      ? 'used'
      : nowMs >= stored.expires_at_ms
        ? 'expired'
        : 'active';
    return {
      ticket_id: stored.ticket_id,
      one_time: true,
      status,
      created_at: stored.created_at,
      expires_at: stored.expires_at,
      ttl_seconds: stored.ttl_seconds,
      lan_direct: stored.lan_direct,
      e2ee_relay: stored.e2ee_relay,
      fingerprint: stored.fingerprint,
      e2ee_public_key: stored.e2ee_public_key,
      host_label: stored.host_label,
    };
  }

  // --- Idempotent Command Replay ---

  lookupIdempotentCommand(owner: string, idempotencyKey: string, payloadDigest: string): MobileCommandResult | null {
    const scopeKey = `${owner}:${idempotencyKey}`;
    const existing = this.idempotency.get(scopeKey);
    if (!existing) return null;
    if (existing.digest !== payloadDigest) {
      throw new ControlPlaneApiError(
        409,
        'idempotency_conflict',
        'Idempotency-Key was already used with a different command payload.',
      );
    }
    return { ...existing.result, replayed: true };
  }

  saveIdempotentCommand(
    owner: string,
    idempotencyKey: string,
    payloadDigest: string,
    result: Omit<MobileCommandResult, 'replayed'>,
  ): MobileCommandResult {
    const scopeKey = `${owner}:${idempotencyKey}`;
    if (this.idempotency.size >= MAX_IDEMPOTENCY_RECORDS && !this.idempotency.has(scopeKey)) {
      const oldestKey = this.idempotency.keys().next().value;
      if (oldestKey !== undefined) this.idempotency.delete(oldestKey);
    }
    this.idempotency.set(scopeKey, {
      digest: payloadDigest,
      result,
      created_at: nowIso(),
    });
    return { ...result, replayed: false };
  }
}

const companionHubs = new WeakMap<ControlPlane, MobileCompanionHub>();

export function companionHubFor(control: ControlPlane): MobileCompanionHub {
  let hub = companionHubs.get(control);
  if (!hub) {
    hub = new MobileCompanionHub();
    hub.attach(control);
    companionHubs.set(control, hub);
  }
  return hub;
}

export function attachMobileCompanionHub(control: ControlPlane): MobileCompanionHub {
  return companionHubFor(control);
}
