import { afterEach, describe, expect, test } from 'bun:test'
import {
  AssetsHubApiError,
  HiringApiError,
  HttpAssetsHubTransport,
  HttpHiringTransport,
  isAssetsHubUnsupported,
  isHiringUnsupported,
} from '@pa/api-client'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

type SeenRequest = {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

function stubFetch(respond: (req: SeenRequest) => Response): SeenRequest[] {
  const seen: SeenRequest[] = []
  globalThis.fetch = Object.assign(async (input: string | URL | Request, init: RequestInit = {}) => {
    const req: SeenRequest = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body as string | undefined,
    }
    seen.push(req)
    return respond(req)
  }, originalFetch)
  return seen
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const errorOf = async <E>(p: Promise<unknown>): Promise<E> => {
  try {
    await p
  } catch (err) {
    return err as E
  }
  throw new Error('expected promise rejection')
}

describe('HttpHiringTransport', () => {
  test('forwards request URLs, methods, Idempotency-Key header, and decodes { items, total } envelopes', async () => {
    const seen = stubFetch((req) => {
      if (req.url === '/v1/hiring/roles?source=builtin') {
        return json(200, { items: [{ role_id: 'chief_of_staff', display_name: 'Chief of Staff' }], total: 1 })
      }
      if (req.url === '/v1/hiring/candidates' && req.method === 'GET') {
        return json(200, { items: [{ candidate_ref: 'cand_1', status: 'candidate' }], total: 1 })
      }
      if (req.url === '/v1/hiring/candidates' && req.method === 'POST') {
        return json(201, { candidate_ref: 'cand_1', status: 'candidate' })
      }
      if (req.url === '/v1/hiring/candidates/cand_1/trial') {
        return json(200, {
          candidate: { candidate_ref: 'cand_1', status: 'trial_passed' },
          receipt: { receipt_ref: 'tr_1', status: 'passed' },
        })
      }
      if (req.url === '/v1/hiring/candidates/cand_1/hire') {
        return json(200, {
          candidate: { candidate_ref: 'cand_1', status: 'hired', hired_bot_ref: 'bot_1' },
          employee: { bot_ref: 'bot_1', employee_status: 'active' },
          budget: { max_cost_usd: 25 },
        })
      }
      if (req.url === '/v1/org/chart') {
        return json(200, { schema: 'lares.org_chart.v1', roots: [], total: 0, has_cycles: false, generated_at: '2026-11-27T00:00:00Z' })
      }
      if (req.url === '/v1/org/bots/bot_1/reporting') {
        return json(200, { bot_ref: 'bot_1', manager_bot_ref: null, direct_reports: [] })
      }
      if (req.url === '/v1/org/bots/bot_1/performance?window_start=2026-11-01T00%3A00%3A00Z') {
        return json(200, { bot_ref: 'bot_1', verified_completions: 3, session_ended_only: 1 })
      }
      if (req.url === '/v1/org/chief-of-staff/plan') {
        return json(201, { plan_ref: 'plan_1', approval_digest: 'sha256:abc', status: 'pending_board_approval' })
      }
      if (req.url === '/v1/org/chief-of-staff/plans/plan_1/approve') {
        return json(200, {
          plan: { plan_ref: 'plan_1', status: 'approved' },
          created_routines: [{ routine_ref: 'rtn_1' }],
          created_playbooks: [{ playbook_id: 'pb_1' }],
        })
      }
      if (req.url === '/v1/byoa/adapters') {
        return json(200, { items: [{ adapter_ref: 'byoa_claude', kind: 'claude_code', status: 'ready' }], total: 1 })
      }
      if (req.url === '/v1/byoa/adapters/byoa_claude/probe') {
        return json(200, { adapter_ref: 'byoa_claude', kind: 'claude_code', status: 'ready', probed_at: '2026-11-27T00:00:00Z' })
      }
      return json(404, { error: { code: 'not_found', message: `Unexpected ${req.method} ${req.url}` } })
    })

    const api = new HttpHiringTransport()

    const roles = await api.listRoles({ source: 'builtin' })
    expect(roles).toEqual({ items: [{ role_id: 'chief_of_staff', display_name: 'Chief of Staff' }] as never, total: 1 })

    const cands = await api.listCandidates()
    expect(cands.total).toBe(1)

    const created = await api.createCandidate(
      {
        role_id: 'chief_of_staff',
        display_name: 'Cos',
        job_description: 'Coordinate operations',
      },
      { idempotencyKey: 'idem-cand-001' },
    )
    expect(created.candidate_ref).toBe('cand_1')
    const createReq = seen.find((r) => r.method === 'POST' && r.url === '/v1/hiring/candidates')!
    expect(createReq.headers['Idempotency-Key']).toBe('idem-cand-001')

    const trial = await api.runTrial('cand_1', { prompt: 'Summarize backlog', sandbox_mode: 'readonly' })
    expect(trial.candidate.status).toBe('trial_passed')
    expect(trial.receipt.status).toBe('passed')

    const hired = await api.hireCandidate('cand_1', { manager_bot_ref: null })
    expect(hired.candidate.status).toBe('hired')
    expect(hired.employee.bot_ref).toBe('bot_1')
    expect(hired.budget?.max_cost_usd).toBe(25)

    const chart = await api.getOrgChart()
    expect(chart.has_cycles).toBe(false)

    const reported = await api.updateReporting('bot_1', { manager_bot_ref: null })
    expect(reported.bot_ref).toBe('bot_1')
    expect(seen.some((r) => r.method === 'PATCH' && r.url === '/v1/org/bots/bot_1/reporting')).toBe(true)

    const perf = await api.getBotPerformance('bot_1', { window_start: '2026-11-01T00:00:00Z' })
    expect(perf.verified_completions).toBe(3)

    const plan = await api.createChiefOfStaffPlan({ objective: 'Launch v1' })
    expect(plan.plan_ref).toBe('plan_1')

    const approved = await api.approveChiefOfStaffPlan('plan_1', { approval_digest: 'sha256:abc' })
    expect(approved.plan.status).toBe('approved')
    expect(approved.created_routines).toHaveLength(1)
    expect(approved.created_playbooks).toHaveLength(1)
    const approveReq = seen.find((r) => r.url === '/v1/org/chief-of-staff/plans/plan_1/approve')!
    expect(JSON.parse(approveReq.body!)).toEqual({ approval_digest: 'sha256:abc' })

    const adapters = await api.listByoaAdapters()
    expect(adapters.total).toBe(1)

    const probed = await api.probeByoaAdapter('byoa_claude')
    expect(probed.status).toBe('ready')
  })

  test('fails closed on HTTP errors and network failures', async () => {
    stubFetch(() => json(503, { error: { code: 'feature_disabled', message: 'Hiring disabled' } }))
    const api = new HttpHiringTransport()
    const err503 = await errorOf<HiringApiError>(api.listRoles())
    expect(err503).toBeInstanceOf(HiringApiError)
    expect(err503.status).toBe(503)
    expect(err503.code).toBe('feature_disabled')
    expect(isHiringUnsupported(err503)).toBe(true)

    globalThis.fetch = Object.assign(() => Promise.reject(new TypeError('offline')), originalFetch)
    const errNet = await errorOf<HiringApiError>(api.getOrgChart())
    expect(errNet).toBeInstanceOf(HiringApiError)
    expect(errNet.status).toBe(0)
    expect(errNet.code).toBe('network_unavailable')
  })
})

describe('HttpAssetsHubTransport', () => {
  test('forwards request URLs, methods, query params, proposal_digest, and decodes { items, total } envelopes', async () => {
    const seen = stubFetch((req) => {
      if (req.url === '/v1/assets/summary') {
        return json(200, { schema: 'lares.asset_summary.v1', total_assets: 4, redacted_skipped_total: 2 })
      }
      if (req.url === '/v1/assets/records?domain=compute_node&limit=10&offset=0') {
        return json(200, { items: [{ asset_ref: 'ast_1', domain: 'compute_node' }], total: 1 })
      }
      if (req.url === '/v1/assets/collectors') {
        return json(200, { items: [{ collector_id: 'collector_fleet_compute', mode: 'readonly' }], total: 1 })
      }
      if (req.url === '/v1/assets/sync' && req.method === 'POST') {
        return json(200, { items: [{ collector_id: 'collector_fleet_compute', upserted_count: 1 }], total: 1 })
      }
      if (req.url === '/v1/assets/subscriptions' && req.method === 'GET') {
        return json(200, { items: [{ subscription_ref: 'sub_1', name: 'lares.dev' }], total: 1 })
      }
      if (req.url === '/v1/assets/subscriptions' && req.method === 'POST') {
        return json(201, { subscription_ref: 'sub_1', name: 'lares.dev', remind_days_before: 7 })
      }
      if (req.url === '/v1/assets/subscriptions/sub_1' && req.method === 'DELETE') {
        return json(200, { deleted: true, subscription_ref: 'sub_1' })
      }
      if (req.url === '/v1/steward/briefs?limit=5') {
        return json(200, { items: [{ brief_ref: 'brf_1', anomalies: [] }], total: 1 })
      }
      if (req.url === '/v1/steward/proposals?status=pending_approval') {
        return json(200, { items: [{ proposal_ref: 'prp_1', proposal_digest: 'sha256:xyz', status: 'pending_approval' }], total: 1 })
      }
      if (req.url === '/v1/steward/proposals/prp_1/decision' && req.method === 'POST') {
        return json(200, { proposal_ref: 'prp_1', status: 'executed', receipt_ref: 'rcpt_1' })
      }
      return json(404, { error: { code: 'not_found', message: `Unexpected ${req.method} ${req.url}` } })
    })

    const api = new HttpAssetsHubTransport()

    const summary = await api.getSummary()
    expect(summary.total_assets).toBe(4)

    const records = await api.listRecords({ domain: 'compute_node', limit: 10, offset: 0 })
    expect(records.total).toBe(1)

    const collectors = await api.listCollectors()
    expect(collectors.total).toBe(1)

    const synced = await api.syncAssets({ domain: 'compute_node' })
    expect(synced.total).toBe(1)

    const subs = await api.listSubscriptions()
    expect(subs.total).toBe(1)

    const createdSub = await api.createSubscription({
      name: 'lares.dev',
      category: 'domain',
      cost_amount: 18,
      currency: 'USD',
      billing_cycle: 'yearly',
      expires_at: '2026-12-31',
    })
    expect(createdSub.subscription_ref).toBe('sub_1')

    const deleted = await api.deleteSubscription('sub_1')
    expect(deleted.deleted).toBe(true)

    const briefs = await api.listBriefs({ limit: 5 })
    expect(briefs.total).toBe(1)

    const proposals = await api.listProposals({ status: 'pending_approval' })
    expect(proposals.total).toBe(1)

    const decided = await api.decideProposal('prp_1', {
      decision: 'approve',
      proposal_digest: 'sha256:xyz',
    })
    expect(decided.status).toBe('executed')
    const decideReq = seen.find((r) => r.url === '/v1/steward/proposals/prp_1/decision')!
    expect(JSON.parse(decideReq.body!)).toEqual({ decision: 'approve', proposal_digest: 'sha256:xyz' })
  })

  test('fails closed on HTTP 409 digest mismatch, 503 disabled, and network errors', async () => {
    stubFetch(() => json(409, { error: { code: 'approval_digest_mismatch', message: 'Digest mismatch' } }))
    const api = new HttpAssetsHubTransport()

    const err409 = await errorOf<AssetsHubApiError>(
      api.decideProposal('prp_1', { decision: 'approve', proposal_digest: 'sha256:bad' }),
    )
    expect(err409).toBeInstanceOf(AssetsHubApiError)
    expect(err409.status).toBe(409)
    expect(err409.code).toBe('approval_digest_mismatch')
    expect(isAssetsHubUnsupported(err409)).toBe(false)

    stubFetch(() => json(503, { error: { code: 'asset_hub_disabled', message: 'Disabled' } }))
    const err503 = await errorOf<AssetsHubApiError>(api.getSummary())
    expect(err503.status).toBe(503)
    expect(isAssetsHubUnsupported(err503)).toBe(true)

    globalThis.fetch = Object.assign(() => Promise.reject(new TypeError('offline')), originalFetch)
    const errNet = await errorOf<AssetsHubApiError>(api.listRecords())
    expect(errNet.status).toBe(0)
    expect(errNet.code).toBe('network_unavailable')
  })
})
