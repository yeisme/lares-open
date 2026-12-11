import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefControlPlane, briefMarkdown, finishRun, OWNER, runningBrief } from './brief-fixture.js';

const SLOW_IF_FLAG = `bun -e "require('fs').existsSync('slow.flag') && Bun.sleepSync(4000)"`;

describe('brief state machine', () => {
  test('Run completed without a Receipt (check timeout) → unknown; reconcile re-runs acceptance only, never the executor', async () => {
    const prev = process.env.LARES_BRIEF_CHECK_TIMEOUT_MS;
    process.env.LARES_BRIEF_CHECK_TIMEOUT_MS = '400';
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief, dir } = await runningBrief(cp, briefMarkdown({ commands: [SLOW_IF_FLAG] }));
      writeFileSync(join(dir, 'slow.flag'), '1');
      finishRun(cp, brief.run_ref!, 'completed');
      await cp.briefs.settle();
      let b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('unknown');
      expect(b.last_error?.code).toBe('check_timeout');
      expect(b.receipts).toEqual([]);
      expect(b.needs_you).toBe(true);
      expect(cp.store.runs.get(brief.run_ref!)!.status).toBe('completed');

      rmSync(join(dir, 'slow.flag'));
      b = await cp.reconcileBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('accepted');
      expect(b.run_refs).toHaveLength(1); // no executor re-dispatch
      expect(b.history.map((h) => h.state)).toEqual(['draft', 'pending_approval', 'approved', 'running', 'unknown', 'running', 'delivered', 'accepted']);
    } finally {
      if (prev === undefined) delete process.env.LARES_BRIEF_CHECK_TIMEOUT_MS;
      else process.env.LARES_BRIEF_CHECK_TIMEOUT_MS = prev;
      dispose();
    }
  });

  test('lost Run → unknown → reconcile → failed, releasing lease and budget', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief } = await runningBrief(cp);
      expect(cp.gateway.budget.reservedFor(OWNER, { run_ref: brief.run_ref! })).toBe(300);
      finishRun(cp, brief.run_ref!, 'unknown');
      await cp.briefs.settle();
      expect(cp.getBrief(OWNER, brief.brief_ref).state).toBe('unknown');
      const b = await cp.reconcileBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('failed');
      expect(cp.store.worktrees.get(brief.worktree_ref!)!.active_writer_run_ref).toBeUndefined();
      expect(cp.gateway.budget.reservedFor(OWNER, { run_ref: brief.run_ref! })).toBe(0);
    } finally {
      dispose();
    }
  });

  test('three red rounds (Run failed or acceptance red) on the same lease → needs_owner', async () => {
    const { cp, dispose } = briefControlPlane();
    const events: string[] = [];
    cp.store.subscribers.add((e) => { if (e.event_type === 'brief.needs_owner') events.push(e.aggregate_ref ?? ''); });
    try {
      const { brief } = await runningBrief(cp, briefMarkdown({ commands: ['bun -e "process.exit(3)"'] }));
      finishRun(cp, brief.run_ref!, 'failed'); // round 1: executor failed
      await cp.briefs.settle();
      let b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('running');
      expect(b.red_rounds).toBe(1);
      expect(b.run_refs).toHaveLength(2);
      for (const _ of [2, 3]) {
        finishRun(cp, b.run_ref!, 'completed'); // acceptance exits 3 → red
        await cp.briefs.settle();
        b = cp.getBrief(OWNER, brief.brief_ref);
      }
      expect(b.state).toBe('needs_owner');
      expect(b.red_rounds).toBe(3);
      expect(b.run_refs).toHaveLength(3);
      expect(b.receipts.map((r) => r.checks[0]!.exit_code)).toEqual([3, 3]);
      for (const ref of b.run_refs) {
        const run = cp.store.runs.get(ref)!;
        expect(run.worktree_ref).toBe(brief.worktree_ref);
        expect(run.depth).toBe(1); // fix rounds reuse the Run tree level
      }
      expect(b.needs_you).toBe(true);
      expect(events).toContain(brief.brief_ref);
      expect(b.explain.at(-1)).toContain('接手');
    } finally {
      dispose();
    }
  });

  test('cancel stops the Run and releases lease + budget; cancel is idempotent', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief } = await runningBrief(cp);
      const b = await cp.cancelBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('cancelled');
      expect(cp.store.runs.get(brief.run_ref!)!.status).toBe('cancelled');
      expect(cp.store.worktrees.get(brief.worktree_ref!)!.active_writer_run_ref).toBeUndefined();
      expect(cp.gateway.budget.reservedFor(OWNER, { run_ref: brief.run_ref! })).toBe(0);
      expect((await cp.cancelBrief(OWNER, brief.brief_ref)).state).toBe('cancelled');
      // cancel while still pending approval closes the approval
      const pending = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: 'goal_weekly_ops_01' });
      await cp.cancelBrief(OWNER, pending.brief_ref);
      expect(cp.store.approvals.get(pending.dispatch!.approval_ref)!.status).toBe('expired');
    } finally {
      dispose();
    }
  });
});
