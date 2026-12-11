import { createResearchWatchApi, type ResearchWatchApi } from './research-watch-api'
export * from './research-watch-api'
import { createCommercialGrowthApi, type HttpCommercialGrowthClient } from './commercial-growth-api'
export * from './commercial-growth-api'

import { createVideoDecisionsApi, type VideoDecisionsApi } from './video-decisions-api'
export * from './video-decisions-api'
import { createCommercialApi, type CommercialApi } from './commercial-api'
import { createAgentsApi, type AgentsApi } from './domains/agents'
import { createAigoraApi, type AigoraApi } from './domains/aigora'
import { createHealthApi, type HealthApi } from './domains/health'
import { createMobileApi, type MobileApi } from './domains/mobile'
import { createPlansApi, type PlansApi } from './domains/plans'
import { createWorkbenchApi, type WorkbenchApi } from './domains/workbench'
import { ApiHttpClient, type ApiHttpClientOptions } from './http'

export * from './http'
export * from './stream'
export * from './domains/health'
export * from './domains/plans'
export * from './domains/aigora'
export * from './domains/mobile'
export * from './domains/agents'
export * from './domains/workbench'

export interface LaresApiClient {
  readonly http: ApiHttpClient
  readonly health: HealthApi
  readonly plans: PlansApi
  readonly aigora: AigoraApi
  readonly mobile: MobileApi
  readonly agents: AgentsApi
  readonly workbench: WorkbenchApi
}

/**
 * Thin direct-to-`lares-api` SDK composer.
 * Contains zero BFF aggregation logic and zero mock fallbacks.
 */
export function createLaresApiClient(options?: ApiHttpClientOptions): LaresApiClient & { readonly commercialGrowth: HttpCommercialGrowthClient; readonly commercial: CommercialApi; readonly videoDecisions: VideoDecisionsApi; readonly researchWatch: ResearchWatchApi } {
  const http = new ApiHttpClient(options)
  return {
    http,
    commercial: createCommercialApi(http),
    commercialGrowth: createCommercialGrowthApi(http),
    researchWatch: createResearchWatchApi(http),
    videoDecisions: createVideoDecisionsApi(http),
    health: createHealthApi(http),
    plans: createPlansApi(http),
    aigora: createAigoraApi(http),
    mobile: createMobileApi(http),
    agents: createAgentsApi(http),
    workbench: createWorkbenchApi(http),
  }
}

export type { AssetLibraryTransport, AssetLibraryWriteOptions } from './asset-library'
export type { AssetBoardsTransport } from './asset-boards'
export { createHttpAssetBoards } from './asset-boards'
export { type ArtifactPage, type ArtifactQuery, type RunStepsPage, type SpatialIndexQuery } from './run-artifacts'
export { type ChatCommandResult, type ConnectorInboundResult, type RuntimeTodoTransport, type TodoDraft, type TodoProjectDraft } from './runtime-api'
export { type WorkspacePresetId } from './todo-types'
export { type SessionsTransport } from './sessions-api'
export { type AuditTransport, auditQueryString } from './audit-api'
export { type UsageTransport } from './usage-api'
export { type ToolingTransport } from './tooling-api'
export * from './office-evolution'
export { type HerdrKey, type HerdrKeyResult, type HerdrTerminalProjection, type MemoryDraft, type MemoryPatch, type OfficeEvolutionTransport, type PromptAppDraft, HERDR_KEYS, HERDR_KEY_LABEL, normalizeMemoryPage, normalizePromptAppList, normalizePluginList, normalizeOfficeArtifactList } from './office-evolution-api'
export { getDevUserRef, setDevUserRef } from './dev-user'
export * from './auth-api'
export type { AgentTeamMutation, AgentTeamMutationResult, TeamPlaybookSummary } from './agent-teams'
export { JOB_LABEL_ZH, type ChatPage, type ChatThreadRef } from './bot-hub'
export { TransportClientError } from './errors'
export { CANONICAL_UI_SSE_PATH, isNetworkFailure, mapApiErrorToView, type ApiErrorView } from './mira-error'
export * from './social-workos-api'
export * from './push-api'
export * from './import-api'
export * from './steward-api'
export * from './inbox-api'
export * from './routines-api'
export * from './orchestration-http'
export * from './staged-runs-api'
export * from './budgets-api'
export * from './setup-api'
export * from './queue-api'
export * from './bot-memory-api'
export * from './bot-continuity-api'
export * from './workspace-api'
export * from './fleet-api'
export * from './extensions-api'
export * from './lares-v4-api'
export * from './channels-api'
export * from './ecosystem-jobs-api'
export * from './hiring-api'
export * from './assets-hub-api'
export * from './proactive-api'
export * from './agent-plan-client'
export * from './onboarding-client'
export * from './personal-assistant'
export { transportFailure, type TransportError, type TransportResult } from './transport-result'
export * from './connectors-api'
export * from './runtime-config-api'
export * from './automation-api'

export * from './workspace-grants-api'
export * from './budget-audit-api'
export * from './triage-api'

export * from './asset-governance-api'
export * from './swarm-api'

export * from './commercial-api'
