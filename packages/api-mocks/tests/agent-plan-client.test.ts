import { describe, expect, test } from 'bun:test'
import { MockPersonalAssistantTransport } from '@pa/api-mocks'

describe('agent plan mock client', () => {
  test('plan_v1 advertises capabilities and seeds lifecycle states', async () => {
    const client = new MockPersonalAssistantTransport('plan_v1')
    const loaded = await client.probeAndLoad()
    expect(loaded.capabilities.features.agent_plan_v1).toBe(true)
    expect(loaded.capabilities.features.work_submenu_v1).toBe(true)
    expect(loaded.capabilities.features.freeform_panes_v1).toBe(true)
    expect((await client.listPlans()).map((p) => p.status)).toEqual(['awaiting_decision', 'proposed', 'executing'])
  })
  test('decision, approval, revision and cancellation are observable', async () => {
    const client = new MockPersonalAssistantTransport('plan_v1')
    const guided = (await client.listPlans())[0]
    const proposed = await client.submitPlanDecisions(guided.plan_ref, { decisions: [{ decision_id: 'decision_runtime', selected_ids: ['native'] }] })
    expect(proposed.status).toBe('proposed')
    expect((await client.approvePlan(proposed.plan_ref)).status).toBe('executing')
    expect((await client.revisePlan(proposed.plan_ref, { feedback: 'tighten verification' })).status).toBe('drafting')
    expect((await client.cancelPlan(proposed.plan_ref)).status).toBe('cancelled')
  })
})
