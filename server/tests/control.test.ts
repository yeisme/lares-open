import {describe, expect, test} from 'bun:test';
import {ControlPlane, FakeHermesAdapter, Store} from '../src/core.js';

describe('control plane', () => {
  test('deduplicates observations and runs', async () => {
    const control = new ControlPlane(new Store(), new FakeHermesAdapter());
    const goal = control.createGoal('alice', {title:'goal', success_criteria:'evidence', check_every_minutes:60});
    const first = control.addObservation('alice', goal.ref, {source_event_id:'mail-1', kind:'research', summary:'new'});
    const second = control.addObservation('alice', goal.ref, {source_event_id:'mail-1', kind:'research', summary:'new'});
    expect(first?.ref).toBe(second?.ref);
    expect((await control.tick('alice'))[0].decision).toBe('run_research');
    expect((await control.tick('alice'))[0].decision).toBe('no_change');
    expect(control.listRuns('alice', goal.ref)).toHaveLength(1);
  });

  test('unknown is reconcile-only', async () => {
    const adapter = new FakeHermesAdapter(); adapter.mode='unknown';
    const control = new ControlPlane(new Store(), adapter);
    const goal = control.createGoal('alice', {title:'goal', success_criteria:'evidence', check_every_minutes:0});
    const [decision] = await control.tick('alice');
    expect(decision.run?.status).toBe('unknown');
    expect((await control.reconcile('alice', decision.run!.ref))?.status).toBe('completed');
  });

  test('actors cannot read each other', () => {
    const control = new ControlPlane(); const goal=control.createGoal('alice',{title:'secret',success_criteria:'e'});
    expect(control.getGoal('bob', goal.ref)).toBeUndefined();
  });

  test('approval and stop keep actor scope', async () => {
    const control = new ControlPlane();
    const goal = control.createGoal('alice', {title:'goal', success_criteria:'evidence', check_every_minutes:0});
    const [decision] = await control.tick('alice');
    const approval = control.requestApproval('alice', decision.run!.ref)!;
    expect(approval.status).toBe('pending');
    expect(control.decideApproval('bob', approval.ref, 'approved')).toBeUndefined();
    expect(control.decideApproval('alice', approval.ref, 'approved')?.status).toBe('approved');
    expect((await control.stopRun('alice', decision.run!.ref))?.status).toBe('cancelled');
  });

  test('goal completion requires evidence and closes commitment', () => {
    const control = new ControlPlane();
    const goal = control.createGoal('alice', {title:'goal', success_criteria:'evidence'});
    const result = control.completeGoal('alice', goal.ref, {summary:'owner receipt confirms completion', source_ref:'receipt_1'});
    expect(result?.goal.status).toBe('completed');
    expect(result?.evidence.summary).toContain('owner receipt');
    expect(control.completeGoal('bob', goal.ref, {summary:'no'})).toBeUndefined();
  });
});
