import { sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { createKernelDbPorts, type KernelDbPorts } from '../run-kernel/db-adapter.js';
import type { RunTransaction } from '../run-kernel/ports.js';
import type { ApplicationCommand, CanonicalResult } from './contracts.js';

type Exec = Pick<AssistantDb, 'execute'>;
type Transactional = Exec & { transaction: (fn: (tx: Exec) => Promise<unknown>) => Promise<unknown> };

export type ApplicationReceiptRecord = {
  owner_ref: string;
  scope: string;
  idempotency_key: string;
  payload_digest: string;
  result: CanonicalResult;
};

export type ApplicationEventRecord = {
  owner_ref: string;
  event_type: string;
  aggregate_type: string;
  aggregate_ref: string;
  correlation_ref?: string;
  causation_ref?: string;
  revision: number;
  data: Record<string, unknown>;
};

export type ApplicationOutboxRecord = {
  effect_id: string;
  owner_ref: string;
  run_ref?: string;
  effect_kind: string;
  payload: Record<string, unknown>;
  data?: Record<string, unknown>;
  correlation_ref?: string;
};

export type ApplicationRepositories = {
  receipts: {
    find(owner_ref: string, scope: string, idempotency_key: string): Promise<ApplicationReceiptRecord | null>;
    reserve(record: ApplicationReceiptRecord): Promise<boolean>;
    complete(record: ApplicationReceiptRecord): Promise<void>;
  };
  events: { append(record: ApplicationEventRecord): Promise<void> };
  outbox: { enqueue(record: ApplicationOutboxRecord): Promise<void> };
  projections: { put(owner_ref: string, projection_name: string, version: number, state: Record<string, unknown>): Promise<void> };
};

export type ApplicationTransaction = {
  db: Exec;
  repositories: ApplicationRepositories;
  kernel: KernelDbPorts;
  run: RunTransaction;
};

const row = <T>(value: unknown): T | undefined => (value as T[])[0];
const json = (value: unknown) => sql`${JSON.stringify(value ?? {})}::jsonb`;

function repositories(db: Exec): ApplicationRepositories {
  return {
    receipts: {
      async find(owner_ref, scope, idempotency_key) {
        const record = row<Record<string, unknown>>(await db.execute(sql`SELECT owner_ref, scope, idempotency_key, payload_digest, result_json FROM assistant_command_receipts WHERE owner_ref = ${owner_ref} AND scope = ${scope} AND idempotency_key = ${idempotency_key}`));
        if (!record) return null;
        return { owner_ref: String(record.owner_ref), scope: String(record.scope), idempotency_key: String(record.idempotency_key), payload_digest: String(record.payload_digest), result: (typeof record.result_json === 'string' ? JSON.parse(record.result_json) : record.result_json) as CanonicalResult };
      },
      async reserve(record) {
        const result = await db.execute(sql`INSERT INTO assistant_command_receipts (receipt_key, owner_ref, scope, idempotency_key, payload_digest, result_json) VALUES (${record.owner_ref + ':' + record.scope + ':' + record.idempotency_key}, ${record.owner_ref}, ${record.scope}, ${record.idempotency_key}, ${record.payload_digest}, ${json(record.result)}) ON CONFLICT (owner_ref, scope, idempotency_key) DO NOTHING`);
        return Number((result as { count?: number }).count ?? 0) > 0;
      },
      async complete(record) {
        await db.execute(sql`UPDATE assistant_command_receipts SET result_json = ${json(record.result)}, updated_at = now() WHERE owner_ref = ${record.owner_ref} AND scope = ${record.scope} AND idempotency_key = ${record.idempotency_key} AND payload_digest = ${record.payload_digest}`);
      },
    },
    events: {
      async append(record) {
        const eventId = `${record.aggregate_type}:${record.aggregate_ref}:${record.revision}:${record.event_type}`;
        await db.execute(sql`INSERT INTO assistant_events (event_id, owner_ref, event_type, aggregate_type, aggregate_ref, correlation_ref, causation_ref, event_seq, revision, data_json, source) VALUES (${eventId}, ${record.owner_ref}, ${record.event_type}, ${record.aggregate_type}, ${record.aggregate_ref}, ${record.correlation_ref ?? null}, ${record.causation_ref ?? null}, nextval('assistant_events_event_seq'), ${record.revision}, ${json(record.data)}, 'application') ON CONFLICT (event_id) DO NOTHING`);
      },
    },
    outbox: {
      async enqueue(record) {
        await db.execute(sql`INSERT INTO assistant_outbox_effects (effect_id, owner_ref, run_ref, effect_kind, payload_json, data_json, source, correlation_ref) VALUES (${record.effect_id}, ${record.owner_ref}, ${record.run_ref ?? null}, ${record.effect_kind}, ${json(record.payload)}, ${json(record.data)}, 'application', ${record.correlation_ref ?? null}) ON CONFLICT (effect_id) DO NOTHING`);
      },
    },
    projections: {
      async put(owner_ref, projection_name, version, state) {
        await db.execute(sql`INSERT INTO assistant_projection_versions (projection_ref, owner_ref, projection_name, version, state_json, source) VALUES (${owner_ref + ':' + projection_name}, ${owner_ref}, ${projection_name}, ${version}, ${json(state)}, 'application') ON CONFLICT (owner_ref, projection_name) DO UPDATE SET version = EXCLUDED.version, state_json = EXCLUDED.state_json, updated_at = now()`);
      },
    },
  };
}

/**
 * The sole durable application boundary. The callback only receives transaction-scoped
 * repositories and Run-kernel ports. External I/O ports are intentionally absent.
 */
export async function withApplicationTransaction<T>(db: AssistantDb, command: ApplicationCommand, fn: (tx: ApplicationTransaction) => Promise<T>): Promise<T> {
  const transactional = db as unknown as Transactional;
  if (typeof transactional.transaction !== 'function') throw new Error('application transaction requires a transactional database handle');
  return await transactional.transaction(async (handle) => {
    const tx = handle as AssistantDb;
    const kernel = createKernelDbPorts(tx);
    const context: ApplicationTransaction = { db: handle, repositories: repositories(handle), kernel, run: kernel.runs as unknown as RunTransaction };
    return await fn(context);
  }) as T;
}

/** Read transactions use the same database transaction discipline, without write ports. */
export async function withApplicationReadTransaction<T>(db: AssistantDb, fn: (db: Exec) => Promise<T>): Promise<T> {
  const transactional = db as unknown as Transactional;
  if (typeof transactional.transaction !== 'function') throw new Error('application transaction requires a transactional database handle');
  return await transactional.transaction(async (handle) => fn(handle)) as T;
}
