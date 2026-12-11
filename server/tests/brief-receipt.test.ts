import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefControlPlane, briefMarkdown, finishRun, GOAL, OWNER, runningBrief } from './brief-fixture.js';

function git(cwd: string, args: string[]) {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${new TextDecoder().decode(r.stderr)}`);
  return new TextDecoder().decode(r.stdout).trim();
}

describe('ExecutionReceipt — the control plane re-runs acceptance', () => {
  test('executor claims exit 0 but the measured exit code is 1 → red; the claim is kept only as a reference', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const cmd = 'bun -e "process.exit(1)"';
      const { brief } = await runningBrief(cp, briefMarkdown({ commands: [cmd] }));
      cp.reportBrief(OWNER, brief.brief_ref, [{ command: cmd, exit_code: 0 }]);
      finishRun(cp, brief.run_ref!, 'completed');
      await cp.briefs.settle();
      const b = cp.getBrief(OWNER, brief.brief_ref);
      const r = b.receipts[0]!;
      expect(r.all_green).toBe(false);
      expect(r.checks[0]).toMatchObject({ command: cmd, exit_code: 1, executor_claimed_exit_code: 0, ran_by: 'control_plane', cwd: '$WT' });
      expect(b.history.map((h) => h.state)).toContain('red');
      expect(b.state).toBe('running'); // fix round 2 started
      expect(b.red_rounds).toBe(1);
    } finally {
      dispose();
    }
  });

  test('green receipt: blobs, command.exec events, checkpoint, diff stats; Goal status is untouched', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const cmds = ['bun -e "console.log(require(\'fs\').readFileSync(\'feature.txt\',\'utf8\'))"', 'bun -e "console.error(process.cwd())"'];
      const { brief, dir } = await runningBrief(cp, briefMarkdown({ commands: cmds }));
      const goalBefore = cp.getGoal(OWNER, GOAL)!.status;
      writeFileSync(join(dir, 'feature.txt'), 'retry x3\n');
      finishRun(cp, brief.run_ref!, 'completed');
      await cp.briefs.settle();
      const b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('accepted');
      const r = b.receipts[0]!;
      expect(r).toMatchObject({ schema: 'assistant.execution_receipt.v1', run_ref: brief.run_ref, brief_ref: brief.brief_ref, round: 1, all_green: true });
      expect(r.checkpoint_ref).toMatch(/^refs\/pa\/checkpoints\//);
      expect(r.diff_stats.files).toBeGreaterThanOrEqual(1);
      expect(r.diff_stats.added).toBeGreaterThanOrEqual(1);
      const out = cp.runEvents.blob(OWNER, r.checks[0]!.stdout_ref!)!;
      expect(String(out.body.text)).toContain('retry x3');
      // absolute worktree paths never leave the host
      const err = cp.runEvents.blob(OWNER, r.checks[1]!.stderr_ref!)!;
      expect(String(err.body.text)).toContain('$WT');
      expect(String(err.body.text)).not.toContain(dir);
      const execs = [...cp.runEvents.events.values()].filter((e) => e.run_id === brief.run_ref && e.kind === 'command.exec');
      expect(execs).toHaveLength(2);
      expect(execs.every((e) => e.cwd === '$WT' && e.status === 'ok')).toBe(true);
      expect(cp.getGoal(OWNER, GOAL)!.status).toBe(goalBefore);
      expect(git(dir, ['status', '--porcelain'])).toContain('feature.txt'); // checkpoint does not commit to the branch
    } finally {
      dispose();
    }
  });

  test('missing lease worktree → unknown with receipt_missing', async () => {
    const { cp, dispose, repo } = briefControlPlane();
    try {
      const { brief, dir } = await runningBrief(cp);
      git(repo.repoRoot, ['worktree', 'remove', '--force', dir]);
      finishRun(cp, brief.run_ref!, 'completed');
      await cp.briefs.settle();
      const b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('unknown');
      expect(b.last_error?.code).toBe('receipt_missing');
      expect(b.explain.at(-1)).toContain('reconcile');
    } finally {
      dispose();
    }
  });
});
