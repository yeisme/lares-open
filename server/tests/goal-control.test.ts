import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlaneApiError, createSeededControlPlane } from '../src/core.js';

const owner = 'yeisme';
const controls: ReturnType<typeof createSeededControlPlane>[] = [];
afterEach(() => {
  while (controls.length) controls.pop()!.dispose();
});

function fresh() {
  const control = createSeededControlPlane(undefined, owner);
  controls.push(control);
  return control;
}

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};

describe('goal control', () => {
  test('pause stops tick, resume makes it due again', async () => {
    const control = fresh();
    const goal = control.createGoal(owner, { title: '周报', success_criteria: '周五发出', check_every_minutes: 0 }, 'gc-1');
    const paused = control.updateGoal(owner, goal.ref, { status: 'paused', expected_revision: goal.revision });
    expect(paused.paused_at).toBeTruthy();
    expect(paused.status).toBe('waiting');
    const decisions = await control.tick(owner);
    expect(decisions.find((d) => d.goal_ref === goal.ref)).toBeUndefined();
    const resumed = control.updateGoal(owner, goal.ref, { status: 'active' }, String(paused.revision));
    expect(resumed.paused_at).toBeUndefined();
    expect(resumed.status).toBe('active');
    const again = await control.tick(owner);
    expect(again.find((d) => d.goal_ref === goal.ref)?.decision).not.toBe('no_change');
  });

  test('edits criteria with revision checks and validation', () => {
    const control = fresh();
    const goal = control.createGoal(owner, { title: '周报', success_criteria: '周五发出' }, 'gc-2');
    const digest = goal.digest;
    const edited = control.updateGoal(owner, goal.ref, { success_criteria: '周五发出并回复', expected_revision: 1 });
    expect(edited.success_criteria).toBe('周五发出并回复');
    expect(edited.revision).toBe(2);
    expect(edited.digest).not.toBe(digest);
    expect(code(() => control.updateGoal(owner, goal.ref, { success_criteria: 'x', expected_revision: 1 }))).toBe('revision_conflict');
    expect(code(() => control.updateGoal(owner, goal.ref, { success_criteria: 'x' }, 'W/"1"'))).toBe('revision_conflict');
    expect(code(() => control.updateGoal(owner, goal.ref, { success_criteria: '  ' }))).toBe('invalid_argument');
    expect(code(() => control.updateGoal(owner, goal.ref, { status: 'done' }))).toBe('invalid_argument');
    expect(code(() => control.updateGoal(owner, goal.ref, {}))).toBe('invalid_argument');
    expect(code(() => control.updateGoal('someone_else', goal.ref, { status: 'paused' }))).toBe('not_found');
  });

  test('closed goals cannot be paused', () => {
    const control = fresh();
    const goal = control.createGoal(owner, { title: '周报', success_criteria: '周五发出' }, 'gc-3');
    control.store.goals.get(goal.ref)!.status = 'completed';
    expect(code(() => control.updateGoal(owner, goal.ref, { status: 'paused' }))).toBe('goal_closed');
  });
});
