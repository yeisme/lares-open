import {
  ecosystemJobAllowedActions,
  normalizeEcosystemJob,
  type EcosystemJobAllowedActions,
  type EcosystemJobParams,
  type EcosystemJobView,
} from '@pa/contracts'
import { getDevUserRef } from './dev-user'

export interface SubmitEcosystemJobInput {
  params?: EcosystemJobParams
  idempotencyKey: string
}
export interface EcosystemJobUpdatedEvent {
  event_type: 'ecosystem.job.updated'
  job_ref: string
  revision: number
  job: EcosystemJobView
}

export class EcosystemJobsApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'EcosystemJobsApiError' }
}

export interface EcosystemJobsTransport {
  listEcosystemJobs(): Promise<EcosystemJobView[]>
  getEcosystemJob(jobRef: string): Promise<EcosystemJobView>
  submitEcosystemJob(input: SubmitEcosystemJobInput): Promise<{ replayed: boolean; job: EcosystemJobView }>
  reconcileEcosystemJob(jobRef: string, resolution?: 'succeeded' | 'denied'): Promise<{ reconciled: boolean; resolution: string; job: EcosystemJobView }>
  ecosystemJobAllowedActions(job: EcosystemJobView): EcosystemJobAllowedActions
  subscribeEcosystemJobs(onEvent: (event: EcosystemJobUpdatedEvent) => void, options?: { signal?: AbortSignal }): () => void
}

export class HttpEcosystemJobsTransport implements EcosystemJobsTransport {
  constructor(private readonly baseUrl = '') {}
  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'X-User-Ref': getDevUserRef(), ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
      })
    } catch { throw new EcosystemJobsApiError(0, 'network_unavailable', '控制面不可达。') }
    const raw = await response.json().catch(() => ({})) as { error?: { code?: string; message?: string }; [key: string]: unknown }
    if (!response.ok) throw new EcosystemJobsApiError(response.status, raw.error?.code ?? 'internal_error', raw.error?.message ?? response.statusText)
    return raw as T
  }
  async listEcosystemJobs() {
    const out = await this.request<{ jobs?: unknown[] }>('/v1/ecosystem/jobs')
    return Array.isArray(out.jobs) ? out.jobs.map(normalizeEcosystemJob) : []
  }
  async getEcosystemJob(jobRef: string) {
    const out = await this.request<{ job?: unknown }>(`/v1/ecosystem/jobs/${encodeURIComponent(jobRef)}`)
    return normalizeEcosystemJob(out.job ?? out)
  }
  async submitEcosystemJob(input: SubmitEcosystemJobInput) {
    const out = await this.request<{ replayed?: boolean; job?: unknown }>('/v1/ecosystem/jobs', { method: 'POST', headers: { 'Idempotency-Key': input.idempotencyKey }, body: JSON.stringify({ delegator: 'sonora', kind: 'read', params: input.params ?? {} }) })
    return { replayed: out.replayed === true, job: normalizeEcosystemJob(out.job ?? out) }
  }
  async reconcileEcosystemJob(jobRef: string, resolution?: 'succeeded' | 'denied') {
    const out = await this.request<{ reconciled?: boolean; resolution?: string; job?: unknown }>(`/v1/ecosystem/jobs/${encodeURIComponent(jobRef)}/reconcile`, { method: 'POST', body: JSON.stringify(resolution ? { resolution } : {}) })
    return { reconciled: out.reconciled === true, resolution: typeof out.resolution === 'string' ? out.resolution : 'still_unknown', job: normalizeEcosystemJob(out.job ?? out) }
  }
  ecosystemJobAllowedActions(job: EcosystemJobView) { return ecosystemJobAllowedActions(job) }
  subscribeEcosystemJobs(onEvent: (event: EcosystemJobUpdatedEvent) => void, options: { signal?: AbortSignal } = {}) {
    const controller = new AbortController()
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal
    void (async () => {
      try {
        const response = await fetch(`${this.baseUrl}/v1/ecosystem/jobs/events`, { credentials: 'same-origin', headers: { Accept: 'text/event-stream', 'X-User-Ref': getDevUserRef() }, signal })
        if (!response.ok || !response.body) return
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''
        while (!signal.aborted) {
          const part = await reader.read(); if (part.done) break
          buffer += decoder.decode(part.value, { stream: true })
          const chunks = buffer.split('\n\n'); buffer = chunks.pop() ?? ''
          for (const chunk of chunks) {
            const data = chunk.split('\n').find((line) => line.startsWith('data: '))?.slice(6)
            if (!data) continue
            const parsed = JSON.parse(data) as { event_type?: string; aggregate_ref?: string; aggregate_revision?: number; data?: unknown }
            if (parsed.event_type === 'ecosystem.job.updated') onEvent({ event_type: parsed.event_type, job_ref: parsed.aggregate_ref ?? '', revision: parsed.aggregate_revision ?? 0, job: normalizeEcosystemJob(parsed.data) })
          }
        }
      } catch { /* caller owns snapshot recovery */ }
    })()
    return () => controller.abort()
  }
}

export function ecosystemJobAllowedActionsFor(job: EcosystemJobView) { return ecosystemJobAllowedActions(job) }
export type { EcosystemJobAllowedActions } from '@pa/contracts'

export type { EcosystemJobParams } from '@pa/contracts'

export type { EcosystemJobView } from '@pa/contracts'

export function createEcosystemJobsTransport(opts: { baseUrl?: string } = {}): EcosystemJobsTransport {
  return new HttpEcosystemJobsTransport(opts.baseUrl)
}
