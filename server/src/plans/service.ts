import { sql } from 'drizzle-orm'
import { AgentPlanApproveInputSchema, AgentPlanCreateInputSchema, AgentPlanDecisionSchema, AgentPlanDecisionSubmitInputSchema, AgentPlanRecordSchema, AgentPlanReviseInputSchema, AgentPlanStepSchema, formatPlanEtag, type AgentPlanApproveInput, type AgentPlanDecision, type AgentPlanRecord, type AgentPlanStepStatus } from '../../../packages/contracts/src/agent-plan.js'
import type { AssistantDb } from '../db/client.js'
import { ensureAgentPlanTables } from '../db/migrate.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { taskStatsFor } from '../stats/task-stats.js'
import { defaultTier, redactPaths, resolveDefaultStepDriver, type PlanStepDriver, type PlanStepResult } from './step-driver.js'

const now = () => new Date().toISOString()
const row = <T>(value: unknown): T | undefined => (value as T[])[0]
const fail = (status: number, code: string, message: string, retryable = false, recovery = 'inspect_status', details?: Record<string, unknown>): never => { throw new ControlPlaneApiError(status, code, message, retryable, recovery, undefined, details) }
const clone = <T>(value: T): T => structuredClone(value)

export class PlanService {
  private db?: AssistantDb
  private readonly plans = new Map<string, AgentPlanRecord>()
  private readonly receipts = new Map<string, { digest: string; result: AgentPlanRecord }>()
  private driver?: PlanStepDriver
  private readonly loops = new Set<string>()
  private readonly progress = new Map<string, { diff_summary?: string; checkpoint?: string; pending_approval?: string }>()
  private readonly pausedApprovals = new Map<string, string>()
  constructor(private readonly control: ControlPlane) {}
  /** Inject a driver (tests, or a control-plane herdr dispatcher). */
  setStepDriver(driver: PlanStepDriver | undefined) { this.driver = driver }
  async attach(db: AssistantDb): Promise<void> { await ensureAgentPlanTables(db); this.db = db }
  private guard(owner: string) { this.control.assertWritable(); if (this.control.store.deviceLocked.get(owner)) fail(423, 'device_locked', 'Device is locked; plan changes and execution are blocked.', false, 'unlock_device') }
  private key(owner: string, ref: string) { return owner + ':' + ref }
  private ref() { return 'plan_' + crypto.randomUUID().replaceAll('-', '').slice(0, 28) }
  private parseRow(r: Record<string, unknown>): AgentPlanRecord { const payload = typeof r.payload_json === 'string' ? JSON.parse(r.payload_json) : r.payload_json; return AgentPlanRecordSchema.parse({ ...(payload as object), plan_ref: String(r.plan_ref), owner_ref: String(r.owner_ref), revision: Number(r.revision), etag: formatPlanEtag(String(r.plan_ref), Number(r.revision)), created_at: new Date(String(r.created_at)).toISOString(), updated_at: new Date(String(r.updated_at)).toISOString() }) }
  private async dbGet(owner: string, ref: string): Promise<AgentPlanRecord> { const found = row<Record<string, unknown>>(await this.db!.execute(sql`SELECT plan_ref, owner_ref, revision, payload_json, created_at, updated_at FROM assistant_agent_plans WHERE owner_ref = ${owner} AND plan_ref = ${ref}`)); if (!found) fail(404, 'not_found', 'Agent plan not found.'); return this.parseRow(found as Record<string, unknown>) }
  async list(owner: string, threadKey?: string): Promise<AgentPlanRecord[]> { if (this.db) { const rows = await this.db.execute(threadKey ? sql`SELECT plan_ref, owner_ref, revision, payload_json, created_at, updated_at FROM assistant_agent_plans WHERE owner_ref = ${owner} AND thread_key = ${threadKey} ORDER BY updated_at DESC` : sql`SELECT plan_ref, owner_ref, revision, payload_json, created_at, updated_at FROM assistant_agent_plans WHERE owner_ref = ${owner} ORDER BY updated_at DESC`); return (rows as unknown as Array<Record<string, unknown>>).map((r) => this.parseRow(r)) } return [...this.plans.values()].filter((p) => p.owner_ref === owner && (!threadKey || p.thread_key === threadKey)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)).map(clone) }
  async get(owner: string, ref: string): Promise<AgentPlanRecord> { if (this.db) return this.dbGet(owner, ref); const plan = this.plans.get(this.key(owner, ref)); if (!plan) fail(404, 'not_found', 'Agent plan not found.'); return clone(plan as AgentPlanRecord) }
  private match(plan: AgentPlanRecord, ifMatch?: string) { if (!ifMatch) return; const expected = formatPlanEtag(plan.plan_ref, plan.revision); const actual = ifMatch.replace(/^W\//, '').replace(/^"|"$/g, ''); if (actual !== expected) fail(409, 'revision_conflict', 'Plan revision conflict.', true, 'fetch_latest_and_reapply', { expected_etag: expected }) }
  private async save(plan: AgentPlanRecord, expected: number): Promise<AgentPlanRecord> { plan.etag = formatPlanEtag(plan.plan_ref, plan.revision); if (this.db) { const changed = await this.db.execute(sql`UPDATE assistant_agent_plans SET status = ${plan.status}, mode = ${plan.mode}, execution_policy = ${plan.execution_policy}, title = ${plan.title}, goal_ref = ${plan.goal_ref ?? null}, payload_json = ${JSON.stringify(plan)}::jsonb, revision = ${plan.revision}, updated_at = ${plan.updated_at} WHERE owner_ref = ${plan.owner_ref} AND plan_ref = ${plan.plan_ref} AND revision = ${expected}`); if (Number((changed as { count?: number }).count ?? 0) === 0) fail(409, 'revision_conflict', 'Plan revision conflict.', true, 'fetch_latest_and_reapply') } else this.plans.set(this.key(plan.owner_ref, plan.plan_ref), clone(plan)); this.control.store.emit('agent_plan.updated', plan.plan_ref, { owner_ref: plan.owner_ref, plan_ref: plan.plan_ref }, { status: plan.status, revision: plan.revision, steps: plan.steps.map((st) => ({ step_id: st.step_id, status: st.status, ...(st.run_ref ? { run_ref: st.run_ref } : {}) })), evidence_count: plan.steps.filter((st) => st.evidence_summary).length, ...this.progress.get(plan.plan_ref) }, plan.revision); return clone(plan) }
  async create(owner: string, raw: unknown, idempotencyKey?: string): Promise<AgentPlanRecord> { this.guard(owner); const input = AgentPlanCreateInputSchema.parse(raw); const key = idempotencyKey ? this.key(owner, 'create:' + idempotencyKey) : undefined; const digest = JSON.stringify(input); const prior = key ? this.receipts.get(key) : undefined; if (prior) { if (prior.digest !== digest) fail(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different plan payload.'); return clone(prior.result) } const created = now(); const planRef = this.ref(); const plan = AgentPlanRecordSchema.parse({ schema: 'assistant.agent_plan.v1', plan_ref: planRef, owner_ref: owner, thread_key: input.thread_key, goal_ref: input.goal_ref, title: input.title, status: input.decisions.some((d) => !d.answer) ? 'awaiting_decision' : 'drafting', mode: input.mode, execution_policy: input.execution_policy, cli_adapter: input.cli_adapter, decisions: input.decisions, steps: input.steps, markdown: input.markdown, revision: 1, etag: formatPlanEtag(planRef, 1), created_at: created, updated_at: created }); if (this.db) await this.db.execute(sql`INSERT INTO assistant_agent_plans (plan_ref, owner_ref, thread_key, goal_ref, status, mode, execution_policy, title, payload_json, revision, created_at, updated_at) VALUES (${plan.plan_ref}, ${owner}, ${plan.thread_key}, ${plan.goal_ref ?? null}, ${plan.status}, ${plan.mode}, ${plan.execution_policy}, ${plan.title}, ${JSON.stringify(plan)}::jsonb, 1, ${created}, ${created})`); else this.plans.set(this.key(owner, plan.plan_ref), clone(plan)); if (key) this.receipts.set(key, { digest, result: clone(plan) }); return clone(plan) }
  async submitDecisions(owner: string, ref: string, raw: unknown, ifMatch?: string): Promise<AgentPlanRecord> { this.guard(owner); const input = AgentPlanDecisionSubmitInputSchema.parse(raw); const plan = await this.get(owner, ref); this.match(plan, ifMatch ?? input.if_match); const incoming = new Map(input.decisions.map((d) => [d.decision_id, d])); plan.decisions = plan.decisions.map((d) => { const answer = incoming.get(d.decision_id); return answer ? { ...d, answer: { selected_ids: answer.selected_ids, ...(answer.note ? { note: answer.note } : {}), answered_at: now() } } : d }); plan.status = plan.decisions.some((d) => !d.answer) ? 'awaiting_decision' : 'drafting'; plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
  async askDecisions(owner: string, ref: string, raw: unknown): Promise<AgentPlanRecord> { this.guard(owner); if (!Array.isArray(raw) || raw.length === 0) fail(400, 'invalid_argument', 'At least one plan decision is required.'); const decisions = raw as unknown[]; const incoming = decisions.map((decision: unknown) => AgentPlanDecisionSchema.parse(decision)) as AgentPlanDecision[]; const plan = await this.get(owner, ref); const byId = new Map(plan.decisions.map((decision) => [decision.decision_id, decision])); for (const decision of incoming) byId.set(decision.decision_id, decision); plan.decisions = [...byId.values()]; plan.status = 'awaiting_decision'; plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
  async propose(owner: string, ref: string, raw: unknown): Promise<AgentPlanRecord> { this.guard(owner); const plan = await this.get(owner, ref); const input = raw as Record<string, unknown>; if (typeof input.title === 'string') plan.title = input.title.trim(); if (typeof input.markdown === 'string') plan.markdown = input.markdown; if (Array.isArray(input.steps)) plan.steps = input.steps.map((s) => AgentPlanStepSchema.parse(s)); if (Array.isArray(input.decisions)) plan.decisions = input.decisions as typeof plan.decisions; if (plan.decisions.some((d) => !d.answer)) plan.status = 'awaiting_decision'; else plan.status = plan.execution_policy === 'full_auto' ? 'executing' : 'proposed'; plan.revision++; plan.updated_at = now(); const saved = await this.save(plan, plan.revision - 1); if (saved.status === 'executing') void this.execute(owner, ref).catch(() => undefined); return saved }
  async approve(owner: string, ref: string, raw: AgentPlanApproveInput = {}, ifMatch?: string): Promise<AgentPlanRecord> { this.guard(owner); const input = AgentPlanApproveInputSchema.parse(raw); const plan = await this.get(owner, ref); this.match(plan, ifMatch ?? input.if_match); if (!['proposed', 'drafting'].includes(plan.status)) fail(409, 'invalid_state', 'Only proposed plans can be approved.'); if (plan.decisions.some((d) => !d.answer)) fail(409, 'awaiting_decision', 'All plan decisions must be answered before approval.'); if (input.execution_policy) plan.execution_policy = input.execution_policy; plan.status = 'executing'; plan.revision++; plan.updated_at = now(); const saved = await this.save(plan, plan.revision - 1); void this.execute(owner, ref).catch(() => undefined); return saved }
  async revise(owner: string, ref: string, raw: unknown, ifMatch?: string): Promise<AgentPlanRecord> { this.guard(owner); const input = AgentPlanReviseInputSchema.parse(raw); const plan = await this.get(owner, ref); this.match(plan, ifMatch ?? input.if_match); plan.status = 'drafting'; plan.markdown = input.markdown ?? plan.markdown + '\n\nRevision feedback: ' + input.feedback; plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
  async cancel(owner: string, ref: string, ifMatch?: string): Promise<AgentPlanRecord> { this.guard(owner); const plan = await this.get(owner, ref); this.match(plan, ifMatch); if (plan.status === 'completed' || plan.status === 'cancelled') return plan; plan.status = 'cancelled'; plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
  private allDone(plan: AgentPlanRecord) { return plan.steps.length === 0 || plan.steps.every((s) => s.status === 'completed' && s.evidence_summary) }
  private async complete(plan: AgentPlanRecord): Promise<AgentPlanRecord> {
    plan.status = 'completed'; plan.revision++; plan.updated_at = now()
    const saved = await this.save(plan, plan.revision - 1)
    try { await taskStatsFor(this.control).record(plan.owner_ref, plan.plan_ref, { title: plan.title, status: 'completed', plan_ref: plan.plan_ref, goal_ref: plan.goal_ref ?? null, has_completion_evidence: true, completion_evidence_refs: plan.steps.filter((s) => s.evidence_summary).map((s) => plan.plan_ref + ':' + s.step_id) }) } catch { /* stats are best-effort; plan completion already evidenced */ }
    return saved
  }
  private async reconcile(plan: AgentPlanRecord, step: AgentPlanRecord['steps'][number], status: 'unknown' | 'failed'): Promise<AgentPlanRecord> { step.status = status; plan.status = 'reconciling'; plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
  async execute(owner: string, ref: string, approvedStepId?: string): Promise<AgentPlanRecord> {
    this.guard(owner); let plan = await this.get(owner, ref)
    if (plan.status !== 'executing') { if (['proposed', 'drafting'].includes(plan.status)) fail(409, 'awaiting_approval', 'Plan is awaiting approval.'); return plan }
    if (plan.decisions.some((d) => !d.answer)) fail(409, 'awaiting_decision', 'All plan decisions must be answered before execution.')
    if (!plan.goal_ref) { plan.goal_ref = this.control.createGoal(owner, { title: plan.title, success_criteria: 'Plan steps complete with evidence.' }, 'plan:' + plan.plan_ref).ref }
    const driver = this.driver ?? resolveDefaultStepDriver(this.control, plan)
    const lock = this.key(owner, ref)
    if (this.loops.has(lock)) return plan
    this.loops.add(lock)
    try {
      for (let guardN = 0; guardN <= plan.steps.length + 1; guardN++) {
        const ready = (s: typeof plan.steps[number]) => s.status === 'pending' && (s.depends_on ?? []).every((d) => plan.steps.find((x) => x.step_id === d)?.status === 'completed')
        const next = plan.steps.find((s) => (s.step_id === approvedStepId && s.status === 'blocked') || ready(s))
        if (!next) { if (this.allDone(plan)) return await this.complete(plan); return plan }
        if (plan.steps.some((s) => s.status === 'blocked' && s.step_id !== approvedStepId)) return plan
        const approved = next.step_id === approvedStepId
        if (!driver) { next.status = 'running'; next.run_ref = 'run_plan_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20); plan.revision++; plan.updated_at = now(); return await this.save(plan, plan.revision - 1) }
        if (!approved && (driver.tier?.(next) ?? defaultTier(next)) === 2) {
          next.status = 'blocked'; this.pausedApprovals.set(lock + ':' + next.step_id, next.step_id)
          this.progress.set(plan.plan_ref, { ...this.progress.get(plan.plan_ref), pending_approval: next.step_id })
          plan.revision++; plan.updated_at = now(); return await this.save(plan, plan.revision - 1)
        }
        if (approved) { this.pausedApprovals.delete(lock + ':' + next.step_id); const pr = { ...this.progress.get(plan.plan_ref) }; delete pr.pending_approval; this.progress.set(plan.plan_ref, pr) }
        next.status = 'running'; next.run_ref = next.run_ref ?? 'run_plan_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
        plan.revision++; plan.updated_at = now(); plan = await this.save(plan, plan.revision - 1)
        const target = plan.steps.find((s) => s.step_id === next.step_id)!
        let result: PlanStepResult
        try { result = await driver.dispatch({ plan: clone(plan), step: clone(target), owner, worktree_lease: 'wt_' + plan.plan_ref + '_' + target.step_id, approved }) } catch (e) { result = { status: 'unknown', message: e instanceof Error ? e.message : 'driver failure' } }
        if (result.status === 'awaiting_approval') { target.status = 'blocked'; this.progress.set(plan.plan_ref, { ...this.progress.get(plan.plan_ref), pending_approval: target.step_id }); plan.revision++; plan.updated_at = now(); return await this.save(plan, plan.revision - 1) }
        if (result.status !== 'done' || !result.evidence?.trim()) return await this.reconcile(plan, target, 'unknown')
        target.status = 'completed'; target.evidence_summary = redactPaths(result.evidence).slice(0, 2000); if (result.run_ref) target.run_ref = result.run_ref
        this.progress.set(plan.plan_ref, { ...this.progress.get(plan.plan_ref), ...(result.diff_summary ? { diff_summary: redactPaths(result.diff_summary).slice(0, 1000) } : {}), ...(result.checkpoint ? { checkpoint: redactPaths(result.checkpoint).slice(0, 200) } : {}) })
        plan.revision++; plan.updated_at = now(); plan = await this.save(plan, plan.revision - 1)
        approvedStepId = undefined
      }
      return plan
    } finally { this.loops.delete(lock) }
  }
  /** Explicit human decision for a step paused on Tier 2 approval. Denial reconciles (no retry). */
  async resolveStepApproval(owner: string, ref: string, stepId: string, decision: 'approved' | 'denied'): Promise<AgentPlanRecord> {
    this.guard(owner); const plan = await this.get(owner, ref); const step = plan.steps.find((s) => s.step_id === stepId)
    if (!step || step.status !== 'blocked' || plan.status !== 'executing') fail(409, 'invalid_state', 'Step is not awaiting approval.')
    if (decision === 'denied') return this.reconcile(plan, step!, 'failed')
    return this.execute(owner, ref, stepId)
  }
  async updateStep(owner: string, ref: string, stepId: string, status: AgentPlanStepStatus, evidenceSummary?: string): Promise<AgentPlanRecord> { this.guard(owner); const plan = await this.get(owner, ref); const step = plan.steps.find((s) => s.step_id === stepId); if (!step) fail(404, 'not_found', 'Plan step not found.'); const target = step!; if (status === 'completed' && !evidenceSummary?.trim()) fail(400, 'evidence_required', 'Completed plan steps require evidence_summary.'); target.status = status; if (evidenceSummary) target.evidence_summary = evidenceSummary; if (['failed', 'blocked', 'unknown', 'reconciling'].includes(status)) plan.status = 'reconciling'; else if (plan.steps.length > 0 && this.allDone(plan)) return this.complete(plan); plan.revision++; plan.updated_at = now(); return this.save(plan, plan.revision - 1) }
}
