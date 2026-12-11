export * from './commercial-growth-mock'
export { createResearchWatchMock } from './research-watch-mock'
import { isMockModeEnabled, mockQueryParams } from '@pa/api-client/mock-mode'
import type { DevMockBundle } from './dev-mocks'

export type { DevMockBundle }

export interface LoadDevMocksOptions {
  /** Query string or full URL to check for `?mode=mock`. Defaults to `globalThis.location?.search`. */
  search?: string
  /** Explicit override for test harnesses that need to load dev mocks directly. */
  force?: boolean
}

export { isMockModeEnabled, isMockRequested } from '@pa/api-client/mock-mode'

/**
 * Lazy-loading boundary for development mock fixtures.
 * Returns `null` without importing `./dev-mocks` unless `?mode=mock` is explicitly active
 * (or `force: true` is passed by a test harness), guaranteeing zero mock bytes in production chunks.
 */
export async function loadDevMocks(options?: LoadDevMocksOptions): Promise<DevMockBundle | null> {
  if (!options?.force && !isMockModeEnabled(options?.search)) {
    return null
  }
  const mod = await import('./dev-mocks')
  const bundle = mod.createDevMocks(options?.search)
  if (!isMockModeEnabled(options?.search)) return bundle
  const { MockPersonalAssistantTransport, handleAcpShowcaseRequest, loadDevHostMocks } = await import('./personal-assistant-mock')
  const scenario = mockQueryParams(options?.search).get('scenario') ?? 'agent_team_ops'
  if (scenario === 'acp_team_showcase') await loadDevHostMocks()
  return {
    ...bundle,
    createMockFetch() {
      const fallback = bundle.createMockFetch()
      const transport = new MockPersonalAssistantTransport(scenario as import('./personal-assistant-mock').MockScenarioId, options?.search)
      return (async (input: RequestInfo | URL, init?: RequestInit) =>
        await handleAcpShowcaseRequest(transport, input, init) ?? fallback(input, init)) as typeof fetch
    },
  }
}

export { MockAssetBoards } from './asset-boards-mock'
export { MOCK_MEDIA_BASE, MOCK_STEP_DELAY_MS, MockArtifactLedger } from './run-artifacts-mock'
export { MOCK_CONTROL_COMMANDS } from './mock-runtime'
export * from './office-evolution-mock'
export { MOCK_CONFLICT_ROUTE_REF } from './usage-mock'
export * from './auth-mock'
export { MOCK_MEDIA_CATALOG, type MockMediaEntry } from './mock-media-catalog'
export { MOCK_REPLY_DELAY_MS } from './bot-hub-mock'
export * from './social-workos-mock'
export * from './mock-market-bridge'
export * from './push-mock'
export * from './import-mock'
export * from './steward-mock'
export * from './inbox-mock'
export * from './routines-mock'
export * from './staged-runs-mock'
export * from './budgets-mock'
export * from './setup-mock'
export * from './bot-memory-mock'
export * from './bot-continuity-mock'
export * from './workspace-mock'
export * from './fleet-mock'
export * from './extensions-mock'
export * from './lares-v4-mock'
export * from './channels-mock'
export * from './connectors-mock'
export * from './ecosystem-jobs-mock'
export * from './mock'
export * from './onboarding-client-mock'
export * from './personal-assistant-mock'
export { MockQueueTransport } from './queue-api-mock'
export * from './transports'
export { MockTodoLedger } from './mock-todos'
export { MOCK_TEAM_PLAYBOOKS } from './agent-teams-mock'
export { MockPageSlotTransport } from './page-slots'
export { getProactiveFixture, BASE_ISO as proactiveFixtureTime } from './proactive-fixture'
export { MIRRORED_FRAMEWORKS, PRESET_FRAMEWORKS } from './tooling-presets-mock'
export { buildSocialMockScenario, type SocialMockScenario } from './social-scenario'
export * from './runtime-config-mock'

export { AssetGovernanceMock } from './asset-governance-mock'
export * from './swarm-mock'

export { createCommercialMock } from './commercial-mock'

export { createVideoDecisionsMock } from './video-decisions-mock'
