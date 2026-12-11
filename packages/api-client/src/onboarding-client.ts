import {
  AigoraMediaCatalogSchema,
  AigoraOAuthNotConfiguredSchema,
  AigoraOAuthStartResultSchema,
  AigoraOAuthStatusSchema,
  OnboardingApplyInputSchema,
  OnboardingApplyResultSchema,
  OnboardingProbeSnapshotSchema,
  type AigoraMediaCatalog,
  type AigoraOAuthStatus,
  type OnboardingApplyInput,
  type OnboardingApplyResult,
  type OnboardingProbeSnapshot,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'
import { defaultBaseUrl, callOrchestration, newIdempotencyKey, OrchestrationApiError } from './orchestration-http'

export const ONBOARDING_ROUTES = {
  probes: '/v1/onboarding/probes',
  apply: '/v1/onboarding/apply',
  aigoraAuthStatus: '/v1/aigora/auth/status',
  aigoraOAuthStart: '/v1/aigora/auth/oauth/start',
  aigoraModels: '/v1/aigora/models',
} as const

export type { AigoraOAuthStartOutcome } from './domains/aigora'
import type { AigoraOAuthStartOutcome } from './domains/aigora'

export interface OnboardingTransport {
  getOnboardingProbes(): Promise<OnboardingProbeSnapshot>
  applyOnboarding(input: OnboardingApplyInput): Promise<OnboardingApplyResult>
  getAigoraAuthStatus(): Promise<AigoraOAuthStatus>
  startAigoraOAuth(): Promise<AigoraOAuthStartOutcome>
  getAigoraMediaModels(): Promise<AigoraMediaCatalog>
}

export class HttpOnboardingTransport implements OnboardingTransport {
  constructor(private readonly baseUrl = '') {}

  async getOnboardingProbes(): Promise<OnboardingProbeSnapshot> {
    const raw = await callOrchestration<unknown>(this.baseUrl, ONBOARDING_ROUTES.probes)
    return OnboardingProbeSnapshotSchema.parse(raw)
  }

  async applyOnboarding(input: OnboardingApplyInput): Promise<OnboardingApplyResult> {
    const validated = OnboardingApplyInputSchema.parse(input)
    const raw = await callOrchestration<unknown>(this.baseUrl, ONBOARDING_ROUTES.apply, {
      method: 'POST',
      body: validated,
    })
    return OnboardingApplyResultSchema.parse(raw)
  }

  async getAigoraAuthStatus(): Promise<AigoraOAuthStatus> {
    const raw = await callOrchestration<unknown>(this.baseUrl, ONBOARDING_ROUTES.aigoraAuthStatus)
    return AigoraOAuthStatusSchema.parse(raw)
  }

  async startAigoraOAuth(): Promise<AigoraOAuthStartOutcome> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${ONBOARDING_ROUTES.aigoraOAuthStart}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-User-Ref': getDevUserRef(),
          'Idempotency-Key': newIdempotencyKey(),
        },
        body: '{}',
      })
    } catch {
      throw new OrchestrationApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.status === 501) {
      const parsed = AigoraOAuthNotConfiguredSchema.safeParse(body)
      if (parsed.success) {
        return { configured: false, ...parsed.data }
      }
      return {
        configured: false,
        code: 'oauth_not_configured',
        message: typeof body.message === 'string' ? body.message : 'Aigora OAuth 尚未配置，请使用 API Key 接入。',
        fallback: 'api_key',
      }
    }
    if (!res.ok) {
      const errObj = (body.error && typeof body.error === 'object' ? body.error : body) as Record<string, unknown>
      throw new OrchestrationApiError(
        res.status,
        typeof errObj.code === 'string' ? errObj.code : 'unknown',
        typeof errObj.message === 'string' ? errObj.message : res.statusText,
        errObj.details && typeof errObj.details === 'object' ? (errObj.details as Record<string, unknown>) : undefined,
      )
    }
    return { configured: true, ...AigoraOAuthStartResultSchema.parse(body) }
  }

  async getAigoraMediaModels(): Promise<AigoraMediaCatalog> {
    const raw = await callOrchestration<unknown>(this.baseUrl, ONBOARDING_ROUTES.aigoraModels)
    return AigoraMediaCatalogSchema.parse(raw)
  }
}

export function createOnboardingTransport(opts: { baseUrl?: string } = {}): OnboardingTransport {
  return new HttpOnboardingTransport(opts.baseUrl ?? defaultBaseUrl())
}
