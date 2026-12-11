import type { AgentPlanRecord, AgentPlanStep } from '../../../packages/contracts/src/agent-plan.js'
import type { ControlPlane } from '../core.js'
import { adaptRuntimeDriver } from '../runtime/execution-driver.js'

/** Redact host absolute paths so plan evidence/events never leak workstation layout. */
export function redactPaths(text: string): string {
  return text.replace(/(?:\/(?:Users|home|var|private|tmp|opt|root|etc|Volumes)\/[^\s'"`)]+)|(?:[A-Za-z]:\\[^\s'"`)]+)/g, '<path>')
}

export type PlanStepDispatch = { plan: AgentPlanRecord; step: AgentPlanStep; owner: string; worktree_lease: string; approved: boolean }
export type PlanStepResult =
  | { status: 'done'; run_ref?: string; evidence: string; diff_summary?: string; checkpoint?: string }
  | { status: 'awaiting_approval'; reason?: string }
  | { status: 'unknown'; message: string }

/** Injectable dispatcher; tests inject a mock, production adapts a registered runtime (CLI/Herdr). */
export interface PlanStepDriver {
  tier?(step: AgentPlanStep): 1 | 2
  dispatch(input: PlanStepDispatch): Promise<PlanStepResult>
}

const TIER2 = /\b(tier\s*2|deploy|publish|push|delete|drop|rm\s+-rf|force)\b/i
export const defaultTier = (step: AgentPlanStep): 1 | 2 => (TIER2.test(step.title + ' ' + (step.detail ?? '')) ? 2 : 1)

/**
 * Real driver through the control plane's runtime registry. Returns undefined when hermes is the
 * FakeHermesAdapter (never spawns codex/claude under test) or the runtime is not registered/ready.
 */
export function resolveDefaultStepDriver(control: ControlPlane, plan: AgentPlanRecord): PlanStepDriver | undefined {
  if (process.env.HERMES_MODE === 'fake' || control.hermes.constructor.name === 'FakeHermesAdapter') return undefined
  const runtime = control.runtimes.get(plan.cli_adapter.runtime_ref)
  if (!runtime || !runtime.sendTurn || runtime.probe().state !== 'ready') return undefined
  const exec = adaptRuntimeDriver(runtime, control.botSessions)
  return {
    async dispatch({ plan: p, step, owner, worktree_lease }) {
      const run_ref = step.run_ref ?? 'run_plan_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
      try {
        const session = await exec.openSession({ owner_ref: owner, bot_ref: 'plan_' + p.plan_ref, runtime_ref: runtime.runtime_ref, run_ref, worktree_lease_id: worktree_lease, lane_key: owner + ':plan:' + p.plan_ref })
        const out = await exec.submitTurn(session, step.title + (step.detail ? '\n' + step.detail : ''), { meta: { owner } })
        if (out.status === 'done') return { status: 'done', run_ref, evidence: out.reply.slice(0, 2000) || 'runtime:done' }
        return { status: 'unknown', message: out.message }
      } catch (e) { return { status: 'unknown', message: e instanceof Error ? e.message : 'driver failure' } }
    },
  }
}
