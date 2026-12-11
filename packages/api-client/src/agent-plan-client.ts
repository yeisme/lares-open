import {
  AGENT_PLAN_ROUTES,
  AgentPlanApproveInputSchema,
  AgentPlanCreateInputSchema,
  AgentPlanDecisionSubmitInputSchema,
  AgentPlanRecordSchema,
  AgentPlanReviseInputSchema,
  formatPlanEtag,
  type AgentPlanApproveInput,
  type AgentPlanCreateInput,
  type AgentPlanDecisionSubmitInput,
  type AgentPlanRecord,
  type AgentPlanReviseInput,
} from '@pa/contracts'

export interface AgentPlanListQuery { thread_key?: string; status?: string }
export interface AgentPlanTransport {
  listPlans(query?: AgentPlanListQuery): Promise<AgentPlanRecord[]>
  createPlan(input: AgentPlanCreateInput): Promise<AgentPlanRecord>
  getPlan(planRef: string): Promise<AgentPlanRecord>
  submitPlanDecisions(planRef: string, input: AgentPlanDecisionSubmitInput): Promise<AgentPlanRecord>
  approvePlan(planRef: string, input?: AgentPlanApproveInput): Promise<AgentPlanRecord>
  revisePlan(planRef: string, input: AgentPlanReviseInput): Promise<AgentPlanRecord>
  cancelPlan(planRef: string, ifMatch?: string): Promise<AgentPlanRecord>
}

export const normalizeAgentPlan = (value: unknown): AgentPlanRecord => AgentPlanRecordSchema.parse(value)
export const planPath = (template: string, ref: string) => template.replace(':ref', encodeURIComponent(ref))
export const planEtag = (plan: Pick<AgentPlanRecord, 'plan_ref' | 'revision'>) => formatPlanEtag(plan.plan_ref, plan.revision)

export function validatePlanCreate(value: unknown): AgentPlanCreateInput { return AgentPlanCreateInputSchema.parse(value) }
export function validatePlanDecisionSubmit(value: unknown): AgentPlanDecisionSubmitInput { return AgentPlanDecisionSubmitInputSchema.parse(value) }
export function validatePlanApprove(value: unknown): AgentPlanApproveInput { return AgentPlanApproveInputSchema.parse(value) }
export function validatePlanRevise(value: unknown): AgentPlanReviseInput { return AgentPlanReviseInputSchema.parse(value) }

export { AGENT_PLAN_ROUTES }
export type { AgentPlanApproveInput, AgentPlanCreateInput, AgentPlanDecisionSubmitInput, AgentPlanRecord, AgentPlanReviseInput }
