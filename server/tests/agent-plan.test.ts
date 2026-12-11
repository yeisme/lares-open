import { describe, expect, test } from 'bun:test'
import { ControlPlane, createServer } from '../src/core.js'
import { executeNativeTool, getNativeToolSpec } from '../src/runtime/native-tools.js'
import { resolveCliPlanAdapter } from '../src/plans/cli-adapter.js'

const input = (extra: Record<string, unknown> = {}) => ({ thread_key: 'bot:test', owner_ref: 'owner-a', title: 'Plan test', cli_adapter: { runtime_ref: 'rt_pa_native', kind: 'pa_native', plan_support: 'native' }, markdown: 'Plan body', ...extra })

describe('agent plan backend', () => {
  test('CRUD, decisions, ETag, revise, approve and evidence lifecycle', async () => {
    const control = new ControlPlane()
    const plan = await control.plans.create('owner-a', input({ decisions: [{ decision_id: 'd1', question: 'Choose', multi_select: false, options: [{ id: 'a', label: 'A' }] }] }), 'k1')
    expect(plan.status).toBe('awaiting_decision')
    const answered = await control.plans.submitDecisions('owner-a', plan.plan_ref, { decisions: [{ decision_id: 'd1', selected_ids: ['a'] }] }, plan.etag)
    expect(answered.status).toBe('drafting')
    await expect(control.plans.propose('owner-a', plan.plan_ref, { title: 'Revised', steps: [{ step_id: 's1', title: 'Do', status: 'pending' }] })).resolves.toMatchObject({ status: 'proposed', title: 'Revised' })
    await expect(control.plans.approve('owner-a', plan.plan_ref, {}, 'plan-stale-r1')).rejects.toMatchObject({ status: 409 })
    const approved = await control.plans.approve('owner-a', plan.plan_ref, {}, (await control.plans.get('owner-a', plan.plan_ref)).etag)
    expect(approved.status).toBe('executing')
    const running = await control.plans.get('owner-a', plan.plan_ref)
    const done = await control.plans.updateStep('owner-a', plan.plan_ref, 's1', 'completed', 'receipt:ok')
    expect(done.status).toBe('completed')
    expect(running.goal_ref).toBeTruthy()
  })

  test('full_auto still needs answered decisions, lock blocks writes, and adapter launch args are safe', async () => {
    const control = new ControlPlane()
    const plan = await control.plans.create('owner-a', input({ execution_policy: 'full_auto', decisions: [{ decision_id: 'd1', question: 'Choose', multi_select: false, options: [{ id: 'a', label: 'A' }] }] }))
    await expect(control.plans.propose('owner-a', plan.plan_ref, {})).resolves.toMatchObject({ status: 'awaiting_decision' })
    control.store.deviceLocked.set('owner-a', true)
    await expect(control.plans.create('owner-a', input())).rejects.toMatchObject({ status: 423 })
    expect(resolveCliPlanAdapter('claude_code').plan_args).toEqual(['--permission-mode', 'plan'])
    expect(resolveCliPlanAdapter('codex').env.CODEX_APPROVAL_POLICY).toBe('on-request')
  })

  test('native agent_plan tool is registered and supports enter and update_step', async () => {
    expect(getNativeToolSpec('agent_plan')?.tier).toBe(1)
    const control = new ControlPlane()
    const ctx = { control, owner: 'owner-a', botRef: 'bot', threadKey: 'bot:test' }
    const entered = await executeNativeTool(ctx, 'agent_plan', { action: 'enter', title: 'Tool plan', steps: [{ step_id: 's1', title: 'Do', status: 'pending' }] })
    const plan = JSON.parse(entered.content).plan
    expect(plan.plan_ref).toBeTruthy()
    const updated = await executeNativeTool(ctx, 'agent_plan', { action: 'update_step', plan_ref: plan.plan_ref, step_id: 's1', status: 'completed', evidence_summary: 'receipt:ok' })
    expect(JSON.parse(updated.content).plan.status).toBe('completed')
  })

  test('ask_decisions writes decisions and submitDecisions returns to drafting', async () => {
    const control = new ControlPlane()
    const plan = await control.plans.create('owner-a', input())
    const awaiting = await control.plans.askDecisions('owner-a', plan.plan_ref, [{ decision_id: 'd1', question: 'Choose', multi_select: false, options: [{ id: 'a', label: 'A' }] }])
    expect(awaiting.status).toBe('awaiting_decision')
    expect(awaiting.revision).toBe(plan.revision + 1)
    const drafted = await control.plans.submitDecisions('owner-a', plan.plan_ref, { decisions: [{ decision_id: 'd1', selected_ids: ['a'] }] }, awaiting.etag)
    expect(drafted.status).toBe('drafting')
  })

  test('HTTP plan routes return bare versioned records for the client transport', async () => {
    const server = createServer(new ControlPlane(), 0)
    const call = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${server.port}${path}`, { ...init, headers: { 'x-user-ref': 'owner-a', 'content-type': 'application/json', ...(init.headers ?? {}) } })
    try {
      const created = await call('/v1/plans', { method: 'POST', headers: { 'Idempotency-Key': 'http-plan-route' }, body: JSON.stringify(input({ decisions: [{ decision_id: 'd1', question: 'Choose', multi_select: false, options: [{ id: 'a', label: 'A' }] }] })) })
      expect(created.status).toBe(201)
      const plan = await created.json() as Record<string, unknown>
      expect(plan.plan_ref).toBeTruthy()
      expect(plan.plan).toBeUndefined()
      const ref = String(plan.plan_ref)
      const fetched = await call('/v1/plans/' + ref)
      expect((await fetched.json() as Record<string, unknown>).plan_ref).toBe(ref)
      const decided = await call('/v1/plans/' + ref + '/decisions', { method: 'POST', headers: { 'If-Match': String(plan.etag) }, body: JSON.stringify({ decisions: [{ decision_id: 'd1', selected_ids: ['a'] }] }) })
      expect((await decided.json() as Record<string, unknown>).status).toBe('drafting')
    } finally {
      server.stop()
    }
  })
})
