export type QueueItemStatus = 'queued' | 'claimed' | 'completed' | 'failed' | 'cancelled';

export type QueueItem = {
  queue_item_id: string;
  owner_ref: string;
  lane_ref: string;
  item_kind: string;
  payload: Record<string, unknown>;
  status: QueueItemStatus;
  priority: number;
  available_at: string;
  attempt_count: number;
  max_attempts: number;
  claimed_by?: string;
  claimed_at?: string;
  lease_expires_at?: string;
  completed_at?: string;
  last_error?: string;
  dedupe_key?: string;
  created_at: string;
  updated_at: string;
};

export type QueueAdmissionInput = Pick<QueueItem, 'queue_item_id' | 'owner_ref' | 'lane_ref' | 'item_kind' | 'payload'> & Partial<Pick<QueueItem,
  'priority' | 'available_at' | 'max_attempts' | 'dedupe_key' | 'created_at' | 'updated_at'
>>;

export type QueueAdmission =
  | { accepted: true; item: QueueItem }
  | { accepted: false; reason: 'duplicate' | 'lane_saturated' | 'invalid' };

export type QueueClaimOptions = {
  now?: Date | string;
  leaseMs?: number;
  workerRef: string;
  laneRef?: string;
  ownerRef?: string;
};

const asTime = (value: Date | string): number => {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : NaN;
};

const isoNow = () => new Date().toISOString();

function validInput(input: QueueAdmissionInput): boolean {
  return Boolean(input.queue_item_id && input.owner_ref && input.lane_ref && input.item_kind && input.payload &&
    (input.max_attempts === undefined || Number.isInteger(input.max_attempts) && input.max_attempts > 0));
}

/** Pure admission decision; callers persist the accepted item with Drizzle. */
export function admitQueueItem(
  input: QueueAdmissionInput,
  existing: readonly QueueItem[] = [],
  options: { laneCapacity?: number } = {},
): QueueAdmission {
  if (!validInput(input)) return { accepted: false, reason: 'invalid' };
  if (existing.some((item) => item.queue_item_id === input.queue_item_id ||
    (input.dedupe_key !== undefined && item.owner_ref === input.owner_ref && item.dedupe_key === input.dedupe_key && item.status !== 'cancelled'))) {
    return { accepted: false, reason: 'duplicate' };
  }
  if (options.laneCapacity !== undefined) {
    const active = existing.filter((item) => item.owner_ref === input.owner_ref && item.lane_ref === input.lane_ref &&
      (item.status === 'queued' || item.status === 'claimed')).length;
    if (active >= options.laneCapacity) return { accepted: false, reason: 'lane_saturated' };
  }
  const now = isoNow();
  return {
    accepted: true,
    item: {
      queue_item_id: input.queue_item_id,
      owner_ref: input.owner_ref,
      lane_ref: input.lane_ref,
      item_kind: input.item_kind,
      payload: input.payload,
      status: 'queued',
      priority: input.priority ?? 0,
      available_at: input.available_at ?? now,
      attempt_count: 0,
      max_attempts: input.max_attempts ?? 3,
      ...(input.dedupe_key === undefined ? {} : { dedupe_key: input.dedupe_key }),
      created_at: input.created_at ?? now,
      updated_at: input.updated_at ?? now,
    },
  };
}

/**
 * Claims one eligible item without SQL or shared mutable state. The returned item is a copy,
 * making the helper safe to use in tests and callers that own the repository mutation.
 */
export function claimNextQueueItem(items: readonly QueueItem[], options: QueueClaimOptions): QueueItem | undefined {
  const now = asTime(options.now ?? new Date());
  const leaseMs = options.leaseMs ?? 30_000;
  if (!Number.isFinite(now) || !Number.isFinite(leaseMs) || leaseMs <= 0 || !options.workerRef) return undefined;
  const candidate = items
    .filter((item) => item.status === 'queued' &&
      (options.ownerRef === undefined || item.owner_ref === options.ownerRef) &&
      (options.laneRef === undefined || item.lane_ref === options.laneRef) &&
      asTime(item.available_at) <= now && item.attempt_count < item.max_attempts)
    .sort((a, b) => b.priority - a.priority || asTime(a.created_at) - asTime(b.created_at))[0];
  if (!candidate) return undefined;
  const claimedAt = new Date(now).toISOString();
  return {
    ...candidate,
    status: 'claimed',
    attempt_count: candidate.attempt_count + 1,
    claimed_by: options.workerRef,
    claimed_at: claimedAt,
    lease_expires_at: new Date(now + leaseMs).toISOString(),
    updated_at: claimedAt,
  };
}

/** Apply a claim returned by claimNextQueueItem to a mutable in-memory collection. */
export function applyQueueClaim(items: QueueItem[], claim: QueueItem): boolean {
  const index = items.findIndex((item) => item.queue_item_id === claim.queue_item_id);
  if (index < 0 || items[index].status !== 'queued') return false;
  items[index] = claim;
  return true;
}

export function releaseExpiredQueueClaims(items: QueueItem[], now: Date | string = new Date()): number {
  const nowMs = asTime(now);
  let released = 0;
  for (const item of items) {
    if (item.status !== 'claimed' || !item.lease_expires_at || asTime(item.lease_expires_at) > nowMs) continue;
    item.status = item.attempt_count >= item.max_attempts ? 'failed' : 'queued';
    item.claimed_by = undefined;
    item.claimed_at = undefined;
    item.lease_expires_at = undefined;
    item.updated_at = now instanceof Date ? now.toISOString() : now;
    released += 1;
  }
  return released;
}

export class InMemoryQueueRepository {
  readonly items: QueueItem[] = [];

  admit(input: QueueAdmissionInput, options: { laneCapacity?: number } = {}): QueueAdmission {
    const result = admitQueueItem(input, this.items, options);
    if (result.accepted) this.items.push(result.item);
    return result;
  }

  claim(options: QueueClaimOptions): QueueItem | undefined {
    const claim = claimNextQueueItem(this.items, options);
    if (claim) applyQueueClaim(this.items, claim);
    return claim;
  }

  releaseExpired(now: Date | string = new Date()): number {
    return releaseExpiredQueueClaims(this.items, now);
  }
}
