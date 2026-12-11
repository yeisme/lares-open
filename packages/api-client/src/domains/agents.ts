import type {
  AgentTeamItem,
  BotProfileItem,
  ChatMessageItem,
  GoalItem,
  HerdrAgentProjectionItem,
  ProductRunItem,
  RunApprovalItem,
} from '@pa/contracts'
import type { ApiHttpClient } from '../http'

export interface ApprovalDecisionInput {
  decision: 'approved' | 'denied'
  feedback?: string
  payload_digest?: string
  expected_revision?: number
}

export interface AgentsApi {
  listGoals(): Promise<GoalItem[]>
  getGoal(goalRef: string): Promise<GoalItem>
  createGoal(input: { title: string; success_criteria: string; [key: string]: unknown }, opts?: { idempotencyKey?: string | true }): Promise<GoalItem>
  listGoalRuns(goalRef: string): Promise<ProductRunItem[]>
  getRun(runRef: string): Promise<ProductRunItem>
  stopRun(runRef: string, opts?: { idempotencyKey?: string | true }): Promise<ProductRunItem>
  reconcileRun(runRef: string, opts?: { idempotencyKey?: string | true }): Promise<ProductRunItem>
  steerRun(runRef: string, input: Record<string, unknown>, opts?: { idempotencyKey?: string | true }): Promise<Record<string, unknown>>
  decideApproval(approvalRef: string, input: ApprovalDecisionInput, opts?: { idempotencyKey?: string | true }): Promise<RunApprovalItem>
  createBot(input: Record<string, unknown>, opts?: { idempotencyKey?: string | true }): Promise<BotProfileItem>
  updateBot(botRef: string, patch: Record<string, unknown>, opts?: { ifMatch?: string; idempotencyKey?: string | true }): Promise<BotProfileItem>
  listBotMessages(botRef: string, query?: { after?: string }): Promise<{ messages: ChatMessageItem[] }>
  sendBotMessage(botRef: string, input: { body: string; [key: string]: unknown }, opts?: { idempotencyKey?: string | true }): Promise<ChatMessageItem | Record<string, unknown>>
  listAgentTeams(): Promise<{ teams: AgentTeamItem[] }>
  takeoverHerdrPane(paneRef: string, opts?: { idempotencyKey?: string | true }): Promise<HerdrAgentProjectionItem | Record<string, unknown>>
  handbackHerdrPane(paneRef: string, opts?: { idempotencyKey?: string | true }): Promise<HerdrAgentProjectionItem | Record<string, unknown>>
}

export function createAgentsApi(http: ApiHttpClient): AgentsApi {
  return {
    listGoals: () => http.get<GoalItem[]>('/v1/goals'),
    getGoal: (goalRef) => http.get<GoalItem>(`/v1/goals/${encodeURIComponent(goalRef)}`),
    createGoal: (input, opts) =>
      http.post<GoalItem>('/v1/goals', input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    listGoalRuns: (goalRef) => http.get<ProductRunItem[]>(`/v1/goals/${encodeURIComponent(goalRef)}/runs`),
    getRun: (runRef) => http.get<ProductRunItem>(`/v1/runs/${encodeURIComponent(runRef)}`),
    stopRun: (runRef, opts) =>
      http.post<ProductRunItem>(`/v1/runs/${encodeURIComponent(runRef)}/stop`, {}, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    reconcileRun: (runRef, opts) =>
      http.post<ProductRunItem>(`/v1/runs/${encodeURIComponent(runRef)}/reconcile`, {}, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    steerRun: (runRef, input, opts) =>
      http.post<Record<string, unknown>>(`/v1/runs/${encodeURIComponent(runRef)}/steer`, input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    decideApproval: (approvalRef, input, opts) =>
      http.post<RunApprovalItem>(`/v1/approvals/${encodeURIComponent(approvalRef)}`, input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    createBot: (input, opts) =>
      http.post<BotProfileItem>('/v1/bots', input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    updateBot: (botRef, patch, opts) =>
      http.patch<BotProfileItem>(`/v1/bots/${encodeURIComponent(botRef)}`, patch, {
        ifMatch: opts?.ifMatch,
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
    listBotMessages: (botRef, query) =>
      http.get<{ messages: ChatMessageItem[] }>(`/v1/bot-chats/${encodeURIComponent(botRef)}/messages`, { query }),
    sendBotMessage: (botRef, input, opts) =>
      http.post<ChatMessageItem | Record<string, unknown>>(
        `/v1/bot-chats/${encodeURIComponent(botRef)}/messages`,
        input,
        { idempotencyKey: opts?.idempotencyKey ?? true },
      ),
    listAgentTeams: () => http.get<{ teams: AgentTeamItem[] }>('/v1/agent-teams'),
    takeoverHerdrPane: (paneRef, opts) =>
      http.post<HerdrAgentProjectionItem | Record<string, unknown>>(
        `/v1/herdr/panes/${encodeURIComponent(paneRef)}/takeover`,
        {},
        { idempotencyKey: opts?.idempotencyKey ?? true },
      ),
    handbackHerdrPane: (paneRef, opts) =>
      http.post<HerdrAgentProjectionItem | Record<string, unknown>>(
        `/v1/herdr/panes/${encodeURIComponent(paneRef)}/handback`,
        {},
        { idempotencyKey: opts?.idempotencyKey ?? true },
      ),
  }
}
