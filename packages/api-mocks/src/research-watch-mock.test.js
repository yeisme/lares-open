import { expect, test } from 'bun:test'
import { createLaresApiClient } from '@pa/api-client'
import { createResearchWatchMock, loadDevMocks } from './index'

test('opt-in realistic mock supports scoped matrix, watch lifecycle and stateful idempotent launch', async () => {
  expect(await createResearchWatchMock('')('http://localhost/v1/watchers')).toBeUndefined()
  const mocks = await loadDevMocks({ search: '?mode=mock' })
  const client = (owner) =>
    createLaresApiClient({ defaultHeaders: { 'x-user-ref': owner }, fetch: mocks.createMockFetch() }).researchWatch
  const a = client('alpha'), b = client('beta')
  const [seed] = (await a.listMatrices()).items
  expect(seed.candidates).toHaveLength(8)
  expect(seed.top_pick_ids).toHaveLength(3)
  expect((await a.listWatchers()).items.filter((w) => w.state === 'active')).toHaveLength(3)
  const bundle = await a.batchIngest({ urls: [seed.candidates[0].source_urls[0]] })
  const ranked = await a.opportunityMatrix({ bundle_ref: bundle.bundle_ref })
  expect(ranked.candidates).toHaveLength(1)
  await expect(b.getMatrix(ranked.matrix_ref)).rejects.toMatchObject({ status: 404 })
  const w = await a.createWatch({ kind: 'url_diff', url: 'https://example.org', display_name: 'Pilot' })
  expect((await a.listWatchers()).total).toBe(4)
  expect(await a.updateWatch(w.watch_ref, { display_name: 'New pilot' })).toMatchObject({
    display_name: 'New pilot',
    revision: 2,
  })
  const ck = { idempotencyKey: 'check' }
  expect(await a.checkWatch(w.watch_ref, ck)).toMatchObject({ llm_tokens_used: 0, status: 'unchanged' })
  await a.checkWatch(w.watch_ref, ck)
  expect((await a.listWatchReceipts(w.watch_ref)).total).toBe(1)
  expect((await a.toggleWatch(w.watch_ref)).state).toBe('paused')
  await expect(a.checkWatch(w.watch_ref)).rejects.toMatchObject({ status: 409 })
  await a.deleteWatch(w.watch_ref)
  await expect(a.getWatch(w.watch_ref)).rejects.toMatchObject({ status: 404 })
  const v = { matrix_ref: ranked.matrix_ref, candidate_id: ranked.candidates[0].candidate_id }
  const preview = await a.previewVenture(v)
  expect(await a.previewVenture(v)).toEqual(preview)
  await expect(a.launchVenture({ ...v, confirmed: false })).rejects.toMatchObject({ status: 403 })
  const request = { ...v, confirmed: true, approval_digest: preview.approval_digest },
    opts = { idempotencyKey: 'pilot' }
  const [one, two] = await Promise.all([a.launchVenture(request, opts), a.launchVenture(request, opts)])
  expect(one).toEqual(two)
  expect((await a.listVentures()).items).toEqual([one])
  expect((await b.listVentures()).total).toBe(0)
  expect((await a.getWatch(one.watch_refs[0])).kind).toBe('github_release')
  await expect(a.launchVenture({ ...request, create_watch: false }, opts)).rejects.toMatchObject({ status: 409 })
})
