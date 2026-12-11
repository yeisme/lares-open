import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { ControlPlane } from '../core.js'
import { createHttpHandler } from '../http/server.js'
import { memoryFor } from '../memory/memory-service.js'
import { extractCanonicalUrls, type ResearchOptions, runBatchIngest } from './batch-ingest.js'
import { runOpportunityMatrix } from './opportunity-matrix.js'
import { githubRepoInspect, rssFeedInspect, webFetchSafe, webSearchOptional } from './fetcher.js'
import {
  OpportunityMatrixSchema,
  ResearchBundleSchema,
} from '../../../packages/contracts/src/research-watch-venture.js'

const options: ResearchOptions = { lookupFn: async () => [{ address: '1.1.1.1', family: 4 }], env: {} }
const owner = 'research-test'
let control: ControlPlane
beforeEach(() => {
  control = new ControlPlane()
})
afterEach(() => control.dispose())

test('canonical URLs dedupe fragments and trackers, recognize feeds, datasets and repositories, and cap the batch', () => {
  const urls = extractCanonicalUrls(
    'A https://github.com/OpenAI/Whisper.git/ and https://github.com/openai/whisper#latest. (https://example.com/feed.xml) https://example.com/users.csv?utm_source=mail',
  )
  expect(urls).toEqual([{ url: 'https://github.com/openai/whisper', kind: 'github_repo' }, {
    url: 'https://example.com/feed.xml',
    kind: 'rss_feed',
  }, { url: 'https://example.com/users.csv', kind: 'dataset' }])
  expect(extractCanonicalUrls(urls.map((u) => u.url).join(' '), 2)).toHaveLength(2)
})

test('pinned transport rejects blocked DNS and redirects, limits bytes and never follows challenges', async () => {
  let sends = 0
  const redirect = {
    ...options,
    fetchImpl: async () => {
      sends++
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })
    },
  }
  expect((await webFetchSafe('https://example.org', redirect)).status).toBe('blocked_ssrf')
  expect(sends).toBe(1)
  expect(
    (await webFetchSafe('https://example.org', {
      ...redirect,
      lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
    })).status,
  ).toBe('blocked_ssrf')
  expect(sends).toBe(1)
  for (
    const response of [
      new Response('verify you are human'),
      new Response('cf-challenge'),
      new Response(null, { status: 403 }),
      new Response(null, { status: 401 }),
    ]
  ) {
    expect(await webFetchSafe('https://example.org', { ...options, fetchImpl: async () => response })).toMatchObject({
      status: 'auth_or_challenge_required',
      guidance: expect.stringContaining('authorized API'),
    })
  }
  expect(
    await webFetchSafe('https://example.org', {
      ...options,
      fetchImpl: async () => new Response('a'.repeat(256 * 1024 + 1)),
    }),
  ).toMatchObject({ status: 'failed', error_code: 'response_too_large' })
  expect(
    await webFetchSafe('https://example.org', {
      ...options,
      fetchImpl: async () =>
        new Response(
          '<head><title>Title</title></head><nav>noise</nav><h2>Intro</h2><style>css</style><script>js</script><p>Hello &amp; goodbye</p>',
        ),
    }),
  ).toMatchObject({ title: 'Title', markdown: '## Intro\nHello & goodbye' })
})

test('GitHub reads metadata, bounded README and latest release; credentials stay on the API origin', async () => {
  const calls: string[] = []
  const opts: ResearchOptions = {
    ...options,
    env: { GITHUB_TOKEN: 'unit-test' },
    fetchImpl: async (url, init) => {
      const path = new URL(String(url)).pathname
      calls.push(path)
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer unit-test')
      return Response.json(
        path.endsWith('/readme')
          ? { content: Buffer.from('a'.repeat(9000)).toString('base64') }
          : path.endsWith('/latest')
          ? { tag_name: 'v2' }
          : { full_name: 'org/repo', stargazers_count: 67, forks_count: 2, license: { spdx_id: 'MIT' } },
      )
    },
  }
  const result = await githubRepoInspect('https://github.com/org/repo', opts)
  expect(result).toMatchObject({
    status: 'ok',
    github_meta: { stars: 67, license: 'MIT', latest_release: { tag_name: 'v2' } },
  })
  if (result.status !== 'ok') throw new Error(result.error_code)
  expect(result.readme.length).toBe(8192)
  expect(calls).toHaveLength(3)
  expect(
    (await githubRepoInspect('https://github.com/org/repo', {
      ...options,
      fetchImpl: async () => new Response('rate limit exceeded', { status: 403 }),
    })).status,
  ).toBe('rate_limited')
  let moved = 0
  expect(
    (await githubRepoInspect('https://github.com/org/repo', {
      ...opts,
      fetchImpl: async () => {
        moved++
        return Response.redirect('https://example.org')
      },
    })).status,
  ).toBe('failed')
  expect(moved).toBe(1)
})

test('RSS and Atom normalize links, dates and summaries with a 25 entry limit; search fails closed unless configured', async () => {
  const rss = '<rss><channel><title>Feed</title>' +
    Array(30).fill(
      '<item><title>Hello</title><link>/a</link><pubDate>today</pubDate><description><![CDATA[<b>News</b>]]></description></item>',
    ).join('') + '</channel></rss>'
  const feed = await rssFeedInspect('https://example.org/rss', { ...options, fetchImpl: async () => new Response(rss) })
  if (feed.status !== 'ok') throw new Error(feed.error_code)
  expect(feed.items).toHaveLength(25)
  expect(feed.items?.[0]).toMatchObject({ link: 'https://example.org/a', summary: 'News', pubDate: 'today' })
  const atom = await rssFeedInspect('https://example.org/atom', {
    ...options,
    fetchImpl: async () =>
      new Response('<feed><entry><title>A</title><link href="/b"/><id>id</id><updated>now</updated></entry></feed>'),
  })
  if (atom.status !== 'ok') throw new Error(atom.error_code)
  expect(atom.items[0]).toMatchObject({ link: 'https://example.org/b', guid: 'id', pubDate: 'now' })
  expect((await webSearchOptional('query', options)).status).toBe('search_provider_unconfigured')
  for (
    const env of [{ TAVILY_API_KEY: 'unit' }, { FIRECRAWL_API_KEY: 'unit' }, { BRAVE_API_KEY: 'unit' }, {
      SEARXNG_URL: 'https://search.example',
    }]
  ) {
    const result = await webSearchOptional('query', {
      ...options,
      env,
      fetchImpl: async () => Response.json({ results: [{ title: 'Source', url: 'https://example.org' }] }),
    })
    if (!('results' in result)) throw new Error('No search result')
    expect(result.results).toHaveLength(1)
  }
})

test('ingest isolates individual failures, limits concurrency, and persists private Markdown evidence', async () => {
  let pending = 0, peak = 0
  const urls = Array.from({ length: 9 }, (_, i) => 'https://example.org/' + i)
  const bundle = ResearchBundleSchema.parse(
    await runBatchIngest(control, owner, { urls }, {
      ...options,
      fetchImpl: async (url) => {
        peak = Math.max(peak, ++pending)
        await Bun.sleep(8)
        pending--
        return String(url).endsWith('/3') ? new Response('captcha') : new Response('Sample evidence')
      },
    }),
  )
  expect(peak).toBe(4)
  expect(bundle).toMatchObject({ total_urls: 9, ok_count: 8, blocked_or_failed_count: 1 })
  expect(control.artifacts.require(owner, bundle.artifact_ref!)).toMatchObject({
    sensitivity: 'private',
    kind: 'markdown',
  })
  expect(
    await runOpportunityMatrix(control, owner, { bundle_ref: bundle.bundle_ref, top_k: 2, incognito: true }, options),
  ).toMatchObject({
    scoring_engine: 'heuristic_fallback',
    estimated_input_tokens: 0,
    estimated_output_tokens: 0,
    top_pick_ids: expect.any(Array),
  })
  await expect(runOpportunityMatrix(control, 'other', { bundle_ref: bundle.bundle_ref }, options)).rejects
    .toMatchObject({ status: 404 })
})

test('Gemini ranks the entire rubric in one call; incognito never accesses user_core', async () => {
  const mem = spyOn(memoryFor(control), 'buildCorePromptContext').mockReturnValue('prefers Rust tooling')
  const passes: string[] = []
  try {
    const modelFetch = (async (_url: unknown, init: RequestInit) => {
      const data = JSON.parse(String(init.body))
      passes.push(JSON.stringify(data.input))
      expect(Object.keys(data.questions)).toHaveLength(10)
      return Response.json({
        results: Object.fromEntries(
          Object.entries(data.questions).map(([key, q]) => [
            key,
            (q as { type: string }).type === 'score'
              ? { score: key.startsWith('s1') ? 5 : 1, confidence: 1, probabilities: { 5: 1 } }
              : { noul: 0.9, confidence: 0.9 },
          ]),
        ),
        usageMetadata: { promptTokenCount: 221, candidatesTokenCount: 0 },
      })
    }) as typeof fetch
    const opts = {
      ...options,
      env: { GEMINI_API_KEY: 'unit-gemini' },
      modelFetch,
      fetchImpl: async () => new Response('Qualified source.'),
    }
    const m = OpportunityMatrixSchema.parse(
      await runOpportunityMatrix(control, owner, {
        urls: ['https://example.org/a', 'https://example.org/b'],
        incognito: true,
      }, opts),
    )
    expect(mem).not.toHaveBeenCalled()
    expect(passes).toHaveLength(1)
    expect(passes[0]).not.toContain('Rust tooling')
    expect(m).toMatchObject({
      scoring_engine: 'gemini_decision_1',
      estimated_input_tokens: 221,
      estimated_output_tokens: 0,
      personalized_with_memory: false,
    })
    expect(m.candidates.map((c) => [c.rank, c.weighted_score, c.recommended_for_solo])).toEqual([[1, 5, true], [
      2,
      1,
      true,
    ]])
    const personalized = await runOpportunityMatrix(control, owner, { bundle_ref: m.bundle_ref }, opts)
    expect(personalized.personalized_with_memory).toBe(true)
    expect(passes[1]).toContain('Rust tooling')
  } finally {
    mem.mockRestore()
  }
})

test('BYOK performs structured scoring, rejects malformed responses, and isolates deep notes per source', async () => {
  const contents: string[] = []
  const modelFetch = (async (_url: unknown, init: RequestInit) => {
    const req = JSON.parse(String(init.body))
    contents.push(JSON.stringify(req.messages))
    const notes = req.messages[0].content.includes('three evidence-backed notes')
    return Response.json({
      choices: [{
        message: {
          content: notes
            ? 'Isolated synthesis'
            : JSON.stringify([{ index: 0, scores: { value: 4 }, confidence: 0.8, recommended_for_solo: true }]),
        },
      }],
      usage: { prompt_tokens: 44, completion_tokens: 14, total_tokens: 58 },
    })
  }) as typeof fetch
  const opts = {
    ...options,
    env: { OPENAI_API_KEY: 'unit-openai' },
    modelFetch,
    fetchImpl: async () => new Response('Public evidence'),
  }
  const m = await runOpportunityMatrix(control, owner, {
    urls: ['https://example.org/a'],
    deep_mode: true,
    dimensions: [{ key: 'value', label: 'Value', weight: 100 }],
  }, opts)
  expect(m).toMatchObject({
    scoring_engine: 'byok_llm_json',
    estimated_input_tokens: 44,
    estimated_output_tokens: 14,
    deep_mode_used: true,
  })
  expect(control.store.researchBundles.get(m.bundle_ref)?.items[0]?.deep_notes).toBe('Isolated synthesis')
  expect(contents).toHaveLength(2)
  await expect(runOpportunityMatrix(control, owner, { bundle_ref: m.bundle_ref }, opts)).rejects.toMatchObject({
    code: 'invalid_scoring_response',
  })
})

test('mounted research HTTP routes enforce lock, replay and owner-scoped reads', async () => {
  const handle = createHttpHandler(control)
  const req = (path: string, method = 'GET', body?: unknown, key?: string, user = owner) =>
    handle(
      new Request('http://localhost/v1/research/' + path, {
        method,
        headers: { 'X-User-Ref': user, ...(key && { 'Idempotency-Key': key }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  const payload = { urls: ['http://127.0.0.1/'] }
  expect((await req('batch-ingest', 'POST', payload))!.status).toBe(400)
  const b = await (await req('batch-ingest', 'POST', payload, 'k'))!.json()
  expect(b.items[0].status).toBe('blocked_ssrf')
  expect(await (await req('batch-ingest', 'POST', payload, 'k'))!.json()).toEqual(b)
  const m = await (await req('opportunity-matrix', 'POST', { bundle_ref: b.bundle_ref, incognito: true }, 'rank'))!
    .json()
  expect(m.candidates).toEqual([])
  expect(await (await req('matrices'))!.json()).toMatchObject({ total: 1 })
  expect((await req('matrices/' + m.matrix_ref, 'GET', undefined, undefined, 'other'))!.status).toBe(404)
  control.store.deviceLocked.set(owner, true)
  expect((await req('batch-ingest', 'POST', payload, 'k'))!.status).toBe(423)
})
