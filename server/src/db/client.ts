import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import postgres from 'postgres';
import { PGlite } from '@electric-sql/pglite';
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import * as schema from './schema.js';

export type AssistantDb = PostgresJsDatabase<typeof schema>;
export type PersistenceMode = 'pglite' | 'postgres';

/**
 * Normalizes PGlite's `{ rows, affectedRows }` execute shape to match `postgres-js`
 * (`Array<Row> & { count: number }`) so `PostgresStore`, `RuntimeRepository`, and
 * `migrateAssistantDb` operate isomorphically across standalone PGlite and server PostgreSQL.
 */
function wrapPgliteExecutor<T extends object>(target: T): T {
  return new Proxy(target, {
    get(obj, prop, receiver) {
      const value = Reflect.get(obj, prop, receiver);
      if (prop === 'execute' && typeof value === 'function') {
        return async (...args: unknown[]) => {
          const res = (await value.apply(obj, args)) as
            | (unknown[] & { count?: number })
            | { rows?: unknown[]; affectedRows?: number };
          if (Array.isArray(res)) return res;
          const rows = Array.isArray(res?.rows) ? [...res.rows] : [];
          return Object.assign(rows, { count: typeof res?.affectedRows === 'number' ? res.affectedRows : rows.length });
        };
      }
      if (prop === 'transaction' && typeof value === 'function') {
        return async (fn: (tx: unknown) => Promise<unknown>, ...rest: unknown[]) =>
          await value.call(
            obj,
            async (rawTx: object) => await fn(wrapPgliteExecutor(rawTx)),
            ...rest,
          );
      }
      return typeof value === 'function' ? value.bind(obj) : value;
    },
  });
}

export interface PostgresPoolConfig {
  max: number;
  idleTimeoutMs: number;
  connectTimeoutMs: number;
  /** `postgres-js` expects idle_timeout in seconds. */
  idle_timeout: number;
  /** `postgres-js` expects connect_timeout in seconds. */
  connect_timeout: number;
}

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

function parseNonNegativeInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}

/**
 * Resolves PostgreSQL connection pool parameters from environment variables:
 * - `PG_POOL_MAX` (fallback `PA_DB_POOL_MAX`, default 20)
 * - `PG_IDLE_TIMEOUT_MS` (default 30000 ms)
 * - `PG_CONNECT_TIMEOUT_MS` (fallback `PA_DB_CONNECT_TIMEOUT_SECONDS * 1000`, default 5000 ms)
 */
export function resolvePostgresPoolConfig(
  env: Record<string, string | undefined> = process.env,
): PostgresPoolConfig {
  const max = parsePositiveInt(env.PG_POOL_MAX) ?? parsePositiveInt(env.PA_DB_POOL_MAX) ?? 20;
  const idleTimeoutMs = parseNonNegativeInt(env.PG_IDLE_TIMEOUT_MS) ?? 30_000;
  const legacyConnectSeconds = parsePositiveInt(env.PA_DB_CONNECT_TIMEOUT_SECONDS);
  const connectTimeoutMs =
    parsePositiveInt(env.PG_CONNECT_TIMEOUT_MS) ??
    (legacyConnectSeconds !== undefined ? legacyConnectSeconds * 1000 : 5_000);

  return {
    max,
    idleTimeoutMs,
    connectTimeoutMs,
    idle_timeout: idleTimeoutMs === 0 ? 0 : Math.max(1, Math.ceil(idleTimeoutMs / 1000)),
    connect_timeout: Math.max(1, Math.ceil(connectTimeoutMs / 1000)),
  };
}

export function createAssistantDb(connectionString = process.env.DATABASE_URL): {
  client: postgres.Sql;
  db: AssistantDb;
} {
  if (!connectionString) throw new Error('DATABASE_URL is required for PostgreSQL persistence.');
  const pool = resolvePostgresPoolConfig();
  const client = postgres(connectionString, {
    max: pool.max,
    idle_timeout: pool.idle_timeout,
    connect_timeout: pool.connect_timeout,
  });
  return { client, db: drizzle(client, { schema }) };
}

export function resolveDefaultPgliteDir(): string {
  return process.env.PA_DATA_DIR?.trim() || join(homedir(), '.local', 'share', 'personal-assistant', 'pgdata');
}

export async function createPgliteAssistantDb(dataDir = resolveDefaultPgliteDir()): Promise<{
  pglite: PGlite;
  db: AssistantDb;
  close: () => Promise<void>;
}> {
  const isMemory = !dataDir || dataDir === 'memory://' || dataDir === ':memory:';
  if (!isMemory) {
    mkdirSync(dirname(dataDir), { recursive: true });
  }
  const pglite = isMemory ? await PGlite.create() : await PGlite.create(dataDir);
  const rawDb = drizzlePglite(pglite, { schema });
  const db = wrapPgliteExecutor(rawDb) as unknown as AssistantDb;
  return {
    pglite,
    db,
    close: async () => {
      await pglite.close();
    },
  };
}

export async function openDualModeAssistantDb(options?: {
  mode?: PersistenceMode;
  connectionString?: string;
  dataDir?: string;
}): Promise<{
  mode: PersistenceMode;
  db: AssistantDb;
  close: () => Promise<void>;
}> {
  const requested = options?.mode ?? (
    process.env.PA_PERSISTENCE === 'postgres' || (!process.env.PA_PERSISTENCE && Boolean(options?.connectionString ?? process.env.DATABASE_URL))
      ? 'postgres'
      : 'pglite'
  );
  if (requested === 'postgres') {
    const { client, db } = createAssistantDb(options?.connectionString);
    return { mode: 'postgres', db, close: async () => { await client.end(); } };
  }
  const { db, close } = await createPgliteAssistantDb(options?.dataDir);
  return { mode: 'pglite', db, close };
}
