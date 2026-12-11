/**
 * Pure in-memory admission and fairness primitive for runtime work.
 *
 * Reservations are made at admission and are held by every non-terminal item:
 * queued, claimed, paused, and unknown. Cancellation and terminal settlement
 * release the reservation. In particular, unknown is never a retry signal and
 * cannot silently release budget; reconcile (or an explicit cancellation)
 * must close it first.
 */

export const QUEUE_PRIORITIES = [100, 80, 70, 40, 20] as const;
export type QueuePriority = (typeof QUEUE_PRIORITIES)[number];

export type QueueItemState =
  | "queued"
  | "claimed"
  | "paused"
  | "unknown"
  | "cancelled"
  | "completed"
  | "failed";

export type QueueTerminalState = Exclude<QueueItemState, "queued" | "claimed" | "paused" | "unknown">;

export interface QueueItem {
  readonly id: string;
  readonly ownerId: string;
  readonly teamId: string;
  readonly runtimeId: string;
  readonly priority: QueuePriority;
  /** Reservation units charged to all four quota layers. */
  readonly budget: number;
  readonly enqueuedAt: number;
  /** Optional expected release time used to produce Retry-After diagnostics. */
  readonly releaseAt?: number;
  readonly state: QueueItemState;
  readonly claimedAt?: number;
  readonly finishedAt?: number;
}

export interface QueueItemInput {
  readonly id: string;
  readonly ownerId: string;
  readonly teamId: string;
  readonly runtimeId: string;
  readonly priority: QueuePriority;
  readonly budget?: number;
  readonly enqueuedAt?: number;
  readonly releaseAt?: number;
}

export interface QuotaTable {
  readonly global?: number;
  readonly owner?: Readonly<Record<string, number>>;
  readonly team?: Readonly<Record<string, number>>;
  readonly runtime?: Readonly<Record<string, number>>;
}

export interface FairQueueConfig {
  /** Maximum number of non-terminal items, regardless of their state. */
  readonly maxItems: number;
  /** Optional separate limit for items waiting to be claimed. */
  readonly maxQueuedItems?: number;
  /** Each configured quota is a budget-unit limit, not an item count. */
  readonly quotas?: QuotaTable;
  readonly now?: () => number;
}

export type QuotaDimension = "global" | "owner" | "team" | "runtime";

export interface QuotaUsage {
  readonly limit: number;
  readonly reserved: number;
  readonly available: number;
}

export interface BudgetReservations {
  readonly global: QuotaUsage;
  readonly owner: Readonly<Record<string, QuotaUsage>>;
  readonly team: Readonly<Record<string, QuotaUsage>>;
  readonly runtime: Readonly<Record<string, QuotaUsage>>;
}

export interface QueueCounts {
  readonly total: number;
  readonly queued: number;
  readonly claimed: number;
  readonly paused: number;
  readonly unknown: number;
  readonly cancelled: number;
  readonly completed: number;
  readonly failed: number;
}

export type AdmissionRejectionCode =
  | "queue_full"
  | "quota_exceeded"
  | "duplicate_id"
  | "invalid_item";

export interface AdmissionDiagnostic {
  readonly code: AdmissionRejectionCode;
  readonly message: string;
  readonly blockedBy?: readonly QuotaDimension[];
  /** Milliseconds until admission may become possible, when knowable. */
  readonly retryAfterMs?: number;
  /** HTTP Retry-After compatible whole seconds, when knowable. */
  readonly retryAfterSeconds?: number;
}

export type AdmissionResult =
  | {
      readonly admitted: true;
      readonly item: QueueItem;
      readonly reservation: BudgetReservations;
    }
  | {
      readonly admitted: false;
      readonly diagnostic: AdmissionDiagnostic;
    };

export interface ClaimOptions {
  readonly runtimeId?: string;
  readonly now?: number;
}

export interface ClaimResult {
  readonly claimed: true;
  readonly item: QueueItem;
}

export interface RejectedClaim {
  readonly claimed: false;
  readonly reason: "empty" | "runtime_empty";
}

const DEFAULT_BUDGET = 1;
const PRIORITY_SET = new Set<number>(QUEUE_PRIORITIES);

function copyItem(item: QueueItem): QueueItem {
  return { ...item };
}

function copyUsage(usage: QuotaUsage): QuotaUsage {
  return { ...usage };
}

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function quotaLimit(table: Readonly<Record<string, number>> | undefined, key: string): number {
  const value = table?.[key];
  return value === undefined ? Number.POSITIVE_INFINITY : value;
}

function formatRetry(now: number, at: number | undefined): Pick<AdmissionDiagnostic, "retryAfterMs" | "retryAfterSeconds"> {
  if (at === undefined || !Number.isFinite(at)) return {};
  const retryAfterMs = Math.max(0, Math.ceil(at - now));
  return { retryAfterMs, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
}

/**
 * A deterministic, single-process queue. Persistence and locking belong to
 * the caller; this module deliberately has no I/O, timers, or randomness.
 */
export class FairQueue {
  private readonly maxItems: number;
  private readonly maxQueuedItems: number;
  private readonly quotas: QuotaTable;
  private readonly now: () => number;
  private readonly items = new Map<string, QueueItem>();
  private sequence = 0;
  private readonly order = new Map<string, number>();
  private readonly teamCursor = new Map<QueuePriority, number>();
  private readonly ownerCursor = new Map<string, number>();

  public constructor(config: FairQueueConfig) {
    if (!Number.isInteger(config.maxItems) || config.maxItems < 1) {
      throw new RangeError("maxItems must be a positive integer");
    }
    this.maxItems = config.maxItems;
    this.maxQueuedItems = config.maxQueuedItems ?? config.maxItems;
    if (!Number.isInteger(this.maxQueuedItems) || this.maxQueuedItems < 1 || this.maxQueuedItems > this.maxItems) {
      throw new RangeError("maxQueuedItems must be a positive integer no greater than maxItems");
    }
    this.quotas = config.quotas ?? {};
    this.now = config.now ?? Date.now;
    this.validateQuotaConfig();
  }

  public admit(input: QueueItemInput): AdmissionResult {
    const now = input.enqueuedAt ?? this.now();
    const invalid = this.validateInput(input, now);
    if (invalid) return { admitted: false, diagnostic: invalid };

    if (this.items.has(input.id)) {
      return {
        admitted: false,
        diagnostic: { code: "duplicate_id", message: `queue item ${input.id} already exists` },
      };
    }

    const active = this.activeItems();
    const full = active.length >= this.maxItems;
    if (full || active.filter((item) => item.state === "queued").length >= this.maxQueuedItems) {
      const retryAt = full ? this.earliestKnownRelease(active, now) : undefined;
      return {
        admitted: false,
        diagnostic: {
          code: "queue_full",
          message: "queue capacity is exhausted",
          ...formatRetry(now, retryAt),
        },
      };
    }

    const budget = input.budget ?? DEFAULT_BUDGET;
    const blockedBy = this.blockedDimensions(input, budget, active);
    if (blockedBy.length > 0) {
      const retryAt = this.earliestCapacityAt(input, budget, blockedBy, active, now);
      return {
        admitted: false,
        diagnostic: {
          code: "quota_exceeded",
          message: `quota exceeded for ${blockedBy.join(", ")}`,
          blockedBy,
          ...formatRetry(now, retryAt),
        },
      };
    }

    const item: QueueItem = {
      id: input.id,
      ownerId: input.ownerId,
      teamId: input.teamId,
      runtimeId: input.runtimeId,
      priority: input.priority,
      budget,
      enqueuedAt: now,
      ...(input.releaseAt === undefined ? {} : { releaseAt: input.releaseAt }),
      state: "queued",
    };
    this.items.set(item.id, item);
    this.order.set(item.id, this.sequence++);
    return { admitted: true, item: copyItem(item), reservation: this.reservations() };
  }

  /** Claim highest priority first; ties rotate teams, then owners within a team. */
  public claim(options: ClaimOptions = {}): ClaimResult | RejectedClaim {
    const candidates = this.activeItems().filter(
      (item) => item.state === "queued" && (options.runtimeId === undefined || item.runtimeId === options.runtimeId),
    );
    if (candidates.length === 0) {
      return { claimed: false, reason: options.runtimeId === undefined ? "empty" : "runtime_empty" };
    }

    const priority = Math.max(...candidates.map((item) => item.priority)) as QueuePriority;
    const atPriority = candidates.filter((item) => item.priority === priority);
    const teams = [...new Set(atPriority.map((item) => item.teamId))].sort();
    const teamIndex = this.rotatingIndex(teams, this.teamCursor.get(priority) ?? 0);
    const teamId = teams[teamIndex];
    const inTeam = atPriority.filter((item) => item.teamId === teamId);
    const owners = [...new Set(inTeam.map((item) => item.ownerId))].sort();
    const ownerKey = `${priority}:${teamId}`;
    const ownerIndex = this.rotatingIndex(owners, this.ownerCursor.get(ownerKey) ?? 0);
    const ownerId = owners[ownerIndex];
    const selected = inTeam
      .filter((item) => item.ownerId === ownerId)
      .sort((a, b) => (this.order.get(a.id) ?? 0) - (this.order.get(b.id) ?? 0))[0];

    this.teamCursor.set(priority, (teamIndex + 1) % teams.length);
    this.ownerCursor.set(ownerKey, (ownerIndex + 1) % owners.length);
    const claimed: QueueItem = {
      ...selected,
      state: "claimed",
      claimedAt: options.now ?? this.now(),
    };
    this.items.set(claimed.id, claimed);
    return { claimed: true, item: copyItem(claimed) };
  }

  public claimNext(options: ClaimOptions = {}): ClaimResult | RejectedClaim {
    return this.claim(options);
  }

  public get(id: string): QueueItem | undefined {
    const item = this.items.get(id);
    return item && copyItem(item);
  }

  public counts(): QueueCounts {
    const counts: Record<QueueItemState, number> = {
      queued: 0,
      claimed: 0,
      paused: 0,
      unknown: 0,
      cancelled: 0,
      completed: 0,
      failed: 0,
    };
    for (const item of this.items.values()) counts[item.state] += 1;
    return {
      total: counts.queued + counts.claimed + counts.paused + counts.unknown,
      ...counts,
    };
  }

  public reservations(): BudgetReservations {
    const owner = new Map<string, number>();
    const team = new Map<string, number>();
    const runtime = new Map<string, number>();
    let global = 0;
    for (const item of this.activeItems()) {
      global += item.budget;
      owner.set(item.ownerId, (owner.get(item.ownerId) ?? 0) + item.budget);
      team.set(item.teamId, (team.get(item.teamId) ?? 0) + item.budget);
      runtime.set(item.runtimeId, (runtime.get(item.runtimeId) ?? 0) + item.budget);
    }
    return {
      global: this.usage(this.quotas.global ?? Number.POSITIVE_INFINITY, global),
      owner: this.usageTable(this.quotas.owner, owner),
      team: this.usageTable(this.quotas.team, team),
      runtime: this.usageTable(this.quotas.runtime, runtime),
    };
  }

  public pause(id: string): QueueItem {
    const item = this.require(id);
    if (item.state !== "queued" && item.state !== "claimed") throw new Error(`cannot pause ${item.state} item ${id}`);
    return this.update(item, "paused");
  }

  public resume(id: string): QueueItem {
    const item = this.require(id);
    if (item.state !== "paused") throw new Error(`cannot resume ${item.state} item ${id}`);
    return this.update(item, "queued");
  }

  public markUnknown(id: string): QueueItem {
    const item = this.require(id);
    if (item.state !== "claimed") throw new Error(`only claimed items can become unknown: ${id}`);
    return this.update(item, "unknown");
  }

  public reconcile(id: string, outcome: "completed" | "failed" | "cancelled" | "unknown"): QueueItem {
    const item = this.require(id);
    if (item.state !== "unknown") throw new Error(`only unknown items can be reconciled: ${id}`);
    return outcome === "unknown" ? copyItem(item) : this.update(item, outcome);
  }

  /** Low-level explicit requeue after recovery. ControlPlane recovery settles the original turn. */
  public requeueAfterRecovery(id: string): QueueItem {
    const item = this.require(id);
    if (item.state !== "unknown") throw new Error(`only unknown items can be requeued: ${id}`);
    const { claimedAt: _claimedAt, ...queued } = item;
    return this.update(queued, "queued");
  }

  public settle(id: string, outcome: "completed" | "failed" | "cancelled"): QueueItem {
    const item = this.require(id);
    if (item.state !== "claimed" && item.state !== "queued" && item.state !== "paused") {
      throw new Error(`cannot settle ${item.state} item ${id}`);
    }
    return this.update(item, outcome);
  }

  public cancel(id: string): QueueItem {
    const item = this.require(id);
    if (item.state === "completed" || item.state === "failed" || item.state === "cancelled") {
      throw new Error(`cannot cancel terminal item ${id}`);
    }
    // Cancellation releases budget even for unknown: it cancels local work,
    // but does not claim that an external side effect was undone.
    return this.update(item, "cancelled");
  }

  private validateQuotaConfig(): void {
    const values = [this.quotas.global, ...Object.values(this.quotas.owner ?? {}), ...Object.values(this.quotas.team ?? {}), ...Object.values(this.quotas.runtime ?? {})];
    if (values.some((value) => value !== undefined && (!Number.isFinite(value) || value < 0))) {
      throw new RangeError("quota limits must be finite non-negative numbers");
    }
  }

  private validateInput(input: QueueItemInput, now: number): AdmissionDiagnostic | undefined {
    if (![input.id, input.ownerId, input.teamId, input.runtimeId].every((value) => typeof value === "string" && value.length > 0)) {
      return { code: "invalid_item", message: "id, ownerId, teamId, and runtimeId are required" };
    }
    if (!PRIORITY_SET.has(input.priority)) return { code: "invalid_item", message: "priority must be one of 100, 80, 70, 40, or 20" };
    if (!finitePositive(input.budget ?? DEFAULT_BUDGET)) return { code: "invalid_item", message: "budget must be a positive finite number" };
    if (!Number.isFinite(now)) return { code: "invalid_item", message: "enqueuedAt must be finite" };
    if (input.releaseAt !== undefined && !Number.isFinite(input.releaseAt)) return { code: "invalid_item", message: "releaseAt must be finite" };
    return undefined;
  }

  private activeItems(): QueueItem[] {
    return [...this.items.values()].filter((item) => item.state === "queued" || item.state === "claimed" || item.state === "paused" || item.state === "unknown");
  }

  private blockedDimensions(input: QueueItemInput, budget: number, active: QueueItem[]): QuotaDimension[] {
    const dimensions: QuotaDimension[] = [];
    const global = active.reduce((sum, item) => sum + item.budget, 0);
    if (global + budget > (this.quotas.global ?? Number.POSITIVE_INFINITY)) dimensions.push("global");
    const owner = active.filter((item) => item.ownerId === input.ownerId).reduce((sum, item) => sum + item.budget, 0);
    if (owner + budget > quotaLimit(this.quotas.owner, input.ownerId)) dimensions.push("owner");
    const team = active.filter((item) => item.teamId === input.teamId).reduce((sum, item) => sum + item.budget, 0);
    if (team + budget > quotaLimit(this.quotas.team, input.teamId)) dimensions.push("team");
    const runtime = active.filter((item) => item.runtimeId === input.runtimeId).reduce((sum, item) => sum + item.budget, 0);
    if (runtime + budget > quotaLimit(this.quotas.runtime, input.runtimeId)) dimensions.push("runtime");
    return dimensions;
  }

  private earliestCapacityAt(input: QueueItemInput, budget: number, dimensions: readonly QuotaDimension[], active: QueueItem[], now: number): number | undefined {
    const times = dimensions.map((dimension) => {
      const relevant = active.filter((item) => this.sameDimension(item, input, dimension));
      const limit = this.dimensionLimit(input, dimension);
      const required = relevant.reduce((sum, item) => sum + item.budget, 0) + budget - limit;
      let released = 0;
      for (const item of relevant.filter((item) => item.releaseAt !== undefined).sort((a, b) => (a.releaseAt ?? 0) - (b.releaseAt ?? 0))) {
        released += item.budget;
        if (released >= required) return item.releaseAt;
      }
      return undefined;
    });
    if (times.some((time) => time === undefined)) return undefined;
    return Math.max(now, ...(times as number[]));
  }

  private sameDimension(item: QueueItem, input: QueueItemInput, dimension: QuotaDimension): boolean {
    return dimension === "global" || (dimension === "owner" && item.ownerId === input.ownerId) || (dimension === "team" && item.teamId === input.teamId) || (dimension === "runtime" && item.runtimeId === input.runtimeId);
  }

  private dimensionLimit(input: QueueItemInput, dimension: QuotaDimension): number {
    if (dimension === "global") return this.quotas.global ?? Number.POSITIVE_INFINITY;
    if (dimension === "owner") return quotaLimit(this.quotas.owner, input.ownerId);
    if (dimension === "team") return quotaLimit(this.quotas.team, input.teamId);
    return quotaLimit(this.quotas.runtime, input.runtimeId);
  }

  private earliestKnownRelease(items: readonly QueueItem[], now: number): number | undefined {
    const releases = items.map((item) => item.releaseAt).filter((at): at is number => at !== undefined && at >= now);
    return releases.length === 0 ? undefined : Math.min(...releases);
  }

  private rotatingIndex(values: readonly string[], cursor: number): number {
    return values.length === 0 ? 0 : cursor % values.length;
  }

  private usage(limit: number, reserved: number): QuotaUsage {
    return { limit, reserved, available: Math.max(0, limit - reserved) };
  }

  private usageTable(table: Readonly<Record<string, number>> | undefined, reserved: ReadonlyMap<string, number>): Readonly<Record<string, QuotaUsage>> {
    const keys = new Set([...Object.keys(table ?? {}), ...reserved.keys()]);
    return Object.fromEntries([...keys].sort().map((key) => [key, copyUsage(this.usage(quotaLimit(table, key), reserved.get(key) ?? 0))]));
  }

  private require(id: string): QueueItem {
    const item = this.items.get(id);
    if (!item) throw new Error(`unknown queue item ${id}`);
    return item;
  }

  private update(item: QueueItem, state: QueueItemState): QueueItem {
    const updated: QueueItem = {
      ...item,
      state,
      ...(state === "cancelled" || state === "completed" || state === "failed" ? { finishedAt: this.now() } : {}),
    };
    this.items.set(item.id, updated);
    return copyItem(updated);
  }
}

export function createFairQueue(config: FairQueueConfig): FairQueue {
  return new FairQueue(config);
}
