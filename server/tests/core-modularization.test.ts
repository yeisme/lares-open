import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { ControlPlane, FakeHermesAdapter, Store, type CompletionEvidence } from '../src/core.js';
import { GoalService } from '../src/goals/service.js';
import { RunCheckpointStore } from '../src/run-kernel/checkpoint.js';

test('domain imports are acyclic and cannot reach the facade through a collaborator', () => {
  const domains = new Set(['goals', 'runs', 'subagents', 'approvals']);
  const root = resolve(import.meta.dir, '../src');
  const facade = join(root, 'core.ts');
  const transpiler = new Bun.Transpiler({ loader: 'ts', trimUnusedImports: true });
  const checked = new Set<string>();
  const visiting = new Set<string>();

  function visit(file: string) {
    if (checked.has(file)) return;
    if (visiting.has(file) || file === facade) {
      const chain = [...visiting, file].map(path => relative(root, path));
      throw new Error('Circular domain dependency: ' + chain.join(' -> '));
    }
    visiting.add(file);
    // Scan emitted imports so erased types and re-exports have the same semantics as Bun.
    const js = transpiler.transformSync(readFileSync(file, 'utf8'));
    for (const { path } of transpiler.scanImports(js)) {
      if (!path.startsWith('.')) continue;
      const target = Bun.resolveSync(path, dirname(file));
      const [sourceDomain] = relative(root, file).split(sep);
      const [targetDomain, name] = relative(root, target).split(sep);
      if (domains.has(sourceDomain) && domains.has(targetDomain) && sourceDomain !== targetDomain && name !== 'types.ts') {
        throw new Error(`Cross-domain implementation import: ${relative(root, file)} -> ${relative(root, target)}`);
      }
      visit(target);
    }
    visiting.delete(file);
    checked.add(file);
  }

  for (const domain of domains) {
    const dir = join(root, domain);
    visit(join(dir, 'service.ts'));
    for (const file of new Bun.Glob('**/*.ts').scanSync(dir)) visit(join(dir, file));
  }
});

test('goal lifecycle and explicit evidence work through the standalone port', () => {
  const store = new Store();
  const goals = new GoalService({ store, assertWritable() {} });
  const goal = goals.createGoal('owner', { title: 'Review draft', success_criteria: 'Signed review' });
  expect(goals.completeGoal('other', goal.ref, { summary: 'Wrong owner' })).toBeUndefined();
  expect(goals.completeGoal('owner', goal.ref, { summary: '  ' })).toBeUndefined();
  expect(store.evidence.size).toBe(0);
  const result = goals.completeGoal('owner', goal.ref, { summary: 'Signed review', source_ref: 'review-1' });
  const evidence: CompletionEvidence = result!.evidence;
  expect(store.evidence.get(evidence.ref)).toBe(evidence);
  expect(store.events.at(-1)?.data.evidence_ref).toBe(evidence.ref);
  expect(goal.status).toBe('completed');
});

test('legacy facade coordinates a child run, approval, checkpoint and independent goal completion', async () => {
  const owner = 'modularization';
  const originalStore = new Store();
  const plane = new ControlPlane(originalStore, new FakeHermesAdapter());
  try {
    // Persistence and the HTTP checkpoint adapter can replace these after construction.
    const store = new Store();
    const checkpoints = new RunCheckpointStore();
    plane.store = store;
    plane.runCheckpoints = checkpoints;
    const goal = plane.createGoal(owner, { title: 'Review draft', success_criteria: 'Signed review' }, 'goal-1');
    expect(store.goals.get(goal.ref)).toBe(goal);
    expect(originalStore.goals.size).toBe(0);
    const parent = await plane.startRun(owner, goal, 'lead', 'user', 'run-1');
    const input = { brief: 'Check the draft' };
    const child = await plane.spawnSubagent(owner, parent.ref, input, 'child-1');
    const replay = await plane.spawnSubagent(owner, parent.ref, input, 'child-1');
    expect(replay.replayed).toBe(true);
    expect(replay.run.ref).toBe(child.run.ref);
    expect(plane.listRuns(owner, goal.ref).map(run => run.ref).sort()).toEqual([child.run.ref, parent.ref].sort());

    const approval = plane.requestApproval(owner, child.run.ref, 'Reviewer')!;
    expect(plane.getRunTree(owner, parent.ref).root.children[0]?.pending_approval_refs).toContain(approval.ref);
    expect(plane.decideApproval(owner, approval.ref, 'approved')?.status).toBe('approved');
    plane.finalizeRunTurn(owner, child.run, 'Reviewed');
    expect(store.runs.get(child.run.ref)?.status).toBe('completed');
    await plane.flushRunCheckpoints();
    expect((await checkpoints.list(owner, child.run.ref)).length).toBeGreaterThan(0);
    expect(goal.status).not.toBe('completed');
    expect(store.evidence.size).toBe(0);
    const result = plane.completeGoal(owner, goal.ref, { summary: 'Signed review', source_ref: child.run.ref });
    expect(result?.goal.status).toBe('completed');
    expect(result?.evidence.source_ref).toBe(child.run.ref);
  } finally {
    plane.dispose();
  }
});

test('goal mutations honor a facade lookup override', () => {
  const plane = new ControlPlane();
  try {
    const goal = plane.createGoal('owner', { title: 'Review draft', success_criteria: 'Signed review' });
    plane.getGoal = () => undefined;
    expect(plane.completeGoal('owner', goal.ref, { summary: 'Hidden by lookup' })).toBeUndefined();
    expect(plane.store.evidence.size).toBe(0);
  } finally {
    plane.dispose();
  }
});
