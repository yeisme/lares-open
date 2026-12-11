import {
  AGENT_PLAN_ROUTES,
  type AgentPlanApproveInput,
  type AgentPlanCreateInput,
  type AgentPlanDecisionSubmitInput,
  type AgentPlanRecord,
  type AgentPlanReviseInput,
} from '@pa/contracts'
import type { ApiHttpClient, ApiResponseMeta } from '../http'

export interface PlanMutationOptions {
  ifMatch?: string
  idempotencyKey?: string | true
}

export interface PlansApi {
  list(query?: { thread_key?: string }): Promise<{ plans: AgentPlanRecord[] }>
  create(input: AgentPlanCreateInput, opts?: { idempotencyKey?: string | true }): Promise<AgentPlanRecord>
  get(planRef: string): Promise<AgentPlanRecord>
  getWithMeta(planRef: string): Promise<ApiResponseMeta<AgentPlanRecord>>
  submitDecisions(planRef: string, input: AgentPlanDecisionSubmitInput, opts?: PlanMutationOptions): Promise<AgentPlanRecord>
  approve(planRef: string, input?: AgentPlanApproveInput, opts?: PlanMutationOptions): Promise<AgentPlanRecord>
  revise(planRef: string, input: AgentPlanReviseInput, opts?: PlanMutationOptions): Promise<AgentPlanRecord>
  cancel(planRef: string, opts?: PlanMutationOptions): Promise<AgentPlanRecord>
}

function planRoute(template: string, planRef: string): string {
  return template.replace(':ref', encodeURIComponent(planRef))
}

export function createPlansApi(http: ApiHttpClient): PlansApi {
  return {
    list: (query) => http.get<{ plans: AgentPlanRecord[] }>(AGENT_PLAN_ROUTES.list, { query }),
    create: (input, opts) =>
      http.post<AgentPlanRecord>(AGENT_PLAN_ROUTES.create, input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    get: (planRef) => http.get<AgentPlanRecord>(planRoute(AGENT_PLAN_ROUTES.get, planRef)),
    getWithMeta: (planRef) =>
      http.requestWithMeta<AgentPlanRecord>(planRoute(AGENT_PLAN_ROUTES.get, planRef), { method: 'GET' }),
    submitDecisions: (planRef, input, opts) =>
      http.post<AgentPlanRecord>(planRoute(AGENT_PLAN_ROUTES.decisions, planRef), input, {
        ifMatch: opts?.ifMatch ?? input.if_match,
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    approve: (planRef, input, opts) =>
      http.post<AgentPlanRecord>(planRoute(AGENT_PLAN_ROUTES.approve, planRef), input ?? {}, {
        ifMatch: opts?.ifMatch ?? input?.if_match,
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    revise: (planRef, input, opts) =>
      http.post<AgentPlanRecord>(planRoute(AGENT_PLAN_ROUTES.revise, planRef), input, {
        ifMatch: opts?.ifMatch ?? input.if_match,
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    cancel: (planRef, opts) =>
      http.post<AgentPlanRecord>(
        planRoute(AGENT_PLAN_ROUTES.cancel, planRef),
        {},
        {
          ifMatch: opts?.ifMatch,
          idempotencyKey: opts?.idempotencyKey ?? true,
        },
      ),
  }
}
