import {
  ASSET_DERIVED_SCHEMA,
  ASSET_DUPLICATE_PROPOSAL_SCHEMA,
  artRefSchema,
  assetSpatialRefsSchema,
  parseAssetBatchRequest,
  parseAssetBatchResponse,
  parseAssetDerivedRequest,
  parseAssetDerivedResponse,
  parseAssetTagSuggestions,
  parseAssetDuplicateProposalRequest,
  type ApiErrorPayload,
  type AssetBatchRequestInput,
  type AssetBatchResponse,
  type AssetDerivedRequest,
  type AssetDerivedResponse,
  type AssetTagSuggestions,
  type AssetDuplicateProposalRequest,
  type AssetUriParseResult,
} from '@pa/contracts'
import { TransportClientError } from './errors'

export interface AssetLibraryWriteOptions { idempotencyKey: string }
export interface AssetLibraryTransport {
  batchUpdateArtifacts(req: AssetBatchRequestInput, options: AssetLibraryWriteOptions): Promise<AssetBatchResponse>
  submitDerivedPalettes(items: AssetDerivedRequest['items'], options: AssetLibraryWriteOptions): Promise<AssetDerivedResponse>
  getTagSuggestions(ref: string, limit?: number): Promise<AssetTagSuggestions>
  proposeDuplicateCleanup?(groups: AssetDuplicateProposalRequest['groups'], options: AssetLibraryWriteOptions): Promise<unknown>
}
type RequestJson = (path: string, options?: { method: 'POST'; body: string; idempotencyKey: string }) => Promise<unknown>

export function failure(status: number, code: ApiErrorPayload['code'], message: string, details?: Record<string, unknown>): TransportClientError {
  const conflict = code === 'batch_conflict' || code === 'group_changed'
  return new TransportClientError({
    code, status, message, retryable: conflict || code === 'writer_unavailable',
    recovery: conflict ? 'fetch_latest_and_repreview' : code === 'device_locked' ? 'unlock_device' : 'inspect_status',
    correlation_id: 'corr_asset_library_' + status, ...(details ? { details } : {}),
  })
}
export function requireKey(options: AssetLibraryWriteOptions): string {
  if (!options?.idempotencyKey?.trim()) throw failure(400, 'idempotency_key_required', 'Idempotency-Key is required.')
  return options.idempotencyKey
}
export function decode<T>(result: AssetUriParseResult<T>, response = false): T {
  if (result.ok) return result.value
  if (response) throw failure(502, 'internal_error', 'Malformed asset library response.')
  throw failure(400, 'invalid_argument', 'Invalid asset library request.', { issues: result.issues })
}
export function tagSuggestionsPath(ref: string, limit: number): string {
  if (!artRefSchema.safeParse(ref).success || !Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw failure(400, 'invalid_argument', 'Invalid tag suggestions query.')
  }
  return '/v1/artifacts/' + encodeURIComponent(ref) + '/tag-suggestions?limit=' + limit
}
export function spatialRefFilter(refs: string[] | undefined): Set<string> | undefined {
  if (refs === undefined) return undefined
  if (!assetSpatialRefsSchema.safeParse(refs).success) throw failure(400, 'invalid_argument', 'Invalid spatial index refs.')
  return new Set(refs)
}
export function createHttpAssetLibrary(request: RequestJson): AssetLibraryTransport {
  return {
    async batchUpdateArtifacts(req, options) {
      const key = requireKey(options)
      const body = decode(parseAssetBatchRequest(req))
      return decode(parseAssetBatchResponse(await request('/v1/artifacts/batch', {
        method: 'POST', idempotencyKey: key, body: JSON.stringify(body),
      })), true)
    },
    async submitDerivedPalettes(items, options) {
      const key = requireKey(options)
      const body = decode(parseAssetDerivedRequest({ schema: ASSET_DERIVED_SCHEMA, items }))
      return decode(parseAssetDerivedResponse(await request('/v1/artifacts/derived', {
        method: 'POST', idempotencyKey: key, body: JSON.stringify(body),
      })), true)
    },
    async getTagSuggestions(ref, limit = 6) {
      return decode(parseAssetTagSuggestions(await request(tagSuggestionsPath(ref, limit))), true)
    },
    async proposeDuplicateCleanup(groups, options) {
      const key = requireKey(options)
      const body = decode(parseAssetDuplicateProposalRequest({ schema: ASSET_DUPLICATE_PROPOSAL_SCHEMA, groups }))
      return request('/v1/artifacts/duplicate-groups/proposals', { method: 'POST', idempotencyKey: key, body: JSON.stringify(body) })
    },
  }
}
