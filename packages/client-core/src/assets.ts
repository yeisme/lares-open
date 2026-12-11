import type { ArtifactItem, ArtifactKind } from '@pa/contracts'

/** 资产库的纯逻辑：目录节点、筛选、排序、日期分桶。不碰网络与存储。 */

export type AssetTypeGroup = 'image' | 'video' | 'audio' | 'document' | 'code' | 'other'
export const ASSET_TYPE_GROUPS: { id: AssetTypeGroup; label: string }[] = [
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' },
  { id: 'audio', label: '音频' },
  { id: 'document', label: '文档' },
  { id: 'code', label: '代码' },
  { id: 'other', label: '其他' },
]

export function assetTypeGroup(kind: ArtifactKind): AssetTypeGroup {
  switch (kind) {
    case 'image':
    case 'video':
    case 'audio':
    case 'code':
      return kind
    case 'document':
    case 'markdown':
    case 'table':
      return 'document'
    default:
      return 'other'
  }
}

export type AssetDateBucket = 'today' | 'yesterday' | 'week' | 'older'
export const ASSET_DATE_BUCKETS: { id: AssetDateBucket; label: string }[] = [
  { id: 'today', label: '今天' },
  { id: 'yesterday', label: '昨天' },
  { id: 'week', label: '本周' },
  { id: 'older', label: '更早' },
]

export function assetDateBucket(iso: string, now: number): AssetDateBucket {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return 'older'
  const d0 = new Date(now)
  d0.setHours(0, 0, 0, 0)
  const startToday = d0.getTime()
  const day = 86_400_000
  if (t >= startToday) return 'today'
  if (t >= startToday - day) return 'yesterday'
  if (t >= startToday - 6 * day) return 'week'
  return 'older'
}

export const ASSET_NODE_GROUPS = ['type', 'bot', 'run', 'team', 'date'] as const
export type AssetNodeGroup = (typeof ASSET_NODE_GROUPS)[number]
export type AssetNode = { group: 'all' } | { group: AssetNodeGroup; key: string }

export function parseAssetNode(raw: string | null | undefined): AssetNode {
  if (!raw) return { group: 'all' }
  const i = raw.indexOf(':')
  if (i < 1) return { group: 'all' }
  const group = raw.slice(0, i)
  const key = raw.slice(i + 1)
  if (!key || !(ASSET_NODE_GROUPS as readonly string[]).includes(group)) return { group: 'all' }
  return { group: group as AssetNodeGroup, key }
}
export function assetNodeId(node: AssetNode): string {
  return node.group === 'all' ? 'all' : `${node.group}:${node.key}`
}

export function matchesAssetNode(a: ArtifactItem, node: AssetNode, now: number): boolean {
  switch (node.group) {
    case 'all':
      return true
    case 'type':
      return assetTypeGroup(a.kind) === node.key
    case 'bot':
      return a.bot_ref === node.key
    case 'run':
      return a.run_ref === node.key
    case 'team':
      return a.team_ref === node.key
    case 'date':
      return assetDateBucket(a.created_at, now) === node.key
  }
}

export type AssetSort = 'newest' | 'oldest' | 'name' | 'size'
export const ASSET_SORTS: { id: AssetSort; label: string }[] = [
  { id: 'newest', label: '最新' },
  { id: 'oldest', label: '最早' },
  { id: 'name', label: '名称' },
  { id: 'size', label: '大小' },
]
export function parseAssetSort(raw: string | null): AssetSort {
  return ASSET_SORTS.some((s) => s.id === raw) ? (raw as AssetSort) : 'newest'
}

export interface AssetFilters {
  query: string
  kind: ArtifactKind | ''
  botRef: string
  bucket: AssetDateBucket | ''
}

export function filterAssets(items: ArtifactItem[], node: AssetNode, f: AssetFilters, now: number): ArtifactItem[] {
  const q = f.query.trim().toLowerCase()
  return items.filter((a) => {
    if (!matchesAssetNode(a, node, now)) return false
    if (f.kind && a.kind !== f.kind) return false
    if (f.botRef && a.bot_ref !== f.botRef) return false
    if (f.bucket && assetDateBucket(a.created_at, now) !== f.bucket) return false
    if (!q) return true
    return [a.title, a.preview.excerpt ?? '', a.artifact_ref].some((s) => s.toLowerCase().includes(q))
  })
}

export function sortAssets(items: ArtifactItem[], sort: AssetSort): ArtifactItem[] {
  const ts = (a: ArtifactItem) => Date.parse(a.created_at) || 0
  const out = [...items]
  switch (sort) {
    case 'newest':
      return out.sort((a, b) => ts(b) - ts(a))
    case 'oldest':
      return out.sort((a, b) => ts(a) - ts(b))
    case 'name':
      return out.sort((a, b) => (a.title || a.artifact_ref).localeCompare(b.title || b.artifact_ref, 'zh-Hans-CN'))
    case 'size':
      return out.sort((a, b) => b.size_bytes - a.size_bytes)
  }
}

export function countBy<T>(items: T[], key: (t: T) => string | undefined): Map<string, number> {
  const m = new Map<string, number>()
  for (const it of items) {
    const k = key(it)
    if (k) m.set(k, (m.get(k) ?? 0) + 1)
  }
  return m
}

export function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
