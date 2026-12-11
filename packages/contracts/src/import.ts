/**
 * 从其他应用导入（Hermes / OpenClaw / agentes-chat）的客户端投影。
 * 先预览（零写入）再应用；预览里的密钥由后端去掉，客户端只显示去掉了几个。
 */
export const IMPORT_SOURCES = ['hermes', 'openclaw', 'agentes_chat'] as const
export type ImportSource = (typeof IMPORT_SOURCES)[number]
export const IMPORT_KINDS = ['bot', 'skill', 'routine'] as const
export type ImportItemKind = (typeof IMPORT_KINDS)[number]
export const IMPORT_ACTIONS = ['create', 'skip_exists', 'unsupported'] as const
export type ImportItemAction = (typeof IMPORT_ACTIONS)[number]

/** 导入内容的客户端上限：2 MiB（后端更大的拒绝以 413 payload_too_large 为准） */
export const IMPORT_MAX_BYTES = 2 * 1024 * 1024

export interface ImportPreviewItem {
  item_id: string
  kind: ImportItemKind
  name: string
  action: ImportItemAction
  notes: string[]
}

export interface ImportPreview {
  preview_id: string
  source: ImportSource
  expires_at: string
  dropped_secrets: number
  items: ImportPreviewItem[]
}

export interface ImportApplied {
  item_id: string
  kind: ImportItemKind
  ref: string
}
export interface ImportSkipped {
  item_id: string
  reason: string
}
export interface ImportApplyResult {
  applied: ImportApplied[]
  skipped: ImportSkipped[]
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {})
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const oneOf = <T extends string>(all: readonly T[], v: unknown): T | undefined => ((all as readonly string[]).includes(String(v)) ? (v as T) : undefined)

export function isImportSource(v: unknown): v is ImportSource {
  return oneOf(IMPORT_SOURCES, v) !== undefined
}

/** 解析预览；形状不对返回 undefined。未知的 kind 丢弃，未知的 action 一律按 unsupported（不可选） */
export function parseImportPreview(raw: unknown): ImportPreview | undefined {
  const r = rec(raw)
  const preview_id = str(r.preview_id)
  const source = oneOf(IMPORT_SOURCES, r.source)
  if (!preview_id || !source || !Array.isArray(r.items)) return undefined
  const items: ImportPreviewItem[] = []
  for (const x of r.items) {
    const i = rec(x)
    const item_id = str(i.item_id)
    const kind = oneOf(IMPORT_KINDS, i.kind)
    if (!item_id || !kind) continue
    items.push({
      item_id,
      kind,
      name: str(i.name, 120) || item_id,
      action: oneOf(IMPORT_ACTIONS, i.action) ?? 'unsupported',
      notes: (Array.isArray(i.notes) ? i.notes : []).map((n) => str(n, 200)).filter(Boolean).slice(0, 8),
    })
  }
  const dropped = r.dropped_secrets
  return {
    preview_id,
    source,
    expires_at: str(r.expires_at, 40),
    dropped_secrets: typeof dropped === 'number' && Number.isInteger(dropped) && dropped > 0 ? dropped : 0,
    items,
  }
}

export function parseImportApplyResult(raw: unknown): ImportApplyResult | undefined {
  const r = rec(raw)
  if (!Array.isArray(r.applied)) return undefined
  const applied: ImportApplied[] = []
  for (const x of r.applied) {
    const a = rec(x)
    const item_id = str(a.item_id)
    const kind = oneOf(IMPORT_KINDS, a.kind)
    const ref = str(a.ref)
    if (item_id && kind && ref) applied.push({ item_id, kind, ref })
  }
  const skipped = (Array.isArray(r.skipped) ? r.skipped : [])
    .map((x) => ({ item_id: str(rec(x).item_id), reason: str(rec(x).reason, 200) }))
    .filter((s) => s.item_id)
  return { applied, skipped }
}

/** 预览里默认勾选的条目：只有 create */
export const defaultImportSelection = (items: ImportPreviewItem[]): string[] => items.filter((i) => i.action === 'create').map((i) => i.item_id)
