import { describe, expect, test } from 'bun:test'
import { ControlPlane } from '../src/core.js'
import { redactPaths, type PlanStepDriver, type PlanStepResult } from '../src/plans/step-driver.js'
import { taskStatsFor } from '../src/stats/task-stats.js'

const O = 'owner-a'
const mk = async (control: ControlPlane, steps: unknown[]) => {
  const plan = await control.plans.create(O, { thread_key: 'bot:t', owner_ref: O, title: 'Loop', cli_adapter: { runtime_ref: 'rt_herdr_core', kind: 'herdr_core', plan_support: 'orchestrated' }, markdown: 'body' })
  await control.plans.propose(O, plan.plan_ref, { steps })
  return plan.plan_ref
}
const driver = (calls: string[], over: (id: string) => PlanStepResult | undefined = () => undefined): PlanStepDriver => ({
  async dispatch({ step, worktree_lease }) { calls.push(step.step_id + '@' + worktree_lease); return over(step.step_id) ?? { status: 'done', run_ref: 'run_' + step.step_id, evidence: 'ok ' + step.step_id + ' in /Users/me/repo/x', diff_summary: '+1 -0 /home/bob/a.ts', checkpoint: 'ckpt_' + step.step_id } },
})
const approve = async (control: ControlPlane, ref: string) => { await control.plans.approve(O, ref); for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 20)) }

describe('plan cli execution loop', () => {
  test('topological dispatch, events, completion writes TaskCompletionStats, no path leak', async () => {
    const control = new ControlPlane(); const calls: string[] = []; control.plans.setStepDriver(driver(calls))
    const events: Array<Record<string, unknown>> = []
    const origEmit = control.store.emit.bind(control.store)
    ;(control.store as unknown as { emit: (...a: unknown[]) => unknown }).emit = (...a: unknown[]) => { if (a[0] === 'agent_plan.updated') events.push(a[3] as Record<string, unknown>); return (origEmit as (...x: unknown[]) => unknown)(...a) }
    const ref = await mk(control, [{ step_id: 'c', title: 'C', status: 'pending', depends_on: ['b'] }, { step_id: 'b', title: 'B', status: 'pending', depends_on: ['a'] }, { step_id: 'a', title: 'A', status: 'pending' }])
    await approve(control, ref)
    expect(calls.map((c) => c.split('@')[0])).toEqual(['a', 'b', 'c'])
    expect(calls[0]).toContain('wt_' + ref)
    const plan = await control.plans.get(O, ref)
    expect(plan.status).toBe('completed')
    expect(JSON.stringify(plan)).not.toMatch(/\/Users\/|\/home\//)
    const last = events[events.length - 1]!
    expect(last.evidence_count).toBe(3)
    expect(last.checkpoint).toBe('ckpt_c')
    expect(JSON.stringify(events)).not.toMatch(/\/Users\/|\/home\//)
    expect(events.some((e) => (e.steps as Array<{ status: string; run_ref?: string }>).some((s) => s.status === 'running' && s.run_ref))).toBe(true)
    const stats = await taskStatsFor(control).get(O, ref)
    expect(stats.has_completion_evidence).toBe(true)
    expect(stats.plan_ref).toBe(ref)
  })

  test('Tier 2 step pauses until explicit approval, then resumes; denial reconciles', async () => {
    const control = new ControlPlane(); const calls: string[] = []; control.plans.setStepDriver(driver(calls))
    const ref = await mk(control, [{ step_id: 'a', title: 'Build', status: 'pending' }, { step_id: 'b', title: 'Deploy to prod', status: 'pending', depends_on: ['a'] }])
    await approve(control, ref)
    let plan = await control.plans.get(O, ref)
    expect(plan.status).toBe('executing'); expect(plan.steps[1]!.status).toBe('blocked'); expect(calls.length).toBe(1)
    await expect(control.plans.execute(O, ref)).resolves.toMatchObject({ status: 'executing' }); expect(calls.length).toBe(1)
    plan = await control.plans.resolveStepApproval(O, ref, 'b', 'approved')
    expect(plan.status).toBe('completed'); expect(calls.length).toBe(2)

    const ref2 = await mk(control, [{ step_id: 'x', title: 'Delete data', status: 'pending' }])
    await approve(control, ref2)
    const denied = await control.plans.resolveStepApproval(O, ref2, 'x', 'denied')
    expect(denied.status).toBe('reconciling')
  })

  test('unknown or throwing driver goes reconciling without retry or stats', async () => {
    const control = new ControlPlane(); const calls: string[] = []
    control.plans.setStepDriver(driver(calls, (id) => (id === 'a' ? { status: 'unknown', message: 'lost at /Users/x/y' } : undefined)))
    const ref = await mk(control, [{ step_id: 'a', title: 'A', status: 'pending' }, { step_id: 'b', title: 'B', status: 'pending', depends_on: ['a'] }])
    await approve(control, ref)
    const plan = await control.plans.get(O, ref)
    expect(plan.status).toBe('reconciling'); expect(plan.steps[0]!.status).toBe('unknown'); expect(calls.length).toBe(1)
    await expect(taskStatsFor(control).get(O, ref)).resolves.not.toMatchObject({ status: 'completed', has_completion_evidence: true })

    control.plans.setStepDriver({ dispatch: async () => { throw new Error('boom') } })
    const r2 = await mk(control, [{ step_id: 'a', title: 'A', status: 'pending' }])
    await approve(control, r2)
    expect((await control.plans.get(O, r2)).status).toBe('reconciling')
  })

  test('without injected driver under FakeHermesAdapter nothing is spawned; legacy running state', async () => {
    const control = new ControlPlane()
    const ref = await mk(control, [{ step_id: 'a', title: 'A', status: 'pending' }])
    await approve(control, ref)
    const plan = await control.plans.get(O, ref)
    expect(plan.steps[0]!.status).toBe('running'); expect(plan.steps[0]!.run_ref).toBeTruthy()
  })

  test('redactPaths strips host absolute paths', () => {
    expect(redactPaths('x /Users/a/b.ts y C:\\Users\\a\\b z /home/q/r')).toBe('x <path> y <path> z <path>')
  })
})
