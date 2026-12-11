import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, like } from 'drizzle-orm';
import { digestOf } from '../contracts/lares-bot.js';
import type { AssistantDb } from '../db/client.js';
import { assistantState } from '../db/schema.js';
import { ControlPlaneApiError } from '../errors.js';
import { now } from '../shared/primitives.js';
import { LoopAndBudgetGuard, type GuardCheckpoint } from '../runtime/loop-guard.js';
import type { ContextMessage } from './context-compactor.js';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type CheckpointInput = {
  owner_ref: string; run_ref: string; step: number;
  messages_snapshot: ContextMessage[];
  tool_ledger: Record<string, Json>[];
  scratchpad: Json;
  token_usage: Record<string, number | null>;
  guard_state?: GuardCheckpoint;
};
export type RunCheckpoint = CheckpointInput & {
  checkpoint_ref: string; created_at: string;
  forked_from?: { run_ref: string; checkpoint_ref: string; step: number };
};

const prefix = (owner: string, run: string) => 'run-step:' + digestOf([owner, run]) + ':';

export function parseCheckpointInput(owner: string, run: string, input: unknown): CheckpointInput {
  const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
  const bad = () => new ControlPlaneApiError(400, 'invalid_argument', 'Invalid run checkpoint snapshot.');
  if (!object(input) || !Number.isInteger(input.step) || Number(input.step) < 0 || Number(input.step) > 2147483647
    || !Array.isArray(input.messages_snapshot) || !input.messages_snapshot.every(m => object(m) && ['user', 'system', 'assistant', 'tool'].includes(String(m.role)))
    || !Array.isArray(input.tool_ledger) || !input.tool_ledger.every(object) || !('scratchpad' in input)
    || !object(input.token_usage) || !Object.values(input.token_usage).every(n => n === null || (Number.isSafeInteger(n) && Number(n) >= 0))) throw bad();
  const guard_state = input.guard_state as GuardCheckpoint | undefined;
  if (guard_state !== undefined) {
    try { LoopAndBudgetGuard.restore(guard_state).status(); } catch { throw bad(); }
  }
  return { owner_ref: owner, run_ref: run, step: Number(input.step), messages_snapshot: input.messages_snapshot,
    tool_ledger: input.tool_ledger as CheckpointInput['tool_ledger'], scratchpad: input.scratchpad as Json, token_usage: input.token_usage as CheckpointInput['token_usage'], guard_state };
}

/** Recovery is a projection: the original append-only crash snapshot remains available for audit. */
export function recoveryCursor(checkpoint: RunCheckpoint) {
  const uncertain = (entry: CheckpointInput['tool_ledger'][number]) => entry.side_effect !== false
    && (entry.status === 'pending' || entry.status === 'unknown');
  if (checkpoint.tool_ledger.some(uncertain)) {
    return { checkpoint: { ...checkpoint, tool_ledger: checkpoint.tool_ledger.map(entry => uncertain(entry) ? { ...entry, status: 'unknown' } : entry) },
      next_step: null, reconcile_required: true as const };
  }
  return { checkpoint, next_step: checkpoint.step + 1 };
}

/** Append-only, one assistant_state row per completed step. The PK fences concurrent writers
 * and the revision orders steps even when writes arrive out of order. Pass a migrated db for durability. */
export class RunCheckpointStore {
  private readonly memory = new Map<string, RunCheckpoint>();
  constructor(private readonly db?: AssistantDb) {}
  get durable() { return this.db !== undefined; }

  async save(input: CheckpointInput): Promise<RunCheckpoint> {
    return this.append(input);
  }

  /** Only the process that first persisted the intent may start the external turn. */
  async reserveTurn(input: CheckpointInput) {
    return this.append(input, undefined, true);
  }

  private async append(input: CheckpointInput, forked_from?: RunCheckpoint['forked_from'], exclusive = false): Promise<RunCheckpoint> {
    const { owner_ref, run_ref, step } = input;
    if (!owner_ref.trim() || !run_ref.trim() || !Number.isInteger(step) || step < 0 || step > 2147483647) {
      throw new RangeError('Checkpoint requires owner, run and a nonnegative int32 step.');
    }
    const key = prefix(owner_ref, run_ref) + step;
    // Freeze the same JSON representation in both adapters before yielding to another writer.
    const saved: RunCheckpoint = JSON.parse(JSON.stringify({ ...input, checkpoint_ref: key, created_at: now(), forked_from }));
    if (this.db) {
      const inserted = await this.db.insert(assistantState).values({ key, ownerRef: owner_ref, revision: step, state: saved })
        .onConflictDoNothing().returning({ key: assistantState.key });
      if (inserted.length) return saved;
    } else if (!this.memory.has(key)) {
      this.memory.set(key, structuredClone(saved));
      return saved;
    }
    if (exclusive) throw new ControlPlaneApiError(409, 'reconcile_required', 'Dispatch was already reserved.');
    const prior = await this.get(owner_ref, run_ref, key);
    if (!prior || !isDeepStrictEqual(prior, { ...saved, created_at: prior.created_at })) {
      throw new ControlPlaneApiError(409, 'checkpoint_conflict', 'A different snapshot already exists at this step.');
    }
    return prior;
  }

  async get(owner: string, run: string, checkpoint: string): Promise<RunCheckpoint | null> {
    if (!checkpoint.startsWith(prefix(owner, run))) return null;
    if (!this.db) return structuredClone(this.memory.get(checkpoint) ?? null);
    const [row] = await this.db.select({ state: assistantState.state }).from(assistantState)
      .where(and(eq(assistantState.ownerRef, owner), eq(assistantState.key, checkpoint)));
    return row ? row.state as RunCheckpoint : null;
  }

  /** Newest completed step first. */
  async list(owner: string, run: string, limit?: number): Promise<RunCheckpoint[]> {
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) throw new RangeError('Invalid list limit.');
    if (!this.db) {
      const rows = [...this.memory.values()].filter(c => c.owner_ref === owner && c.run_ref === run).sort((a, b) => b.step - a.step);
      return structuredClone(rows.slice(0, limit));
    }
    const query = this.db.select({ state: assistantState.state }).from(assistantState)
      .where(and(eq(assistantState.ownerRef, owner), like(assistantState.key, prefix(owner, run) + '%')))
      .orderBy(desc(assistantState.revision));
    const rows = limit === undefined ? await query : await query.limit(limit);
    return rows.map(row => row.state as RunCheckpoint);
  }

  /** External snapshot writers cannot advance past a crash fence. The executing turn uses save(). */
  async saveRecoveredStep(input: CheckpointInput) {
    const latest = await this.resumeFromLatest(input.owner_ref, input.run_ref);
    if (latest?.reconcile_required && input.step > latest.checkpoint.step) {
      throw new ControlPlaneApiError(409, 'reconcile_required', 'Unconfirmed tool effects require explicit reconciliation.');
    }
    return this.save(input);
  }

  /** A command-level reconciliation only acknowledges ledger entries for that exact command. */
  async settleCommand(owner: string, run: string, command: string, evidence: string, status: 'acked' | 'failed') {
    const latest = await this.resumeFromLatest(owner, run);
    if (!latest?.reconcile_required) return;
    let changed = false;
    const tool_ledger = latest.checkpoint.tool_ledger.map(entry => {
      if (entry.status !== 'unknown' || entry.command_ref !== command) return entry;
      changed = true;
      return { ...entry, status, evidence_ref: evidence };
    });
    if (changed) await this.save({ ...latest.checkpoint, step: latest.checkpoint.step + 1, tool_ledger });
  }

  async resumeFromLatest(owner: string, run: string) {
    const [checkpoint] = await this.list(owner, run, 1);
    return checkpoint ? recoveryCursor(checkpoint) : null;
  }

  /** Fork step zero records its exact parent. An optional retry key replays that genesis,
   * including after later child steps exist, and conflicts if the caller changes the parent step. */
  async forkFromCheckpoint(owner: string, run: string, checkpoint: string, idempotencyKey?: string) {
    const source = await this.get(owner, run, checkpoint);
    if (!source) return null;
    const key = idempotencyKey || 'checkpoint-alias:' + checkpoint;
    const run_ref = 'run_' + digestOf([owner, run, 'fork', key]).slice(7);
    return this.append({ ...source, run_ref, step: 0 }, { run_ref: run, checkpoint_ref: checkpoint, step: source.step });
  }
}
