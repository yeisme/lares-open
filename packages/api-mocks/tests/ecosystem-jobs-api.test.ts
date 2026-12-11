import { afterEach, describe, expect, test } from 'bun:test'
import { EcosystemJobsApiError, HttpEcosystemJobsTransport, type EcosystemJobUpdatedEvent } from '@pa/api-client'
import { MockEcosystemJobsTransport } from '@pa/api-mocks'

const original = globalThis.fetch
afterEach(() => { globalThis.fetch = original })

type Seen = { url: string; method: string; headers: Record<string, string>; body?: string }
/** 拦截 fetch：只回放预设响应，不访问任何网络。 */
function stubFetch(respond: (req: Seen) => Response): Seen[] {
  const seen: Seen[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init: RequestInit = {}) => {
    const req: Seen = { url: String(input), method: init.method ?? 'GET', headers: { ...(init.headers as Record<string, string>) }, body: init.body as string | undefined }
    seen.push(req)
    return respond(req)
  }, original)
  return seen
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const errorOf = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as EcosystemJobsApiError } throw new Error('expected rejection') }

describe('HttpEcosystemJobsTransport', () => {
  test('submit 携带 Idempotency-Key，固定 sonora/read，并 fail-closed 归一化响应', async () => {
    const seen = stubFetch(() => json(201, { replayed: false, job: { job_ref: 'ejob_1', status: 'weird', revision: -3, params: { query: 'q', n: 1 } } }))
    const out = await new HttpEcosystemJobsTransport().submitEcosystemJob({ params: { query: 'q' }, idempotencyKey: 'idem-1' })
    expect(seen[0]).toMatchObject({ url: '/v1/ecosystem/jobs', method: 'POST' })
    expect(seen[0]!.headers['Idempotency-Key']).toBe('idem-1')
    expect(JSON.parse(seen[0]!.body!)).toEqual({ delegator: 'sonora', kind: 'read', params: { query: 'q' } })
    expect(out.replayed).toBe(false)
    // 未知状态归一为 failed（不可执行），非法 revision 回落为 1，非字符串 params 整体丢弃
    expect(out.job).toMatchObject({ job_ref: 'ejob_1', status: 'failed', revision: 1, reconcile_required: false })
    expect(out.job.params).toBeUndefined()
  })

  test.each([
    [400, 'idempotency_key_required'],
    [404, 'not_found'],
    [409, 'idempotency_conflict'],
    [423, 'device_locked'],
  ])('HTTP %i 归一为稳定错误码 %s', async (status, code) => {
    stubFetch(() => json(status, { error: { code, message: `m-${code}` } }))
    const err = await errorOf(new HttpEcosystemJobsTransport().getEcosystemJob('ejob_x'))
    expect(err).toBeInstanceOf(EcosystemJobsApiError)
    expect({ status: err.status, code: err.code, message: err.message }).toEqual({ status, code, message: `m-${code}` })
  })

  test('无 envelope 的错误响应回落为 internal_error；网络失败为 network_unavailable', async () => {
    stubFetch(() => new Response('oops', { status: 502, statusText: 'Bad Gateway' }))
    expect(await errorOf(new HttpEcosystemJobsTransport().listEcosystemJobs())).toMatchObject({ status: 502, code: 'internal_error' })
    globalThis.fetch = Object.assign(() => Promise.reject(new TypeError('down')), original)
    expect(await errorOf(new HttpEcosystemJobsTransport().listEcosystemJobs())).toMatchObject({ status: 0, code: 'network_unavailable' })
  })

  test('unknown 只可对账：reconcile 走 /reconcile 且不重发 submit，transport 无 retry 方法', async () => {
    const seen = stubFetch((req) => req.url.endsWith('/reconcile')
      ? json(200, { reconciled: false, job: { job_ref: 'ejob_u', status: 'unknown', call_ref: 'call_1', revision: 2 } })
      : json(200, { jobs: [{ job_ref: 'ejob_u', status: 'unknown', revision: 2 }] }))
    const transport = new HttpEcosystemJobsTransport()
    const [job] = await transport.listEcosystemJobs()
    expect(job).toMatchObject({ status: 'unknown', reconcile_required: true })
    expect(transport.ecosystemJobAllowedActions(job!)).toEqual({ canReconcile: true, canResubmit: false })
    const out = await transport.reconcileEcosystemJob('ejob u')
    expect(seen[1]).toMatchObject({ url: '/v1/ecosystem/jobs/ejob%20u/reconcile', method: 'POST' })
    expect(JSON.parse(seen[1]!.body!)).toEqual({})
    expect(out).toMatchObject({ reconciled: false, resolution: 'still_unknown', job: { status: 'unknown', call_ref: 'call_1' } })
    expect(seen.filter((s) => s.method === 'POST' && s.url === '/v1/ecosystem/jobs')).toHaveLength(0)
    const methods = Object.getOwnPropertyNames(HttpEcosystemJobsTransport.prototype)
    expect(methods.filter((m) => /retry|resubmit/i.test(m))).toEqual([])
  })

  test('SSE 只投递 ecosystem.job.updated，并按事件 revision 归一化', async () => {
    const frames = [
      { event_type: 'media.job.updated', aggregate_ref: 'm', aggregate_revision: 1, data: {} },
      { event_type: 'ecosystem.job.updated', aggregate_ref: 'ejob_s', aggregate_revision: 3, data: { job_ref: 'ejob_s', status: 'succeeded', revision: 3, redacted_preview: '已保护（锁屏）' } },
    ].map((f) => `id: c\ndata: ${JSON.stringify(f)}\n\n`).join('')
    stubFetch(() => new Response(frames, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    const events: EcosystemJobUpdatedEvent[] = []
    const done = new Promise<void>((resolve) => {
      new HttpEcosystemJobsTransport().subscribeEcosystemJobs((e) => { events.push(e); resolve() })
    })
    await done
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ event_type: 'ecosystem.job.updated', job_ref: 'ejob_s', revision: 3, job: { status: 'succeeded', redacted_preview: '已保护（锁屏）' } })
    expect(events[0]!.job.query).toBeUndefined()
  })
})

describe('MockEcosystemJobsTransport', () => {
  test('locked fixture 只暴露 redacted_preview，不含 query/params', async () => {
    const [job] = await new MockEcosystemJobsTransport({ fixture: 'locked' }).listEcosystemJobs()
    expect(job).toMatchObject({ redacted_preview: '已保护（锁屏）' })
    expect(job!.query).toBeUndefined()
    expect(job!.params).toBeUndefined()
  })
})
