import type { ArtifactItem } from '@pa/contracts'
import { computeRadialInfiniteLayout } from './asset-spatial'
import { hueFamilyOf } from './asset-library'

export interface BoardPosition { x: number; y: number; w: number; h: number }
export interface ClusterLayout {
  positions: Map<string, BoardPosition>
  clusters: Array<{ key: string; label: string; cx: number; cy: number; radius: number; count: number }>
  bounds: { minX: number; minY: number; maxX: number; maxY: number; width: number; height: number }
}

function itemRef(item: Pick<ArtifactItem, 'artifact_ref'> & { ref?: string }): string { return item.artifact_ref ?? item.ref ?? '' }
function itemGroup(item: ArtifactItem, groupBy: 'collection' | 'hue'): string {
  if (groupBy === 'collection') return item.collection?.split('/')[0] || '__unfiled'
  const palette = item.palette_hsl?.[0] ?? item.preview.dominant_hsl
  return palette ? hueFamilyOf(palette) : '__unsampled'
}

export function computeClusterInfiniteLayout(items: readonly ArtifactItem[], options: { groupBy: 'collection' | 'hue'; gapPx?: number; cardSize?: number }): ClusterLayout {
  const gap = Math.max(0, options.gapPx ?? 32), card = Math.max(32, Math.round(options.cardSize ?? 240))
  const groups = new Map<string, ArtifactItem[]>()
  for (const item of items) { const key = itemGroup(item, options.groupBy); groups.set(key, [...(groups.get(key) ?? []), item]) }
  const positions = new Map<string, BoardPosition>(), clusters: ClusterLayout['clusters'] = [], keys = [...groups.keys()].sort()
  const packingRadius = Math.max(card, ...keys.map((key) => Math.sqrt(groups.get(key)!.length) * (card + gap)))
  const spacing = packingRadius * 2 + gap
  const columns = Math.max(1, Math.ceil(Math.sqrt(Math.max(1, keys.length))))
  keys.forEach((key, clusterIndex) => {
    const group = groups.get(key)!, column = clusterIndex % columns, row = Math.floor(clusterIndex / columns), cx = Math.round((column - (columns - 1) / 2) * spacing), cy = Math.round((row - (Math.ceil(keys.length / columns) - 1) / 2) * spacing)
    const radial = computeRadialInfiniteLayout(group.map((item) => Math.max(0.45, Math.min(2.2, (item.preview.height ?? 1) / Math.max(1, item.preview.width ?? 1)))), { cardWidth: card })
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = 0; i < group.length; i += 1) { const x = cx + radial.itemCol[i] * (card + gap), y = cy + radial.itemRawY[i] + radial.itemGapRank[i] * gap, h = Math.max(1, Math.round(radial.itemH[i])); positions.set(itemRef(group[i]), { x, y, w: card, h }); minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x + card); maxY = Math.max(maxY, y + h) }
    const radius = group.length ? Math.max(maxX - cx, maxY - cy, cx - minX, cy - minY) : card
    clusters.push({ key, label: key === '__unfiled' ? '未分类' : key === '__unsampled' ? '未取色' : key, cx, cy, radius, count: group.length })
  })
  const rects = [...positions.values()], minX = rects.length ? Math.min(...rects.map((r) => r.x)) : 0, minY = rects.length ? Math.min(...rects.map((r) => r.y)) : 0, maxX = rects.length ? Math.max(...rects.map((r) => r.x + r.w)) : 0, maxY = rects.length ? Math.max(...rects.map((r) => r.y + r.h)) : 0
  return { positions, clusters, bounds: { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY } }
}

export interface BoardHashRect extends BoardPosition { artifact_ref: string }
export interface BoardSpatialHash { cellSize: number; cells: Map<string, BoardHashRect[]> }
const cellKey = (x: number, y: number) => x + ',' + y
export function buildBoardSpatialHash(rects: readonly BoardHashRect[], cellSize = 256): BoardSpatialHash {
  const safe = Math.max(1, Math.round(cellSize)), cells = new Map<string, BoardHashRect[]>()
  for (const rect of rects) { const minX = Math.floor(rect.x / safe), maxX = Math.floor((rect.x + rect.w) / safe), minY = Math.floor(rect.y / safe), maxY = Math.floor((rect.y + rect.h) / safe); for (let x = minX; x <= maxX; x += 1) for (let y = minY; y <= maxY; y += 1) { const key = cellKey(x, y), rows = cells.get(key) ?? []; rows.push(rect); cells.set(key, rows) } }
  return { cellSize: safe, cells }
}

export interface BoardSnapResult { x: number; y: number; snappedX: boolean; snappedY: boolean; guides: Array<{ axis: 'x' | 'y'; value: number }> }
export function computeBoardSnap(movingRect: BoardPosition, hash: BoardSpatialHash, zoom: number, thresholdScreenPx = 6): BoardSnapResult {
  const z = Math.max(0.05, zoom), threshold = Math.max(0, thresholdScreenPx) / z, cx = movingRect.x + movingRect.w / 2, cy = movingRect.y + movingRect.h / 2, nearby = new Map<string, BoardHashRect>(), cell = hash.cellSize, gx = Math.floor(cx / cell), gy = Math.floor(cy / cell)
  for (let x = gx - 1; x <= gx + 1; x += 1) for (let y = gy - 1; y <= gy + 1; y += 1) for (const row of hash.cells.get(cellKey(x, y)) ?? []) nearby.set(row.artifact_ref, row)
  let bestX: { delta: number; value: number } | null = null, bestY: { delta: number; value: number } | null = null
  const xs = [movingRect.x, cx, movingRect.x + movingRect.w], ys = [movingRect.y, cy, movingRect.y + movingRect.h]
  for (const row of nearby.values()) { const targetsX = [row.x, row.x + row.w / 2, row.x + row.w], targetsY = [row.y, row.y + row.h / 2, row.y + row.h]; for (const a of xs) for (const b of targetsX) { const delta = b - a; if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) bestX = { delta, value: b } } for (const a of ys) for (const b of targetsY) { const delta = b - a; if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) bestY = { delta, value: b } } }
  return { x: movingRect.x + (bestX?.delta ?? 0), y: movingRect.y + (bestY?.delta ?? 0), snappedX: Boolean(bestX), snappedY: Boolean(bestY), guides: [...(bestX ? [{ axis: 'x' as const, value: bestX.value }] : []), ...(bestY ? [{ axis: 'y' as const, value: bestY.value }] : [])] }
}

export function findContainingRegion(rect: BoardPosition, regions: readonly { region_ref: string; x: number; y: number; w: number; h: number }[]): string | null { const cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2; return regions.find((region) => cx >= region.x && cx <= region.x + region.w && cy >= region.y && cy <= region.y + region.h)?.region_ref ?? null }

export interface LineageEdge { id: string; kind: 'run' | 'thread' | 'todo'; groupRef: string; fromRef: string; toRef: string; x1: number; y1: number; x2: number; y2: number }
export function deriveLineageEdges(items: readonly ArtifactItem[], positions: ReadonlyMap<string, BoardPosition> | Record<string, BoardPosition>, options?: { maxEdges?: number; kinds?: readonly ('run' | 'thread' | 'todo')[] }): { edges: LineageEdge[]; truncated: boolean; totalCandidateEdges: number } {
  const maxEdges = Math.max(0, Math.floor(options?.maxEdges ?? 2000)), kinds = options?.kinds ?? ['run', 'thread', 'todo'], edges: LineageEdge[] = [], groupsByKind = new Map<string, ArtifactItem[]>(); let totalCandidateEdges = 0
  const get = (ref: string) => positions instanceof Map ? positions.get(ref) : (positions as Record<string, BoardPosition>)[ref]
  for (const kind of kinds) { groupsByKind.clear(); const field = (kind + '_ref') as 'run_ref' | 'thread_ref' | 'todo_ref'; for (const item of items) { const ref = item[field]; if (ref) groupsByKind.set(ref, [...(groupsByKind.get(ref) ?? []), item]) } for (const [groupRef, members] of groupsByKind) { if (members.length < 2) continue; const hub = members[0], hp = get(itemRef(hub)); if (!hp) continue; for (const member of members.slice(1)) { totalCandidateEdges += 1; if (edges.length >= maxEdges) continue; const p = get(itemRef(member)); if (!p) continue; edges.push({ id: kind + ':' + groupRef + ':' + itemRef(hub) + ':' + itemRef(member), kind, groupRef, fromRef: itemRef(hub), toRef: itemRef(member), x1: hp.x + hp.w / 2, y1: hp.y + hp.h / 2, x2: p.x + p.w / 2, y2: p.y + p.h / 2 }) } } }
  return { edges, truncated: totalCandidateEdges > edges.length, totalCandidateEdges }
}
