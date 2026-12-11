import {
  ASSET_BATCH_SCHEMA,
  ASSET_DERIVED_SCHEMA,
  ASSET_TAG_SUGGESTIONS_SCHEMA,
  ASSET_DUPLICATE_PROPOSAL_SCHEMA,
  applyAssetFieldSet,
  assetFieldRestoreSchema,
  assetFieldSetSchema,
  assetFieldsMatchExpect,
  assetTagSuggestionsSchema,
  buildAssetInverseOp,
  hasForbiddenHostPathDeep,
  isInCollectionScope,
  parseAssetBatchRequest,
  parseAssetBatchResponse,
  parseAssetDerivedRequest,
  parseAssetDerivedResponse,
  parseAssetTagSuggestions,
  parseAssetDuplicateProposalRequest,
  normalizeDominantHsl,
  type ArtifactItem,
  type AssetBatchItemResult,
  type AssetBatchRequestInput,
  type AssetBatchResponse,
  type AssistantEvent,
  type AssetDerivedRequest,
  type AssetDerivedResponse,
  type AssetInverseOp,
  type AssetTagSuggestions,
  type AssetDuplicateProposalRequest,
  type SpatialAssetCard,
} from '@pa/contracts'
import { TransportClientError } from '@pa/api-client/errors'
import {
  type AssetLibraryWriteOptions,
  type AssetLibraryTransport,
  failure,
  requireKey,
  decode,
  tagSuggestionsPath,
} from '@pa/api-client/asset-library'


interface MockAssetLibraryStore {
  get(ref: string): ArtifactItem | undefined
  all(): Iterable<ArtifactItem>
  put(item: ArtifactItem): void
  card(item: ArtifactItem): SpatialAssetCard
  access(): { enabled: boolean; locked: boolean; writerKilled: boolean }
  emit(event: AssistantEvent): void
}
type BatchReceipt = { response: AssetBatchResponse } | { conflict: AssetBatchItemResult[] }
type CleanupProposal = { proposal_ref: string; status: 'pending_approval'; action_kind: 'archive_artifact'; affected_assets: Array<{ artifact_ref: string; domain: string; display_name: string; opaque_ref: string }>; estimated_reclaim_bytes: number; irreversible_note: string }
type Receipt = { digest: string; at: number; result: BatchReceipt | AssetDerivedResponse | CleanupProposal }
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
    return Object.fromEntries(Object.entries(entry).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
  })
}
export class MockAssetLibrary implements AssetLibraryTransport {
  private readonly receipts = new Map<string, Receipt>()
  private seq = 0
  private batchSeq = 0
  nextFailure: 'conflict' | 'network_unknown' | undefined

  constructor(private readonly store: MockAssetLibraryStore) {}

  private assertAccess(write: boolean): boolean {
    const { enabled, locked, writerKilled } = this.store.access()
    if (!enabled) throw failure(404, 'not_found', 'Asset library v2 is disabled.')
    if (write && writerKilled) throw failure(503, 'writer_unavailable', 'Writer kill-switch is active.')
    if (write && locked) throw failure(423, 'device_locked', 'Device is locked.')
    return locked
  }

  private receipt<T extends Receipt['result']>(scope: string, digest: string, execute: () => T): { result: T; replayed: boolean } {
    const now = Date.now()
    for (const [key, receipt] of this.receipts) if (now - receipt.at >= 86_400_000) this.receipts.delete(key)
    const existing = this.receipts.get(scope)
    if (existing) {
      if (existing.digest !== digest) throw failure(409, 'idempotency_conflict', 'Idempotency-Key was used for a different request.')
      return { result: structuredClone(existing.result) as T, replayed: true }
    }
    const result = execute()
    this.receipts.set(scope, { digest, at: now, result: structuredClone(result) })
    if (this.receipts.size > 500) this.receipts.delete(this.receipts.keys().next().value!)
    return { result, replayed: false }
  }

  private materialize(result: AssetBatchItemResult): AssetBatchItemResult {
    if (result.outcome !== 'applied' && result.outcome !== 'conflict') return result
    const item = this.store.get(result.artifact_ref)
    if (!item) return result
    const { excerpt: _excerpt, ...card } = this.store.card(item)
    return hasForbiddenHostPathDeep(card) ? result : { ...result, item: card }
  }

  private emit(event: 'artifact.batch_updated' | 'artifact.derived_updated', ref: string, data: Record<string, unknown>): void {
    const id = 'mock_asset_library_' + this.seq
    this.store.emit({
      schema: 'assistant.event.v1', event_id: 'evt_' + id, cursor: 'cur_' + id, event_type: event,
      aggregate_ref: ref, aggregate_revision: this.seq, occurred_at: new Date().toISOString(), source: 'product',
      correlation: {}, data: { ...data, library_revision: this.seq },
    })
  }

  async batchUpdateArtifacts(input: AssetBatchRequestInput, options: AssetLibraryWriteOptions): Promise<AssetBatchResponse> {
    this.assertAccess(true)
    const key = requireKey(options)
    const req = decode(parseAssetBatchRequest(input))
    const injected = this.nextFailure
    this.nextFailure = undefined
    const seen = req.intent === 'seen'
    const restore = req.intent === 'undo' || req.intent === 'redo'
    const execute = (): BatchReceipt => {
      const staged: ArtifactItem[] = []
      const inverse: AssetInverseOp[] = []
      const now = new Date().toISOString()
      const results = req.ops.map((op, i): AssetBatchItemResult => {
        const artifact_ref = op.artifact_ref
        const item = this.store.get(artifact_ref)
        if (!item) return { artifact_ref, outcome: 'not_found', reason: 'not_found' }
        const revision = item.revision ?? 1
        if (op.expected_revision !== undefined && op.expected_revision !== revision) {
          return { artifact_ref, outcome: 'conflict', reason: 'revision_mismatch', current_revision: revision }
        }
        if ((injected === 'conflict' && i === 0) || (op.expect && !assetFieldsMatchExpect(item, op.expect))) {
          return { artifact_ref, outcome: 'conflict', reason: 'expect_mismatch', current_revision: revision }
        }
        const set = restore ? assetFieldRestoreSchema.parse(op.set) : assetFieldSetSchema.parse(op.set)
        const result = applyAssetFieldSet(item, set, restore ? 'restore' : 'forward', now, { sanitizeText: (text) => text })
        if (!result.ok) return { artifact_ref, outcome: 'invalid', reason: result.reason }
        if (!result.changed) return { artifact_ref, outcome: 'noop', revision_before: revision }
        const next = { ...item, ...result.next, rating: result.next.rating as ArtifactItem['rating'], revision: seen ? revision : revision + 1 }
        staged.push(next)
        const undo = seen ? null : buildAssetInverseOp(artifact_ref, item, next, result.touched)
        if (undo) inverse.push(undo)
        return {
          artifact_ref, outcome: 'applied', revision_before: revision, revision_after: next.revision,
          ...(!seen && !undo ? { undoable: false } : {}),
        }
      })
      const applied = staged.length
      const noop = results.filter((result) => result.outcome === 'noop').length
      const conflicts = results.filter((result) => result.outcome === 'conflict').length
      const failed = results.length - applied - noop - conflicts
      if (req.atomic && conflicts + failed > 0) return { conflict: results }
      if (req.intent === 'pile' || req.intent === 'unpile') {
        const projected = new Map<string, ArtifactItem>()
        for (const item of this.store.all()) projected.set(item.artifact_ref, item)
        for (const item of staged) projected.set(item.artifact_ref, item)
        const pileRefs = new Set([...projected.values()].map((item) => item.pile_ref).filter((ref): ref is string => Boolean(ref)))
        for (const pileRef of pileRefs) {
          const covers = [...projected.values()].filter((item) => item.pile_ref === pileRef && item.pile_cover === true)
          if (covers.length !== 1) throw failure(409, 'pile_invariant', 'Each pile must have exactly one cover.')
        }
      }
      for (const item of staged) this.store.put(item)
      if (applied) this.seq += 1
      this.batchSeq += 1
      return { response: {
        schema: ASSET_BATCH_SCHEMA, batch_ref: 'abt_mock_' + String(this.batchSeq).padStart(8, '0'), intent: req.intent,
        status: conflicts + failed === 0 ? 'applied' : applied > 0 ? 'partial' : 'rejected', applied, noop, conflicts, failed,
        results, inverse: inverse.length ? { ops: inverse } : null, library_revision: this.seq,
      } }
    }
    const { result, replayed } = seen ? { result: execute(), replayed: false } : this.receipt('batch:' + key, canonicalJson(req), execute)
    if (!replayed && 'response' in result && result.response.applied) {
      const { batch_ref, intent, applied, results } = result.response
      this.emit('artifact.batch_updated', batch_ref, { intent, applied, refs: results.filter((item) => item.outcome === 'applied').slice(0, 64).map((item) => item.artifact_ref) })
    }
    if (injected === 'network_unknown') {
      throw new TransportClientError({ code: 'network_unavailable', message: 'Mock batch response was lost.', retryable: false, recovery: 'reconcile', correlation_id: 'corr_mock_asset_unknown' })
    }
    if ('conflict' in result) throw failure(409, 'batch_conflict', 'Atomic batch has conflicts.', { results: result.conflict.map((item) => this.materialize(item)) })
    const response = result.response
    return decode(parseAssetBatchResponse({
      ...response, ...(replayed ? { replayed: true } : {}),
      results: response.results.map((item) => {
        const projection = this.materialize(item)
        if (replayed || response.intent !== 'note' || item.outcome !== 'applied') return projection
        const note = this.store.get(item.artifact_ref)?.note ?? null
        return hasForbiddenHostPathDeep(note) ? projection : { ...projection, note_after: note }
      }),
    }), true)
  }

  async submitDerivedPalettes(items: AssetDerivedRequest['items'], options: AssetLibraryWriteOptions): Promise<AssetDerivedResponse> {
    this.assertAccess(true)
    const key = requireKey(options)
    const req = decode(parseAssetDerivedRequest({ schema: ASSET_DERIVED_SCHEMA, items }))
    const { result, replayed } = this.receipt('derived:' + key, canonicalJson(req), () => {
      const results: AssetDerivedResponse['results'] = req.items.map(({ artifact_ref, palette }) => {
        const item = this.store.get(artifact_ref)
        if (!item) return { artifact_ref, outcome: 'not_found' }
        if ((item.kind !== 'image' && !item.mime.startsWith('image/')) || item.kind === 'svg' || item.mime === 'image/svg+xml') return { artifact_ref, outcome: 'unsupported_kind' }
        if (item.palette_hsl?.length) return { artifact_ref, outcome: 'exists' }
        const colors = palette.hsl.map((hsl, i) => ({ hsl: normalizeDominantHsl(hsl)!, weight: palette.weights[i] }))
          .sort((a, b) => b.weight - a.weight)
        this.store.put({ ...item, palette_hsl: colors.map((color) => color.hsl), palette_weights: colors.map((color) => color.weight) })
        return { artifact_ref, outcome: 'stored' }
      })
      if (results.some((item) => item.outcome === 'stored')) this.seq += 1
      return { schema: ASSET_DERIVED_SCHEMA, results, library_revision: this.seq }
    })
    const refs = result.results.filter((item) => item.outcome === 'stored').map((item) => item.artifact_ref)
    if (!replayed && refs.length) this.emit('artifact.derived_updated', refs[0], { refs })
    return decode(parseAssetDerivedResponse(result), true)
  }

  async getTagSuggestions(ref: string, limit = 6): Promise<AssetTagSuggestions> {
    const locked = this.assertAccess(false)
    tagSuggestionsPath(ref, limit)
    const target = this.store.get(ref)
    if (!target) throw failure(404, 'not_found', 'Artifact not found.')
    const response: AssetTagSuggestions = { schema: ASSET_TAG_SUGGESTIONS_SCHEMA, artifact_ref: ref, device_locked: locked, suggestions: [] }
    if (locked && target.sensitivity === 'private') return response
    type Suggestion = AssetTagSuggestions['suggestions'][number]
    const tags = new Map<string, { tag: string; source: Suggestion['source']; contextual: number; frequency: number }>()
    const priority = { same_run: 3, same_collection: 2, same_bot: 1, library_top: 0 }
    const present = new Set((target.tags ?? []).map((tag) => tag.toLowerCase()))
    const suggestionTag = assetTagSuggestionsSchema.shape.suggestions.element.shape.tag
    for (const item of this.store.all()) {
      if (item === target || !item.artifact_ref.startsWith('art_') || item.trashed_at || (locked && item.sensitivity === 'private')) continue
      const sameRun = !!target.run_ref && item.run_ref === target.run_ref
      const sameCollection = !!target.collection && isInCollectionScope(item.collection, target.collection, true)
      const sameBot = !!target.bot_ref && item.bot_ref === target.bot_ref
      const source = sameRun ? 'same_run' : sameCollection ? 'same_collection' : sameBot ? 'same_bot' : 'library_top'
      const contextual = (sameRun ? 3 : 0) + (sameCollection ? 2 : 0) + (sameBot ? 1 : 0)
      for (const raw of item.tags ?? []) {
        const parsed = suggestionTag.safeParse(raw)
        if (!parsed.success) continue
        const tag = parsed.data
        const key = tag.toLowerCase()
        if (present.has(key)) continue
        const previous = tags.get(key)
        tags.set(key, {
          tag: previous?.tag ?? tag,
          source: previous && priority[previous.source] > priority[source] ? previous.source : source,
          contextual: (previous?.contextual ?? 0) + contextual,
          frequency: (previous?.frequency ?? 0) + 1,
        })
      }
    }
    const ranked = [...tags.values()]
      .sort((a, b) => b.frequency - a.frequency || a.tag.localeCompare(b.tag))
      .map(({ tag, source, contextual, frequency }, index) => ({ tag, source, score: contextual + (index < 20 ? 0.5 * frequency : 0) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.tag.localeCompare(b.tag)).slice(0, limit)
    response.suggestions = ranked.map((tag) => ({ ...tag, score: tag.score / ranked[0].score }))
    return decode(parseAssetTagSuggestions(response), true)
  }

  async proposeDuplicateCleanup(groups: AssetDuplicateProposalRequest['groups'], options: AssetLibraryWriteOptions): Promise<unknown> {
    this.assertAccess(true)
    const key = requireKey(options)
    const req = decode(parseAssetDuplicateProposalRequest({ schema: ASSET_DUPLICATE_PROPOSAL_SCHEMA, groups }))
    return this.receipt('dedupe:' + key, canonicalJson(req), () => {
      const affected_assets = req.groups.flatMap((group) => {
        const current = [...this.store.all()].filter((item) => item.dup_group === group.dup_group).map((item) => item.artifact_ref).sort()
        const requested = [...group.member_refs].sort()
        if (current.length !== requested.length || current.some((ref, index) => ref !== requested[index]) || !requested.includes(group.keep_ref)) {
          throw failure(409, 'group_changed', 'Duplicate group changed.')
        }
        return requested.filter((ref) => ref !== group.keep_ref).map((artifact_ref) => ({ artifact_ref, domain: 'artifact_knowledge', display_name: artifact_ref, opaque_ref: artifact_ref }))
      })
      return { proposal_ref: 'proposal_mock_duplicate', status: 'pending_approval', action_kind: 'archive_artifact', affected_assets, estimated_reclaim_bytes: 0, irreversible_note: '仅移入回收站，可恢复；不删除文件' }
    }).result
  }
}
