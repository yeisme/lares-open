import { ecosystemJobAllowedActions, type EcosystemJobView } from '@pa/contracts'
import { type SubmitEcosystemJobInput, type EcosystemJobUpdatedEvent, EcosystemJobsApiError, type EcosystemJobsTransport } from '@pa/api-client/ecosystem-jobs-api'

/** Explicit mock-only transport for browser tests and local demonstrations. */
export class MockEcosystemJobsTransport implements EcosystemJobsTransport {
  private readonly jobs: EcosystemJobView[] = []
  private readonly listeners = new Set<(event: EcosystemJobUpdatedEvent) => void>()
  private revision = 0

  constructor(options: { initialJobs?: EcosystemJobView[]; fixture?: 'unknown' | 'locked' } = {}) {
    this.jobs.push(...(options.initialJobs ?? []))
    const now = new Date().toISOString()
    if (options.fixture === 'unknown') {
      this.jobs.push({
        schema: 'assistant.ecosystem_job.v1', job_ref: 'ejob_mock_unknown', delegator: 'sonora', kind: 'read',
        status: 'unknown', reconcile_required: true, revision: 2, created_at: now, updated_at: now,
        query: 'sensitive fixture query', title: 'Unknown fixture', call_ref: 'call_mock_unknown',
      })
    }
    if (options.fixture === 'locked') {
      this.jobs.push({
        schema: 'assistant.ecosystem_job.v1', job_ref: 'ejob_mock_locked', delegator: 'sonora', kind: 'read',
        status: 'succeeded', reconcile_required: false, revision: 2, created_at: now, updated_at: now,
        redacted_preview: '已保护（锁屏）',
      })
    }
  }

  listEcosystemJobs() { return Promise.resolve(this.jobs.map((job) => ({ ...job, params: job.params ? { ...job.params } : undefined }))) }
  getEcosystemJob(jobRef: string) {
    const job = this.jobs.find((item) => item.job_ref === jobRef)
    return job ? Promise.resolve({ ...job }) : Promise.reject(new EcosystemJobsApiError(404, 'not_found', 'Job not found.'))
  }
  submitEcosystemJob(input: SubmitEcosystemJobInput) {
    const now = new Date().toISOString()
    const job: EcosystemJobView = {
      schema: 'assistant.ecosystem_job.v1', job_ref: `ejob_mock_${++this.revision}`, delegator: 'sonora', kind: 'read',
      status: 'succeeded', reconcile_required: false, revision: 1, created_at: now, updated_at: now,
      params: { ...(input.params ?? {}) }, query: input.params?.query, title: input.params?.title,
      artifact_ref: 'artifact_mock_sonora_01', receipt_ref: 'receipt_mock_sonora_01',
      data: { result: 'Mock Sonora read completed.' },
    }
    this.jobs.unshift(job)
    this.emit(job)
    return Promise.resolve({ replayed: false, job })
  }
  reconcileEcosystemJob(jobRef: string) {
    const job = this.jobs.find((item) => item.job_ref === jobRef)
    if (!job) return Promise.reject(new EcosystemJobsApiError(404, 'not_found', 'Job not found.'))
    return Promise.resolve({ reconciled: true, resolution: 'succeeded', job })
  }
  ecosystemJobAllowedActions(job: EcosystemJobView) { return ecosystemJobAllowedActions(job) }
  subscribeEcosystemJobs(onEvent: (event: EcosystemJobUpdatedEvent) => void, options: { signal?: AbortSignal } = {}) {
    this.listeners.add(onEvent)
    const remove = () => this.listeners.delete(onEvent)
    options.signal?.addEventListener('abort', remove, { once: true })
    return remove
  }
  private emit(job: EcosystemJobView) {
    const event = { event_type: 'ecosystem.job.updated' as const, job_ref: job.job_ref, revision: job.revision, job }
    for (const listener of this.listeners) listener(event)
  }
}
