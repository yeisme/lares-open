import {
  boardRefSchema,
  formatBoardEtag,
  parseAssetBoardCreateRequest,
  parseAssetBoardDetail,
  parseAssetBoardItemsPatchRequest,
  parseAssetBoardList,
  parseAssetBoardPatchRequest,
  parseBoardIfMatch,
  type AssetBoardCreateRequest,
  type AssetBoardDetail,
  type AssetBoardItemsPatchRequest,
  type AssetBoardList,
  type AssetBoardPatchRequest,
} from '@pa/contracts'
import { TransportClientError } from './errors'
import type { AssetLibraryWriteOptions } from './asset-library'

export interface AssetBoardsTransport {
  listAssetBoards?(): Promise<AssetBoardList>
  getAssetBoard?(boardRef: string): Promise<AssetBoardDetail>
  createAssetBoard?(input: AssetBoardCreateRequest, options: AssetLibraryWriteOptions): Promise<AssetBoardDetail>
  patchAssetBoard?(boardRef: string, input: AssetBoardPatchRequest, options: AssetLibraryWriteOptions & { ifMatch: number | string }): Promise<AssetBoardDetail>
  patchAssetBoardItems?(boardRef: string, input: AssetBoardItemsPatchRequest, options: AssetLibraryWriteOptions & { ifMatch: number | string }): Promise<AssetBoardDetail>
}

type BoardMethod = 'GET' | 'POST' | 'PATCH'
type BoardRequest = (path: string, options?: { method?: BoardMethod; body?: string; idempotencyKey?: string; ifMatch?: string }) => Promise<unknown>
export function boardFailure(status: number, code: 'invalid_argument' | 'device_locked' | 'idempotency_key_required' | 'idempotency_conflict' | 'name_taken' | 'precondition_required' | 'revision_conflict' | 'not_found', message: string): TransportClientError {
  return new TransportClientError({ code, status, message, retryable: false, recovery: code === 'device_locked' ? 'unlock_device' : code === 'revision_conflict' ? 'refresh_latest' : 'inspect_status', correlation_id: 'corr_asset_board_' + status })
}
export function boardRef(value: string): string { if (!boardRefSchema.safeParse(value).success) throw boardFailure(400, 'invalid_argument', 'Invalid board reference.'); return encodeURIComponent(value) }
export function key(options: AssetLibraryWriteOptions): string { if (!options?.idempotencyKey?.trim()) throw boardFailure(400, 'idempotency_key_required', 'Idempotency-Key is required.'); return options.idempotencyKey }
function match(options: { ifMatch: number | string }): string { const revision = typeof options.ifMatch === 'number' ? options.ifMatch : parseBoardIfMatch(options.ifMatch); if (!revision || revision < 1) throw boardFailure(428, 'precondition_required', 'If-Match is required.'); return formatBoardEtag(revision) }
export function parse<T>(result: { ok: boolean; value?: T }, response = false): T { if (result.ok) return result.value as T; throw boardFailure(response ? 502 : 400, response ? 'invalid_argument' : 'invalid_argument', response ? 'Malformed asset board response.' : 'Invalid asset board request.') }

export function createHttpAssetBoards(request: BoardRequest): AssetBoardsTransport {
  return {
    async listAssetBoards() { return parse(parseAssetBoardList(await request('/v1/asset-boards')), true) },
    async getAssetBoard(boardRefValue) { return parse(parseAssetBoardDetail(await request('/v1/asset-boards/' + boardRef(boardRefValue))), true) },
    async createAssetBoard(input, options) { const body = parse(parseAssetBoardCreateRequest(input)); return parse(parseAssetBoardDetail(await request('/v1/asset-boards', { method: 'POST', body: JSON.stringify(body), idempotencyKey: key(options) })), true) },
    async patchAssetBoard(boardRefValue, input, options) { const body = parse(parseAssetBoardPatchRequest(input)); return parse(parseAssetBoardDetail(await request('/v1/asset-boards/' + boardRef(boardRefValue), { method: 'PATCH', body: JSON.stringify(body), idempotencyKey: key(options), ifMatch: match(options) })), true) },
    async patchAssetBoardItems(boardRefValue, input, options) { const body = parse(parseAssetBoardItemsPatchRequest(input)); return parse(parseAssetBoardDetail(await request('/v1/asset-boards/' + boardRef(boardRefValue) + '/items', { method: 'PATCH', body: JSON.stringify(body), idempotencyKey: key(options), ifMatch: match(options) })), true) },
  }
}
