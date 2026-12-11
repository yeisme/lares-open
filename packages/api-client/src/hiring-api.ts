import { defaultBaseUrl } from './orchestration-http'
import type {
  BotPerformanceProjection,
  ByoaAdapterList,
  ByoaProbeResult,
  CandidateCreateInput,
  CandidateList,
  CandidateView,
  ChiefOfStaffPlanDraft,
  ChiefOfStaffPlanRequest,
  EmployeeStatusUpdate,
  HireRequest,
  OrgChartView,
  OrgNode,
  OrgReportingUpdate,
  ProposedBudget,
  RoleTemplateList,
  TrialReceipt,
  TrialRunRequest,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

/**
 * lares-hiring-org-v1 传输层（`/v1/hiring/*`、`/v1/org/*`、`/v1/byoa/*`）。
 * 严格 fail-closed：请求失败或后端不可用时抛 HiringApiError，绝不伪造成功响应。
 */
export class HiringApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'HiringApiError'
  }
}

export const isHiringUnsupported = (e: unknown): boolean =>
  e instanceof HiringApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 503 || e.status === 0)

export interface RoleTemplateQuery {
  source?: 'builtin' | 'community'
  tag?: string
}

export interface BotPerformanceQuery {
  window_start?: string
  window_end?: string
}

export interface TrialRunResult {
  candidate: CandidateView
  receipt: TrialReceipt
}

export interface HireCandidateResult {
  candidate: CandidateView
  employee: Record<string, unknown>
  budget?: ProposedBudget
}

export interface ChiefOfStaffPlanApprovalInput {
  approval_digest: string
}

export interface ChiefOfStaffPlanApprovalResult {
  plan: ChiefOfStaffPlanDraft
  created_routines: unknown[]
  created_playbooks: unknown[]
}

export interface HiringTransport {
  listRoles(q?: RoleTemplateQuery): Promise<RoleTemplateList>
  listCandidates(): Promise<CandidateList>
  getCandidate(ref: string): Promise<CandidateView>
  createCandidate(input: CandidateCreateInput, opts?: { idempotencyKey?: string }): Promise<CandidateView>
  runTrial(ref: string, input: TrialRunRequest): Promise<TrialRunResult>
  hireCandidate(ref: string, input?: HireRequest): Promise<HireCandidateResult>
  rejectCandidate(ref: string): Promise<CandidateView>
  getOrgChart(): Promise<OrgChartView>
  updateReporting(botRef: string, input: OrgReportingUpdate): Promise<OrgNode>
  getBotPerformance(botRef: string, q?: BotPerformanceQuery): Promise<BotPerformanceProjection>
  updateEmployeeStatus(botRef: string, input: EmployeeStatusUpdate): Promise<CandidateView>
  createChiefOfStaffPlan(input: ChiefOfStaffPlanRequest): Promise<ChiefOfStaffPlanDraft>
  approveChiefOfStaffPlan(planRef: string, input: ChiefOfStaffPlanApprovalInput): Promise<ChiefOfStaffPlanApprovalResult>
  rejectChiefOfStaffPlan(planRef: string): Promise<ChiefOfStaffPlanDraft>
  listByoaAdapters(): Promise<ByoaAdapterList>
  probeByoaAdapter(adapterRef: string): Promise<ByoaProbeResult>
}

const newIdempotencyKey = () => `ui-hiring-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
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

export class HttpHiringTransport implements HiringTransport {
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
      throw new HiringApiError(0, 'network_unavailable', '无法连接到控制面服务。')
    }

    const body = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; details?: Record<string, unknown> }
    }
    if (!res.ok) {
      throw new HiringApiError(
        res.status,
        body.error?.code ?? 'internal_error',
        body.error?.message ?? res.statusText ?? `HTTP ${res.status}`,
        body.error?.details,
      )
    }
    return body as T
  }

  async listRoles(q: RoleTemplateQuery = {}): Promise<RoleTemplateList> {
    const qs = toQueryString({ source: q.source, tag: q.tag })
    return decodeListEnvelope(await this.call(`/v1/hiring/roles${qs}`))
  }

  async listCandidates(): Promise<CandidateList> {
    return decodeListEnvelope(await this.call('/v1/hiring/candidates'))
  }

  getCandidate(ref: string): Promise<CandidateView> {
    return this.call<CandidateView>(`/v1/hiring/candidates/${enc(ref)}`)
  }

  createCandidate(input: CandidateCreateInput, opts: { idempotencyKey?: string } = {}): Promise<CandidateView> {
    return this.call<CandidateView>('/v1/hiring/candidates', {
      method: 'POST',
      body: input,
      idempotencyKey: opts.idempotencyKey,
    })
  }

  runTrial(ref: string, input: TrialRunRequest): Promise<TrialRunResult> {
    return this.call<TrialRunResult>(`/v1/hiring/candidates/${enc(ref)}/trial`, {
      method: 'POST',
      body: input,
    })
  }

  hireCandidate(ref: string, input: HireRequest = {}): Promise<HireCandidateResult> {
    return this.call<HireCandidateResult>(`/v1/hiring/candidates/${enc(ref)}/hire`, {
      method: 'POST',
      body: input,
    })
  }

  rejectCandidate(ref: string): Promise<CandidateView> {
    return this.call<CandidateView>(`/v1/hiring/candidates/${enc(ref)}/reject`, {
      method: 'POST',
      body: {},
    })
  }

  getOrgChart(): Promise<OrgChartView> {
    return this.call<OrgChartView>('/v1/org/chart')
  }

  updateReporting(botRef: string, input: OrgReportingUpdate): Promise<OrgNode> {
    return this.call<OrgNode>(`/v1/org/bots/${enc(botRef)}/reporting`, {
      method: 'PATCH',
      body: input,
    })
  }

  getBotPerformance(botRef: string, q: BotPerformanceQuery = {}): Promise<BotPerformanceProjection> {
    const qs = toQueryString({ window_start: q.window_start, window_end: q.window_end })
    return this.call<BotPerformanceProjection>(`/v1/org/bots/${enc(botRef)}/performance${qs}`)
  }

  updateEmployeeStatus(botRef: string, input: EmployeeStatusUpdate): Promise<CandidateView> {
    return this.call<CandidateView>(`/v1/org/bots/${enc(botRef)}/status`, {
      method: 'PATCH',
      body: input,
    })
  }

  createChiefOfStaffPlan(input: ChiefOfStaffPlanRequest): Promise<ChiefOfStaffPlanDraft> {
    return this.call<ChiefOfStaffPlanDraft>('/v1/org/chief-of-staff/plan', {
      method: 'POST',
      body: input,
    })
  }

  approveChiefOfStaffPlan(
    planRef: string,
    input: ChiefOfStaffPlanApprovalInput,
  ): Promise<ChiefOfStaffPlanApprovalResult> {
    return this.call<ChiefOfStaffPlanApprovalResult>(`/v1/org/chief-of-staff/plans/${enc(planRef)}/approve`, {
      method: 'POST',
      body: input,
    })
  }

  rejectChiefOfStaffPlan(planRef: string): Promise<ChiefOfStaffPlanDraft> {
    return this.call<ChiefOfStaffPlanDraft>(`/v1/org/chief-of-staff/plans/${enc(planRef)}/reject`, {
      method: 'POST',
      body: {},
    })
  }

  async listByoaAdapters(): Promise<ByoaAdapterList> {
    return decodeListEnvelope(await this.call('/v1/byoa/adapters'))
  }

  probeByoaAdapter(adapterRef: string): Promise<ByoaProbeResult> {
    return this.call<ByoaProbeResult>(`/v1/byoa/adapters/${enc(adapterRef)}/probe`, {
      method: 'POST',
      body: {},
    })
  }
}

export function createHiringTransport(opts: { baseUrl?: string } = {}): HiringTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpHiringTransport(baseUrl)
}
