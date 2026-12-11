import { describe, expect, test } from 'bun:test'
import {
  ecosystemJobAllowedActions,
  normalizeEcosystemJob,
  normalizeEcosystemJobRequest,
} from '../src/ecosystem-job'

describe('ecosystem job contract', () => {
  test('unknown and reconcile-required are reconcile-only', () => {
    expect(ecosystemJobAllowedActions({ status: 'unknown', reconcile_required: true })).toEqual({ canReconcile: true, canResubmit: false })
    expect(ecosystemJobAllowedActions({ status: 'succeeded', reconcile_required: true })).toEqual({ canReconcile: true, canResubmit: false })
    expect(ecosystemJobAllowedActions({ status: 'failed', reconcile_required: false })).toEqual({ canReconcile: false, canResubmit: false })
  })

  test('normalizer fails closed and action is not downgraded to read', () => {
    expect(normalizeEcosystemJob({ status: 'not-a-status' }).status).toBe('failed')
    expect(normalizeEcosystemJobRequest({ delegator: 'sonora', kind: 'action', params: {} })).toBeNull()
    expect(normalizeEcosystemJobRequest({ delegator: 'other', kind: 'read', params: {} })).toBeNull()
    expect(normalizeEcosystemJobRequest({ delegator: 'sonora', kind: 'read', params: { query: 'q' } })).toEqual({ delegator: 'sonora', kind: 'read', params: { query: 'q' } })
  })

  test('settled states expose no action; unknown never becomes resubmittable', () => {
    for (const status of ['queued', 'running', 'succeeded', 'failed'] as const) {
      expect(ecosystemJobAllowedActions({ status, reconcile_required: false })).toEqual({ canReconcile: false, canResubmit: false })
    }
    const unknown = normalizeEcosystemJob({ job_ref: 'j', status: 'unknown', reconcile_required: false, call_ref: 'call_1' })
    expect(unknown).toMatchObject({ status: 'unknown', reconcile_required: true, call_ref: 'call_1' })
    expect(ecosystemJobAllowedActions(unknown).canResubmit).toBe(false)
  })

  test('normalizer drops malformed fields and pins schema/delegator/kind', () => {
    const job = normalizeEcosystemJob({ schema: 'x', delegator: 'other', kind: 'action', status: 'succeeded', revision: 1.5, params: { a: 1 }, data: ['x'], query: 7, redacted_preview: '已保护（锁屏）' })
    expect(job).toMatchObject({ schema: 'assistant.ecosystem_job.v1', delegator: 'sonora', kind: 'read', status: 'succeeded', revision: 1, redacted_preview: '已保护（锁屏）' })
    expect(job.params).toBeUndefined()
    expect(job.data).toBeUndefined()
    expect(job.query).toBeUndefined()
    expect(normalizeEcosystemJob(null)).toMatchObject({ status: 'failed', job_ref: '' })
    expect(normalizeEcosystemJobRequest({ delegator: 'sonora', kind: 'read', params: { query: 1 } })).toEqual({ delegator: 'sonora', kind: 'read', params: {} })
  })
})
