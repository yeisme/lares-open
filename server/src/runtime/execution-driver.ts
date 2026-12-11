/**
 * Unified ExecutionDriver & durable BotSession store (Phase 3 Bots underlying architecture).
 *
 * Bridges Chat turns, ProductRuns/Team stages, and Fleet-hosted terminals onto a single
 * durable BotSession lifecycle with monotonic fencing_token and fail-closed restart reconciliation.
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { AssistantDb } from '../db/client.js';
import { assistantBotSessions } from '../db/schema.js';
import type { RuntimeDriver, RuntimeTurnMeta, TurnOutcome } from './registry.js';

const RUNTIME_REF_ALIASES: Record<string, string> = {
  pa_native: 'rt_pa_native',
  herdr_core: 'rt_herdr_core',
  codex: 'rt_codex',
  claude_code: 'rt_claude_code',
  opencode: 'rt_opencode',
  gemini: 'rt_gemini',
  dsh: 'rt_dsh',
  fake: 'rt_fake',
};

export function normalizeRuntimeRef(ref?: string): string | undefined {
  if (!ref) return undefined;
  const trimmed = ref.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('rt_')) return trimmed;
  return RUNTIME_REF_ALIASES[trimmed] ?? trimmed;
}

export type BotSessionStatus =
  | 'provisioning'
  | 'active'
  | 'working'
  | 'awaiting_approval'
  | 'idle'
  | 'unknown'
  | 'closed';

export type TurnQueueMode = 'collect' | 'steer' | 'follow_up';

export interface BotSession {
  session_id: string;
  owner_ref: string;
  bot_ref: string;
  run_ref?: string;
  team_ref?: string;
  runtime_ref: string;
  machine_ref: string;
  terminal_id?: string;
  external_session_id?: string;
  worktree_lease_id?: string;
  lane_key: string;
  status: BotSessionStatus;
  fencing_token: number;
  last_seq: number;
  created_at: string;
  updated_at: string;
}

export interface OpenBotSessionSpec {
  owner_ref: string;
  bot_ref: string;
  runtime_ref: string;
  machine_ref?: string;
  run_ref?: string;
  team_ref?: string;
  worktree_lease_id?: string;
  lane_key?: string;
  terminal_id?: string;
  external_session_id?: string;
}

export interface ExecutionDriver {
  readonly runtime_ref: string;
  openSession(spec: OpenBotSessionSpec): Promise<BotSession>;
  submitTurn(
    session: BotSession,
    text: string,
    options?: { mode?: TurnQueueMode; meta?: RuntimeTurnMeta },
  ): Promise<TurnOutcome>;
  reconcileSession(session: BotSession): Promise<{ status: BotSessionStatus; detail: string }>;
  closeSession(session: BotSession): Promise<void>;
}

const ACTIVE_STATUSES = new Set<BotSessionStatus>(['provisioning', 'active', 'working', 'awaiting_approval']);

/**
 * Memory-first write-through store for durable BotSession records.
 * On restart (attach), any previously active/working sessions are marked `unknown`
 * so the control plane reconciles them honestly instead of blindly retrying.
 */
export class BotSessionStore {
  private readonly sessions = new Map<string, BotSession>();
  private db?: AssistantDb;
  private readonly pending = new Set<Promise<unknown>>();

  private track(p: Promise<unknown>): void {
    this.pending.add(p);
    void p.finally(() => {
      this.pending.delete(p);
    });
  }

  async attach(db: AssistantDb): Promise<number> {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS assistant_bot_sessions (
        session_id text PRIMARY KEY,
        owner_ref text NOT NULL,
        bot_ref text NOT NULL,
        run_ref text,
        team_ref text,
        runtime_ref text NOT NULL,
        machine_ref text NOT NULL DEFAULT 'local',
        terminal_id text,
        external_session_id text,
        worktree_lease_id text,
        lane_key text NOT NULL,
        status text NOT NULL DEFAULT 'provisioning',
        fencing_token integer NOT NULL DEFAULT 1,
        last_seq integer NOT NULL DEFAULT 0,
        meta_json jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    this.db = db;
    const rows = await db.select().from(assistantBotSessions);
    let markedUnknown = 0;
    for (const r of rows) {
      const rawStatus = r.status as BotSessionStatus;
      const status: BotSessionStatus = ACTIVE_STATUSES.has(rawStatus) ? 'unknown' : rawStatus;
      if (status !== rawStatus) markedUnknown++;
      const session: BotSession = {
        session_id: r.sessionId,
        owner_ref: r.ownerRef,
        bot_ref: r.botRef,
        ...(r.runRef ? { run_ref: r.runRef } : {}),
        ...(r.teamRef ? { team_ref: r.teamRef } : {}),
        runtime_ref: normalizeRuntimeRef(r.runtimeRef) ?? r.runtimeRef,
        machine_ref: r.machineRef || 'local',
        ...(r.terminalId ? { terminal_id: r.terminalId } : {}),
        ...(r.externalSessionId ? { external_session_id: r.externalSessionId } : {}),
        ...(r.worktreeLeaseId ? { worktree_lease_id: r.worktreeLeaseId } : {}),
        lane_key: r.laneKey,
        status,
        fencing_token: r.fencingToken,
        last_seq: r.lastSeq,
        created_at: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
        updated_at: r.updatedAt instanceof Date ? r.updatedAt.toISOString() : String(r.updatedAt),
      };
      this.sessions.set(session.session_id, session);
      if (status !== rawStatus) {
        this.persist(session);
      }
    }
    return markedUnknown;
  }

  async settle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  private persist(s: BotSession): void {
    if (!this.db) return;
    const now = new Date();
    this.track(
      this.db
        .insert(assistantBotSessions)
        .values({
          sessionId: s.session_id,
          ownerRef: s.owner_ref,
          botRef: s.bot_ref,
          runRef: s.run_ref ?? null,
          teamRef: s.team_ref ?? null,
          runtimeRef: s.runtime_ref,
          machineRef: s.machine_ref,
          terminalId: s.terminal_id ?? null,
          externalSessionId: s.external_session_id ?? null,
          worktreeLeaseId: s.worktree_lease_id ?? null,
          laneKey: s.lane_key,
          status: s.status,
          fencingToken: s.fencing_token,
          lastSeq: s.last_seq,
          metaJson: {},
          createdAt: new Date(s.created_at),
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: assistantBotSessions.sessionId,
          set: {
            terminalId: s.terminal_id ?? null,
            externalSessionId: s.external_session_id ?? null,
            worktreeLeaseId: s.worktree_lease_id ?? null,
            status: s.status,
            fencingToken: s.fencing_token,
            lastSeq: s.last_seq,
            updatedAt: now,
          },
        }),
    );
  }

  create(spec: OpenBotSessionSpec): BotSession {
    const now = new Date().toISOString();
    const runtimeRef = normalizeRuntimeRef(spec.runtime_ref) ?? spec.runtime_ref;
    const session: BotSession = {
      session_id: `bses_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
      owner_ref: spec.owner_ref,
      bot_ref: spec.bot_ref,
      ...(spec.run_ref ? { run_ref: spec.run_ref } : {}),
      ...(spec.team_ref ? { team_ref: spec.team_ref } : {}),
      runtime_ref: runtimeRef,
      machine_ref: spec.machine_ref || 'local',
      ...(spec.terminal_id ? { terminal_id: spec.terminal_id } : {}),
      ...(spec.external_session_id ? { external_session_id: spec.external_session_id } : {}),
      ...(spec.worktree_lease_id ? { worktree_lease_id: spec.worktree_lease_id } : {}),
      lane_key: spec.lane_key ?? `${spec.owner_ref}:bot:${spec.bot_ref}`,
      status: 'provisioning',
      fencing_token: 1,
      last_seq: 0,
      created_at: now,
      updated_at: now,
    };
    this.sessions.set(session.session_id, session);
    this.persist(session);
    return { ...session };
  }

  get(sessionId: string): BotSession | undefined {
    const s = this.sessions.get(sessionId);
    return s ? { ...s } : undefined;
  }

  listByBot(ownerRef: string, botRef: string): BotSession[] {
    return [...this.sessions.values()]
      .filter((s) => s.owner_ref === ownerRef && s.bot_ref === botRef)
      .map((s) => ({ ...s }));
  }

  findActiveByLane(laneKey: string, runtimeRef?: string): BotSession | undefined {
    const canonical = normalizeRuntimeRef(runtimeRef);
    for (const s of this.sessions.values()) {
      if (s.lane_key !== laneKey || s.status === 'closed') continue;
      if (canonical && s.runtime_ref !== canonical) continue;
      return { ...s };
    }
    return undefined;
  }

  update(
    sessionId: string,
    patch: Partial<Pick<BotSession, 'status' | 'terminal_id' | 'external_session_id' | 'worktree_lease_id' | 'last_seq'>>,
    bumpFence = false,
  ): BotSession | undefined {
    const cur = this.sessions.get(sessionId);
    if (!cur) return undefined;
    const next: BotSession = {
      ...cur,
      ...patch,
      fencing_token: bumpFence ? cur.fencing_token + 1 : cur.fencing_token,
      updated_at: new Date().toISOString(),
    };
    this.sessions.set(sessionId, next);
    this.persist(next);
    return { ...next };
  }

  /** Marks all non-closed active sessions as `unknown` (used on restart / observability loss). */
  markActiveUnknown(): number {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (ACTIVE_STATUSES.has(s.status)) {
        this.update(s.session_id, { status: 'unknown' }, true);
        n++;
      }
    }
    return n;
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
    if (this.db) {
      this.track(this.db.delete(assistantBotSessions).where(eq(assistantBotSessions.sessionId, sessionId)));
    }
  }
}

/**
 * Adapts any existing RuntimeDriver into the unified ExecutionDriver contract backed by BotSessionStore.
 * Enables both Chat turns and ProductRuns/Team stages to share one session & reconciliation lifecycle.
 */
export function adaptRuntimeDriver(driver: RuntimeDriver, store: BotSessionStore): ExecutionDriver {
  return {
    runtime_ref: driver.runtime_ref,

    async openSession(spec: OpenBotSessionSpec): Promise<BotSession> {
      const laneKey = spec.lane_key ?? `${spec.owner_ref}:bot:${spec.bot_ref}`;
      const existing = store.findActiveByLane(laneKey, driver.runtime_ref);
      if (existing && existing.status !== 'unknown') {
        return existing;
      }
      const created = store.create({ ...spec, runtime_ref: driver.runtime_ref, lane_key: laneKey });
      return store.update(created.session_id, { status: 'active' }) ?? created;
    },

    async submitTurn(
      session: BotSession,
      text: string,
      options?: { mode?: TurnQueueMode; meta?: RuntimeTurnMeta },
    ): Promise<TurnOutcome> {
      if (!driver.sendTurn) {
        return { status: 'rejected', message: `Runtime ${driver.runtime_ref} does not support sendTurn.` };
      }
      store.update(session.session_id, { status: 'working', last_seq: session.last_seq + 1 }, true);
      try {
        const outcome = await driver.sendTurn(session.lane_key, text, options?.meta);
        const nextStatus: BotSessionStatus =
          outcome.status === 'done'
            ? 'idle'
            : outcome.status === 'unknown'
              ? 'unknown'
              : 'active';
        store.update(session.session_id, { status: nextStatus });
        return outcome;
      } catch (err) {
        store.update(session.session_id, { status: 'unknown' });
        throw err;
      }
    },

    async reconcileSession(session: BotSession): Promise<{ status: BotSessionStatus; detail: string }> {
      const probed = driver.probe();
      if (probed.state === 'ready') {
        const next: BotSessionStatus = session.status === 'unknown' ? 'idle' : session.status;
        store.update(session.session_id, { status: next }, true);
        return { status: next, detail: `Reconciled against ${driver.runtime_ref} (ready).` };
      }
      store.update(session.session_id, { status: 'unknown' });
      return { status: 'unknown', detail: `Driver ${driver.runtime_ref} is ${probed.state}; kept fail-closed unknown.` };
    },

    async closeSession(session: BotSession): Promise<void> {
      await driver.cancel?.(session.lane_key, 'user');
      store.update(session.session_id, { status: 'closed' }, true);
    },
  };
}
