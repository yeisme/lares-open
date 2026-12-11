import { defaultBaseUrl } from './orchestration-http'
import {
  normalizeAmbientHud,
  normalizeCommerceEntitlement,
  normalizeCommerceQuote,
  normalizeCrewSession,
  normalizeHostedWebApp,
  normalizeMediaJob,
  normalizeProactiveDraft,
  normalizeScenarioMatrix,
  normalizeSkillifyResult,
  normalizeThreadPaneDeck,
  type AmbientHudView,
  type CommerceEntitlementPayload,
  type CommerceQuotePayload,
  type CrewSessionView,
  type HostedWebAppView,
  type LaresBillingMode,
  type LaresCloudTier,
  type LaresExecutionLane,
  type LaresMediaKind,
  type LaresMediaRoute,
  type LaresQuoteOperation,
  type LaresScenarioId,
  type LaresShotSlotKind,
  type MediaCandidateView,
  type MediaJobView,
  type ProactiveDraftView,
  type ProactiveScanView,
  type ScenarioMatrixView,
  type SkillifyResultView,
  type ThreadPaneDeckView,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

export class LaresV4ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export function isLaresV4Unsupported(e: unknown): boolean {
  return e instanceof LaresV4ApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)
}

export interface SubmitMediaJobInput {
  kind: LaresMediaKind
  prompt: string
  mode?: 'single' | 'compare_3'
  lane?: LaresExecutionLane
  aspect_ratio?: '1:1' | '16:9' | '9:16'
  size?: string
  quality?: 'low' | 'medium' | 'high' | 'auto'
  model_ref?: string
  route?: LaresMediaRoute
  duration_s?: 5 | 10 | 15
  resolution?: '720p' | '1080p'
  reference_uris?: string[]
  bot_ref?: string
  team_ref?: string
  run_ref?: string
  confirmed?: boolean
  idempotencyKey: string
}

export interface SubmitSkillifyInput {
  source_kind: 'run' | 'crew_session' | 'lesson'
  source_ref: string
  name?: string
  lesson_rule?: string
  create_prompt_app?: boolean
  idempotencyKey: string
}

export interface CreateCrewSessionInput {
  scenario_id: LaresScenarioId
  title?: string
  thread_kind?: 'bot' | 'team'
  thread_ref?: string
  space_ref?: string
  project_ref?: string
  episode_ref?: string
}

export interface PublishWebAppInput {
  thread_kind?: 'bot' | 'team'
  thread_ref?: string
  thread_key?: string
  title: string
  html: string
  data_feed?: Record<string, unknown>
  idempotencyKey: string
}

export interface VerifyCommercePacksInput {
  operation: LaresQuoteOperation
  lane: LaresExecutionLane
  effective_credits: number
}

export interface VerifyCommercePacksResult {
  verified: boolean
  pack_ids: string[]
  reason?: string
}

export interface LaresV4Transport {
  readonly mode: 'live' | 'mock'
  // Daily loop: proactive drafts & skillify
  listProactiveDrafts(): Promise<ProactiveDraftView[]>
  scanProactiveDrafts(input?: { space_ref?: string; bot_ref?: string }): Promise<ProactiveScanView>
  decideProactiveDraft(draftRef: string, decision: 'accept' | 'dismiss'): Promise<ProactiveDraftView>
  skillify(input: SubmitSkillifyInput): Promise<SkillifyResultView>
  // Adaptive Pane Deck & 4D HUD
  threadPaneDeck(kind: 'bot' | 'team', ref: string, spaceRef?: string): Promise<ThreadPaneDeckView>
  ambientHud(spaceRef?: string): Promise<AmbientHudView>
  listHostedWebApps(threadKey?: string): Promise<HostedWebAppView[]>
  getHostedWebApp(siteRef: string): Promise<HostedWebAppView>
  publishHostedWebApp(input: PublishWebAppInput): Promise<{ replayed: boolean; site: HostedWebAppView }>
  updateHostedWebAppFeed(siteRef: string, dataFeed: Record<string, unknown>): Promise<HostedWebAppView>
  archiveHostedWebApp(siteRef: string): Promise<HostedWebAppView>
  // Multimodal media jobs
  listMediaJobs(): Promise<MediaJobView[]>
  getMediaJob(jobRef: string): Promise<MediaJobView>
  submitMediaJob(input: SubmitMediaJobInput): Promise<{ replayed: boolean; job: MediaJobView; quote?: CommerceQuotePayload }>
  reconcileMediaJob(jobRef: string): Promise<{ reconciled: boolean; resolution: string; job: MediaJobView }>
  adoptMediaCandidate(jobRef: string, candidateId: string): Promise<{ adopted_candidate: MediaCandidateView; job: MediaJobView }>
  // Scenario crews
  scenarioMatrix(): Promise<ScenarioMatrixView[]>
  listCrewSessions(filter?: { thread_kind?: 'bot' | 'team'; thread_ref?: string }): Promise<CrewSessionView[]>
  getCrewSession(sessionRef: string): Promise<CrewSessionView>
  createCrewSession(input: CreateCrewSessionInput): Promise<CrewSessionView>
  freezeCrewAnchor(sessionRef: string, anchorId: string, referenceUri: string): Promise<CrewSessionView>
  renderCrewBatch(sessionRef: string, opts?: { lane?: LaresExecutionLane; confirmed?: boolean; idempotencyKey?: string }): Promise<CrewSessionView>
  rerollCrewShot(sessionRef: string, shotId: string, opts: { slot: LaresShotSlotKind; prompt_override?: string; dialogue_override?: string; confirmed?: boolean }): Promise<{ session: CrewSessionView; media_job?: MediaJobView }>
  // Commerce entitlement & quote
  entitlement(): Promise<CommerceEntitlementPayload>
  patchEntitlement(patch: { billing_mode?: LaresBillingMode; tier?: LaresCloudTier; topup_credits?: number }): Promise<CommerceEntitlementPayload>
  verifyCommercePacks(input: VerifyCommercePacksInput): Promise<VerifyCommercePacksResult>
  quote(input: { operation: LaresQuoteOperation; lane?: LaresExecutionLane; quality?: 'low' | 'medium' | 'high' | 'auto'; duration_s?: 5 | 10 | 15; resolution?: '720p' | '1080p' }): Promise<CommerceQuotePayload>
}

const qs = (params: Record<string, string | undefined>): string => {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, v)
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

export class HttpLaresV4Transport implements LaresV4Transport {
  readonly mode = 'live' as const

  constructor(private readonly baseUrl = '') {}

  private async request<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-User-Ref': getDevUserRef(),
          ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new LaresV4ApiError(0, 'network_unavailable', '控制面不可达，已按 Fail-Closed 阻断写操作。')
    }
    const raw = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } | string; message?: string }
    if (!res.ok) {
      const errObj = typeof raw.error === 'object' && raw.error ? raw.error : undefined
      const code = errObj?.code ?? (typeof raw.error === 'string' ? raw.error : 'internal_error')
      const msg = errObj?.message ?? raw.message ?? res.statusText
      throw new LaresV4ApiError(res.status, code, msg)
    }
    return raw as T
  }

  async listProactiveDrafts() {
    const out = await this.request<{ drafts?: unknown[] }>('/v1/proactive/drafts')
    return Array.isArray(out.drafts) ? out.drafts.map(normalizeProactiveDraft) : []
  }

  async scanProactiveDrafts(input: { space_ref?: string; bot_ref?: string } = {}) {
    const out = await this.request<{ status?: string; remaining_space_units?: unknown; created_drafts?: unknown[] }>(
      '/v1/proactive/scan',
      { method: 'POST', body: input },
    )
    const status: ProactiveScanView['status'] =
      out.status === 'skipped_budget_guard' || out.status === 'skipped_locked' ? out.status : 'scanned'
    return {
      status,
      remaining_space_units: typeof out.remaining_space_units === 'number' ? out.remaining_space_units : null,
      created_drafts: Array.isArray(out.created_drafts) ? out.created_drafts.map(normalizeProactiveDraft) : [],
    }
  }

  async decideProactiveDraft(draftRef: string, decision: 'accept' | 'dismiss') {
    const out = await this.request<{ draft?: unknown }>(
      `/v1/proactive/drafts/${encodeURIComponent(draftRef)}/decide`,
      { method: 'POST', body: { decision } },
    )
    return normalizeProactiveDraft(out.draft ?? out)
  }

  async skillify(input: SubmitSkillifyInput) {
    const { idempotencyKey, ...body } = input
    const out = await this.request<unknown>('/v1/playbooks/skillify', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body,
    })
    return normalizeSkillifyResult(out)
  }

  async threadPaneDeck(kind: 'bot' | 'team', ref: string, spaceRef?: string) {
    const out = await this.request<unknown>(
      `/v1/threads/${kind}/${encodeURIComponent(ref)}/pane-deck${qs({ space_ref: spaceRef })}`,
    )
    return normalizeThreadPaneDeck(out)
  }

  async ambientHud(spaceRef?: string) {
    const out = await this.request<{ hud?: unknown }>(`/v1/panes/hud${qs({ space_ref: spaceRef })}`)
    return normalizeAmbientHud(out.hud ?? out)
  }

  async listHostedWebApps(threadKey?: string) {
    const out = await this.request<{ sites?: unknown[] }>(`/v1/panes/webapps${qs({ thread_key: threadKey })}`)
    return Array.isArray(out.sites) ? out.sites.map(normalizeHostedWebApp) : []
  }

  async getHostedWebApp(siteRef: string) {
    const out = await this.request<{ site?: unknown }>(`/v1/panes/webapps/${encodeURIComponent(siteRef)}`)
    return normalizeHostedWebApp(out.site ?? out)
  }

  async publishHostedWebApp(input: PublishWebAppInput) {
    const { idempotencyKey, ...body } = input
    const out = await this.request<{ replayed?: boolean; site?: unknown }>('/v1/panes/webapps', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body,
    })
    return { replayed: out.replayed === true, site: normalizeHostedWebApp(out.site ?? out) }
  }

  async updateHostedWebAppFeed(siteRef: string, dataFeed: Record<string, unknown>) {
    const out = await this.request<{ site?: unknown }>(
      `/v1/panes/webapps/${encodeURIComponent(siteRef)}/feed`,
      { method: 'POST', body: { data_feed: dataFeed } },
    )
    return normalizeHostedWebApp(out.site ?? out)
  }

  async archiveHostedWebApp(siteRef: string) {
    const out = await this.request<{ site?: unknown }>(`/v1/panes/webapps/${encodeURIComponent(siteRef)}`, {
      method: 'DELETE',
    })
    return normalizeHostedWebApp(out.site ?? out)
  }

  async listMediaJobs() {
    const out = await this.request<{ jobs?: unknown[] }>('/v1/media/jobs')
    return Array.isArray(out.jobs) ? out.jobs.map(normalizeMediaJob) : []
  }

  async getMediaJob(jobRef: string) {
    const out = await this.request<{ job?: unknown }>(`/v1/media/jobs/${encodeURIComponent(jobRef)}`)
    return normalizeMediaJob(out.job ?? out)
  }

  async submitMediaJob(input: SubmitMediaJobInput) {
    const { idempotencyKey, ...body } = input
    const out = await this.request<{ replayed?: boolean; job?: unknown; quote?: unknown }>('/v1/media/jobs', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body,
    })
    return {
      replayed: out.replayed === true,
      job: normalizeMediaJob(out.job ?? out),
      ...(out.quote ? { quote: normalizeCommerceQuote(out.quote) } : {}),
    }
  }

  async reconcileMediaJob(jobRef: string) {
    const out = await this.request<{ reconciled?: boolean; resolution?: string; job?: unknown }>(
      `/v1/media/jobs/${encodeURIComponent(jobRef)}/reconcile`,
      { method: 'POST', body: {} },
    )
    return {
      reconciled: out.reconciled === true,
      resolution: typeof out.resolution === 'string' ? out.resolution : 'still_running',
      job: normalizeMediaJob(out.job ?? out),
    }
  }

  async adoptMediaCandidate(jobRef: string, candidateId: string) {
    const out = await this.request<{ adopted_candidate?: Record<string, unknown>; job?: unknown }>(
      `/v1/media/jobs/${encodeURIComponent(jobRef)}/adopt`,
      { method: 'POST', body: { candidate_id: candidateId } },
    )
    const job = normalizeMediaJob(out.job ?? out)
    const cand = job.candidates.find((c) => c.candidate_id === candidateId) ?? {
      candidate_id: candidateId,
      index: 1,
      adopted: true,
    }
    return { adopted_candidate: cand, job }
  }

  async scenarioMatrix() {
    const out = await this.request<unknown>('/v1/scenarios/matrix')
    return normalizeScenarioMatrix(out)
  }

  async listCrewSessions(filter: { thread_kind?: 'bot' | 'team'; thread_ref?: string } = {}) {
    const out = await this.request<{ sessions?: unknown[] }>(
      `/v1/crews/sessions${qs({ thread_kind: filter.thread_kind, thread_ref: filter.thread_ref })}`,
    )
    return Array.isArray(out.sessions) ? out.sessions.map(normalizeCrewSession) : []
  }

  async getCrewSession(sessionRef: string) {
    const out = await this.request<{ session?: unknown }>(`/v1/crews/sessions/${encodeURIComponent(sessionRef)}`)
    return normalizeCrewSession(out.session ?? out)
  }

  async createCrewSession(input: CreateCrewSessionInput) {
    const out = await this.request<{ session?: unknown }>('/v1/crews/sessions', {
      method: 'POST',
      body: input,
    })
    return normalizeCrewSession(out.session ?? out)
  }

  async freezeCrewAnchor(sessionRef: string, anchorId: string, referenceUri: string) {
    const out = await this.request<{ session?: unknown }>(
      `/v1/crews/sessions/${encodeURIComponent(sessionRef)}/anchors/${encodeURIComponent(anchorId)}/freeze`,
      { method: 'POST', body: { reference_uri: referenceUri } },
    )
    return normalizeCrewSession(out.session ?? out)
  }

  async renderCrewBatch(
    sessionRef: string,
    opts: { lane?: LaresExecutionLane; confirmed?: boolean; idempotencyKey?: string } = {},
  ) {
    const { idempotencyKey, ...body } = opts
    const out = await this.request<{ session?: unknown }>(
      `/v1/crews/sessions/${encodeURIComponent(sessionRef)}/render-batch`,
      {
        method: 'POST',
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
        body,
      },
    )
    return normalizeCrewSession(out.session ?? out)
  }

  async rerollCrewShot(
    sessionRef: string,
    shotId: string,
    opts: { slot: LaresShotSlotKind; prompt_override?: string; dialogue_override?: string; confirmed?: boolean },
  ) {
    const out = await this.request<{ session?: unknown; media_job?: unknown }>(
      `/v1/crews/sessions/${encodeURIComponent(sessionRef)}/shots/${encodeURIComponent(shotId)}/reroll`,
      { method: 'POST', body: opts },
    )
    return {
      session: normalizeCrewSession(out.session ?? out),
      ...(out.media_job ? { media_job: normalizeMediaJob(out.media_job) } : {}),
    }
  }

  async entitlement() {
    const out = await this.request<unknown>('/v1/commerce/entitlement')
    return normalizeCommerceEntitlement(out)
  }

  async patchEntitlement(patch: { billing_mode?: LaresBillingMode; tier?: LaresCloudTier; topup_credits?: number }) {
    const out = await this.request<unknown>('/v1/commerce/entitlement', {
      method: 'PATCH',
      body: patch,
    })
    return normalizeCommerceEntitlement(out)
  }

  async verifyCommercePacks(input: VerifyCommercePacksInput) {
    const out = await this.request<{ verified?: unknown; pack_ids?: unknown; reason?: unknown }>('/v1/commerce/packs/verify', {
      method: 'POST',
      body: input,
    })
    return {
      verified: out.verified === true,
      pack_ids: Array.isArray(out.pack_ids) ? out.pack_ids.filter((id): id is string => typeof id === 'string') : [],
      ...(typeof out.reason === 'string' ? { reason: out.reason } : {}),
    }
  }

  async quote(input: {
    operation: LaresQuoteOperation
    lane?: LaresExecutionLane
    quality?: 'low' | 'medium' | 'high' | 'auto'
    duration_s?: 5 | 10 | 15
    resolution?: '720p' | '1080p'
  }) {
    const out = await this.request<unknown>('/v1/commerce/quote', {
      method: 'POST',
      body: input,
    })
    return normalizeCommerceQuote(out)
  }
}

export function createLaresV4Transport(opts: { baseUrl?: string } = {}): LaresV4Transport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpLaresV4Transport(baseUrl)
}
