import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane, createServer } from '../src/core.js';
import { createDisposableGitRepo } from '../src/runtime/worktree.js';

const owner = 'yeisme';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

const asyncCode = async (fn: () => Promise<unknown>) => {
  try {
    await fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('Product-level Git Worktree Leases & Hidden Git Ref Checkpoints', () => {
  const previous = process.env.LARES_ENABLE_DEV_HOST;
  beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
  afterAll(() => {
    if (previous === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
    else process.env.LARES_ENABLE_DEV_HOST = previous;
  });

  test('T2.1 enforces one writer per worktree while allowing inherit_readonly subagents', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const { run: writerA } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      {
        brief: 'Writer A on feature/shared-branch',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/shared-branch',
      },
      'wt_writer_a',
    );
    expect(writerA.worktree_ref).toBeDefined();

    // Writer B attempting to acquire the same branch while Writer A is active must fail with 409 worktree_lease_conflict
    expect(
      await asyncCode(() =>
        cp.dispatchToTeam(
          owner,
          'team_daily_steward',
          {
            brief: 'Writer B conflicting on feature/shared-branch',
            worktree_mode: 'isolated_worktree',
            branch: 'feature/shared-branch',
          },
          'wt_writer_b',
        ),
      ),
    ).toBe('worktree_lease_conflict');

    // Read-only researcher subagent can inherit the same worktree without conflict
    const { run: readerSub } = await cp.spawnSubagent(
      owner,
      writerA.ref,
      {
        brief: 'Read-only inspection of Writer A worktree',
        role: 'researcher',
        worktree_mode: 'inherit_readonly',
      },
      'wt_reader_sub',
    );
    expect(readerSub.worktree_ref).toBe(writerA.worktree_ref);
    const lease = cp.store.worktrees.get(writerA.worktree_ref!)!;
    expect(lease.active_writer_run_ref).toBe(writerA.ref);
    expect(lease.readonly_run_refs).toContain(readerSub.ref);

    // Stopping writerA releases the write lease so a new writer can acquire it
    await cp.stopRun(owner, writerA.ref);
    await cp.stopRun(owner, readerSub.ref);
    const { run: writerC } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      {
        brief: 'Writer C re-acquires feature/shared-branch after Writer A stopped',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/shared-branch',
      },
      'wt_writer_c',
    );
    expect(writerC.worktree_ref).toBe(writerA.worktree_ref);
  });

  test('T2.2 captures real Hidden Git Ref Checkpoints without polluting branch commits and supports restore & 3-step cleanup', async () => {
    const { repoRoot, cleanup } = createDisposableGitRepo();
    try {
      const cp = createSeededControlPlane(undefined, owner);
      cp.worktrees.registerWorkspaceRoot('ws_real_repo', repoRoot);

      const { run } = await cp.dispatchToTeam(
        owner,
        'team_daily_steward',
        {
          brief: 'Real git worktree checkpoint test',
          workspace_ref: 'ws_real_repo',
          worktree_mode: 'isolated_worktree',
          branch: 'feature/real-wt-slice',
        },
        'real_wt_1',
      );
      const lease = cp.store.worktrees.get(run.worktree_ref!)!;
      expect(lease.local_dir).toBeDefined();
      expect(existsSync(lease.local_dir!)).toBe(true);
      expect(lease.worktree_path_label).toBe('~/.herdr/worktrees/real-repo/feature/real-wt-slice');

      // Modify a file inside the isolated worktree without committing to the branch
      const targetFile = join(lease.local_dir!, 'feature.txt');
      writeFileSync(targetFile, 'line 1\nline 2\n');

      // Capture Hidden Git Ref Checkpoint
      const { checkpoint } = cp.createRunCheckpoint(
        owner,
        run.ref,
        { label: 'Added feature.txt' },
        'chk_idem_1',
      );
      expect(checkpoint.git_ref).toBe(`refs/pa/checkpoints/${run.ref}/1`);
      expect(checkpoint.diff_summary.changed_files).toContain('feature.txt');
      expect(checkpoint.diff_summary.insertions).toBe(2);

      // Restoring while the checkpoint's active writer still owns the worktree is fenced.
      const restoreDigest = cp.restoreCheckpoint(owner, checkpoint.checkpoint_ref, {}, 'restore-active-1');
      expect(restoreDigest.status).toBe('needs_confirmation');
      if (restoreDigest.status === 'needs_confirmation') {
        expect(
          code(() => cp.restoreCheckpoint(
            owner,
            checkpoint.checkpoint_ref,
            { confirm_digest: restoreDigest.confirm_digest },
            'restore-active-2',
          )),
        ).toBe('worktree_busy');
      }

      // Verify git log on feature/real-wt-slice was NOT polluted (ahead_count is still 0!)
      cp.worktrees.refreshGitStatus(lease);
      expect(lease.ahead_count).toBe(0);
      expect(lease.dirty_file_count).toBe(1);

      // While run is active, cleanup is rejected with 409 worktree_busy
      expect(code(() => cp.cleanupWorktree(owner, lease.worktree_ref))).toBe('worktree_busy');

      // Stop run to release active writer lock
      await cp.stopRun(owner, run.ref);

      // Because dirty_file_count > 0, cleanup without force_discard_dirty is rejected with 409 worktree_dirty
      expect(code(() => cp.cleanupWorktree(owner, lease.worktree_ref))).toBe('worktree_dirty');

      // Overwrite file and test Checkpoint restore (requires confirm_digest first)
      writeFileSync(targetFile, 'corrupted content\n');
      const promptConfirm = cp.restoreCheckpoint(owner, checkpoint.checkpoint_ref, {}, 'rest_1');
      expect(promptConfirm.status).toBe('needs_confirmation');
      if (promptConfirm.status === 'needs_confirmation') {
        const restored = cp.restoreCheckpoint(
          owner,
          checkpoint.checkpoint_ref,
          { confirm_digest: promptConfirm.confirm_digest },
          'rest_2',
        );
        expect(restored.status).toBe('restored');
      }

      // If branch has unmerged commits (ahead_count > 0), cleanup refuses with 409 worktree_unmerged
      writeFileSync(join(lease.local_dir!, 'committed.txt'), 'committed work\n');
      Bun.spawnSync(['git', 'add', 'committed.txt'], { cwd: lease.local_dir! });
      Bun.spawnSync(['git', 'commit', '-m', 'Unmerged feature commit'], { cwd: lease.local_dir! });
      expect(code(() => cp.cleanupWorktree(owner, lease.worktree_ref, { force_discard_dirty: true }))).toBe(
        'worktree_unmerged',
      );

      // Reset the unmerged commit back to base (ahead_count === 0), then cleanup prunes the worktree safely
      Bun.spawnSync(['git', 'reset', '--hard', 'develop'], { cwd: lease.local_dir! });
      const cleaned = cp.cleanupWorktree(owner, lease.worktree_ref, { force_discard_dirty: true });
      expect(cleaned.worktree.lease_status).toBe('pruned');
    } finally {
      cleanup();
    }
  });

  test('checkpoint capture is an outbox effect and explicit reconcile rewrites the same ref idempotently', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const { run } = await cp.dispatchToTeam(owner, 'team_daily_steward', {
      brief: 'Checkpoint outbox interruption', worktree_mode: 'isolated_worktree', branch: 'feature/checkpoint-outbox',
    }, 'checkpoint_outbox_run');
    cp.outbox.pauseWorker = true;
    let interrupted: ControlPlaneApiError | undefined;
    try {
      cp.createRunCheckpoint(owner, run.ref, { label: 'interrupted capture' }, 'checkpoint_outbox_1');
    } catch (err) {
      interrupted = err as ControlPlaneApiError;
    }
    // The first call is synchronous and leaves the capture effect executing.
    expect(interrupted?.code).toBe('outbox_interrupted');
    const effect = [...cp.store.outboxEffects.values()].find((item) => item.effect_kind === 'checkpoint_capture');
    expect(effect?.status).toBe('executing');
    cp.outbox.retireInterruptedEffects();
    expect(effect?.status).toBe('unknown');
    cp.outbox.pauseWorker = false;
    const reconciled = cp.worktrees.reconcileCheckpointCapture(effect!.effect_id);
    expect(reconciled.git_ref).toBe(`refs/pa/checkpoints/${run.ref}/1`);
    expect(effect?.status).toBe('completed');
    expect(effect?.result_summary).toContain('Reconciled');
    // A second reconciliation is rejected after settlement, proving no
    // automatic duplicate replay path exists.
    expect(code(() => cp.worktrees.reconcileCheckpointCapture(effect!.effect_id))).toBe('effect_not_unknown');

    const leaseEffects = [...cp.store.outboxEffects.values()].filter((item) => item.effect_kind === 'worktree_acquire');
    expect(leaseEffects.some((item) => item.payload.worktree_ref === run.worktree_ref)).toBe(true);
  });

  test('Worktree & Checkpoint HTTP routes', async () => {
    const server = createServer(createSeededControlPlane(undefined, owner), 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch('http://localhost:' + server.port + path, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });
    try {
      const listRes = await call('/v1/worktrees');
      expect(listRes.status).toBe(200);
      const { worktrees } = (await listRes.json()) as { worktrees: { worktree_ref: string }[] };
      expect(worktrees.some((w) => w.worktree_ref === 'wt_seed_research_01')).toBe(true);

      const createRes = await call('/v1/worktrees', {
        method: 'POST',
        headers: { 'idempotency-key': 'http_wt_1' },
        body: JSON.stringify({ workspace_ref: 'ws_personal_assistant', branch: 'feature/http-wt' }),
      });
      expect(createRes.status).toBe(201);

      const chkListRes = await call('/v1/runs/run_team_lead_04/checkpoints');
      expect(chkListRes.status).toBe(200);
      const { checkpoints } = (await chkListRes.json()) as { checkpoints: { checkpoint_ref: string }[] };
      expect(checkpoints.some((c) => c.checkpoint_ref === 'chk_seed_01')).toBe(true);
    } finally {
      server.stop();
    }
  });
});
