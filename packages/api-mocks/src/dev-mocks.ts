import { createCommercialGrowthMock } from './commercial-growth-mock'
import { createResearchWatchMock } from './research-watch-mock'
import { createVideoDecisionsMock } from './video-decisions-mock'
import { createCommercialMockBundle } from './commercial-mock'
import type {
  AgentPlanRecord,
  AigoraMediaCatalog,
  AigoraOAuthStatus,
  GoalItem,
  OnboardingProbeSnapshot,
  PairedCompanionItem,
} from '@pa/contracts'

export interface DevMockBundle {
  readonly mode: 'mock'
  readonly health: { status: 'ok'; service: string }
  readonly aigoraAuth: AigoraOAuthStatus
  readonly aigoraCatalog: AigoraMediaCatalog
  readonly onboardingProbes: OnboardingProbeSnapshot
  readonly plans: AgentPlanRecord[]
  readonly goals: GoalItem[]
  readonly companions: PairedCompanionItem[]
  createMockFetch(): typeof globalThis.fetch
}

export function createDevMocks(search?: string): DevMockBundle {
  const growth = createCommercialGrowthMock(search)
  const research = createResearchWatchMock(search)
  const video = createVideoDecisionsMock(search)
  const now = new Date().toISOString()

  const health = { status: 'ok' as const, service: 'lares-api-mock' }

  const aigoraAuth: AigoraOAuthStatus = {
    connected: false,
    auth_mode: null,
    base_url: 'https://api.aigora.ai/v1',
    oauth_configured: false,
    key_hint: null,
  }

  const aigoraCatalog: AigoraMediaCatalog = {
    schema: 'aigora.media_catalog.v1',
    base_url: aigoraAuth.base_url,
    updated_at: now,
    models: [
      {
        id: 'aigora/claude-sonnet-4-5',
        display_name: 'Claude Sonnet 4.5 (Aigora)',
        modality: 'llm',
        provider: 'aigora',
        capabilities: ['chat', 'tools', 'streaming', 'reasoning'],
        context_window: 200_000,
        unit_label: '1M tokens',
        recommended: true,
      },
    ],
  }

  const plans: AgentPlanRecord[] = [
    {
      schema: 'assistant.agent_plan.v1',
      plan_ref: 'plan_mock_1',
      thread_key: 'bot:mock',
      owner_ref: 'user_mock',
      title: 'Mock Delivery Plan',
      status: 'proposed',
      mode: 'autonomous',
      execution_policy: 'approve_then_auto',
      cli_adapter: {
        runtime_ref: 'rt_pa_native',
        kind: 'pa_native',
        plan_support: 'native',
      },
      decisions: [],
      steps: [
        {
          step_id: 'step_1',
          title: 'Inspect workspace',
          status: 'completed',
        },
      ],
      markdown: 'Mock plan markdown',
      revision: 1,
      etag: 'plan-plan_mock_1-r1',
      created_at: now,
      updated_at: now,
    },
  ]

  const goals: GoalItem[] = [
    {
      ref: 'goal_mock_1',
      owner_ref: 'user_mock',
      revision: 1,
      title: 'Mock Active Goal',
      success_criteria: 'All mock checks pass',
      status: 'active',
      next_check_at: now,
      created_at: now,
      updated_at: now,
    },
  ]

  const companions: PairedCompanionItem[] = [
    {
      schema: 'assistant.paired_companion.v1',
      device_ref: 'dev_mock_1',
      label: 'Mock Mobile Companion',
      platform: 'ios',
      transport: 'lan_direct',
      state: 'paired',
      fingerprint_sha256: 'sha256:mock-fingerprint',
      e2ee_verified: true,
      last_seen_at: now,
      revision: 1,
    },
  ]

  const { handle: commercial, onboardingProbes } = createCommercialMockBundle()
  const createMockFetch = (): typeof globalThis.fetch => {
    return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const pathname = new URL(rawUrl, 'http://localhost').pathname
      if (pathname === '/healthz') return Response.json(health)
      const growthResponse = await growth(input, init)
      if (growthResponse) return growthResponse
      const researchResponse = await research(input, init)
      if (researchResponse) return researchResponse
      const videoResponse = await video(input, init)
      if (videoResponse) return videoResponse
      const commercialResponse = await commercial(input, init)
      if (commercialResponse) return commercialResponse
      if (pathname === '/v1/aigora/models') return Response.json(aigoraCatalog)
      if (pathname === '/v1/plans') return Response.json({ plans })
      if (pathname === '/v1/goals') return Response.json(goals)
      if (pathname === '/v1/pairing/companions') return Response.json({ companions })
      return Response.json(
        { error: { code: 'not_found', message: `No mock route for ${pathname}` } },
        { status: 404 },
      )
    }) as typeof globalThis.fetch
  }

  return {
    mode: 'mock',
    health,
    aigoraAuth,
    aigoraCatalog,
    onboardingProbes,
    plans,
    goals,
    companions,
    createMockFetch,
  }
}
