import { defaultBaseUrl } from './orchestration-http'
import type {
  AssetCollectorList,
  AssetDomain,
  AssetHealthState,
  AssetRecordList,
  AssetSummary,
  AssetSyncResultList,
  CleanupProposal,
  CleanupProposalList,
  CleanupProposalStatus,
  DesktopOnboardingState,
  ProposalDecisionInput,
  StewardBrief,
  StewardBriefList,
  SubscriptionCategory,
  SubscriptionCreateInput,
  SubscriptionItem,
  SubscriptionList,
  SubscriptionStatus,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/**
 * lares-asset-hub-v1 传输层（`/v1/assets/*`、`/v1/steward/*`、`/v1/onboarding/assets*`）。
 * 严格 fail-closed：请求失败或后端不可用时抛 AssetsHubApiError，绝不伪造成功响应。
 */
export class AssetsHubApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AssetsHubApiError'
  }
}

export const isAssetsHubUnsupported = (e: unknown): boolean =>
  e instanceof AssetsHubApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 503 || e.status === 0)

export interface AssetRecordsQuery {
  domain?: AssetDomain
  health_state?: AssetHealthState
  collector_id?: string
  q?: string
  limit?: number
  offset?: number
}

export interface AssetSyncInput {
  collector_ids?: string[]
  domain?: AssetDomain
}

export interface SubscriptionsQuery {
  status?: SubscriptionStatus
  category?: SubscriptionCategory
  limit?: number
  offset?: number
}

export type SubscriptionPatchInput = Partial<SubscriptionCreateInput> & {
  status?: 'cancelled'
}

export interface StewardBriefsQuery {
  limit?: number
  offset?: number
}

export interface CleanupProposalsQuery {
  status?: CleanupProposalStatus
  limit?: number
  offset?: number
}

export interface AssetsHubTransport {
  getSummary(): Promise<AssetSummary>
  listRecords(q?: AssetRecordsQuery): Promise<AssetRecordList>
  listCollectors(): Promise<AssetCollectorList>
  syncAssets(input?: AssetSyncInput): Promise<AssetSyncResultList>
  listSubscriptions(q?: SubscriptionsQuery): Promise<SubscriptionList>
  getSubscription(ref: string): Promise<SubscriptionItem>
  createSubscription(input: SubscriptionCreateInput): Promise<SubscriptionItem>
  patchSubscription(ref: string, patch: SubscriptionPatchInput): Promise<SubscriptionItem>
  deleteSubscription(ref: string): Promise<{ deleted: true; subscription_ref: string }>
  listBriefs(q?: StewardBriefsQuery): Promise<StewardBriefList>
  getBrief(ref: string): Promise<StewardBrief>
  listProposals(q?: CleanupProposalsQuery): Promise<CleanupProposalList>
  getProposal(ref: string): Promise<CleanupProposal>
  decideProposal(ref: string, input: ProposalDecisionInput): Promise<CleanupProposal>
  getOnboardingState(): Promise<DesktopOnboardingState>
  bootstrapOnboarding(input: Record<string, unknown>): Promise<DesktopOnboardingState>
}

const newIdempotencyKey = () => `ui-assets-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const enc = encodeURIComponent

function toQueryString(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, String(v))
  }
  const qs = sp.toString()
  return qs ? `?${qs}` : ''
}

function decodeListEnvelope<T>(raw: unknown): { items: T[]; total: number } {
  const obj = raw && typeof raw === 'object' ? (raw as { items?: unknown; total?: unknown }) : {}
  const items = Array.isArray(obj.items) ? (obj.items as T[]) : []
  const total = typeof obj.total === 'number' && Number.isFinite(obj.total) ? obj.total : items.length
  return { items, total }
}

export class HttpAssetsHubTransport implements AssetsHubTransport {
  constructor(private readonly baseUrl = '') {}

  private async call<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string>; idempotencyKey?: string } = {},
  ): Promise<T> {
    const method = init.method ?? 'GET'
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(method !== 'GET' ? { 'Idempotency-Key': init.idempotencyKey ?? newIdempotencyKey() } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new AssetsHubApiError(0, 'network_unavailable', '无法连接到控制面服务。')
    }

    const body = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> }
    }
    if (!res.ok) {
      throw new AssetsHubApiError(
        res.status,
        body.error?.code ?? 'internal_error',
        body.error?.message ?? res.statusText ?? `HTTP ${res.status}`,
        body.error?.details,
      )
    }
    return body as T
  }

  getSummary(): Promise<AssetSummary> {
    return this.call<AssetSummary>('/v1/assets/summary')
  }

  async listRecords(q: AssetRecordsQuery = {}): Promise<AssetRecordList> {
    const qs = toQueryString({
      domain: q.domain,
      health_state: q.health_state,
      collector_id: q.collector_id,
      q: q.q,
      limit: q.limit,
      offset: q.offset,
    })
    return decodeListEnvelope(await this.call(`/v1/assets/records${qs}`))
  }

  async listCollectors(): Promise<AssetCollectorList> {
    return decodeListEnvelope(await this.call('/v1/assets/collectors'))
  }

  async syncAssets(input: AssetSyncInput = {}): Promise<AssetSyncResultList> {
    return decodeListEnvelope(await this.call('/v1/assets/sync', { method: 'POST', body: input }))
  }

  async listSubscriptions(q: SubscriptionsQuery = {}): Promise<SubscriptionList> {
    const qs = toQueryString({
      status: q.status,
      category: q.category,
      limit: q.limit,
      offset: q.offset,
    })
    return decodeListEnvelope(await this.call(`/v1/assets/subscriptions${qs}`))
  }

  getSubscription(ref: string): Promise<SubscriptionItem> {
    return this.call<SubscriptionItem>(`/v1/assets/subscriptions/${enc(ref)}`)
  }

  createSubscription(input: SubscriptionCreateInput): Promise<SubscriptionItem> {
    return this.call<SubscriptionItem>('/v1/assets/subscriptions', {
      method: 'POST',
      body: input,
    })
  }

  patchSubscription(ref: string, patch: SubscriptionPatchInput): Promise<SubscriptionItem> {
    return this.call<SubscriptionItem>(`/v1/assets/subscriptions/${enc(ref)}`, {
      method: 'PATCH',
      body: patch,
    })
  }

  deleteSubscription(ref: string): Promise<{ deleted: true; subscription_ref: string }> {
    return this.call<{ deleted: true; subscription_ref: string }>(`/v1/assets/subscriptions/${enc(ref)}`, {
      method: 'DELETE',
    })
  }

  async listBriefs(q: StewardBriefsQuery = {}): Promise<StewardBriefList> {
    const qs = toQueryString({ limit: q.limit, offset: q.offset })
    return decodeListEnvelope(await this.call(`/v1/steward/briefs${qs}`))
  }

  getBrief(ref: string): Promise<StewardBrief> {
    return this.call<StewardBrief>(`/v1/steward/briefs/${enc(ref)}`)
  }

  async listProposals(q: CleanupProposalsQuery = {}): Promise<CleanupProposalList> {
    const qs = toQueryString({ status: q.status, limit: q.limit, offset: q.offset })
    return decodeListEnvelope(await this.call(`/v1/steward/proposals${qs}`))
  }

  getProposal(ref: string): Promise<CleanupProposal> {
    return this.call<CleanupProposal>(`/v1/steward/proposals/${enc(ref)}`)
  }

  decideProposal(ref: string, input: ProposalDecisionInput): Promise<CleanupProposal> {
    return this.call<CleanupProposal>(`/v1/steward/proposals/${enc(ref)}/decision`, {
      method: 'POST',
      body: input,
    })
  }

  getOnboardingState(): Promise<DesktopOnboardingState> {
    return this.call<DesktopOnboardingState>('/v1/onboarding/assets')
  }

  bootstrapOnboarding(input: Record<string, unknown>): Promise<DesktopOnboardingState> {
    return this.call<DesktopOnboardingState>('/v1/onboarding/assets/bootstrap', {
      method: 'POST',
      body: input,
    })
  }
}

export function createAssetsHubTransport(opts: { baseUrl?: string } = {}): AssetsHubTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpAssetsHubTransport(baseUrl)
}
