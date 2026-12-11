import { isAssetOption } from './asset-options'
import { normalizeCollectionPath, assetCardTextView, containsHostAbsolutePath, type ArtifactItem } from '@pa/contracts'
import { ASSET_CARD_SIZE_DEFAULT, ASSET_CORNER_POLICY_DEFAULT, type AssetCornerPolicy, ASSET_GAP_DEFAULT, type AssetViewMode } from './asset-spatial'
import { sortAssets } from './assets'

export const ASSET_ITEM_INFO_FIELDS = ['title', 'kind', 'size', 'dimensions', 'duration', 'rating', 'tags', 'collection', 'source', 'created'] as const
export type AssetItemInfoField = (typeof ASSET_ITEM_INFO_FIELDS)[number]
export interface AssetLibraryPrefsInput {
  assetsView: AssetViewMode
  assetsGap?: number
  assetsCardSize?: number
  assetsCornerPolicy?: AssetCornerPolicy
  assetsPocketMode?: AssetPocketMode
  assetsPocketIncludeChildren?: boolean
  assetsSort?: AssetSortV2
  assetsItemInfo?: AssetItemInfoField[]
  assetsPilePolicy?: AssetPilePolicy
  paneCollapsed: readonly string[]
}

export const ASSET_PILE_POLICIES = ['manual', 'by_run'] as const
export type AssetPilePolicy = (typeof ASSET_PILE_POLICIES)[number]
export const ASSET_PILE_POLICY_DEFAULT: AssetPilePolicy = 'manual'
export function isAssetPilePolicy(value: unknown): value is AssetPilePolicy {
  return isAssetOption(ASSET_PILE_POLICIES, value)
}

export const ASSET_QUEUES = ['all', 'unseen', 'unfiled', 'untagged', 'recent', 'duplicates', 'trash'] as const
export type AssetQueue = (typeof ASSET_QUEUES)[number]
export const ASSET_SMART_COLLECTIONS = ['top_rated', 'large_files', 'visual_refs'] as const
export type AssetSmartCollection = (typeof ASSET_SMART_COLLECTIONS)[number]
export const ASSET_HUE_FAMILIES = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink', 'neutral'] as const
export type HueFamily = (typeof ASSET_HUE_FAMILIES)[number]
export const ASSET_SORTS_V2 = ['newest', 'oldest', 'name', 'size', 'rating'] as const
export type AssetSortV2 = (typeof ASSET_SORTS_V2)[number]
export const ASSET_CANVAS_MODES = ['radial', 'cluster', 'board'] as const
export type AssetCanvasMode = (typeof ASSET_CANVAS_MODES)[number]
export const ASSET_LARGE_FILE_BYTES = 5 * 1024 * 1024
export const ASSET_TOP_RATED_MIN = 4
export { cleanAssetCardSize } from './asset-spatial'
export const ASSET_POCKET_MODES = ['hide', 'tiles', 'compact'] as const
export type AssetPocketMode = (typeof ASSET_POCKET_MODES)[number]
export const ASSET_POCKET_PEEK_COUNT = 3
export const ASSET_POCKETS_MAX = 500
export function isAssetPocketMode(value: unknown): value is AssetPocketMode {
  return isAssetOption(ASSET_POCKET_MODES, value)
}
export function isAssetSortV2(value: unknown): value is AssetSortV2 {
  return isAssetOption(ASSET_SORTS_V2, value)
}
export function isAssetCanvasMode(value: unknown): value is AssetCanvasMode {
  return isAssetOption(ASSET_CANVAS_MODES, value)
}

export function cleanAssetItemInfo(value: unknown): AssetItemInfoField[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = [...new Set(value.filter((entry): entry is AssetItemInfoField => isAssetOption(ASSET_ITEM_INFO_FIELDS, entry)))]
  return out.length || value.length === 0 ? out.slice(0, 10) : undefined
}

export function hueFamilyOf([h, s, l]: readonly [number, number, number]): HueFamily {
  if (s < 12 || l < 8 || l > 94) return 'neutral'
  if (h >= 345 || h < 15) return 'red'
  if (h < 45) return 'orange'
  if (h < 70) return 'yellow'
  if (h < 170) return 'green'
  if (h < 200) return 'cyan'
  if (h < 255) return 'blue'
  if (h < 290) return 'purple'
  return 'pink'
}
export function paletteMatchesHue(palette: readonly [number, number, number][], weights: readonly number[] | undefined, family: HueFamily): boolean {
  return palette.some((hsl, index) => (weights?.[index] ?? 1 / Math.max(1, palette.length)) >= 0.12 && hueFamilyOf(hsl) === family)
}
export function isVisualReference(a: Pick<ArtifactItem, 'artifact_ref' | 'kind' | 'mime' | 'run_ref' | 'tags'>): boolean {
  if (!a.run_ref && (a.kind === 'image' || a.kind === 'video' || a.kind === 'svg' || a.mime.startsWith('image/'))) return true
  return a.tags?.some((tag) => {
    const key = tag.toLowerCase()
    return key === '参考' || key === 'reference' || key === 'moodboard'
  }) ?? false
}
export function pocketHueOf(path: string): number {
  const value = path.split('/')[0] ?? ''
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619)
  return (hash >>> 0) % 360
}

export interface LibraryIndexContext {
  recentRefs: readonly string[]
  locked: boolean
  nowMs: number
}
export interface PocketNode {
  id: number
  path: string
  name: string
  parent: number | null
  depth: 1 | 2 | 3
  count: number
  subtreeCount: number
  hue: number
  latestAt: string
  peekRefs: string[]
  readOnly: boolean
  legacy: boolean
}
export const ASSET_LIBRARY_FLAG = {
  trashed: 1, unseen: 2, unfiled: 4, untagged: 8, duplicate: 16, topRated: 32,
  large: 64, visualRef: 128, readOnly: 256, recent: 512, palettePending: 1024,
} as const
const F = ASSET_LIBRARY_FLAG
const bucketFlag = {
  all: 0, unseen: F.unseen, unfiled: F.unfiled, untagged: F.untagged, recent: F.recent,
  duplicates: F.duplicate, trash: F.trashed, top_rated: F.topRated, large_files: F.large, visual_refs: F.visualRef,
}
interface PocketMembers {
  indices: Set<number>
  writable: number
  latest: number | undefined
  peek: number[]
  direct: Set<number>
}
export interface LibraryIndex {
  version: number
  length: number
  artifactLength: number
  refIndex: Map<string, number>
  flags: Uint16Array
  hue: Uint16Array
  rating: Uint8Array
  pocketOf: Int32Array
  counts: Record<AssetQueue | AssetSmartCollection, number>
  pockets: PocketNode[]
  pocketsTruncated: boolean
  palette: { sampled: number; pending: number }
  dupGroups: Map<string, number[]>
}
interface IndexState {
  items: ArtifactItem[]
  locked: boolean
  recent: Set<string>
  pocketIds: Map<string, number>
  collectionIds: Map<string, number>
  members: PocketMembers[]
  duplicateRows: Map<string, number[]>
}
const indexState = new WeakMap<LibraryIndex, IndexState>()
const hueBits: Record<HueFamily, number> = { red: 1, orange: 2, yellow: 4, green: 8, cyan: 16, blue: 32, purple: 64, pink: 128, neutral: 256 }

export function createLibraryIndex(ctx: LibraryIndexContext): LibraryIndex {
  const index: LibraryIndex = {
    version: 0, length: 0, artifactLength: 0, refIndex: new Map(),
    flags: new Uint16Array(), hue: new Uint16Array(), rating: new Uint8Array(), pocketOf: new Int32Array(),
    counts: { all: 0, unseen: 0, unfiled: 0, untagged: 0, recent: 0, duplicates: 0, trash: 0, top_rated: 0, large_files: 0, visual_refs: 0 },
    pockets: [], pocketsTruncated: false, palette: { sampled: 0, pending: 0 }, dupGroups: new Map(),
  }
  indexState.set(index, { items: [], locked: ctx.locked, recent: new Set(ctx.recentRefs.slice(0, 20)), pocketIds: new Map(), collectionIds: new Map(), members: [], duplicateRows: new Map() })
  return index
}

function reserveColumns(index: LibraryIndex, length: number): void {
  if (length <= index.flags.length) return
  const capacity = Math.max(64, 2 ** Math.ceil(Math.log2(length)))
  const flags = new Uint16Array(capacity)
  const hue = new Uint16Array(capacity)
  const rating = new Uint8Array(capacity)
  const pocketOf = new Int32Array(capacity).fill(-1)
  flags.set(index.flags)
  hue.set(index.hue)
  rating.set(index.rating)
  pocketOf.set(index.pocketOf)
  Object.assign(index, { flags, hue, rating, pocketOf })
}

function findPocket(index: LibraryIndex, state: IndexState, raw: string): number {
  const cached = state.collectionIds.get(raw)
  if (cached !== undefined) return cached
  const card = assetCardTextView(raw, 120)
  if (!card) return -1
  const normalized = normalizeCollectionPath(card)
  const path = normalized ?? card
  let id = state.pocketIds.get(path)
  if (id === undefined) {
    const parentPath = normalized?.slice(0, normalized.lastIndexOf('/'))
    const parent = normalized?.includes('/') && parentPath ? findPocket(index, state, parentPath) : null
    if (parent === -1 || index.pockets.length === ASSET_POCKETS_MAX) {
      index.pocketsTruncated = true
      return -1
    }
    id = index.pockets.length
    index.pockets[id] = {
      id, path, name: normalized ? normalized.split('/').at(-1)! : card, parent,
      depth: (parent === null ? 1 : index.pockets[parent].depth + 1) as 1 | 2 | 3,
      count: 0, subtreeCount: 0, hue: pocketHueOf(path), latestAt: '', peekRefs: [], readOnly: true, legacy: !normalized,
    }
    state.pocketIds.set(path, id)
    state.members[id] = { indices: new Set(), writable: 0, latest: undefined, peek: [], direct: new Set() }
  }
  state.collectionIds.set(raw, id)
  return id
}

function newestFirst(state: IndexState, left: number, right: number): number {
  const a = state.items[left].created_at
  const b = state.items[right].created_at
  return a === b ? left - right : a > b ? -1 : 1
}
function updatePocket(index: LibraryIndex, state: IndexState, id: number, row: number): void {
  const pocket = index.pockets[id]
  const members = state.members[id]
  const item = state.items[row]
  if (members.latest === undefined || newestFirst(state, row, members.latest) < 0) members.latest = row
  if ((!state.locked || item.sensitivity === 'public') && item.preview.thumb_path) {
    const peek = members.peek
    if (peek.length < ASSET_POCKET_PEEK_COUNT || newestFirst(state, row, peek[peek.length - 1]) < 0) {
      let at = peek.length
      while (at > 0 && newestFirst(state, row, peek[at - 1]) < 0) at -= 1
      peek.splice(at, 0, row)
      if (peek.length > ASSET_POCKET_PEEK_COUNT) peek.pop()
      pocket.peekRefs = peek.map((i) => state.items[i].artifact_ref)
    }
  }
  pocket.latestAt = state.items[members.latest].created_at
}

function countRow(index: LibraryIndex, flags: number, delta: number): void {
  if (flags & F.trashed) {
    index.counts.trash += delta
    return
  }
  index.counts.all += delta
  if (flags & F.unseen) index.counts.unseen += delta
  if (flags & F.unfiled) index.counts.unfiled += delta
  if (flags & F.untagged) index.counts.untagged += delta
  if (flags & F.recent) index.counts.recent += delta
  if (flags & F.duplicate) index.counts.duplicates += delta
  if (flags & F.topRated) index.counts.top_rated += delta
  if (flags & F.large) index.counts.large_files += delta
  if (flags & F.visualRef) index.counts.visual_refs += delta
}

function addRow(index: LibraryIndex, state: IndexState, item: ArtifactItem, row: number, unchangedPocket = false): void {
  state.items[row] = item
  index.refIndex.set(item.artifact_ref, row)
  const writable = item.artifact_ref.startsWith('art_')
  const selectedRating = item.rating ?? 0
  let flags = isVisualReference(item) ? F.visualRef : 0
  if (!writable) flags |= F.readOnly
  else {
    index.artifactLength += 1
    if (item.trashed_at) flags |= F.trashed
    if (!item.seen_at) flags |= F.unseen
    if (!item.collection) flags |= F.unfiled
    if (!item.tags?.length) flags |= F.untagged
    if (item.dup_group && (!state.locked || item.sensitivity === 'public')) flags |= F.duplicate
    if (selectedRating >= ASSET_TOP_RATED_MIN) flags |= F.topRated
    if (item.size_bytes > ASSET_LARGE_FILE_BYTES) flags |= F.large
    if (state.recent.has(item.artifact_ref)) flags |= F.recent
  }
  let hues = 0
  if (writable && !(flags & F.trashed) && (!state.locked || item.sensitivity === 'public')) {
    const palette = item.palette_hsl
    if (palette?.length) {
      index.palette.sampled += 1
      for (let j = 0; j < palette.length; j += 1) {
        if ((item.palette_weights?.[j] ?? 1 / palette.length) >= 0.12) hues |= hueBits[hueFamilyOf(palette[j])]
      }
    } else if ((item.kind === 'image' || item.mime.startsWith('image/')) && item.mime !== 'image/svg+xml' && item.kind !== 'svg') {
      flags |= F.palettePending
      index.palette.pending += 1
    }
  }
  index.flags[row] = flags
  index.hue[row] = hues
  index.rating[row] = writable ? selectedRating : 0
  countRow(index, flags, 1)
  if ((flags & F.duplicate) && item.dup_group) {
    const group = state.duplicateRows.get(item.dup_group) ?? []
    group.push(row)
    if (group.length > 1 && group[group.length - 2] > row) group.sort((a, b) => a - b)
    state.duplicateRows.set(item.dup_group, group)
    if (group.length > 1) index.dupGroups.set(item.dup_group, group)
  }
  if (unchangedPocket) return
  const id = item.collection && !(flags & F.trashed) ? findPocket(index, state, item.collection) : -1
  index.pocketOf[row] = id
  if (id < 0) return
  index.pockets[id].count += 1
  state.members[id].direct.add(row)
  for (let current: number | null = id; current !== null; current = index.pockets[current].parent) {
    const pocket = index.pockets[current]
    const members = state.members[current]
    members.indices.add(row)
    members.writable += Number(writable)
    pocket.readOnly = pocket.legacy || !members.writable
    pocket.subtreeCount += 1
    updatePocket(index, state, current, row)
  }
}

function appendRange(index: LibraryIndex, items: readonly ArtifactItem[], from: number, end: number): void {
  const state = indexState.get(index)!
  reserveColumns(index, index.length + end - from)
  for (let i = from; i < end; i += 1) addRow(index, state, items[i], index.length++)
  if (end > from) index.version += 1
}
export function appendLibraryIndex(index: LibraryIndex, items: readonly ArtifactItem[], from: number): void {
  if (from < items.length) appendRange(index, items, from, items.length)
}
export async function rebuildLibraryIndex(items: readonly ArtifactItem[], ctx: LibraryIndexContext,
  opts?: { sliceSize?: number; signal?: AbortSignal; yieldFn?: () => Promise<void> }): Promise<LibraryIndex> {
  const index = createLibraryIndex(ctx)
  const requested = opts?.sliceSize ?? 2000
  const size = Number.isFinite(requested) ? Math.min(5000, Math.max(1, Math.floor(requested))) : 2000
  const yieldFn = opts?.yieldFn ?? (() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  opts?.signal?.throwIfAborted()
  reserveColumns(index, items.length)
  for (let i = 0; i < items.length; i += size) {
    if (i) await yieldFn()
    opts?.signal?.throwIfAborted()
    appendRange(index, items, i, Math.min(i + size, items.length))
  }
  return index
}

export function patchLibraryIndex(index: LibraryIndex, changes: readonly { idx: number; before: ArtifactItem; after: ArtifactItem }[]): void {
  const state = indexState.get(index)!
  const dirty = new Set<number>()
  for (const { idx, before, after } of changes) {
    if (state.items[idx]?.artifact_ref !== before.artifact_ref) continue
    const previous = state.items[idx]
    const flags = index.flags[idx]
    const pocketUnchanged = previous.collection === after.collection && previous.created_at === after.created_at &&
      previous.preview.thumb_path === after.preview.thumb_path && previous.sensitivity === after.sensitivity &&
      Boolean(previous.trashed_at) === Boolean(after.trashed_at) && previous.artifact_ref === after.artifact_ref
    countRow(index, flags, -1)
    if (!(flags & F.readOnly)) index.artifactLength -= 1
    if (!(flags & (F.trashed | F.readOnly)) && previous.palette_hsl?.length && (!state.locked || previous.sensitivity === 'public')) index.palette.sampled -= 1
    if (flags & F.palettePending) index.palette.pending -= 1
    index.refIndex.delete(previous.artifact_ref)
    if ((flags & F.duplicate) && previous.dup_group) {
      const group = state.duplicateRows.get(previous.dup_group)!
      group.splice(group.indexOf(idx), 1)
      if (group.length < 2) index.dupGroups.delete(previous.dup_group)
      if (!group.length) state.duplicateRows.delete(previous.dup_group)
    }
    const pocketId = index.pocketOf[idx]
    if (!pocketUnchanged && pocketId >= 0) {
      index.pockets[pocketId].count -= 1
      state.members[pocketId].direct.delete(idx)
      for (let id: number | null = pocketId; id !== null; id = index.pockets[id].parent) {
        const pocket = index.pockets[id]
        const members = state.members[id]
        members.indices.delete(idx)
        members.writable -= Number(!(flags & F.readOnly))
        pocket.subtreeCount -= 1
        pocket.readOnly = pocket.legacy || !members.writable
        if (members.latest === idx || members.peek.includes(idx)) {
          members.latest = undefined
          members.peek = []
          pocket.peekRefs = []
          dirty.add(id)
        }
      }
    }
    addRow(index, state, after, idx, pocketUnchanged)
  }
  for (const id of dirty) {
    const pocket = index.pockets[id]
    const members = state.members[id]
    members.latest = undefined
    members.peek = []
    pocket.latestAt = ''
    pocket.peekRefs = []
    for (const row of members.indices) updatePocket(index, state, id, row)
  }
  if (dirty.size) removeEmptyPockets(index, state)
  if (changes.length) index.version += 1
}

function removeEmptyPockets(index: LibraryIndex, state: IndexState): void {
  const active = index.pockets.filter((pocket) => pocket.subtreeCount > 0)
  if (active.length === index.pockets.length) return
  const newIds = new Map(active.map((pocket, id) => [pocket.id, id]))
  state.members = active.map((pocket) => state.members[pocket.id])
  state.pocketIds.clear()
  state.collectionIds.clear()
  index.pockets = active.map((pocket, id) => {
    if (id !== pocket.id) for (const row of state.members[id].direct) index.pocketOf[row] = id
    state.pocketIds.set(pocket.path, id)
    return { ...pocket, id, parent: pocket.parent === null ? null : newIds.get(pocket.parent)! }
  })
}

export function setRecentRefs(index: LibraryIndex, refs: readonly string[]): void {
  const state = indexState.get(index)!
  const next = new Set(refs.slice(0, 20))
  for (const ref of new Set([...state.recent, ...next])) {
    const row = index.refIndex.get(ref)
    if (row === undefined || index.flags[row] & F.readOnly || state.recent.has(ref) === next.has(ref)) continue
    const present = next.has(ref)
    index.flags[row] = present ? index.flags[row] | F.recent : index.flags[row] & ~F.recent
    if (!(index.flags[row] & F.trashed)) index.counts.recent += present ? 1 : -1
  }
  state.recent = next
  index.version += 1
}
export interface AssetLibraryQuery { queue?: AssetQueue; smart?: AssetSmartCollection; pocket?: string; hue?: HueFamily; rating?: 1 | 2 | 3 | 4 | 5 }
export function filterLibrary(index: LibraryIndex, q: AssetLibraryQuery, opts: { includeChildren: boolean }): Uint32Array {
  const state = indexState.get(index)!
  const required = bucketFlag[q.queue ?? 'all'] | (q.smart ? bucketFlag[q.smart] : 0)
  const trash = q.queue === 'trash' ? F.trashed : 0
  const hue = q.hue ? hueBits[q.hue] : 0
  const pocket = q.pocket === undefined ? undefined : state.pocketIds.get(q.pocket)
  if (q.pocket !== undefined && pocket === undefined) return new Uint32Array()
  const allowed = new Set<number>()
  if (pocket !== undefined) {
    allowed.add(pocket)
    if (opts.includeChildren) {
      for (const node of index.pockets) {
        for (let parent = node.parent; parent !== null; parent = index.pockets[parent].parent) {
          if (parent === pocket) { allowed.add(node.id); break }
        }
      }
    }
  }
  const matches = (i: number) => (index.flags[i] & (required | F.trashed)) === (required | trash) &&
    (!q.rating || index.rating[i] === q.rating) && (!hue || (index.hue[i] & hue) !== 0) &&
    (pocket === undefined || allowed.has(index.pocketOf[i]))
  if (q.queue === 'recent') {
    const rows: number[] = []
    for (const ref of state.recent) {
      const i = index.refIndex.get(ref)
      if (i !== undefined && matches(i)) rows.push(i)
    }
    return Uint32Array.from(rows)
  }
  const rows = new Uint32Array(index.length)
  let length = 0
  for (let i = 0; i < index.length; i += 1) if (matches(i)) rows[length++] = i
  return rows.subarray(0, length)
}

export function parseLibraryQuery(params: URLSearchParams): AssetLibraryQuery {
  const query: AssetLibraryQuery = {}
  const queue = ASSET_QUEUES.find((key) => key === params.get('queue'))
  const smart = ASSET_SMART_COLLECTIONS.find((key) => key === params.get('smart'))
  const hue = ASSET_HUE_FAMILIES.find((key) => key === params.get('hue'))
  const rating = params.get('rating')
  const pocket = params.get('pocket')
  if (queue) query.queue = queue
  if (smart) query.smart = smart
  if (hue) query.hue = hue
  if (rating && /^[1-5]$/.test(rating)) query.rating = Number(rating) as AssetLibraryQuery['rating']
  if (pocket?.trim() && pocket.length <= 120 && !containsHostAbsolutePath(pocket)) query.pocket = pocket
  return query
}
export function serializeLibraryQuery(query: AssetLibraryQuery, base: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(base)
  for (const key of ['queue', 'smart', 'pocket', 'hue', 'rating'] as const) {
    const value = query[key]
    if (value === undefined) out.delete(key)
    else out.set(key, String(value))
  }
  return out
}
export function parseAssetSortV2(value: unknown): AssetSortV2 {
  return isAssetSortV2(value) ? value : 'newest'
}
export function sortAssetsV2(items: ArtifactItem[], sort: AssetSortV2): ArtifactItem[] {
  return sort === 'rating'
    ? sortAssets(items, 'newest').sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
    : sortAssets(items, sort)
}
export interface ResolvedAssetLibraryPrefs {
  view: AssetViewMode
  gap: number
  size: number
  cornerPolicy: AssetCornerPolicy
  pocketMode: AssetPocketMode
  pocketIncludeChildren: boolean
  sort: AssetSortV2
  itemInfo: AssetItemInfoField[]
  sidebarOpen: boolean
  inspectorOpen: boolean
  pilePolicy: AssetPilePolicy
}
export function resolveAssetLibraryPrefs(prefs: AssetLibraryPrefsInput, { v2Enabled }: { v2Enabled: boolean }): ResolvedAssetLibraryPrefs {
  return {
    view: prefs.assetsView, gap: prefs.assetsGap ?? ASSET_GAP_DEFAULT,
    size: (v2Enabled ? prefs.assetsCardSize : undefined) ?? ASSET_CARD_SIZE_DEFAULT,
    cornerPolicy: v2Enabled ? prefs.assetsCornerPolicy ?? ASSET_CORNER_POLICY_DEFAULT : 'gap_coupled',
    pocketMode: prefs.assetsPocketMode ?? 'tiles', pocketIncludeChildren: prefs.assetsPocketIncludeChildren ?? true,
    sort: parseAssetSortV2(prefs.assetsSort), itemInfo: prefs.assetsItemInfo ?? ['title', 'kind'],
    pilePolicy: prefs.assetsPilePolicy ?? ASSET_PILE_POLICY_DEFAULT,
    sidebarOpen: !prefs.paneCollapsed.includes('assets_tree'), inspectorOpen: !prefs.paneCollapsed.includes('assets_preview'),
  }
}
export function pushRecentAssetRefs(previous: readonly string[], refs: readonly string[]): string[] {
  return [...new Set([...refs, ...previous].filter((ref) => /^art_[A-Za-z0-9_-]{1,64}$/.test(ref)))].slice(0, 20)
}
