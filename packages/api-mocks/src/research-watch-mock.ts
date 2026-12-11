import {
  computeWeightedOpportunityScore,
  DEFAULT_OPPORTUNITY_DIMENSIONS,
  type OpportunityCandidate,
  type OpportunityMatrix,
  type OpportunityMatrixRequest,
  OpportunityMatrixRequestSchema,
  RESEARCH_API as research,
  ResearchBatchIngestRequestSchema,
  type ResearchBundle,
  type ResearchSourceItem,
  type VentureLaunchPreview,
  VentureLaunchPreviewRequestSchema,
  type VentureLaunchReceipt,
  VentureLaunchRequestSchema,
  VENTURES_API as ventures,
  type WatchCheckReceipt,
  WATCHERS_API as watches,
  type WatchRule,
  type WatchRuleCreateInput,
  WatchRuleCreateInputSchema,
} from '@pa/contracts'
import { isMockRequested } from '@pa/api-client/mock-mode'

const at = '2026-12-01T12:00:00.000Z'
const fixtures = [
  ['ollama/ollama', 'Private inference for small businesses', 'Go', 115000],
  ['langgenius/dify', 'Client support workflow prototypes', 'TypeScript', 83000],
  ['n8n-io/n8n', 'Workflow implementation services', 'TypeScript', 71000],
  ['open-webui/open-webui', 'Self-hosted team chat setup', 'Python', 67000],
  ['microsoft/graphrag', 'Searchable client knowledge bases', 'Python', 21000],
  ['comfyanonymous/ComfyUI', 'Product photography workflow templates', 'Python', 63000],
  ['ggerganov/whisper.cpp', 'Offline transcription for interviews', 'C++', 37000],
  ['qdrant/qdrant', 'Search for specialist catalogs', 'Rust', 22000],
] as const
const id = (prefix: string) => prefix + '_mock_' + crypto.randomUUID()
function bundle(owner: string, urls: string[], title = 'AI side-hustle research'): ResearchBundle {
  const items: ResearchSourceItem[] = urls.map((url, i) => {
    const known = fixtures.find((f) => url.toLowerCase() === 'https://github.com/' + f[0].toLowerCase())
    return {
      source_id: 'src_' + i,
      url,
      canonical_url: url,
      kind: known ? 'github_repo' : 'web_page',
      status: known ? 'ok' : 'failed',
      title: known?.[0] ?? url,
      summary: known?.[1] ?? 'Source unavailable in the demo fixture.',
      fetched_at: at,
      ...(known &&
        {
          github_meta: {
            full_name: known[0],
            stars: known[3],
            forks: Math.floor(known[3] / 11),
            language: known[2],
            topics: ['ai'],
            pushed_at: at,
          },
        }),
    }
  })
  const ok = items.filter((i) => i.status === 'ok').length
  return {
    schema: 'lares.research_bundle.v1',
    owner_ref: owner,
    bundle_ref: id('bundle'),
    title,
    items,
    deep_mode_used: false,
    total_urls: items.length,
    ok_count: ok,
    blocked_or_failed_count: items.length - ok,
    created_at: at,
    artifact_ref: id('art'),
  }
}
function matrix(b: ResearchBundle, request: OpportunityMatrixRequest): OpportunityMatrix {
  const dimensions = [...(request.dimensions ?? DEFAULT_OPPORTUNITY_DIMENSIONS)]
  const candidates: OpportunityCandidate[] = b.items.filter((s) => s.status === 'ok').map(
    (s, i): OpportunityCandidate => {
      const scores = Object.fromEntries(dimensions.map((d, j) => [d.key, 3 + ((i + j) % 3)]))
      return {
        candidate_id: s.source_id,
        rank: i + 1,
        title: s.title,
        tagline: s.summary,
        category: 'AI services',
        scores,
        weighted_score: computeWeightedOpportunityScore(
          Object.fromEntries(dimensions.map((d) => [d.key, d.higher_is_better ? scores[d.key] : 6 - scores[d.key]!])),
          dimensions,
        ),
        confidence: 0.7,
        recommended_for_solo: true,
        rationale: 'Demo assessment of ' + s.summary + '.',
        risks: ['Verify the commercial license and find a paying customer.'],
        source_urls: [s.url],
        github_stars: s.github_meta?.stars,
        execution_plan: {
          goal_title: 'Pilot ' + s.summary,
          goal_criteria: 'One documented customer trial.',
          suggested_bot_name: s.title.split('/')[1] + ' scout',
          suggested_bot_role: 'Research customer demand',
          suggested_team_name: s.title + ' pilot',
          milestones: [
            {
              title: 'Interview one prospect',
              description: 'Identify a buyer for ' + s.summary,
              acceptance_criteria: 'Save the interview notes.',
            },
            {
              title: 'Ship a pilot',
              description: 'Test the workflow with the prospect.',
              acceptance_criteria: 'Record the outcome.',
            },
          ],
          suggested_watch: {
            kind: 'github_release',
            display_name: s.title + ' releases',
            url: s.url,
            interval_minutes: 60,
            condition: { operator: 'changed' },
            on_change: { notify_channels: [] },
          },
        },
      }
    },
  ).sort((a, b) => b.weighted_score - a.weighted_score)
  candidates.forEach((c, i) => {
    c.rank = i + 1
  })
  return {
    schema: 'lares.opportunity_matrix.v1',
    owner_ref: b.owner_ref,
    matrix_ref: id('matrix'),
    bundle_ref: b.bundle_ref,
    title: request.title ?? b.title,
    prompt: request.prompt ?? 'Find a viable AI side hustle.',
    scoring_engine: 'heuristic_fallback',
    dimensions,
    candidates,
    top_pick_ids: candidates.slice(0, request.top_k ?? 3).map((c) => c.candidate_id),
    estimated_input_tokens: 0,
    estimated_output_tokens: 0,
    personalized_with_memory: false,
    deep_mode_used: false,
    created_at: at,
    artifact_ref: id('art'),
  }
}
function rule(owner: string, v: WatchRuleCreateInput): WatchRule {
  return {
    ...v,
    schema: 'lares.watch_rule.v1',
    watch_ref: id('watch'),
    owner_ref: owner,
    state: 'active',
    tags: v.tags ?? [],
    cooldown_minutes: v.cooldown_minutes ?? 30,
    max_checks_per_hour: v.max_checks_per_hour ?? 6,
    trigger_count: 0,
    zero_llm_unchanged_count: 0,
    revision: 1,
    created_at: at,
    updated_at: at,
    next_check_at: at,
  }
}
function initial(owner: string) {
  const first = bundle(owner, fixtures.map((f) => 'https://github.com/' + f[0])),
    ranked = matrix(first, { bundle_ref: first.bundle_ref })
  const seeds = [
    { kind: 'github_release', display_name: 'Ollama releases', url: 'https://github.com/ollama/ollama' },
    { kind: 'rss_feed', display_name: 'Remote engineering roles', url: 'https://weworkremotely.com/remote-jobs.rss' },
    {
      kind: 'json_threshold',
      display_name: 'GPU rental price',
      url: 'https://example.com/gpu-prices.json',
      condition: { operator: 'lt', json_path: 'hourly_usd', threshold: 1 },
    },
  ].map((v) => rule(owner, WatchRuleCreateInputSchema.parse(v)))
  return {
    bundles: new Map([[first.bundle_ref, first]]),
    matrices: new Map([[ranked.matrix_ref, ranked]]),
    rules: new Map(seeds.map((w) => [w.watch_ref, w])),
    receipts: new Map<string, WatchCheckReceipt[]>(),
    launches: new Map<string, VentureLaunchReceipt>(),
  }
}
const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code.replaceAll('_', ' ') } }, { status })
const list = <T>(rows: Iterable<T>) => {
  const items = [...rows].reverse()
  return { items, total: items.length }
}
const sourceUrls = (v: { urls?: string[]; raw_text?: string }) =>
  [...new Set([...(v.urls ?? []), ...(v.raw_text?.match(/https?:\/\/[^\s<>]+/g) ?? [])])].slice(0, 20)

export function createResearchWatchMock(search?: string) {
  const owners = new Map<string, ReturnType<typeof initial>>()
  const replays = new Map<string, { digest: string; value: unknown }>()
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | undefined> => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost')
    if (
      !isMockRequested(search ?? (url.searchParams.has('mode') ? url.search : undefined)) ||
      !/^\/v1\/(?:research|watchers|ventures)(?:\/|$)/.test(url.pathname)
    ) return
    const req = new Request(input instanceof Request ? input : url, init),
      owner = req.headers.get('x-user-ref') ?? 'mock',
      path = url.pathname
    let state = owners.get(owner)
    if (!state) {
      state = initial(owner)
      owners.set(owner, state)
    }
    const parts = path.split('/').slice(3).map(decodeURIComponent)
    const target = state.rules.get(parts[0] ?? '')
    if (req.method === 'GET') {
      if (path === research.matrices) return Response.json(list(state.matrices.values()))
      if (path.startsWith(research.matrices + '/') && parts.length === 2) {
        const item = state.matrices.get(parts[1]!)
        return item ? Response.json(item) : error(404, 'matrix_not_found')
      }
      if (path === ventures.list) return Response.json(list(state.launches.values()))
      if (path === watches.list) return Response.json(list(state.rules.values()))
      if (path.startsWith(watches.list + '/') && target) {
        if (parts.length === 1) return Response.json(target)
        if (parts.length === 2 && parts[1] === 'receipts') {
          return Response.json(list(state.receipts.get(target.watch_ref) ?? []))
        }
      }
      return error(404, 'not_found')
    }
    const raw = req.method === 'DELETE' ? {} : await req.json().catch(() => null)
    const key = req.headers.get('idempotency-key')
    const previewOnly = path === ventures.preview && req.method === 'POST'
    if (!key && !previewOnly) return error(400, 'idempotency_key_required')
    const scope = JSON.stringify([owner, req.method, path, key]), digest = JSON.stringify(raw)
    const replay = replays.get(scope)
    if (replay) return replay.digest === digest ? Response.json(replay.value) : error(409, 'idempotency_conflict')
    let value: unknown
    if (req.method === 'POST' && path === research.batchIngest) {
      const v = ResearchBatchIngestRequestSchema.safeParse(raw)
      if (!v.success || !sourceUrls(v.data).length) return error(400, 'invalid_argument')
      const b = bundle(owner, sourceUrls(v.data), v.data.title)
      state.bundles.set(b.bundle_ref, b)
      value = b
    } else if (req.method === 'POST' && path === research.opportunityMatrix) {
      const v = OpportunityMatrixRequestSchema.safeParse(raw)
      if (!v.success) return error(400, 'invalid_argument')
      const b = v.data.bundle_ref
        ? state.bundles.get(v.data.bundle_ref)
        : bundle(owner, sourceUrls(v.data), v.data.title)
      if (!b) return error(404, 'bundle_not_found')
      state.bundles.set(b.bundle_ref, b)
      const m = matrix(b, v.data)
      state.matrices.set(m.matrix_ref, m)
      value = m
    } else if (req.method === 'POST' && path === watches.list) {
      const v = WatchRuleCreateInputSchema.safeParse(raw)
      if (!v.success) return error(400, 'invalid_argument')
      const w = rule(owner, v.data)
      state.rules.set(w.watch_ref, w)
      value = w
    } else if (path.startsWith(watches.list + '/') && target) {
      if (req.method === 'PATCH' && parts.length === 1) {
        if (
          !raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length ||
          Object.keys(raw).some((k) => !Object.hasOwn(WatchRuleCreateInputSchema.shape, k))
        ) return error(400, 'invalid_argument')
        const patch = WatchRuleCreateInputSchema.safeParse({ ...target, ...raw })
        if (!patch.success) return error(400, 'invalid_argument')
        if (
          target.kind !== patch.data.kind || target.url !== patch.data.url ||
          JSON.stringify(target.condition) !== JSON.stringify(patch.data.condition)
        ) {
          target.last_hash = null
          target.last_etag = null
          target.last_value = null
          target.last_triggered_at = null
        }
        Object.assign(target, patch.data)
        target.revision++
        target.updated_at = new Date().toISOString()
        target.next_check_at = target.state === 'active' ? target.updated_at : null
        value = target
      } else if (req.method === 'DELETE' && parts.length === 1) {
        state.rules.delete(target.watch_ref)
        state.receipts.delete(target.watch_ref)
        value = { deleted: true, watch_ref: target.watch_ref }
      } else if (req.method === 'POST' && parts.length === 2 && parts[1] === 'toggle') {
        if (raw?.state !== undefined && raw.state !== 'active' && raw.state !== 'paused') {
          return error(400, 'invalid_argument')
        }
        if (raw?.state !== target.state) {
          target.state = raw?.state ?? (target.state === 'active' ? 'paused' : 'active')
          target.revision++
          target.updated_at = new Date().toISOString()
          target.next_check_at = target.state === 'active' ? target.updated_at : null
        }
        value = target
      } else if (req.method === 'POST' && parts.length === 2 && parts[1] === 'check') {
        if (target.state !== 'active') return error(409, 'watch_unavailable')
        const r: WatchCheckReceipt = {
          schema: 'lares.watch_check_receipt.v1',
          check_ref: id('check'),
          watch_ref: target.watch_ref,
          status: 'unchanged',
          llm_tokens_used: 0,
          diff_summary: 'No changes in the demo fixture.',
          actions_dispatched: [],
          checked_at: new Date().toISOString(),
        }
        target.zero_llm_unchanged_count++
        target.revision++
        target.last_receipt = r
        target.last_checked_at = r.checked_at
        target.updated_at = r.checked_at
        state.receipts.set(target.watch_ref, [...(state.receipts.get(target.watch_ref) ?? []), r])
        value = r
      } else return error(404, 'not_found')
    } else if (req.method === 'POST' && (previewOnly || path === ventures.launch)) {
      const v = VentureLaunchPreviewRequestSchema.safeParse(raw)
      if (!v.success) return error(400, 'invalid_argument')
      const candidate = state.matrices.get(v.data.matrix_ref)?.candidates.find((c) =>
        c.candidate_id === v.data.candidate_id
      )
      if (!candidate) return error(404, 'candidate_not_found')
      const plan = candidate.execution_plan, watch = v.data.create_watch === false ? undefined : plan.suggested_watch
      const team = v.data.create_team === false ? undefined : plan.suggested_team_name
      const signature = JSON.stringify([
        owner,
        v.data.matrix_ref,
        candidate.candidate_id,
        team,
        watch,
        v.data.notify_channels ?? [],
        plan,
      ])
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature))
      const approval_digest = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
      const preview: VentureLaunchPreview = {
        schema: 'lares.venture_launch_preview.v1',
        matrix_ref: v.data.matrix_ref,
        candidate_id: candidate.candidate_id,
        candidate_title: candidate.title,
        goal_title: plan.goal_title,
        goal_criteria: plan.goal_criteria,
        task_titles: plan.milestones.map((m) => m.title),
        bot_name: plan.suggested_bot_name,
        team_name: team,
        watch_preview: watch,
        approval_digest,
        summary: plan.goal_title,
      }
      if (previewOnly) return Response.json(preview)
      const launch = VentureLaunchRequestSchema.safeParse(raw)
      if (!launch.success) return error(400, 'invalid_argument')
      if (!launch.data.confirmed) return error(403, 'confirmation_required')
      if (launch.data.approval_digest && launch.data.approval_digest !== approval_digest) {
        return error(409, 'stale_preview')
      }
      const concurrent = replays.get(scope)
      if (concurrent) {
        return concurrent.digest === digest ? Response.json(concurrent.value) : error(409, 'idempotency_conflict')
      }
      const w = watch
        ? rule(owner, {
          ...watch,
          on_change: { ...watch.on_change, notify_channels: v.data.notify_channels ?? watch.on_change.notify_channels },
        })
        : undefined
      if (w) state.rules.set(w.watch_ref, w)
      const r: VentureLaunchReceipt = {
        schema: 'lares.venture_launch_receipt.v1',
        owner_ref: owner,
        venture_ref: id('venture'),
        matrix_ref: v.data.matrix_ref,
        candidate_id: candidate.candidate_id,
        candidate_title: candidate.title,
        goal_ref: id('goal'),
        bot_ref: id('bot'),
        todo_refs: plan.milestones.map(() => id('todo')),
        team_ref: team ? id('team') : undefined,
        watch_refs: w ? [w.watch_ref] : [],
        routine_refs: [],
        artifact_ref: id('art'),
        launched_at: new Date().toISOString(),
        idempotency_key: key!,
      }
      state.launches.set(r.venture_ref, r)
      value = r
    } else return error(404, 'not_found')
    replays.set(scope, { digest, value: structuredClone(value) })
    return Response.json(value)
  }
}
