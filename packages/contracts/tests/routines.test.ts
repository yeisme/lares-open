import { describe, expect, test } from 'bun:test'
import {
  INBOX_EXTRA_KINDS,
  ROUTINE_API,
  ROUTINE_CAPABILITY_FLAGS,
  ROUTINE_FIRING_DECISIONS,
  deriveRunBudgetState,
  isRoutineFiringDecision,
  normalizeCapabilities,
  type Routine,
  type RoutineFiring,
  type RoutineTrigger,
  type RunBudget,
  type StagedRun,
} from '../src'

const budget = (over: Partial<RunBudget> = {}): RunBudget => ({
  schema: 'lares.run_budget.v1', scope: { kind: 'bot', ref: 'bot_1' }, runs_per_hour: 10, warn_ratio: 0.8, on_exceed: 'pause', revision: 1, ...over,
})
const usage = (over = {}) => ({ runs_hour: 0, runs_day: 0, tokens_known_day: 0, unknown_calls_day: 0, ...over })

describe('routines contract', () => {
  test('sample objects construct and typecheck', () => {
    const triggers: RoutineTrigger[] = [
      { kind: 'cron', expr: '0 9 * * 1-5', timezone: 'Asia/Shanghai' },
      { kind: 'once', at: '2026-12-01T00:00:00Z' },
      { kind: 'webhook', token_hint: 'ab12' },
      { kind: 'event', event_type: 'run.completed', match: { bot_ref: 'bot_1' } },
    ]
    const firing: RoutineFiring = { firing_ref: 'f1', routine_ref: 'r1', trigger_kind: 'cron', slot_key: '2026-12-01T01:00Z', decision: 'fired', outcome: 'session_ended', run_ref: 'run_1', fired_at: '2026-12-01T01:00:00Z' }
    const routine: Routine = {
      schema: 'lares.routine.v1', routine_ref: 'r1', display_name: 'd', prompt: 'p', target: { kind: 'team', ref: 't1', staged: false },
      triggers, state: 'active', overlap: 'skip', missed: 'catch_up_once', max_fires_per_hour: 6, source: 'routine', last_firing: firing,
      revision: 1, created_at: 'x', updated_at: 'x',
    }
    const staged: StagedRun = {
      schema: 'lares.staged_run.v1', staged_run_ref: 's1', team_ref: 't1', root_run_ref: 'run_1', playbook_id: 'pb', state: 'waiting_gate', current_stage_id: 'impl',
      stages: [{ stage_id: 'impl', title: 'Implement', role: 'worker', order: 1, state: 'waiting_gate', gate: { reason: 'tier ceiling' } }],
      revision: 1, created_at: 'x', updated_at: 'x',
    }
    expect(routine.triggers).toHaveLength(4)
    expect(staged.stages[0]?.gate?.decision).toBeUndefined()
  })

  test('constants are frozen as specified', () => {
    expect(ROUTINE_CAPABILITY_FLAGS).toEqual(['routines_v1', 'staged_playbook_v1', 'run_budgets_v1'])
    expect(INBOX_EXTRA_KINDS).toEqual(['stage_gate', 'check_failed', 'budget'])
    expect(ROUTINE_FIRING_DECISIONS).toContain('start_failed')
    expect(isRoutineFiringDecision('fired')).toBe(true)
    expect(isRoutineFiringDecision('success')).toBe(false)
    expect(ROUTINE_API.routine.fire).toContain('Bearer')
  })

  test('budget state: warn at 80%, pause at 100%, unknown calls never count as zero or pause', () => {
    expect(deriveRunBudgetState(budget(), usage({ runs_hour: 7 }))).toBe('ok')
    expect(deriveRunBudgetState(budget(), usage({ runs_hour: 8 }))).toBe('warning')
    expect(deriveRunBudgetState(budget(), usage({ runs_hour: 10 }))).toBe('paused')
    expect(deriveRunBudgetState(budget({ paused_at: 'x' }), usage())).toBe('paused')
    expect(deriveRunBudgetState(budget({ runs_per_hour: undefined, tokens_per_day: 100 }), usage({ unknown_calls_day: 50 }))).toBe('ok')
  })

  test('capability flags fail closed', () => {
    expect(normalizeCapabilities({}).features.routines_v1).toBe(false)
    expect(normalizeCapabilities({ features: { routines_v1: true, run_budgets_v1: 'yes' } }).features).toMatchObject({ routines_v1: true, staged_playbook_v1: false, run_budgets_v1: false })
  })
})
