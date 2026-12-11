import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ControlPlane } from '../src/core.js';
import { briefControlPlane, finishRun, OWNER, runningBrief } from './brief-fixture.js';

function git(cwd: string, args: string[]) {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${new TextDecoder().decode(r.stderr)}`);
  return new TextDecoder().decode(r.stdout).trim();
}

async function acceptedBrief(cp: ControlPlane, commit = true) {
  const { brief, dir } = await runningBrief(cp);
  if (commit) {
    writeFileSync(join(dir, 'retry.ts'), 'export const RETRIES = 3;\n');
    git(dir, ['add', 'retry.ts']);
    git(dir, ['commit', '-m', 'add retry']);
  }
  finishRun(cp, brief.run_ref!, 'completed');
  await cp.briefs.settle();
  const b = cp.getBrief(OWNER, brief.brief_ref);
  expect(b.state).toBe('accepted');
  return { brief: b, dir };
}

describe('brief merge', () => {
  test('gates before asking: busy → dirty → nothing to merge; not accepted → 409', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief: running } = await runningBrief(cp);
      expect(() => cp.requestBriefMerge(OWNER, running.brief_ref)).toThrow(expect.objectContaining({ code: 'brief_not_accepted' }));
      await cp.cancelBrief(OWNER, running.brief_ref);

      const { brief, dir } = await acceptedBrief(cp);
      const run = cp.store.runs.get(brief.run_ref!)!;
      run.status = 'running';
      expect(() => cp.requestBriefMerge(OWNER, brief.brief_ref)).toThrow(expect.objectContaining({ status: 409, code: 'worktree_busy' }));
      run.status = 'completed';
      writeFileSync(join(dir, 'scratch.txt'), 'wip\n');
      expect(() => cp.requestBriefMerge(OWNER, brief.brief_ref)).toThrow(expect.objectContaining({ status: 409, code: 'worktree_dirty' }));
    } finally {
      dispose();
    }
    const second = briefControlPlane();
    try {
      const { brief } = await acceptedBrief(second.cp, false);
      expect(() => second.cp.requestBriefMerge(OWNER, brief.brief_ref)).toThrow(expect.objectContaining({ code: 'brief_nothing_to_merge' }));
    } finally {
      second.dispose();
    }
  });

  test('Tier 2 approval (digest + revision) → git merge --no-ff into base, lease pruned, state merged', async () => {
    const { cp, dispose, repo } = briefControlPlane();
    try {
      const { brief } = await acceptedBrief(cp);
      const req = cp.requestBriefMerge(OWNER, brief.brief_ref);
      expect(req.needs_you).toBe(true);
      const { approval_ref, payload_digest, intent_revision } = req.merge!;
      expect(() => cp.decideApproval(OWNER, approval_ref, 'approved', undefined, { expected_digest: payload_digest })).toThrow(expect.objectContaining({ code: 'revision_conflict' }));
      expect(() => cp.decideApproval(OWNER, approval_ref, 'approved', undefined, { expected_digest: 'sha256:nope', expected_revision: intent_revision })).toThrow();
      cp.decideApproval(OWNER, approval_ref, 'approved', undefined, { expected_digest: payload_digest, expected_revision: intent_revision });
      const b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.last_error).toBeUndefined();
      expect(b.state).toBe('merged');
      const parents = git(repo.repoRoot, ['rev-list', '--parents', '-n', '1', 'develop']).split(' ');
      expect(parents).toHaveLength(3); // merge commit + 2 parents
      expect(b.merge!.merge_commit).toBe(parents[0]);
      expect(git(repo.repoRoot, ['show', 'develop:retry.ts'])).toContain('RETRIES');
      expect(cp.store.worktrees.get(brief.worktree_ref!)!.lease_status).toBe('pruned');
      expect(git(repo.repoRoot, ['branch', '--list', brief.branch])).toBe('');
    } finally {
      dispose();
    }
  });

  test('branch moved after the merge was requested → approval_digest_mismatch, nothing merged', async () => {
    const { cp, dispose, repo } = briefControlPlane();
    try {
      const { brief, dir } = await acceptedBrief(cp);
      const req = cp.requestBriefMerge(OWNER, brief.brief_ref);
      writeFileSync(join(dir, 'late.ts'), 'x\n');
      git(dir, ['add', 'late.ts']);
      git(dir, ['commit', '-m', 'late change']);
      cp.decideApproval(OWNER, req.merge!.approval_ref, 'approved', undefined, { expected_digest: req.merge!.payload_digest, expected_revision: req.merge!.intent_revision });
      const b = cp.getBrief(OWNER, brief.brief_ref);
      expect(b.state).toBe('accepted');
      expect(b.last_error?.code).toBe('approval_digest_mismatch');
      expect(git(repo.repoRoot, ['rev-list', '--count', 'develop'])).toBe('1');
    } finally {
      dispose();
    }
  });
});

describe('brief bypass', () => {
  test('ttl > 3600 → 400; approved bypass waives only Tier ≤ 1 for the brief Runs until expiry, audited', async () => {
    const { cp, dispose } = briefControlPlane();
    const audited: Record<string, unknown>[] = [];
    cp.store.subscribers.add((e) => { if (e.event_type === 'approval.bypassed') audited.push(e.data as Record<string, unknown>); });
    try {
      const { brief } = await runningBrief(cp);
      expect(() => cp.requestBriefBypass(OWNER, brief.brief_ref, 7200)).toThrow(expect.objectContaining({ status: 400, code: 'bypass_ttl_invalid' }));
      expect(() => cp.requestBriefBypass(OWNER, brief.brief_ref, 10)).toThrow(expect.objectContaining({ code: 'bypass_ttl_invalid' }));
      expect(cp.briefBypassFor(OWNER, brief.run_ref!, 1, 'shell')).toBe(false); // nothing granted yet
      const req = cp.requestBriefBypass(OWNER, brief.brief_ref, 600);
      cp.decideApproval(OWNER, req.bypass!.approval_ref, 'approved', undefined, { expected_digest: req.bypass!.payload_digest, expected_revision: req.bypass!.intent_revision });
      expect(cp.getBrief(OWNER, brief.brief_ref).bypass!.expires_at).toBeTruthy();
      expect(cp.briefBypassFor(OWNER, brief.run_ref!, 1, 'shell: bun test')).toBe(true);
      expect(cp.briefBypassFor(OWNER, brief.run_ref!, 2, 'git push')).toBe(false);
      expect(cp.briefBypassFor(OWNER, 'run_other_01', 1, 'shell')).toBe(false);
      expect(audited).toHaveLength(1);
      expect(audited[0]).toMatchObject({ run_ref: brief.run_ref, tool: 'shell: bun test', risk_tier: 1 });
      cp.briefs.get(OWNER, brief.brief_ref).bypass!.expires_at = new Date(Date.now() - 1000).toISOString();
      expect(cp.briefBypassFor(OWNER, brief.run_ref!, 1, 'shell')).toBe(false);
      expect(audited).toHaveLength(1);
    } finally {
      dispose();
    }
  });
});
