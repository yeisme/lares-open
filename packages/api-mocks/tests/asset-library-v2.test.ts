import { afterEach, expect, test } from 'bun:test'
import { ASSET_BATCH_SCHEMA, hasForbiddenHostPathDeep, normalizeSpatialAssetCard, type AssetBatchRequestInput, type AssetDerivedRequest } from '@pa/contracts'
import { HttpPersonalAssistantTransport } from '@pa/api-client'
import { MOCK_SCENARIO_OPTIONS, MockPersonalAssistantTransport } from '@pa/api-mocks'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })
const poster = 'art_library_poster'
const legacy = 'art_library_legacy'
const copy = 'art_library_poster_copy'
const privateRef = 'art_library_private'
const key = (idempotencyKey: string) => ({ idempotencyKey })
const rate = (value: number, ...refs: string[]): AssetBatchRequestInput => ({
  schema: ASSET_BATCH_SCHEMA, intent: 'rate', ops: refs.map((artifact_ref) => ({ artifact_ref, expect: { rating: 5 }, set: { rating: value } })),
})

test('only the two new mock scenarios advertise v2 and seed rich cards', async () => {
  const mock = new MockPersonalAssistantTransport()
  for (const { id } of MOCK_SCENARIO_OPTIONS) {
    mock.setScenario(id)
    if (id === 'offline') {
      await expect(mock.probeAndLoad()).rejects.toMatchObject({ code: 'network_unavailable' })
      await expect(mock.batchUpdateArtifacts(rate(1, poster), key('offline'))).rejects.toMatchObject({ status: 404 })
      continue
    }
    const { capabilities } = await mock.probeAndLoad()
    expect(capabilities.features.asset_library_v2).toBe(id === 'asset_v2' || id === 'asset_v2_10k')
  }
  expect((await mock.listSpatialIndex({ limit: 1 })).total).toBeGreaterThanOrEqual(10_000)
  mock.setScenario('asset_v2')
  const { items } = await mock.listSpatialIndex()
  expect(items.some((item) => item.artifact_ref.startsWith('ast_'))).toBeTrue()
  expect(items.some((item) => item.trashed_at)).toBeTrue()
  const current = items.find((item) => item.artifact_ref === poster)!
  expect(normalizeSpatialAssetCard(current)).toMatchObject({ rating: 5, collection: '品牌/海报/定稿', palette_hsl: current.palette_hsl, dup_group: current.dup_group })
  expect(current.dup_group).toBe(items.find((item) => item.artifact_ref === copy)?.dup_group)
  expect(current.palette_hsl?.length).toBeGreaterThan(0)
  expect(items.find((item) => item.artifact_ref === legacy)).toMatchObject({ collection: '旧/归档/2024/草稿', tags: ['旧'.repeat(40)] })
})

test('batch handles partial and atomic conflicts, replays receipts and supports targeted read after write', async () => {
  const mock = new MockPersonalAssistantTransport('asset_v2')
  await expect(mock.batchUpdateArtifacts({ ...rate(3, poster, copy), atomic: true }, key('atomic'))).rejects.toMatchObject({ code: 'batch_conflict', status: 409 })
  let read = await mock.listSpatialIndex({ refs: [poster] })
  expect(read.items).toHaveLength(1)
  expect(read.items[0].rating).toBe(5)
  const req = rate(3, poster, copy)
  const response = await mock.batchUpdateArtifacts(req, key('partial'))
  expect(response).toMatchObject({ status: 'partial', applied: 1, conflicts: 1 })
  expect(response.results[0].item).toMatchObject({ rating: 3, revision: 2 })
  expect(response.inverse?.ops).toHaveLength(1)
  expect(hasForbiddenHostPathDeep(response)).toBeFalse()
  expect(await mock.batchUpdateArtifacts(req, key('partial'))).toMatchObject({ replayed: true, batch_ref: response.batch_ref })
  await expect(mock.batchUpdateArtifacts(rate(1, poster), key('partial'))).rejects.toMatchObject({ code: 'idempotency_conflict' })
  read = await mock.listSpatialIndex({ refs: [poster] })
  expect(read.items[0]).toMatchObject({ rating: 3, revision: 2 })
  await expect(mock.listSpatialIndex({ refs: ['ast_library_local'] })).rejects.toMatchObject({ code: 'invalid_argument' })
})

test('undo restores legacy raw values and seen does not consume a receipt or revision', async () => {
  const mock = new MockPersonalAssistantTransport('asset_v2')
  const receipt = await mock.batchUpdateArtifacts({ schema: ASSET_BATCH_SCHEMA, intent: 'collect', ops: [
    { artifact_ref: legacy, expect: { collection: '旧/归档/2024/草稿' }, set: { collection: '品牌/海报' } },
  ] }, key('collect'))
  expect(receipt.inverse?.ops[0].set).toEqual({ collection: '旧/归档/2024/草稿' })
  const undo = await mock.batchUpdateArtifacts({ schema: ASSET_BATCH_SCHEMA, intent: 'undo', undo_of: receipt.batch_ref,
    ops: receipt.inverse!.ops }, key('undo'))
  expect(undo.results[0].item).toMatchObject({ collection: '旧/归档/2024/草稿', revision: 3 })
  const seen: AssetBatchRequestInput = { schema: ASSET_BATCH_SCHEMA, intent: 'seen', ops: [{ artifact_ref: legacy, set: { seen: true } }] }
  const write = await mock.batchUpdateArtifacts(seen, key('seen'))
  expect(write.results[0].item?.seen_at).toBeString()
  expect(write.results[0].revision_after).toBe(3)
  const noop = await mock.batchUpdateArtifacts(seen, key('seen'))
  expect(noop).toMatchObject({ noop: 1, applied: 0, inverse: null, status: 'applied' })
  expect(noop.replayed).toBeUndefined()
})

test('lock masks private reads and prevents writes, and injected unknown can reconcile by same key', async () => {
  const mock = new MockPersonalAssistantTransport('asset_v2')
  mock.setAssetLibraryLocked(true)
  await expect(mock.batchUpdateArtifacts(rate(2, poster), key('unknown'))).rejects.toMatchObject({ status: 423, retryable: false })
  expect((await mock.listSpatialIndex({ refs: [privateRef] })).items[0].palette_hsl).toBeUndefined()
  expect((await mock.listSpatialIndex({ refs: [privateRef] })).items[0].thumb_path).toBeUndefined()
  expect(await mock.getTagSuggestions(privateRef)).toMatchObject({ device_locked: true, suggestions: [] })
  mock.setAssetLibraryLocked(false)
  mock.failNextAssetLibraryBatch('network_unknown')
  await expect(mock.batchUpdateArtifacts(rate(2, poster), key('unknown'))).rejects.toMatchObject({ code: 'network_unavailable' })
  expect(await mock.batchUpdateArtifacts(rate(2, poster), key('unknown'))).toMatchObject({ replayed: true, applied: 1 })
  mock.failNextAssetLibraryBatch('conflict')
  expect(await mock.batchUpdateArtifacts(rate(1, legacy), key('injected'))).toMatchObject({ status: 'rejected', conflicts: 1 })
})

const derived: AssetDerivedRequest['items'] = [{ artifact_ref: copy, palette: { hsl: [[22, 50, 55]], weights: [1], sampler: 'canvas2d.mediancut.v1', sample_px: 64 } }]
test('derived palettes share the spatial ledger and preserve revision', async () => {
  const mock = new MockPersonalAssistantTransport('asset_v2')
  const receipt = await mock.submitDerivedPalettes(derived, key('derived'))
  expect(receipt.results[0].outcome).toBe('stored')
  expect(await mock.submitDerivedPalettes(derived, key('derived'))).toEqual(receipt)
  expect((await mock.submitDerivedPalettes(derived, key('new-derived'))).results[0].outcome).toBe('exists')
  expect((await mock.listSpatialIndex({ refs: [copy] })).items[0]).toMatchObject({ revision: 1, palette_hsl: [[22, 50, 55]], palette_weights: [1] })
  expect((await mock.getTagSuggestions(copy, 1)).suggestions).toHaveLength(1)
})

test('HTTP preserves caller idempotency headers, omits If-Match and serializes refs', async () => {
  const mock = new MockPersonalAssistantTransport('asset_v2')
  const response = await mock.batchUpdateArtifacts(rate(2, poster), key('seed'))
  const index = await mock.listSpatialIndex({ refs: [poster] })
  const palette = await mock.submitDerivedPalettes(derived, key('seed-palette'))
  const suggestions = await mock.getTagSuggestions(poster)
  const headers: Headers[] = []
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    headers.push(new Headers(init?.headers))
    const url = new URL(String(input))
    if (url.pathname.endsWith('/batch')) return Response.json(response)
    if (url.pathname.endsWith('/derived')) return Response.json(palette)
    if (url.pathname.endsWith('/tag-suggestions')) return Response.json(suggestions)
    expect(url.searchParams.get('refs')).toBe(poster + ',' + copy)
    return Response.json(index)
  }, originalFetch)
  const live = new HttpPersonalAssistantTransport('https://assets.invalid')
  await live.batchUpdateArtifacts(rate(2, poster), key('caller-batch'))
  await live.submitDerivedPalettes(derived, key('caller-palette'))
  await live.getTagSuggestions(poster)
  await live.listSpatialIndex({ refs: [poster, copy] })
  expect(headers[0].get('Idempotency-Key')).toBe('caller-batch')
  expect(headers[1].get('Idempotency-Key')).toBe('caller-palette')
  expect(headers[0].has('If-Match')).toBeFalse()
  expect(live.lastRequests[0]).toMatchObject({ method: 'POST', idempotencyKey: 'caller-batch', ifMatch: undefined })
  await expect(live.batchUpdateArtifacts(rate(2, poster), key(''))).rejects.toMatchObject({ code: 'idempotency_key_required' })
  expect(headers).toHaveLength(4)
})
