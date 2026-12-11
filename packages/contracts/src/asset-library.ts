import { z } from 'zod'
import { containsHostAbsolutePath, dominantHslSchema, hasControlChar, hasForbiddenHostPathDeep, parseWithSchema, spatialAssetCardSchema, stripControlChars } from './asset-uri.js'

export const ASSET_BATCH_SCHEMA = 'lares.asset_batch.v1' as const
export const ASSET_DERIVED_SCHEMA = 'lares.asset_derived.v1' as const
export const ASSET_TAG_SUGGESTIONS_SCHEMA = 'lares.asset_tag_suggestions.v1' as const
export const ASSET_LIBRARY_V2_CAPABILITY_FLAGS = ['asset_library_v2'] as const
export const ASSET_LIBRARY_M2_CAPABILITY_FLAGS = ['asset_library_v2_piles', 'asset_library_v2_dedupe'] as const
export const ASSET_DUPLICATE_PROPOSAL_SCHEMA = 'lares.asset_duplicate_proposal.v1' as const
export type AssetLibraryV2CapabilityFlag = (typeof ASSET_LIBRARY_V2_CAPABILITY_FLAGS)[number]

export const ASSET_BATCH_MAX_OPS = 500
export const ASSET_TAG_MAX = 8
export const ASSET_TAG_MAX_CHARS = 24
export const ASSET_COLLECTION_MAX_CHARS = 48
export const ASSET_COLLECTION_MAX_DEPTH = 3
export const ASSET_NOTE_MAX_CHARS = 400
export const ASSET_PALETTE_MAX_SWATCHES = 5
export const ASSET_DERIVED_MAX_ITEMS = 32
export const ASSET_SPATIAL_REFS_MAX = 200
export const ASSET_CARD_TAG_MAX_CHARS = 64
export const ASSET_CARD_TAGS_MAX = 16
export const ASSET_CARD_COLLECTION_MAX_CHARS = 120

export const ASSET_BATCH_INTENTS = ['collect', 'tag', 'rate', 'trash', 'restore', 'note', 'seen', 'undo', 'redo', 'pile', 'unpile'] as const
export type AssetBatchIntent = (typeof ASSET_BATCH_INTENTS)[number]
export const ASSET_UNDOABLE_INTENTS = ['collect', 'tag', 'rate', 'trash', 'restore', 'note', 'pile', 'unpile'] as const
export const ASSET_BATCH_OUTCOMES = ['applied', 'noop', 'conflict', 'not_found', 'invalid'] as const

export function normalizeCollectionPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || hasControlChar(raw)) return undefined
  const value = raw.normalize('NFC').trim()
  if (!value || containsHostAbsolutePath(value, true)) return undefined
  const parts = value.split('/').map((part) => part.trim())
  if (parts.length > ASSET_COLLECTION_MAX_DEPTH) return undefined
  if (parts.some((part) => !part || part === '.' || part === '..')) return undefined
  const normalized = parts.join('/')
  if (normalized.length > ASSET_COLLECTION_MAX_CHARS) return undefined
  return normalized
}

export function collectionAncestors(path: string): string[] {
  const normalized = normalizeCollectionPath(path)
  if (!normalized) return []
  const parts = normalized.split('/')
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'))
}

export function isInCollectionScope(itemPath: string | undefined, target: string, includeChildren: boolean): boolean {
  const item = typeof itemPath === 'string' ? assetCardTextView(itemPath, ASSET_CARD_COLLECTION_MAX_CHARS) : undefined
  const scope = assetCardTextView(target, ASSET_CARD_COLLECTION_MAX_CHARS)
  if (!item || !scope) return false
  return item === scope || (includeChildren && item.startsWith(`${scope}/`))
}

export function assetCardTextView(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined
  const value = stripControlChars(raw).replace(/\s+/g, ' ').trim()
  if (!value || containsHostAbsolutePath(value, true)) return undefined
  return value.slice(0, Math.max(0, maxLen)) || undefined
}

export function assetCardTags(raw: readonly unknown[] | undefined): string[] {
  if (!raw) return []
  return raw
    .map((tag) => assetCardTextView(tag, ASSET_CARD_TAG_MAX_CHARS))
    .filter((tag): tag is string => Boolean(tag))
    .slice(0, ASSET_CARD_TAGS_MAX)
}

export const ASSET_CARD_TEXT_VECTORS = [
  { raw: '品牌\u0000  海报', maxLen: 64, expected: '品牌 海报' },
  { raw: '  品牌    海报 ', maxLen: 64, expected: '品牌 海报' },
  { raw: '/Users/demo', maxLen: 64, expected: undefined },
  { raw: '海报设计', maxLen: 2, expected: '海报' },
] as const

export const artRefSchema = z.string().regex(/^art_[A-Za-z0-9_-]{3,80}$/)
const batchRefSchema = z.string().regex(/^abt_[A-Za-z0-9_-]{8,40}$/)
export const assetSpatialRefsSchema = z.array(artRefSchema).min(1).max(ASSET_SPATIAL_REFS_MAX)
export interface SpatialIndexQuery {
  limit?: number
  cursor?: string
  kind?: string
  botRef?: string
  collection?: string
  tag?: string
  refs?: string[]
}
const safeText = (max: number) => z.string().min(1).max(max).refine((value) => !hasControlChar(value)).refine((value) => !containsHostAbsolutePath(value, true))
const tagSchema = z.string().refine((value) => !hasControlChar(value)).pipe(z.string().trim().min(1).max(ASSET_TAG_MAX_CHARS).refine((value) => !containsHostAbsolutePath(value, true)))
const cardTagSchema = safeText(ASSET_CARD_TAG_MAX_CHARS)
const ratingSchema = z.number().int().min(0).max(5)

export const assetFieldSetSchema = z.object({
  collection: z.string().refine((value) => normalizeCollectionPath(value) === value, 'collection must be a normalized path').nullable().optional(),
  tags: z.array(tagSchema).max(ASSET_TAG_MAX).optional(),
  tags_add: z.array(tagSchema).max(ASSET_TAG_MAX).optional(),
  tags_remove: z.array(cardTagSchema).max(ASSET_CARD_TAGS_MAX).optional(),
  rating: ratingSchema.optional(),
  trashed: z.boolean().optional(),
  note: z.string().max(ASSET_NOTE_MAX_CHARS).refine((value) => !containsHostAbsolutePath(value, false)).nullable().optional(),
  seen: z.boolean().optional(),
  pile_ref: z.string().regex(/^pile_[A-Za-z0-9_-]{8,40}$/).nullable().optional(),
  pile_cover: z.boolean().optional(),
  pile_order: z.number().int().min(0).max(9999).optional(),
}).strict().refine((value) => Object.values(value).some((field) => field !== undefined), 'set must not be empty').refine((value) => !(value.tags && (value.tags_add || value.tags_remove)), 'tags is exclusive with tags_add/tags_remove')

export const assetFieldExpectSchema = z.object({
  collection: safeText(ASSET_CARD_COLLECTION_MAX_CHARS).nullable().optional(),
  tags: z.array(cardTagSchema).max(ASSET_CARD_TAGS_MAX).optional(),
  rating: ratingSchema.optional(),
  trashed: z.boolean().optional(),
  note: z.string().max(ASSET_NOTE_MAX_CHARS).nullable().optional(),
  seen: z.boolean().optional(),
  pile_ref: z.string().regex(/^pile_[A-Za-z0-9_-]{8,40}$/).nullable().optional(),
  pile_cover: z.boolean().optional(),
  pile_order: z.number().int().min(0).max(9999).optional(),
}).strict()

export const assetFieldRestoreSchema = z.object({
  collection: safeText(ASSET_COLLECTION_MAX_CHARS).nullable().optional(),
  tags: z.array(cardTagSchema).max(ASSET_TAG_MAX).optional(),
  rating: ratingSchema.optional(),
  trashed: z.boolean().optional(),
  note: z.string().max(ASSET_NOTE_MAX_CHARS).refine((value) => !containsHostAbsolutePath(value, false)).nullable().optional(),
  pile_ref: z.string().regex(/^pile_[A-Za-z0-9_-]{8,40}$/).nullable().optional(),
  pile_cover: z.boolean().optional(),
  pile_order: z.number().int().min(0).max(9999).optional(),
}).strict().refine((value) => Object.values(value).some((field) => field !== undefined), 'restore set must not be empty')

export const assetBatchOpSchema = z.object({
  artifact_ref: artRefSchema,
  expected_revision: z.number().int().positive().optional(),
  expect: assetFieldExpectSchema.optional(),
  set: z.record(z.string(), z.unknown()),
}).strict()

export const assetBatchRequestSchema = z.object({
  schema: z.literal(ASSET_BATCH_SCHEMA),
  intent: z.enum(ASSET_BATCH_INTENTS),
  atomic: z.boolean().default(false),
  undo_of: batchRefSchema.optional(),
  ops: z.array(assetBatchOpSchema).min(1).max(ASSET_BATCH_MAX_OPS),
}).strict().superRefine((request, ctx) => {
  const { intent, ops } = request
  const restore = intent === 'undo' || intent === 'redo'
  const fields = { collect: ['collection'], tag: ['tags', 'tags_add', 'tags_remove'], rate: ['rating'], trash: ['trashed'], restore: ['trashed'], note: ['note'], seen: ['seen'], pile: ['pile_ref', 'pile_cover', 'pile_order'], unpile: ['pile_ref', 'pile_cover', 'pile_order'] }
  const refs = new Set<string>()
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
  if (!restore && request.undo_of !== undefined) issue(['undo_of'], 'undo_of requires undo or redo')
  ops.forEach((op, i) => {
    if (refs.has(op.artifact_ref)) issue(['ops', i, 'artifact_ref'], 'duplicate ref')
    refs.add(op.artifact_ref)
    const revision = op.expected_revision !== undefined
    const expect = op.expect !== undefined
    if (restore ? revision || !expect : intent === 'seen' ? revision : revision === expect) {
      issue(['ops', i], 'invalid precondition for intent')
    }
    const parsed = (restore ? assetFieldRestoreSchema : assetFieldSetSchema).safeParse(op.set)
    if (!parsed.success || (!restore && Object.keys(op.set).some((key) => !fields[intent].includes(key))) || ((intent === 'pile' || intent === 'unpile') && (!request.atomic || Object.keys(op.set).some((key) => !fields[intent].includes(key))))) {
      issue(['ops', i, 'set'], 'invalid fields for intent')
    }
  })
})

export type AssetFieldSet = z.infer<typeof assetFieldSetSchema>
export type AssetFieldExpect = z.infer<typeof assetFieldExpectSchema>
export type AssetFieldRestore = z.infer<typeof assetFieldRestoreSchema>
export type AssetBatchRequest = z.infer<typeof assetBatchRequestSchema>

export type AssetUndoableIntent = (typeof ASSET_UNDOABLE_INTENTS)[number]
export interface AssetMutableFields {
  collection?: string
  tags?: string[]
  rating?: number
  trashed_at?: string
  note?: string
  seen_at?: string
  pile_ref?: string
  pile_cover?: boolean
  pile_order?: number
}

export function readAssetFieldValues(item: AssetMutableFields): Required<AssetFieldExpect> {
  return {
    collection: assetCardTextView(item.collection, ASSET_CARD_COLLECTION_MAX_CHARS) ?? null,
    tags: assetCardTags(item.tags),
    rating: item.rating ?? 0,
    trashed: !!item.trashed_at,
    note: item.note ?? null,
    seen: !!item.seen_at,
    pile_ref: item.pile_ref ?? null,
    pile_cover: item.pile_cover ?? false,
    pile_order: item.pile_order ?? 0,
  }
}
export const readAssetCardFieldValues = readAssetFieldValues

type Field = keyof AssetFieldExpect
const tagSet = (tags: readonly string[]) => new Set(tags.map((tag) => tag.toLowerCase()))
export function assetFieldsMatchExpect(item: AssetMutableFields, expect: AssetFieldExpect): boolean {
  const current = readAssetFieldValues(item)
  return (Object.keys(expect) as Field[]).every((key) => {
    if (key !== 'tags') return current[key] === expect[key]
    const expected = tagSet(expect.tags ?? [])
    const actual = tagSet(current.tags)
    return expected.size === actual.size && [...expected].every((tag) => actual.has(tag))
  })
}

type ApplyResult =
  | { ok: true; next: AssetMutableFields; touched: Field[]; changed: boolean }
  | { ok: false; reason: 'tag_limit' | 'invalid_collection' | 'invalid_value' }

export function applyAssetFieldSet(
  item: AssetMutableFields,
  set: AssetFieldSet | AssetFieldRestore,
  mode: 'forward' | 'restore',
  now: string,
  deps: { sanitizeText: (s: string) => string },
): ApplyResult {
  const next = { ...item }
  const touched: Field[] = []
  if (set.collection !== undefined) {
    const collection = set.collection === null ? undefined : mode === 'restore' ? set.collection : normalizeCollectionPath(deps.sanitizeText(set.collection))
    if (set.collection !== null && collection === undefined) return { ok: false, reason: 'invalid_collection' }
    next.collection = collection
    touched.push('collection')
  }
  const add = 'tags_add' in set ? set.tags_add : undefined
  const remove = 'tags_remove' in set ? set.tags_remove : undefined
  if (set.tags || add || remove) {
    const removeKeys = tagSet(remove ?? [])
    const previous = set.tags ? [] : (item.tags ?? []).filter((tag) => !removeKeys.has(assetCardTextView(tag, ASSET_CARD_TAG_MAX_CHARS)?.toLowerCase() ?? ''))
    const tags = [...previous]
    const keys = tagSet(tags)
    for (const raw of set.tags ?? add ?? []) {
      const tag = mode === 'restore' ? raw : deps.sanitizeText(raw).trim().replace(/^#+/, '').trim().slice(0, ASSET_TAG_MAX_CHARS)
      if (mode === 'forward' && !tagSchema.safeParse(tag).success) return { ok: false, reason: 'invalid_value' }
      const key = tag.toLowerCase()
      if (mode === 'restore' || !keys.has(key)) tags.push(tag)
      keys.add(key)
    }
    if (tags.length > ASSET_TAG_MAX) return { ok: false, reason: 'tag_limit' }
    next.tags = tags.length ? tags : undefined
    touched.push('tags')
  }
  if (set.rating !== undefined) { next.rating = set.rating || undefined; touched.push('rating') }
  if (set.trashed !== undefined) { next.trashed_at = set.trashed ? item.trashed_at ?? now : undefined; touched.push('trashed') }
  if (set.note !== undefined) {
    next.note = mode === 'restore' ? set.note ?? undefined : set.note === null ? undefined : deps.sanitizeText(set.note.trim()).slice(0, ASSET_NOTE_MAX_CHARS) || undefined
    if (next.note && containsHostAbsolutePath(next.note, false)) return { ok: false, reason: 'invalid_value' }
    touched.push('note')
  }
  if ('seen' in set && set.seen !== undefined) { next.seen_at = set.seen ? item.seen_at ?? now : undefined; touched.push('seen') }
  if ('pile_ref' in set && set.pile_ref !== undefined) { next.pile_ref = set.pile_ref ?? undefined; touched.push('pile_ref') }
  if ('pile_cover' in set && set.pile_cover !== undefined) { next.pile_cover = set.pile_cover; touched.push('pile_cover') }
  if ('pile_order' in set && set.pile_order !== undefined) { next.pile_order = set.pile_order; touched.push('pile_order') }
  const changed = next.collection !== item.collection || next.rating !== item.rating || next.trashed_at !== item.trashed_at ||
    next.note !== item.note || next.seen_at !== item.seen_at || next.pile_ref !== item.pile_ref || next.pile_cover !== item.pile_cover || next.pile_order !== item.pile_order || JSON.stringify(next.tags ?? []) !== JSON.stringify(item.tags ?? [])
  return { ok: true, next, touched, changed }
}

const assetInverseOpSchema = z.object({ artifact_ref: artRefSchema, expect: assetFieldExpectSchema, set: assetFieldRestoreSchema }).strict()
export type AssetInverseOp = z.infer<typeof assetInverseOpSchema>
export function buildAssetInverseOp(ref: string, before: AssetMutableFields, after: AssetMutableFields, touched: readonly Field[]): AssetInverseOp | null {
  const raw = { ...readAssetFieldValues(before), collection: before.collection ?? null, tags: before.tags ?? [] }
  const card = readAssetFieldValues(after)
  const set = Object.fromEntries(touched.map((key) => [key, raw[key]]))
  const expect = Object.fromEntries(touched.map((key) => [key, card[key]]))
  const parsed = assetInverseOpSchema.safeParse({ artifact_ref: ref, expect, set })
  return parsed.success && !hasForbiddenHostPathDeep(parsed.data) ? parsed.data : null
}

const nonNegInt = z.number().int().nonnegative()
const positiveInt = z.number().int().positive()
export const assetBatchItemResultSchema = z.object({
  artifact_ref: artRefSchema,
  outcome: z.enum(ASSET_BATCH_OUTCOMES),
  revision_before: positiveInt.optional(),
  revision_after: positiveInt.optional(),
  current_revision: positiveInt.optional(),
  reason: z.enum(['revision_mismatch', 'expect_mismatch', 'tag_limit', 'invalid_collection', 'invalid_value', 'not_found', 'locked_private']).optional(),
  undoable: z.literal(false).optional(),
  item: spatialAssetCardSchema.omit({ excerpt: true }).strict().optional(),
  note_after: z.string().max(ASSET_NOTE_MAX_CHARS).nullable().optional(),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export const assetBatchResponseSchema = z.object({
  schema: z.literal(ASSET_BATCH_SCHEMA), batch_ref: batchRefSchema, intent: z.enum(ASSET_BATCH_INTENTS),
  status: z.enum(['applied', 'partial', 'rejected']), applied: nonNegInt, noop: nonNegInt, conflicts: nonNegInt, failed: nonNegInt,
  results: z.array(assetBatchItemResultSchema).max(ASSET_BATCH_MAX_OPS),
  inverse: z.object({ ops: z.array(assetInverseOpSchema).max(ASSET_BATCH_MAX_OPS) }).strict().nullable(),
  library_revision: nonNegInt, replayed: z.boolean().optional(),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export type AssetBatchItemResult = z.infer<typeof assetBatchItemResultSchema>
export type AssetBatchResponse = z.infer<typeof assetBatchResponseSchema>
export type AssetBatchRequestInput = z.input<typeof assetBatchRequestSchema>

export const ASSET_PALETTE_SAMPLERS = ['canvas2d.mediancut.v1'] as const
export const assetPaletteSchema = z.object({
  hsl: z.array(dominantHslSchema).min(1).max(ASSET_PALETTE_MAX_SWATCHES),
  weights: z.array(z.number().min(0).max(1)).min(1).max(ASSET_PALETTE_MAX_SWATCHES),
  sampler: z.enum(ASSET_PALETTE_SAMPLERS), sample_px: positiveInt.max(65_536),
}).strict().refine((p) => p.hsl.length === p.weights.length && Math.abs(p.weights.reduce((a, b) => a + b, 0) - 1) <= 0.05)
export const assetDerivedRequestSchema = z.object({
  schema: z.literal(ASSET_DERIVED_SCHEMA),
  items: z.array(z.object({ artifact_ref: artRefSchema, palette: assetPaletteSchema }).strict()).min(1).max(ASSET_DERIVED_MAX_ITEMS),
}).strict()
export const assetDerivedResponseSchema = z.object({
  schema: z.literal(ASSET_DERIVED_SCHEMA),
  results: z.array(z.object({ artifact_ref: artRefSchema, outcome: z.enum(['stored', 'exists', 'not_found', 'unsupported_kind', 'invalid']) }).strict()).max(ASSET_DERIVED_MAX_ITEMS),
  library_revision: nonNegInt,
}).strict()
export const assetTagSuggestionsSchema = z.object({
  schema: z.literal(ASSET_TAG_SUGGESTIONS_SCHEMA), artifact_ref: artRefSchema, device_locked: z.boolean(),
  suggestions: z.array(z.object({ tag: tagSchema, source: z.enum(['same_run', 'same_collection', 'same_bot', 'library_top']), score: z.number().min(0).max(1) }).strict()).max(10),
}).strict()

const duplicateGroupSchema = z.object({
  dup_group: z.string().regex(/^dup_[a-f0-9]{16}$/),
  keep_ref: artRefSchema,
  member_refs: z.array(artRefSchema).min(2).max(ASSET_BATCH_MAX_OPS),
}).strict()
export const assetDuplicateProposalRequestSchema = z.object({
  schema: z.literal(ASSET_DUPLICATE_PROPOSAL_SCHEMA),
  groups: z.array(duplicateGroupSchema).min(1).max(ASSET_BATCH_MAX_OPS),
}).strict().refine((value) => !hasForbiddenHostPathDeep(value))
export type AssetDuplicateProposalRequest = z.infer<typeof assetDuplicateProposalRequestSchema>
export type AssetDerivedRequest = z.infer<typeof assetDerivedRequestSchema>
export type AssetDerivedResponse = z.infer<typeof assetDerivedResponseSchema>
export type AssetTagSuggestions = z.infer<typeof assetTagSuggestionsSchema>

export const parseAssetBatchRequest = (raw: unknown) => parseWithSchema(assetBatchRequestSchema, raw)
export const parseAssetBatchResponse = (raw: unknown) => parseWithSchema(assetBatchResponseSchema, raw)
export const parseAssetDerivedRequest = (raw: unknown) => parseWithSchema(assetDerivedRequestSchema, raw)
export const parseAssetDerivedResponse = (raw: unknown) => parseWithSchema(assetDerivedResponseSchema, raw)
export const parseAssetTagSuggestions = (raw: unknown) => parseWithSchema(assetTagSuggestionsSchema, raw)
export const parseAssetDuplicateProposalRequest = (raw: unknown) => parseWithSchema(assetDuplicateProposalRequestSchema, raw)
