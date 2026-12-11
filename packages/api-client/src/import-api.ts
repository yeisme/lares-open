import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'
import {
  isImportSource,
  parseImportApplyResult,
  parseImportPreview,
  type ImportApplyResult,
  type ImportPreview,
  type ImportSource,
} from '@pa/contracts'

/** 导入传输错误：status=0 表示没拿到响应（结果未知） */
export class ImportApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'ImportApiError'
  }
}

export interface ImportTransport {
  preview(input: { source: ImportSource; payload: unknown }): Promise<ImportPreview>
  apply(input: { previewId: string; itemIds?: string[]; idempotencyKey: string }): Promise<ImportApplyResult>
}

export class HttpImportTransport implements ImportTransport {
  constructor(private readonly baseUrl = '') {}

  private async post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-User-Ref': getDevUserRef(), ...headers },
        body: JSON.stringify(body),
      })
    } catch {
      throw new ImportApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new ImportApiError(res.status, data.error?.code ?? 'unknown', data.error?.message ?? res.statusText)
    return data
  }

  async preview(input: { source: ImportSource; payload: unknown }) {
    if (!isImportSource(input.source)) throw new ImportApiError(400, 'invalid_argument', '不支持的来源。')
    const out = parseImportPreview(await this.post('/v1/import/preview', { source: input.source, payload: input.payload }))
    if (!out) throw new ImportApiError(502, 'invalid_response', '服务器返回的预览看不懂。')
    return out
  }

  async apply(input: { previewId: string; itemIds?: string[]; idempotencyKey: string }) {
    const body = { preview_id: input.previewId, ...(input.itemIds ? { item_ids: input.itemIds } : {}) }
    const out = parseImportApplyResult(await this.post('/v1/import/apply', body, { 'Idempotency-Key': input.idempotencyKey }))
    if (!out) throw new ImportApiError(502, 'invalid_response', '服务器返回的结果看不懂。')
    return out
  }
}

export function createImportTransport(opts: { baseUrl?: string } = {}): ImportTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpImportTransport(baseUrl)
}
