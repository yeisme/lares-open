import { describe, expect, test } from 'bun:test'
import { AgentPlanRecordSchema, AgentPlanCreateInputSchema, formatPlanEtag, parsePlanIfMatch } from '../src/agent-plan'

const base = { schema: 'assistant.agent_plan.v1' as const, plan_ref: 'plan_1', thread_key: 'bot:demo', owner_ref: 'user_1', title: 'Refactor', status: 'proposed' as const, mode: 'autonomous' as const, execution_policy: 'approve_then_auto' as const, cli_adapter: { runtime_ref: 'rt_codex', kind: 'codex', plan_support: 'mcp_guided' as const }, decisions: [], steps: [{ step_id: 's1', title: 'Inspect', status: 'pending' as const }], markdown: '## Plan', revision: 2, etag: formatPlanEtag('plan_1', 2), created_at: '2026-11-30T00:00:00Z', updated_at: '2026-11-30T00:00:00Z' }

describe('agent plan contract', () => {
  test('validates versioned records and bounded ETags', () => {
    expect(AgentPlanRecordSchema.parse(base).schema).toBe('assistant.agent_plan.v1')
    expect(parsePlanIfMatch('W/"plan-plan_1-r2"')).toEqual({ plan_ref: 'plan_1', revision: 2 })
    expect(parsePlanIfMatch('plan-/Users/me-r2')).toBeNull()
  })
  test('rejects host absolute paths and supplies defaults', () => {
    expect(() => AgentPlanCreateInputSchema.parse({ ...base, markdown: '/Users/me/private' })).toThrow()
    expect(() => AgentPlanCreateInputSchema.parse({ ...base, markdown: '看看 /Users/alice/secret' })).toThrow()
    expect(() => AgentPlanCreateInputSchema.parse({ ...base, markdown: '检查 C:\\Users\\alice\\secret' })).toThrow()
    const input = AgentPlanCreateInputSchema.parse({ thread_key: 'bot:demo', owner_ref: 'user_1', title: 'Plan', cli_adapter: base.cli_adapter })
    expect(input.mode).toBe('autonomous')
    expect(input.execution_policy).toBe('approve_then_auto')
  })
})
