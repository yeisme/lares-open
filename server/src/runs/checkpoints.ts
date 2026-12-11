import type { RunCheckpointStore, CheckpointInput } from '../run-kernel/checkpoint.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeDigest, now } from '../shared/primitives.js';
import type { OutboxService } from '../runtime/outbox.js';
import type { WorktreeManager, CheckpointItem, WorktreeLease } from '../runtime/worktree.js';
import type { UsageRoutingService } from '../usage/index.js';
import type { Run } from './types.js';
import type { Store } from '../goals/store.js';

export interface RunCheckpointsPorts extends Pick<RunCheckpoints, 'checkpointStore'> {
  readonly assertWritable: () => void;
  readonly outbox: OutboxService;
  readonly runCheckpoints: RunCheckpointStore;
  readonly runtime: { persistence: 'memory' | 'pglite' | 'postgres' };
  readonly store: Store;
  readonly usage: UsageRoutingService;
  readonly worktrees: WorktreeManager;
}

interface RunCheckpointsHooks {
  readonly track: (task: Promise<unknown>) => void;
}

export class RunCheckpoints {
  private readonly pendingCheckpointWrites = new Set<Promise<unknown>>();
  constructor(private readonly ports: RunCheckpointsPorts, private readonly hooks: RunCheckpointsHooks) {}

  // ---- Worktree & Checkpoint Control Plane Methods ----

  createWorktree(
    owner: string,
    input: { workspace_ref?: string; branch?: string; base_branch?: string; team_ref?: string },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a worktree requires an Idempotency-Key.');
    }
    const digest = computeDigest(JSON.stringify(input));
    const cached = this.ports.outbox.checkReceipt<{ replayed: boolean; worktree: Omit<WorktreeLease, 'local_dir'> }>(
      owner,
      'worktree:create',
      idempotencyKey,
      digest,
    );
    if (cached) return { ...cached, replayed: true };
    const lease = this.ports.worktrees.acquireWorktree(owner, input);
    const out = { replayed: false, worktree: this.ports.worktrees.projectLease(lease) };
    this.ports.outbox.recordReceipt(owner, 'worktree:create', idempotencyKey, digest, out, 201);
    return out;
  }

  releaseWorktree(owner: string, worktreeRef: string, input: { force?: boolean } = {}) {
    this.ports.assertWritable();
    const lease = this.ports.worktrees.releaseWorktree(owner, worktreeRef, { force: Boolean(input.force) });
    return { worktree: this.ports.worktrees.projectLease(lease) };
  }

  cleanupWorktree(owner: string, worktreeRef: string, input: { force_discard_dirty?: boolean } = {}) {
    this.ports.assertWritable();
    const worktree = this.ports.worktrees.cleanupWorktree(owner, worktreeRef, {
      force_discard_dirty: Boolean(input.force_discard_dirty),
    });
    return { worktree };
  }

  checkpointStore(): RunCheckpointStore {
    if (this.ports.runtime.persistence !== 'memory' && !this.ports.runCheckpoints.durable) {
      throw new ControlPlaneApiError(503, 'checkpoint_store_unavailable', 'Checkpoint persistence is unavailable.');
    }
    return this.ports.runCheckpoints;
  }

  async flushRunCheckpoints() {
    await Promise.all(this.pendingCheckpointWrites);
  }

  persistTurn(run: Run, snapshot: CheckpointInput) {
    const write = this.ports.checkpointStore().save(snapshot).catch(error => {
      run.status = 'unknown';
      run.queue_state = 'unknown';
      run.summary = 'Turn checkpoint unavailable; explicit reconciliation required.';
      run.revision++;
      this.ports.store.emit('run.status_changed', run.ref, { owner_ref: run.owner_ref, run_ref: run.ref }, { status: run.status, reason: 'checkpoint_unavailable' }, run.revision);
      throw error;
    });
    this.pendingCheckpointWrites.add(write);
    const done = () => this.pendingCheckpointWrites.delete(write);
    void write.then(done, done);
    this.hooks.track(write);
    return write;
  }

  runTurnSnapshot(run: Run, messages: CheckpointInput['messages_snapshot']): CheckpointInput {
    const tool_ledger: CheckpointInput['tool_ledger'] = [];
    for (const step of this.ports.store.runSteps.get(run.ref) ?? []) {
      if (!['tool_call', 'write', 'read', 'search'].includes(step.kind)) continue;
      // Only observed tool invocations belong in the recovery ledger.
      if (step.source === 'control_plane_synth' && !step.tool_name && !step.status_raw) continue;
      tool_ledger.push({ tool_call_id: step.step_ref, name: step.tool_name ?? step.kind,
        side_effect: step.kind !== 'read' && step.kind !== 'search', status: step.status === 'running' ? 'pending' : step.status });
    }
    for (const effect of this.ports.store.outboxEffects.values()) {
      if (effect.run_ref !== run.ref || effect.owner_ref !== run.owner_ref) continue;
      tool_ledger.push({ effect_ref: effect.effect_id, name: effect.effect_kind, side_effect: true,
        ...(['herdr_spawn', 'hermes_create_run'].includes(effect.effect_kind) && { command_ref: run.idempotency_key }),
        status: effect.status === 'executing' ? 'pending' : effect.status });
    }
    const usage = this.ports.usage.listUsage(run.owner_ref).entries.filter(entry => entry.run_ref === run.ref);
    const sum = (field: 'input_tokens' | 'output_tokens') => usage.length && usage.every(entry => entry[field] !== undefined)
      ? usage.reduce((n, entry) => n + entry[field]!, 0) : null;
    return { owner_ref: run.owner_ref, run_ref: run.ref, step: run.revision,
      messages_snapshot: messages, tool_ledger, scratchpad: { status: run.status, turn: run.turn_seq ?? null },
      guard_state: run.guard_state, token_usage: { input: sum('input_tokens'), output: sum('output_tokens') } };
  }

  createRunCheckpoint(
    owner: string,
    runRef: string,
    input: { label?: string; changed_files?: string[]; insertions?: number; deletions?: number },
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Creating a checkpoint requires an Idempotency-Key.');
    }
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    }
    const digest = computeDigest(`${runRef}|${JSON.stringify(input)}`);
    const cached = this.ports.outbox.checkReceipt<{ replayed: boolean; checkpoint: CheckpointItem }>(
      owner,
      `run:${runRef}:checkpoint`,
      idempotencyKey,
      digest,
    );
    if (cached) return { ...cached, replayed: true };

    const worktreeRef = run.worktree_ref;
    if (!worktreeRef || run.worktree_mode !== 'isolated_worktree') {
      throw new ControlPlaneApiError(409, 'worktree_lease_required', 'Git checkpoints require a bound host worktree.');
    }
    const chk = this.ports.worktrees.createCheckpoint(owner, run.ref, worktreeRef, input);
    run.latest_checkpoint_ref = chk.checkpoint_ref;
    run.updated_at = now();
    const out = { replayed: false, checkpoint: chk };
    this.ports.outbox.recordReceipt(owner, `run:${runRef}:checkpoint`, idempotencyKey, digest, out, 201);
    return out;
  }

  listRunCheckpoints(owner: string, runRef: string) {
    const run = this.ports.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    }
    return {
      run_ref: runRef,
      worktree_ref: run.worktree_ref ?? null,
      checkpoints: this.ports.worktrees.listCheckpointsForRun(owner, runRef),
    };
  }

  restoreCheckpoint(
    owner: string,
    checkpointRef: string,
    input: { confirm_digest?: string } = {},
    idempotencyKey?: string,
  ) {
    this.ports.assertWritable();
    if (!idempotencyKey) {
      throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Restoring a checkpoint requires an Idempotency-Key.');
    }
    const chk = this.ports.store.checkpoints.get(checkpointRef);
    if (!chk || chk.owner_ref !== owner) {
      throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint not found.');
    }
    const expectedDigest = computeDigest(`restore:${checkpointRef}:${chk.tree_sha}`);
    if (input.confirm_digest !== expectedDigest) {
      return {
        status: 'needs_confirmation' as const,
        confirm_digest: expectedDigest,
        notice: `恢复 Checkpoint (${chk.git_ref}) 会重置工作区未提交文件，请携带 confirm_digest 确认。`,
      };
    }
    const restored = this.ports.worktrees.restoreCheckpoint(owner, checkpointRef);
    return { status: 'restored' as const, ...restored };
  }
}
