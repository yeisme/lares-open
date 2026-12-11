import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { parseBrief, splitCommand } from '../src/brief/contract.js';
import { ControlPlaneApiError } from '../src/errors.js';
import { briefControlPlane, briefMarkdown, GOAL, OWNER, approveDispatch } from './brief-fixture.js';

const errOf = (fn: () => unknown) => {
  try { fn(); } catch (e) { return e as ControlPlaneApiError; }
  throw new Error('expected an error');
};

describe('assistant.brief.v1 contract', () => {
  test('missing sections → 400 brief_section_missing with details.missing', () => {
    const e = errOf(() => parseBrief(briefMarkdown({ drop: ['参照模式', '交付格式'] })));
    expect(e.status).toBe(400);
    expect(e.code).toBe('brief_section_missing');
    expect(e.details).toEqual({ missing: ['参照模式', '交付格式'] });
    expect(errOf(() => parseBrief('## 目标\nx')).code).toBe('brief_front_matter_invalid');
    // heading comments like "## 目标  # 一句话…" still count as the section
    expect(parseBrief(briefMarkdown().replace('## 目标', '## 目标          # 一句话可验收的结果')).sections['目标']).toContain('retry');
  });

  test('digest is over the normalized brief: CRLF / trailing spaces / control fields do not change it, body edits do', () => {
    const base = parseBrief(briefMarkdown());
    expect(base.digest_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parseBrief(briefMarkdown().replace(/\n/g, '\r\n')).digest_sha256).toBe(base.digest_sha256);
    expect(parseBrief(briefMarkdown().replace('不加依赖', '不加依赖   ')).digest_sha256).toBe(base.digest_sha256);
    expect(parseBrief(briefMarkdown({ front: 'brief_ref: brf_abc\ndigest_sha256: deadbeef\n' })).digest_sha256).toBe(base.digest_sha256);
    expect(parseBrief(briefMarkdown().replace('最多重试 3 次', '最多重试 5 次')).digest_sha256).not.toBe(base.digest_sha256);
    expect(parseBrief(briefMarkdown({ title: '别的标题' })).digest_sha256).not.toBe(base.digest_sha256);
  });

  test('acceptance commands: allowlisted prefixes only, argv without a shell, 1–5 commands', () => {
    const ok = parseBrief(briefMarkdown({ commands: ['bun test tests/foo.test.ts', 'task check', 'go test ./...', 'cargo test -p x', 'openspec validate c --strict'] }));
    expect(ok.checks.map((c) => c.argv[0])).toEqual(['bun', 'task', 'go', 'cargo', 'openspec']);
    for (const bad of ['curl https://x.test', 'npm test', 'go build ./...', 'openspec archive x', 'bun test; rm -rf /', 'bun test && echo', 'bun test $(id)', 'bun test > out']) {
      expect(errOf(() => parseBrief(briefMarkdown({ commands: [bad] }))).code).toBe('brief_command_not_allowed');
    }
    expect(errOf(() => parseBrief(briefMarkdown({ commands: Array(6).fill('bun test') }))).code).toBe('brief_commands_invalid');
    expect(splitCommand(`bun -e "console.log('a b')"`)).toEqual(['bun', '-e', "console.log('a b')"]);
    expect(ok.file_globs).toEqual(['src/sonora/**', 'tests/sonora*.test.ts']);
  });
});

describe('brief → Run → WorktreeLease', () => {
  test('Tier 1 dispatch approval (digest-guarded) → one Run spawned_by brief on branch lares/<brief_ref>', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const sub = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: GOAL });
      expect(sub.state).toBe('pending_approval');
      expect(sub.brief_ref).toMatch(/^brf_[0-9a-f]{12}$/);
      expect(JSON.stringify(sub)).not.toContain('## 目标'); // raw markdown stays in the blob
      expect(cp.runEvents.blob(OWNER, sub.markdown_ref)?.body.markdown).toContain('## 目标');
      // wrong digest is refused
      expect(() => cp.decideApproval(OWNER, sub.dispatch!.approval_ref, 'approved', undefined, { expected_digest: 'sha256:00' })).toThrow(/payload_digest/);
      const b = await approveDispatch(cp, sub.brief_ref);
      expect(b.state).toBe('running');
      const run = cp.store.runs.get(b.run_ref!)!;
      expect(run.spawned_by).toBe('brief');
      expect(run.dispatched_by).toEqual({ kind: 'bot', ref: 'bot_research_lead' });
      expect(run.depth).toBe(1);
      expect(run.goal_ref).toBe(GOAL);
      const lease = cp.store.worktrees.get(b.worktree_ref!)!;
      expect(lease.branch).toBe(`lares/${b.brief_ref}`);
      expect(lease.active_writer_run_ref).toBe(run.ref);
      expect(lease.local_dir).toBeTruthy();
      expect(cp.gateway.budget.reservedFor(OWNER, { run_ref: run.ref })).toBe(300);
    } finally {
      dispose();
    }
  });

  test('denied with feedback → draft (resubmit keeps brief_ref, new digest needs a new approval); denied → rejected', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const sub = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: GOAL });
      cp.decideApproval(OWNER, sub.dispatch!.approval_ref, 'denied', '验收命令再加一条');
      const draft = cp.getBrief(OWNER, sub.brief_ref);
      expect(draft.state).toBe('draft');
      expect(draft.feedback).toBe('验收命令再加一条');
      const revised = cp.submitBrief(OWNER, { markdown: briefMarkdown({ front: `brief_ref: ${sub.brief_ref}\n`, commands: ['bun test', 'task check'] }) });
      expect(revised.brief_ref).toBe(sub.brief_ref);
      expect(revised.state).toBe('pending_approval');
      expect(revised.digest_sha256).not.toBe(sub.digest_sha256);
      expect(revised.dispatch!.approval_ref).not.toBe(sub.dispatch!.approval_ref);
      cp.decideApproval(OWNER, revised.dispatch!.approval_ref, 'denied');
      expect(cp.getBrief(OWNER, sub.brief_ref).state).toBe('rejected');
    } finally {
      dispose();
    }
  });

  test('lease held by another active writer → 409 worktree_lease_conflict (no queueing, no new branch)', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const sub = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: GOAL });
      cp.worktrees.acquireWorktree(OWNER, { workspace_ref: 'ws_testrepo', branch: `lares/${sub.brief_ref}`, writer_run_ref: 'run_team_lead_04' });
      const b = await approveDispatch(cp, sub.brief_ref);
      expect(b.state).toBe('approved');
      expect(b.last_error?.code).toBe('worktree_lease_conflict');
      expect(b.run_refs).toEqual([]);
      await expect(cp.launchBrief(OWNER, sub.brief_ref)).rejects.toMatchObject({ status: 409, code: 'worktree_lease_conflict' });
      const same = [...cp.store.worktrees.values()].filter((w) => w.branch.startsWith('lares/'));
      expect(same.map((w) => [w.branch, w.active_writer_run_ref])).toEqual([[`lares/${sub.brief_ref}`, 'run_team_lead_04']]);
    } finally {
      dispose();
    }
  });

  test('depth ≤ 2: brief Worker = 1, its Reviewer = 2, nothing deeper', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief } = await (async () => {
        const sub = cp.submitBrief(OWNER, { markdown: briefMarkdown(), goal_ref: GOAL });
        return { brief: await approveDispatch(cp, sub.brief_ref) };
      })();
      const reviewer = await cp.spawnSubagent(OWNER, brief.run_ref!, { role: 'reviewer', worktree_mode: 'inherit_readonly', brief: 'review' }, 'idem_rev_1');
      expect(reviewer.run.depth).toBe(2);
      expect(reviewer.run.worktree_ref).toBe(brief.worktree_ref);
      await expect(cp.spawnSubagent(OWNER, reviewer.run.ref, { role: 'verifier', brief: 'deeper' }, 'idem_rev_2')).rejects.toMatchObject({ status: 409, code: 'subagent_depth_exceeded' });
      // a brief whose parent already sits at depth 2 would be depth 3
      expect(() => cp.submitBrief(OWNER, { markdown: briefMarkdown(), parent_run_ref: reviewer.run.ref })).toThrow(expect.objectContaining({ status: 409, code: 'subagent_depth_exceeded' }));
      // inherit_readonly brief under the worker reads the worker's lease
      const ro = cp.submitBrief(OWNER, { markdown: briefMarkdown({ front: '' }).replace('lease_mode: isolated_worktree', 'lease_mode: inherit_readonly'), parent_run_ref: brief.run_ref! });
      expect(ro.depth).toBe(2);
      expect(ro.worktree_ref).toBe(brief.worktree_ref);
    } finally {
      dispose();
    }
  });
});
