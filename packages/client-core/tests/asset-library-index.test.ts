import { expect, test } from 'bun:test'
import type { ArtifactItem } from '@pa/contracts'
import { appendLibraryIndex, createLibraryIndex, filterLibrary, patchLibraryIndex, rebuildLibraryIndex, setRecentRefs } from '../src/asset-library'

function fixture(count: number): ArtifactItem[] {
  let seed = 37
  return Array.from({ length: count }, (_, index) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const ref = (index % 31 ? 'art_' : 'ast_') + index
    return {
      schema: 'assistant.artifact.v1', artifact_ref: ref, kind: 'image', title: '海报', mime: 'image/png',
      size_bytes: seed % 12_000_000, created_at: index % 2 ? '2026-01-01T00:00:00Z' : '2026-01-02T00:00:00Z',
      sensitivity: seed % 3 ? 'public' : 'private', content_path: '/v1/artifacts/' + ref + '/content',
      preview: { thumb_path: '/v1/artifacts/' + ref + '/thumb' },
      collection: [undefined, '品牌/海报', '品牌', 'a/b/c/d'][seed % 4],
      rating: seed % 5 === 0 ? 5 : undefined, seen_at: seed % 7 ? '2026-01-02T00:00:00Z' : undefined,
      trashed_at: seed % 17 === 0 ? '2026-01-02T00:00:00Z' : undefined,
      dup_group: seed % 21 === 0 ? 'dup_0123456789abcdef' : undefined,
      tags: seed % 9 ? ['海报'] : [],
      palette_hsl: seed % 13 === 0 ? [[0, 50, 50], [220, 50, 50]] : undefined,
    }
  })
}
const yieldFn = async () => {}
const ctx = { locked: true, recentRefs: ['art_18', 'art_7'], nowMs: 0 }

test('incremental columns and filters match current items across pages and patches', async () => {
  const items = fixture(5_000)
  const index = createLibraryIndex(ctx)
  for (let end = 1000; end <= items.length; end += 1000) appendLibraryIndex(index, items.slice(0, end), end - 1000)
  const full = await rebuildLibraryIndex(items, ctx, { yieldFn })
  const equivalent = () => {
    for (const key of ['flags', 'rating', 'hue', 'pocketOf', 'counts'] as const) expect(index[key]).toEqual(full[key])
  }
  equivalent()
  const edited = { ...items[1], rating: 5 as const }
  patchLibraryIndex(index, [{ idx: 1, before: items[1], after: edited }])
  patchLibraryIndex(full, [{ idx: 1, before: items[1], after: edited }])
  items[1] = edited
  equivalent()
  const rebuilt = await rebuildLibraryIndex(items, ctx, { yieldFn })
  expect(index.flags).toEqual(rebuilt.flags)
  expect(index.pockets).toEqual(rebuilt.pockets)
  expect(index.pockets.find((pocket) => pocket.path === 'a/b/c/d')).toMatchObject({ legacy: true, readOnly: true, depth: 1 })
  expect(index.pockets.every((node) => node.peekRefs.every((ref) => items[index.refIndex.get(ref)!].sensitivity === 'public'))).toBeTrue()
  const all = items.filter((item) => !item.trashed_at || item.artifact_ref.startsWith('ast_'))
  const writeable = all.filter((item) => item.artifact_ref.startsWith('art_'))
  expect(index.counts).toEqual({
    all: all.length,
    unseen: writeable.filter((item) => !item.seen_at).length,
    unfiled: writeable.filter((item) => !item.collection).length,
    untagged: writeable.filter((item) => !item.tags?.length).length,
    recent: writeable.filter((item) => ctx.recentRefs.includes(item.artifact_ref)).length,
    duplicates: writeable.filter((item) => item.dup_group && item.sensitivity === 'public').length,
    trash: items.length - all.length,
    top_rated: writeable.filter((item) => item.rating === 5).length,
    large_files: writeable.filter((item) => item.size_bytes > 5 * 1024 * 1024).length,
    visual_refs: all.length,
  })
  expect([...filterLibrary(index, { hue: 'blue' }, { includeChildren: true })]).toEqual(items.flatMap((item, row) =>
    !item.trashed_at && item.artifact_ref.startsWith('art_') && item.sensitivity === 'public' && item.palette_hsl ? [row] : []))
  setRecentRefs(index, ['art_7', 'art_18'])
  const recentRows = [...filterLibrary(index, { queue: 'recent' }, { includeChildren: true })]
  expect(recentRows).toEqual([7, 18].filter((row) => !items[row].trashed_at))
})

test('100,000 rows rebuild in bounded slices', async () => {
  const items = fixture(100_000)
  await rebuildLibraryIndex(items.slice(0, 12_000), ctx, { yieldFn })
  const times: number[] = []
  let start = performance.now()
  const record = () => {
    const now = performance.now()
    times.push(now - start)
    start = now
  }
  const index = await rebuildLibraryIndex(items, ctx, { sliceSize: 2000, yieldFn: async () => record() })
  record()
  const max = Math.max(...times)
  const total = times.reduce((sum, time) => sum + time, 0)
  console.info('LibraryIndex 100,000 rows: %d slices, max %d ms, total %d ms', times.length, max, total)
  expect(index.length).toBe(items.length)
  expect(times).toHaveLength(50)
  expect(max).toBeLessThan(8)
  expect(total).toBeLessThan(80)
  const filterStart = performance.now()
  const matches = filterLibrary(index, { queue: 'unseen' }, { includeChildren: true })
  expect(performance.now() - filterStart).toBeLessThan(3)
  expect(matches.length).toBe(index.counts.unseen)
})

test('moving the only item out of a pocket keeps subtree and color counts equivalent to a rebuild', async () => {
  const rows = fixture(4).slice(1).map((item, i) => ({ ...item, trashed_at: undefined, collection: ['临时/草稿', '品牌/海报', '品牌'][i] }))
  const index = await rebuildLibraryIndex(rows, ctx, { yieldFn })
  const after: ArtifactItem = { ...rows[0], collection: '品牌/海报' }
  patchLibraryIndex(index, [{ idx: 0, before: rows[0], after }])
  const rebuilt = await rebuildLibraryIndex([after, ...rows.slice(1)], ctx, { yieldFn })
  expect(index.pockets).toEqual(rebuilt.pockets)
  expect(index.pocketOf).toEqual(rebuilt.pocketOf)
  expect(index.counts).toEqual(rebuilt.counts)
  expect(index.palette).toEqual(rebuilt.palette)
})
