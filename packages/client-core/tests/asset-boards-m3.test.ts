import { expect, test } from 'bun:test'
import type { ArtifactItem } from '@pa/contracts'
import { buildBoardSpatialHash, computeBoardSnap, computeClusterInfiniteLayout, deriveLineageEdges, findContainingRegion } from '../src/asset-boards'
import { cleanPrefs } from '../src'

const item = (ref: string, collection?: string, run_ref?: string): ArtifactItem => ({ schema: 'assistant.artifact.v1', artifact_ref: ref, kind: 'image', title: ref, mime: 'image/png', size_bytes: 1, created_at: '2026-11-29T00:00:00Z', collection, run_ref, sensitivity: 'public', preview: { width: 100, height: 100 }, content_path: '/v1/artifacts/' + ref + '/content' })
test('cluster layout, region containment and explicit board prefs are deterministic', () => {
  const result = computeClusterInfiniteLayout([item('art_one', 'a'), item('art_two', 'b')], { groupBy: 'collection', gapPx: 16, cardSize: 100 })
  expect(result.positions.size).toBe(2)
  expect(result.clusters).toHaveLength(2)
  expect(findContainingRegion({ x: 5, y: 5, w: 10, h: 10 }, [{ region_ref: 'reg_demo', x: 0, y: 0, w: 20, h: 20 }])).toBe('reg_demo')
  expect(cleanPrefs({ assetsCanvasMode: 'board', assetsActiveBoard: 'brd_asset_demo_01', assetsMinimapOpen: true, assetsPerfHud: false })).toMatchObject({ assetsCanvasMode: 'board', assetsActiveBoard: 'brd_asset_demo_01', assetsMinimapOpen: true, assetsPerfHud: false })
})
test('board snap uses six alignment axes and zoom-scaled threshold', () => {
  const hash = buildBoardSpatialHash([{ artifact_ref: 'art_target', x: 100, y: 100, w: 100, h: 100 }])
  const snapped = computeBoardSnap({ x: 201, y: 201, w: 50, h: 50 }, hash, 1, 2)
  expect(snapped.snappedX).toBe(true)
  expect(snapped.snappedY).toBe(true)
  expect(snapped.guides).toHaveLength(2)
})
test('lineage edges are star-shaped and capped', () => {
  const items = Array.from({ length: 2201 }, (_, index) => item('art_' + String(index).padStart(4, '0'), undefined, 'run_shared'))
  const positions = new Map(items.map((entry, index) => [entry.artifact_ref, { x: index, y: 0, w: 1, h: 1 }]))
  const result = deriveLineageEdges(items, positions)
  expect(result.edges).toHaveLength(2000)
  expect(result.truncated).toBe(true)
  expect(result.totalCandidateEdges).toBe(2200)
})
