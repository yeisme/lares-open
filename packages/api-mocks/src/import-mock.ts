import {
  IMPORT_MAX_BYTES,
  type ImportApplyResult,
  type ImportItemKind,
  type ImportPreview,
  type ImportPreviewItem,
  type ImportSource,
} from '@pa/contracts'
import { ImportApiError, type ImportTransport } from '@pa/api-client/import-api'

const SECRET_KEY = /(api[_-]?key|token|secret|password|passwd|authorization|credential)/i
const EXISTING = new Set(['research-lead'])

function countSecrets(v: unknown): number {
  if (Array.isArray(v)) return v.reduce<number>((n, x) => n + countSecrets(x), 0)
  if (typeof v !== 'object' || v === null) return 0
  return Object.entries(v).reduce((n, [k, x]) => n + (SECRET_KEY.test(k) && x !== '' && x != null ? 1 : 0) + countSecrets(x), 0)
}

const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null) : [])

/**
 * 演示用预览：认 payload 里的 bots / skills / routines 数组（name 字段）。
 * name 已存在 -> skip_exists；带 unsupported:true 或来源 agentes_chat 的例行任务 -> unsupported。
 */
export class MockImportTransport implements ImportTransport {
  private readonly previews = new Map<string, { source: ImportSource; expires: number; items: ImportPreviewItem[] }>()
  private readonly applied = new Map<string, { digest: string; result: ImportApplyResult }>()
  private seq = 0

  async preview(input: { source: ImportSource; payload: unknown }): Promise<ImportPreview> {
    let payload = input.payload
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload)
      } catch {
        throw new ImportApiError(400, 'invalid_argument', '内容不是合法的 JSON。')
      }
    }
    if (JSON.stringify(payload ?? null).length > IMPORT_MAX_BYTES) throw new ImportApiError(413, 'payload_too_large', '内容太大。')
    const root = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<string, unknown>
    const items: ImportPreviewItem[] = []
    const add = (kind: ImportItemKind, rows: Record<string, unknown>[]) =>
      rows.forEach((row, i) => {
        const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : `${kind}-${i + 1}`
        const unsupported = row.unsupported === true || (kind === 'routine' && input.source === 'agentes_chat')
        const exists = EXISTING.has(name)
        items.push({
          item_id: `${kind}_${i + 1}`,
          kind,
          name,
          action: unsupported ? 'unsupported' : exists ? 'skip_exists' : 'create',
          notes: unsupported ? ['这种内容还不能导入。'] : exists ? ['已有同名，不会覆盖。'] : [],
        })
      })
    add('bot', list(root.bots))
    add('skill', list(root.skills))
    add('routine', list(root.routines))
    if (items.length === 0) throw new ImportApiError(400, 'invalid_argument', '没有认出可导入的内容。')
    const preview_id = `imp_prev_${++this.seq}`
    const expires = Date.now() + 15 * 60_000
    this.previews.set(preview_id, { source: input.source, expires, items })
    return { preview_id, source: input.source, expires_at: new Date(expires).toISOString(), dropped_secrets: countSecrets(root), items }
  }

  async apply(input: { previewId: string; itemIds?: string[]; idempotencyKey: string }): Promise<ImportApplyResult> {
    if (!input.idempotencyKey) throw new ImportApiError(400, 'idempotency_key_required', '缺少幂等键。')
    const digest = JSON.stringify([input.previewId, input.itemIds ?? null])
    const prev = this.applied.get(input.idempotencyKey)
    if (prev) {
      if (prev.digest !== digest) throw new ImportApiError(409, 'idempotency_conflict', '同一个幂等键被用于不同内容。')
      return prev.result
    }
    const p = this.previews.get(input.previewId)
    if (!p) throw new ImportApiError(404, 'preview_not_found', '预览不存在。')
    if (p.expires < Date.now()) throw new ImportApiError(410, 'preview_expired', '预览已过期。')
    const wanted = new Set(input.itemIds ?? p.items.filter((i) => i.action === 'create').map((i) => i.item_id))
    const result: ImportApplyResult = { applied: [], skipped: [] }
    for (const item of p.items) {
      if (!wanted.has(item.item_id)) continue
      if (item.action !== 'create') result.skipped.push({ item_id: item.item_id, reason: item.action === 'skip_exists' ? '已存在' : '暂不支持' })
      else result.applied.push({ item_id: item.item_id, kind: item.kind, ref: `${item.kind}_imported_${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}` })
    }
    this.applied.set(input.idempotencyKey, { digest, result })
    return result
  }
}
