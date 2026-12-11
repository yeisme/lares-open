import { RunCheckpointStore } from '../run-kernel/checkpoint.js';
import { sql } from 'drizzle-orm';
import { TransactionRollbackError } from 'drizzle-orm/errors';
import type { AssistantDb } from './client.js';

export type RuntimeEnvelope = Record<string, unknown>;

export type RunAdmission = {
  runRef: string;
  ownerRef: string;
  laneRef?: string;
  status?: string;
  priority?: number;
  retryPolicy?: RuntimeEnvelope;
  source?: string;
  correlationRef?: string;
  data?: RuntimeEnvelope;
  queue?: {
    queueItemId: string;
    itemKind: string;
    payload?: RuntimeEnvelope;
    maxAttempts?: number;
    dedupeKey?: string;
  };
};

export type RuntimeRun = {
  runRef: string;
  ownerRef: string;
  status: string;
  priority: number;
  leaseToken: string | null;
  leaseUntil: Date | null;
  heartbeatAt: Date | null;
  source: string;
  correlationRef: string | null;
  data: RuntimeEnvelope;
};

export type QueueClaim = {
  queueItemId: string;
  ownerRef?: string;
  laneRef?: string;
  workerRef: string;
  leaseToken: string;
  leaseMs?: number;
  now?: Date;
};

export type QueueRuntimeItem = {
  queueItemId: string;
  ownerRef: string;
  laneRef: string;
  itemKind: string;
  status: string;
  priority: number;
  attemptCount: number;
  leaseToken: string | null;
  leaseUntil: Date | null;
  data: RuntimeEnvelope;
};

export type ClaimedQueueItem = {
  queueItemId: string;
  ownerRef: string;
  laneRef: string;
  itemKind: string;
  status: string;
  priority: number;
  attemptCount: number;
  claimedBy: string;
  leaseToken: string;
  leaseUntil: Date;
  data: RuntimeEnvelope;
};

export type ProjectionVersion = {
  projectionRef: string;
  ownerRef: string;
  projectionName: string;
  version: number;
  lastEventId: string | null;
  state: RuntimeEnvelope;
};

export type EventAppend = {
  eventId: string;
  ownerRef: string;
  eventType: string;
  aggregateType: string;
  aggregateRef: string;
  data?: RuntimeEnvelope;
  correlationRef?: string;
  causationRef?: string;
  revision?: number;
  source?: string;
};

export type RuntimeEvent = EventAppend & { eventSeq: number };

export type OutboxLease = {
  effectId?: string;
  ownerRef?: string;
  retryMode?: 'safe_retry' | 'uncertain_no_replay' | 'reconcile_only';
  workerRef: string;
  leaseToken: string;
  leaseMs?: number;
  now?: Date;
};

export type ClaimedOutboxEffect = {
  effectId: string;
  ownerRef: string;
  runRef: string | null;
  effectKind: string;
  status: string;
  attemptCount: number;
  claimedBy?: string;
  leaseToken: string;
  leaseUntil: Date;
  data: RuntimeEnvelope;
};

export type OutboxSettlement = {
  status: 'completed' | 'failed' | 'pending' | 'unknown';
  resultSummary?: string;
  error?: string;
};

export type OutboxAdmission = {
  effectId: string;
  ownerRef: string;
  runRef?: string;
  effectKind: string;
  payload?: RuntimeEnvelope;
  data?: RuntimeEnvelope;
  status?: string;
  priority?: number;
  retryPolicy?: RuntimeEnvelope;
  availableAt?: Date;
  source?: string;
  correlationRef?: string;
};

export type ExecutionSettlement = {
  effect?: {
    effectId: string;
    leaseToken: string;
    settlement: OutboxSettlement;
  };
  queue?: {
    queueItemId: string;
    leaseToken: string;
    status: string;
    lastError?: string;
  };
  run?: {
    runRef: string;
    status: string;
    summary?: string;
    data?: RuntimeEnvelope;
    leaseToken?: string;
  };
  event?: EventAppend;
  projection?: {
    projectionRef: string;
    ownerRef: string;
    projectionName: string;
    state?: RuntimeEnvelope;
    lastEventId?: string;
    expectedVersion?: number;
  };
};

type Row = Record<string, unknown>;

const object = (value: unknown): RuntimeEnvelope => (value && typeof value === 'object' && !Array.isArray(value)
  ? value as RuntimeEnvelope : {});
const json = (value: unknown) => sql`${JSON.stringify(value ?? {})}::jsonb`;
const timestamp = (value: Date): string => value.toISOString();
const row = <T extends Row>(rows: unknown): T | undefined => (rows as T[])[0];
const commandCount = (result: unknown): number => {
  if (!result || typeof result !== 'object' || !('count' in result)) return 0;
  const count = (result as { count?: unknown }).count;
  return typeof count === 'number' ? count : Number(count ?? 0);
};

type RuntimeSqlExecutor = Pick<AssistantDb, 'execute'>;

type ProjectionVersionInput = {
  projectionRef: string;
  ownerRef: string;
  projectionName: string;
  expectedVersion?: number;
  state?: RuntimeEnvelope;
  lastEventId?: string;
};

const projectionReturning = sql`projection_ref AS "projectionRef", owner_ref AS "ownerRef", projection_name AS "projectionName",
  version, last_event_id AS "lastEventId", state_json AS state`;

const advanceProjectionVersion = async (
  executor: RuntimeSqlExecutor,
  input: ProjectionVersionInput,
): Promise<ProjectionVersion | undefined> => {
  if (input.expectedVersion === undefined) {
    return row<ProjectionVersion>(await executor.execute(sql`
      INSERT INTO assistant_projection_versions
        (projection_ref, owner_ref, projection_name, version, last_event_id, state_json)
      VALUES
        (${input.projectionRef}, ${input.ownerRef}, ${input.projectionName}, 1,
         ${input.lastEventId ?? null}, ${json(input.state)})
      ON CONFLICT (owner_ref, projection_name) DO UPDATE
        SET version = assistant_projection_versions.version + 1,
            last_event_id = EXCLUDED.last_event_id,
            state_json = EXCLUDED.state_json,
            updated_at = now()
      RETURNING ${projectionReturning}
    `));
  }
  const expectedVersion = input.expectedVersion;
  if (expectedVersion === 0) {
    return row<ProjectionVersion>(await executor.execute(sql`
      INSERT INTO assistant_projection_versions
        (projection_ref, owner_ref, projection_name, version, last_event_id, state_json)
      VALUES
        (${input.projectionRef}, ${input.ownerRef}, ${input.projectionName}, 1,
         ${input.lastEventId ?? null}, ${json(input.state)})
      ON CONFLICT (owner_ref, projection_name) DO NOTHING
      RETURNING ${projectionReturning}
    `));
  }

  return row<ProjectionVersion>(await executor.execute(sql`
    UPDATE assistant_projection_versions
    SET version = version + 1,
        last_event_id = ${input.lastEventId ?? null}, state_json = ${json(input.state)}, updated_at = now()
    WHERE owner_ref = ${input.ownerRef} AND projection_name = ${input.projectionName}
      AND version = ${expectedVersion}
    RETURNING ${projectionReturning}
  `));
};

/**
 * PostgreSQL canonical runtime persistence. Claim mutations deliberately live here so
 * callers cannot accidentally implement a read-then-write lease race.
 */
export class RuntimeRepository {
  readonly runCheckpoints: RunCheckpointStore;
  constructor(private readonly db: AssistantDb) { this.runCheckpoints = new RunCheckpointStore(db); }

  async listRuns(ownerRef: string): Promise<RuntimeRun[]> {
    const rows = await this.db.execute(sql`
      SELECT run_ref AS "runRef", owner_ref AS "ownerRef", status, priority,
        lease_token AS "leaseToken", lease_until AS "leaseUntil", heartbeat_at AS "heartbeatAt",
        source, correlation_ref AS "correlationRef", data_json AS data
      FROM assistant_runs
      WHERE owner_ref = ${ownerRef}
      ORDER BY created_at ASC, run_ref ASC
    `);
    // SAFETY: selected aliases match RuntimeRun and this repository owns the SQL shape.
    return (rows as unknown as RuntimeRun[]).map((run) => ({ ...run, data: object(run.data) }));
  }

  async listQueueItems(ownerRef: string): Promise<QueueRuntimeItem[]> {
    const rows = await this.db.execute(sql`
      SELECT queue_item_id AS "queueItemId", owner_ref AS "ownerRef", lane_ref AS "laneRef",
        item_kind AS "itemKind", status, priority, attempt_count AS "attemptCount",
        lease_token AS "leaseToken", lease_until AS "leaseUntil", data_json AS data
      FROM assistant_queue_items
      WHERE owner_ref = ${ownerRef}
      ORDER BY created_at ASC, queue_item_id ASC
    `);
    // SAFETY: selected aliases match QueueRuntimeItem and this repository owns the SQL shape.
    return (rows as unknown as QueueRuntimeItem[]).map((item) => ({ ...item, data: object(item.data) }));
  }

  async admitRun(input: RunAdmission): Promise<RuntimeRun> {
    return this.db.transaction(async (tx) => {
      const run = row<RuntimeRun>(await tx.execute(sql`
        INSERT INTO assistant_runs
          (run_ref, owner_ref, lane_ref, status, priority, retry_policy, source, correlation_ref, data_json)
        VALUES
          (${input.runRef}, ${input.ownerRef}, ${input.laneRef ?? null}, ${input.status ?? 'admitted'},
           ${input.priority ?? 0}, ${json(input.retryPolicy)}, ${input.source ?? 'runtime'},
           ${input.correlationRef ?? null}, ${json(input.data)})
        RETURNING run_ref AS "runRef", owner_ref AS "ownerRef", status, priority,
          lease_token AS "leaseToken", lease_until AS "leaseUntil", heartbeat_at AS "heartbeatAt",
          source, correlation_ref AS "correlationRef", data_json AS data
      `));
      if (!run) throw new Error('runtime admission did not return a run');
      if (input.queue) {
        await tx.execute(sql`
          INSERT INTO assistant_queue_items
            (queue_item_id, owner_ref, lane_ref, item_kind, payload_json, data_json, priority,
             retry_policy, max_attempts, source, correlation_ref, dedupe_key)
          VALUES
            (${input.queue.queueItemId}, ${input.ownerRef}, ${input.laneRef ?? 'default'},
             ${input.queue.itemKind}, ${json(input.queue.payload)}, ${json(input.data)}, ${input.priority ?? 0},
             ${json(input.retryPolicy)}, ${input.queue.maxAttempts ?? 3}, ${input.source ?? 'runtime'},
             ${input.correlationRef ?? null}, ${input.queue.dedupeKey ?? null})
        `);
      }
      return { ...run, data: object(run.data) };
    });
  }

  async claimQueueItem(input: QueueClaim): Promise<ClaimedQueueItem | undefined> {
    const now = input.now ?? new Date();
    const until = new Date(now.getTime() + (input.leaseMs ?? 30_000));
    const nowPredicate = input.now ? sql`${timestamp(now)}` : sql`now()`;
    const claimed = await this.db.transaction(async (tx) => {
      const item = row<ClaimedQueueItem>(await tx.execute(sql`
      WITH candidate AS (
        SELECT queue_item_id
        FROM assistant_queue_items
        WHERE queue_item_id = ${input.queueItemId}
          AND attempt_count < max_attempts
          AND (
            (status = 'queued' AND available_at <= ${nowPredicate})
            OR (
              status = 'claimed'
              AND lease_until <= ${nowPredicate}
              AND COALESCE(retry_policy->>'mode', 'uncertain_no_replay') = 'safe_retry'
            )
          )
          ${input.ownerRef ? sql`AND owner_ref = ${input.ownerRef}` : sql``}
          ${input.laneRef ? sql`AND lane_ref = ${input.laneRef}` : sql``}
        ORDER BY priority DESC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE assistant_queue_items AS item
      SET status = 'claimed', attempt_count = item.attempt_count + 1,
          claimed_by = ${input.workerRef}, claimed_at = ${timestamp(now)},
          lease_token = ${input.leaseToken}, lease_until = ${timestamp(until)}, heartbeat_at = ${timestamp(now)},
          updated_at = ${timestamp(now)}
      FROM candidate
      WHERE item.queue_item_id = candidate.queue_item_id
      RETURNING item.queue_item_id AS "queueItemId", item.owner_ref AS "ownerRef",
        item.lane_ref AS "laneRef", item.item_kind AS "itemKind", item.status,
        item.priority, item.attempt_count AS "attemptCount", item.claimed_by AS "claimedBy",
        item.lease_token AS "leaseToken", item.lease_until AS "leaseUntil", item.data_json AS data
    `));
      if (!item) return undefined;
      const leaseUntil = item.leaseUntil instanceof Date ? item.leaseUntil : new Date(item.leaseUntil);
      await tx.execute(sql`
        UPDATE assistant_runs
        SET lease_token = ${item.leaseToken}, lease_until = ${timestamp(leaseUntil)},
            heartbeat_at = ${timestamp(now)}, updated_at = ${timestamp(now)}
        WHERE run_ref = ${item.queueItemId} AND owner_ref = ${item.ownerRef}
      `);
      return item;
    });
    return claimed ? { ...claimed, data: object(claimed.data) } : undefined;
  }

  async heartbeatQueueItem(input: QueueClaim): Promise<boolean> {
    const at = input.now ?? new Date();
    const until = new Date(at.getTime() + (input.leaseMs ?? 30_000));
    const result = await this.db.execute(sql`
      UPDATE assistant_queue_items
      SET heartbeat_at = ${timestamp(at)}, lease_until = ${timestamp(until)}, updated_at = ${timestamp(at)}
      WHERE queue_item_id = ${input.queueItemId} AND status = 'claimed'
        AND claimed_by = ${input.workerRef} AND lease_token = ${input.leaseToken}
        AND lease_until > ${timestamp(at)}
    `);
    return commandCount(result) > 0;
  }

  async admitOutboxEffect(input: OutboxAdmission): Promise<ClaimedOutboxEffect> {
    const effect = row<ClaimedOutboxEffect>(await this.db.execute(sql`
      INSERT INTO assistant_outbox_effects
        (effect_id, owner_ref, run_ref, effect_kind, payload_json, data_json, status, priority,
         retry_policy, available_at, source, correlation_ref)
      VALUES (${input.effectId}, ${input.ownerRef}, ${input.runRef ?? null}, ${input.effectKind},
        ${json(input.payload)}, ${json(input.data ?? input.payload)}, ${input.status ?? 'pending'},
        ${input.priority ?? 0}, ${json(input.retryPolicy)}, ${timestamp(input.availableAt ?? new Date())},
        ${input.source ?? 'runtime'}, ${input.correlationRef ?? input.runRef ?? null})
      RETURNING effect_id AS "effectId", owner_ref AS "ownerRef", run_ref AS "runRef",
        effect_kind AS "effectKind", status, attempt_count AS "attemptCount", lease_token AS "leaseToken",
        lease_until AS "leaseUntil", data_json AS data
    `));
    if (!effect) throw new Error('outbox admission did not return an effect');
    return { ...effect, leaseToken: effect.leaseToken ?? '', leaseUntil: effect.leaseUntil ?? new Date(0), data: object(effect.data) };
  }

  async getProjectionVersion(ownerRef: string, projectionName: string): Promise<ProjectionVersion | undefined> {
    return row<ProjectionVersion>(await this.db.execute(sql`
      SELECT projection_ref AS "projectionRef", owner_ref AS "ownerRef", projection_name AS "projectionName",
        version, last_event_id AS "lastEventId", state_json AS state
      FROM assistant_projection_versions
      WHERE owner_ref = ${ownerRef} AND projection_name = ${projectionName}
    `));
  }

  async advanceProjectionVersion(input: ProjectionVersionInput): Promise<ProjectionVersion | undefined> {
    return advanceProjectionVersion(this.db, input);
  }

  async appendEvent(input: EventAppend): Promise<RuntimeEvent> {
    const event = await this.db.transaction(async (tx) => {
      const allocated = row<{ eventSeq: number }>(await tx.execute(sql`
        INSERT INTO assistant_event_sequences (owner_ref, next_seq)
        VALUES (${input.ownerRef}, 1)
        ON CONFLICT (owner_ref) DO UPDATE SET next_seq = assistant_event_sequences.next_seq + 1
        RETURNING next_seq AS "eventSeq"
      `));
      if (!allocated) return undefined;
      return row<RuntimeEvent>(await tx.execute(sql`
        INSERT INTO assistant_events
          (event_id, owner_ref, event_type, aggregate_type, aggregate_ref, correlation_ref,
           causation_ref, event_seq, revision, data_json, source)
        VALUES (${input.eventId}, ${input.ownerRef}, ${input.eventType}, ${input.aggregateType}, ${input.aggregateRef},
          ${input.correlationRef ?? null}, ${input.causationRef ?? null}, ${allocated.eventSeq}, ${input.revision ?? 1},
          ${json(input.data)}, ${input.source ?? 'runtime'})
        RETURNING event_id AS "eventId", owner_ref AS "ownerRef", event_type AS "eventType",
          aggregate_type AS "aggregateType", aggregate_ref AS "aggregateRef", correlation_ref AS "correlationRef",
          causation_ref AS "causationRef", event_seq AS "eventSeq", revision, data_json AS data, source
      `));
    });
    if (!event) throw new Error('event append did not return an event');
    return { ...event, eventSeq: Number(event.eventSeq), data: object(event.data) };
  }

  async recoverOutbox(ownerRef: string): Promise<{ safeRetry: string[]; unknown: string[] }> {
    const safeRetry = await this.db.execute(sql`
      UPDATE assistant_outbox_effects
      SET status = 'pending', lease_token = NULL, lease_until = NULL, heartbeat_at = NULL,
          claimed_by = NULL, claimed_at = NULL, available_at = now(), updated_at = now()
      WHERE owner_ref = ${ownerRef} AND status = 'claimed'
        AND lease_until <= now()
        AND retry_policy->>'mode' = 'safe_retry'
      RETURNING effect_id
    `);
    const unknown = await this.db.execute(sql`
      UPDATE assistant_outbox_effects
      SET status = 'unknown', result_summary = 'Effect was abandoned during process restart; reconcile required.',
          last_error = 'process_restart_uncertain', completed_at = now(), lease_token = NULL,
          lease_until = NULL, heartbeat_at = NULL, claimed_by = NULL, claimed_at = NULL, updated_at = now()
      WHERE owner_ref = ${ownerRef} AND status = 'claimed'
        AND lease_until <= now()
        AND COALESCE(retry_policy->>'mode', 'uncertain_no_replay') <> 'safe_retry'
      RETURNING effect_id
    `);
    // SAFETY: RETURNING effect_id is the exact SQL shape above; postgres-js rows are untyped.
    return {
      safeRetry: (safeRetry as unknown as Array<{ effect_id: string }>).map((row) => row.effect_id),
      unknown: (unknown as unknown as Array<{ effect_id: string }>).map((row) => row.effect_id),
    };
  }

  async leaseOutbox(input: OutboxLease): Promise<ClaimedOutboxEffect | undefined> {
    const now = input.now ?? new Date();
    const until = new Date(now.getTime() + (input.leaseMs ?? 30_000));
    const nowPredicate = input.now ? sql`${timestamp(now)}` : sql`now()`;
    return row<ClaimedOutboxEffect>(await this.db.transaction(async (tx) => tx.execute(sql`
      WITH candidate AS (
        SELECT effect_id
        FROM assistant_outbox_effects
        WHERE (
            (status = 'pending' AND available_at <= ${nowPredicate})
            OR (status = 'claimed' AND lease_until <= ${nowPredicate} AND ${input.retryMode === 'safe_retry' ? sql`retry_policy->>'mode' = 'safe_retry'` : sql`false`})
          )
          ${input.effectId ? sql`AND effect_id = ${input.effectId}` : sql``}
          ${input.ownerRef ? sql`AND owner_ref = ${input.ownerRef}` : sql``}
        ORDER BY priority DESC, created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE assistant_outbox_effects AS effect
      SET status = 'claimed', attempt_count = effect.attempt_count + 1,
          claimed_by = ${input.workerRef}, claimed_at = ${timestamp(now)}, lease_token = ${input.leaseToken},
          lease_until = ${timestamp(until)}, heartbeat_at = ${timestamp(now)}, updated_at = ${timestamp(now)}
      FROM candidate
      WHERE effect.effect_id = candidate.effect_id
      RETURNING effect.effect_id AS "effectId", effect.owner_ref AS "ownerRef", effect.run_ref AS "runRef",
        effect.effect_kind AS "effectKind", effect.status, effect.attempt_count AS "attemptCount",
        effect.lease_token AS "leaseToken", effect.lease_until AS "leaseUntil", effect.data_json AS data
    `)));
  }

  async heartbeatOutbox(input: OutboxLease): Promise<boolean> {
    const at = input.now ?? new Date();
    const until = new Date(at.getTime() + (input.leaseMs ?? 30_000));
    const result = await this.db.execute(sql`
      UPDATE assistant_outbox_effects
      SET heartbeat_at = ${timestamp(at)}, lease_until = ${timestamp(until)}, updated_at = ${timestamp(at)}
      WHERE effect_id = ${input.effectId ?? ''} AND status = 'claimed'
        AND claimed_by = ${input.workerRef} AND lease_token = ${input.leaseToken}
        AND lease_until > ${timestamp(at)}
    `);
    return commandCount(result) > 0;
  }

  async settleOutbox(effectId: string, leaseToken: string, settlement: OutboxSettlement): Promise<boolean> {
    const result = await this.db.execute(sql`
      UPDATE assistant_outbox_effects
      SET status = ${settlement.status}, result_summary = ${settlement.resultSummary ?? null},
          last_error = ${settlement.error ?? null}, completed_at =
            CASE WHEN ${settlement.status} = 'pending' THEN NULL ELSE now() END,
          lease_token = NULL, lease_until = NULL, heartbeat_at = NULL, updated_at = now()
      WHERE effect_id = ${effectId} AND status = 'claimed' AND lease_token = ${leaseToken}
    `);
    return commandCount(result) > 0;
  }

  /** Settles the durable execution boundary after external I/O has returned. */
  async settleExecution(input: ExecutionSettlement): Promise<boolean> {
    try {
      return await this.db.transaction(async (tx) => {
      if (input.effect) {
        const result = await tx.execute(sql`
          UPDATE assistant_outbox_effects
          SET status = ${input.effect.settlement.status}, result_summary = ${input.effect.settlement.resultSummary ?? null},
              last_error = ${input.effect.settlement.error ?? null}, completed_at =
                CASE WHEN ${input.effect.settlement.status} = 'pending' THEN NULL ELSE now() END,
              lease_token = NULL, lease_until = NULL, heartbeat_at = NULL, updated_at = now()
          WHERE effect_id = ${input.effect.effectId} AND status = 'claimed'
            AND lease_token = ${input.effect.leaseToken}
        `);
        if (commandCount(result) === 0) tx.rollback();
      }
      if (input.queue) {
        const result = await tx.execute(sql`
          UPDATE assistant_queue_items
          SET status = ${input.queue.status}, last_error = ${input.queue.lastError ?? null},
              completed_at = CASE WHEN ${input.queue.status} IN ('completed', 'failed', 'cancelled') THEN now() ELSE NULL END,
              lease_token = NULL, lease_until = NULL, heartbeat_at = NULL, updated_at = now()
          WHERE queue_item_id = ${input.queue.queueItemId} AND status = 'claimed'
            AND lease_token = ${input.queue.leaseToken}
        `);
        if (commandCount(result) === 0) tx.rollback();
      }
      if (input.run && !input.run.leaseToken) tx.rollback();
      if (input.run) {
        const result = await tx.execute(sql`
          UPDATE assistant_runs
          SET status = ${input.run.status}, lease_token = ${input.run.leaseToken ?? null},
              data_json = COALESCE(${input.run.data ? json(input.run.data) : sql`data_json`}, data_json),
              updated_at = now()
          WHERE run_ref = ${input.run.runRef}
            AND lease_token = ${input.run.leaseToken ?? null}
        `);
        if (commandCount(result) === 0) tx.rollback();
      }
      let eventId: string | undefined;
      if (input.event) {
        const allocated = row<{ eventSeq: number }>(await tx.execute(sql`
          INSERT INTO assistant_event_sequences (owner_ref, next_seq)
          VALUES (${input.event.ownerRef}, 1)
          ON CONFLICT (owner_ref) DO UPDATE SET next_seq = assistant_event_sequences.next_seq + 1
          RETURNING next_seq AS "eventSeq"
        `));
        const event = allocated ? row<RuntimeEvent>(await tx.execute(sql`
          INSERT INTO assistant_events
            (event_id, owner_ref, event_type, aggregate_type, aggregate_ref, correlation_ref,
             causation_ref, event_seq, revision, data_json, source)
          VALUES (${input.event.eventId}, ${input.event.ownerRef}, ${input.event.eventType}, ${input.event.aggregateType},
            ${input.event.aggregateRef}, ${input.event.correlationRef ?? null}, ${input.event.causationRef ?? null},
            ${allocated.eventSeq}, ${input.event.revision ?? 1}, ${json(input.event.data)}, ${input.event.source ?? 'runtime'})
          RETURNING event_id AS "eventId"
        `)) : undefined;
        if (!event) {
          tx.rollback();
        } else {
          eventId = event.eventId;
        }
      }
      if (input.projection) {
        const projection = await advanceProjectionVersion(tx, {
          ...input.projection,
          expectedVersion: input.projection.expectedVersion,
          lastEventId: input.projection.lastEventId ?? eventId,
        });
        if (!projection) tx.rollback();
      }
      return true;
      });
    } catch (error) {
      if (error instanceof TransactionRollbackError) return false;
      throw error;
    }
  }
}

/** Small deterministic fake for unit tests; it mirrors the repository's lease semantics. */
export class InMemoryRuntimeRepository {
  readonly runs = new Map<string, RuntimeRun>();
  readonly queue: Array<ClaimedQueueItem & { availableAt: Date; maxAttempts: number }> = [];
  readonly events: RuntimeEvent[] = [];
  readonly projections = new Map<string, ProjectionVersion>();
  readonly outbox: Array<ClaimedOutboxEffect & { availableAt: Date }> = [];

  async admitRun(input: RunAdmission): Promise<RuntimeRun> {
    if (this.runs.has(input.runRef)) throw new Error('duplicate run');
    const run: RuntimeRun = {
      runRef: input.runRef, ownerRef: input.ownerRef, status: input.status ?? 'admitted',
      priority: input.priority ?? 0, leaseToken: null, leaseUntil: null, heartbeatAt: null,
      source: input.source ?? 'runtime', correlationRef: input.correlationRef ?? null, data: object(input.data),
    };
    this.runs.set(run.runRef, run);
    if (input.queue) {
      this.queue.push({
        queueItemId: input.queue.queueItemId, ownerRef: input.ownerRef, laneRef: input.laneRef ?? 'default',
        itemKind: input.queue.itemKind, status: 'queued', priority: input.priority ?? 0, attemptCount: 0,
        claimedBy: '', leaseToken: '', leaseUntil: new Date(0), data: object(input.queue.payload ?? input.data),
        availableAt: new Date(), maxAttempts: input.queue.maxAttempts ?? 3,
      });
    }
    return run;
  }

  async heartbeatQueueItem(input: QueueClaim): Promise<boolean> {
    const at = input.now ?? new Date();
    const item = this.queue.find((candidate) => candidate.queueItemId === input.queueItemId && candidate.status === 'claimed' && candidate.claimedBy === input.workerRef && candidate.leaseToken === input.leaseToken && candidate.leaseUntil > at);
    if (!item) return false;
    item.leaseUntil = new Date(at.getTime() + (input.leaseMs ?? 30_000));
    return true;
  }

  async claimQueueItem(input: QueueClaim): Promise<ClaimedQueueItem | undefined> {
    const now = input.now ?? new Date();
    const candidate = this.queue.filter((item) =>
      item.queueItemId === input.queueItemId &&
      item.attemptCount < item.maxAttempts &&
      ((item.status === 'queued' && item.availableAt <= now) ||
        (item.status === 'claimed' && item.leaseUntil <= now)) &&
      (!input.ownerRef || item.ownerRef === input.ownerRef) &&
      (!input.laneRef || item.laneRef === input.laneRef))
      .sort((a, b) => b.priority - a.priority)[0];
    if (!candidate) return undefined;
    Object.assign(candidate, { status: 'claimed', attemptCount: candidate.attemptCount + 1, claimedBy: input.workerRef,
      leaseToken: input.leaseToken, leaseUntil: new Date(now.getTime() + (input.leaseMs ?? 30_000)) });
    return candidate;
  }

  async appendEvent(input: EventAppend): Promise<RuntimeEvent> {
    const event = { ...input, eventSeq: this.events.length + 1, data: object(input.data) };
    this.events.push(event);
    return event;
  }

  async getProjectionVersion(ownerRef: string, projectionName: string): Promise<ProjectionVersion | undefined> {
    return this.projections.get(`${ownerRef}:${projectionName}`);
  }

  async advanceProjectionVersion(input: { projectionRef: string; ownerRef: string; projectionName: string; expectedVersion: number; state?: RuntimeEnvelope; lastEventId?: string }): Promise<ProjectionVersion | undefined> {
    const key = `${input.ownerRef}:${input.projectionName}`;
    const prior = this.projections.get(key);
    if ((prior?.version ?? 0) !== input.expectedVersion) return undefined;
    const next = { projectionRef: input.projectionRef, ownerRef: input.ownerRef, projectionName: input.projectionName,
      version: input.expectedVersion + 1, lastEventId: input.lastEventId ?? null, state: object(input.state) };
    this.projections.set(key, next);
    return next;
  }

  async admitOutboxEffect(input: OutboxAdmission): Promise<ClaimedOutboxEffect> {
    const effect: ClaimedOutboxEffect & { availableAt: Date } = {
      effectId: input.effectId, ownerRef: input.ownerRef, runRef: input.runRef ?? null,
      effectKind: input.effectKind, status: input.status ?? 'pending', attemptCount: 0,
      claimedBy: '', leaseToken: '', leaseUntil: new Date(0), data: object(input.data ?? input.payload),
      availableAt: input.availableAt ?? new Date(),
    };
    this.outbox.push(effect);
    return effect;
  }

  async leaseOutbox(input: OutboxLease): Promise<ClaimedOutboxEffect | undefined> {
    const now = input.now ?? new Date();
    const candidate = this.outbox.find((effect) =>
      ((effect.status === 'pending' && effect.availableAt <= now) ||
        (effect.status === 'claimed' && effect.leaseUntil <= now && input.retryMode === 'safe_retry')) &&
      (!input.effectId || effect.effectId === input.effectId) &&
      (!input.ownerRef || effect.ownerRef === input.ownerRef));
    if (!candidate) return undefined;
    Object.assign(candidate, { status: 'claimed', attemptCount: candidate.attemptCount + 1, claimedBy: input.workerRef,
      leaseToken: input.leaseToken, leaseUntil: new Date(now.getTime() + (input.leaseMs ?? 30_000)) });
    return candidate;
  }

  async heartbeatOutbox(input: OutboxLease): Promise<boolean> {
    const at = input.now ?? new Date();
    const effect = this.outbox.find((candidate) => candidate.effectId === input.effectId && candidate.status === 'claimed' && candidate.claimedBy === input.workerRef && candidate.leaseToken === input.leaseToken && candidate.leaseUntil > at);
    if (!effect) return false;
    effect.leaseUntil = new Date(at.getTime() + (input.leaseMs ?? 30_000));
    return true;
  }

  async settleOutbox(effectId: string, leaseToken: string, settlement: OutboxSettlement): Promise<boolean> {
    const effect = this.outbox.find((candidate) => candidate.effectId === effectId && candidate.status === 'claimed' && candidate.leaseToken === leaseToken);
    if (!effect) return false;
    Object.assign(effect, { status: settlement.status, leaseToken: '', leaseUntil: new Date(0) });
    return true;
  }

  async settleExecution(input: ExecutionSettlement): Promise<boolean> {
    const effect = input.effect
      ? this.outbox.find((candidate) => candidate.effectId === input.effect?.effectId && candidate.status === 'claimed' && candidate.leaseToken === input.effect?.leaseToken)
      : undefined;
    const item = input.queue
      ? this.queue.find((candidate) => candidate.queueItemId === input.queue?.queueItemId && candidate.status === 'claimed' && candidate.leaseToken === input.queue?.leaseToken)
      : undefined;
    const run = input.run ? this.runs.get(input.run.runRef) : undefined;
    const projection = input.projection
      ? this.projections.get(`${input.projection.ownerRef}:${input.projection.projectionName}`)
      : undefined;
    if (input.effect && !effect) return false;
    if (input.queue && !item) return false;
    if (input.run && (!run || (!input.queue && !input.run.leaseToken) || (input.run.leaseToken && run.leaseToken !== input.run.leaseToken))) return false;
    if (input.projection && (projection?.version ?? 0) !== (input.projection.expectedVersion ?? 0)) return false;

    if (effect && input.effect) {
      Object.assign(effect, { status: input.effect.settlement.status, leaseToken: '', leaseUntil: new Date(0) });
    }
    if (item && input.queue) {
      item.status = input.queue.status;
      item.leaseToken = '';
      item.leaseUntil = new Date(0);
    }
    if (run && input.run) {
      run.status = input.run.status;
      run.data = object(input.run.data ?? run.data);
    }
    if (input.event) await this.appendEvent(input.event);
    if (input.projection) {
      const expected = input.projection.expectedVersion ?? 0;
      const next = { projectionRef: input.projection.projectionRef, ownerRef: input.projection.ownerRef, projectionName: input.projection.projectionName, version: expected + 1, lastEventId: input.projection.lastEventId ?? null, state: object(input.projection.state) };
      this.projections.set(`${input.projection.ownerRef}:${input.projection.projectionName}`, next);
    }
    return true;
  }
}
