import type {
  AigoraMediaCatalog,
  AigoraOAuthNotConfigured,
  AigoraOAuthStartResult,
  AigoraOAuthStatus,
  OnboardingApplyInput,
  OnboardingApplyResult,
  OnboardingProbeSnapshot,
} from '@pa/contracts'
import { ApiError, type ApiHttpClient } from '../http'

export type AigoraOAuthStartOutcome =
  | ({ configured: true } & AigoraOAuthStartResult)
  | ({ configured: false } & AigoraOAuthNotConfigured)

export interface AigoraApi {
  getAuthStatus(): Promise<AigoraOAuthStatus>
  startOAuth(opts?: { idempotencyKey?: string | true }): Promise<AigoraOAuthStartOutcome>
  getMediaModels(): Promise<AigoraMediaCatalog>
  getOnboardingProbes(): Promise<OnboardingProbeSnapshot>
  applyOnboarding(input: OnboardingApplyInput, opts?: { idempotencyKey?: string | true }): Promise<OnboardingApplyResult>
}

export function createAigoraApi(http: ApiHttpClient): AigoraApi {
  return {
    getAuthStatus: () => http.get<AigoraOAuthStatus>('/v1/aigora/auth/status'),
    async startOAuth(opts) {
      try {
        const result = await http.post<AigoraOAuthStartResult>(
          '/v1/aigora/auth/oauth/start',
          {},
          { idempotencyKey: opts?.idempotencyKey ?? true },
        )
        return { configured: true, ...result }
      } catch (error) {
        if (error instanceof ApiError && error.status === 501) {
          return {
            configured: false,
            code: 'oauth_not_configured',
            message: error.message,
            fallback: 'api_key',
          }
        }
        throw error
      }
    },
    getMediaModels: () => http.get<AigoraMediaCatalog>('/v1/aigora/models'),
    getOnboardingProbes: () => http.get<OnboardingProbeSnapshot>('/v1/onboarding/probes', { useEtagCache: false }),
    applyOnboarding: (input, opts) =>
      http.post<OnboardingApplyResult>('/v1/onboarding/apply', input, {
        idempotencyKey: opts?.idempotencyKey ?? true,
      }),
  }
}
