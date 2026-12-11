import {
  ASSET_BATCH_SCHEMA,
  ASSET_DERIVED_SCHEMA,
  ASSET_TAG_SUGGESTIONS_SCHEMA,
  applyAssetFieldSet,
  assetBatchRequestSchema,
  assetDerivedRequestSchema,
  assetFieldsMatchExpect,
  assetFieldRestoreSchema,
  assetFieldSetSchema,
  assetTagSuggestionsSchema,
  assetDuplicateProposalRequestSchema,
  ASSET_DUPLICATE_PROPOSAL_SCHEMA,
  buildAssetInverseOp,
  isInCollectionScope,
  type AssetBatchResponse,
  type AssetBatchRequest,
  type AssetDerivedRequest,
  type AssetDerivedResponse,
  type AssetTagSuggestions,
  type AssetBatchItemResult,
} from '../../packages/contracts/src/asset-library.js';
import { assetCardTags, assetCardTextView } from '../../packages/contracts/src/asset-library.js';
import { hasForbiddenHostPathDeep } from '../../packages/contracts/src/asset-uri.js';
import { assetDerivedResponseSchema, assetBatchResponseSchema } from '../../packages/contracts/src/asset-library.js';
import type { ArtifactService, StoredArtifact } from './artifacts.js';
import type { Store } from './core.js';
import { computeDigest, id, now } from './shared/primitives.js';
import { ControlPlaneApiError } from './errors.js';
import { stripSecretText } from './import/secrets.js';
import { createHash } from 'node:crypto';
import type { CleanupProposal } from '../../packages/contracts/src/assets-hub.js';

const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
const RECEIPT_LIMIT = 500;
type ReceiptEntry = { at: number; scope: string };
type StoredBatchReceipt = Omit<AssetBatchResponse, 'replayed'>;

function parseError(issues: readonly { path: readonly (string | number)[]; message: string }[]) {
  return new ControlPlaneApiError(400, 'invalid_argument', 'Invalid asset library request.', false, 'fix_input', undefined, {
    issues: issues.map((issue) => ({ fieldPath: issue.path.join('.') || '$', message: issue.message })),
  });
}

function schemaParse<T>(schema: { safeParse(value: unknown): any }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw parseError(parsed.error.issues);
}

function compactBatch(response: AssetBatchResponse): StoredBatchReceipt {
  return {
    schema: ASSET_BATCH_SCHEMA,
    batch_ref: response.batch_ref,
    intent: response.intent,
    status: response.status,
    applied: response.applied,
    noop: response.noop,
    conflicts: response.conflicts,
    failed: response.failed,
    results: response.results.map(({ item: _item, note_after: _note, ...result }) => result),
    inverse: response.inverse,
    library_revision: response.library_revision,
  };
}

function isPrivateLocked(item: StoredArtifact, locked: boolean) {
  return locked && item.sensitivity === 'private';
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export class AssetLibraryService {
  readonly librarySeq = new Map<string, number>();
  private readonly digestByRef = new Map<string, string>();
  private readonly digestIndex = new Map<string, { seq: number; groups: Map<string, string[]> }>();
  private readonly receipts: ReceiptEntry[] = [];

  constructor(private readonly store: Store, private readonly artifacts: ArtifactService) {
    store.subscribers.add((event) => {
      if (!event.event_type.startsWith('artifact.')) return;
      if (event.event_type === 'artifact.batch_updated' || event.event_type === 'artifact.derived_updated') return;
      const owner = event.correlation.owner_ref;
      if (owner) this.bump(owner);
    });
  }

  private bump(owner: string) {
    this.librarySeq.set(owner, (this.librarySeq.get(owner) ?? 0) + 1);
    this.digestIndex.delete(owner);
  }

  private mutate(owner: string) {
    this.bump(owner);
    return this.librarySeq.get(owner) ?? 0;
  }

  requireIdempotencyKey(key: string | undefined, what: string) {
    if (!key?.trim()) throw new ControlPlaneApiError(400, 'idempotency_key_required', `${what} requires an Idempotency-Key.`);
    return key;
  }

  private pruneReceipts(owner: string) {
    const cutoff = Date.now() - RECEIPT_TTL_MS;
    for (const [scope, entry] of this.store.mutationIdempotency) {
      if (!scope.startsWith(`${owner}:artifact_`)) continue;
      const meta = this.receipts.find((candidate) => candidate.scope === scope);
      if (meta && meta.at < cutoff) {
        this.store.mutationIdempotency.delete(scope);
        this.receipts.splice(this.receipts.indexOf(meta), 1);
      }
    }
    while (this.receipts.filter((entry) => entry.scope.startsWith(`${owner}:artifact_`)).length >= RECEIPT_LIMIT) {
      const index = this.receipts.findIndex((entry) => entry.scope.startsWith(`${owner}:artifact_`));
      if (index < 0) break;
      const [oldest] = this.receipts.splice(index, 1);
      if (oldest) this.store.mutationIdempotency.delete(oldest.scope);
    }
  }

  private replay<T>(scope: string, digest: string): T | undefined {
    const existing = this.store.mutationIdempotency.get(scope);
    if (!existing) return undefined;
    if (existing.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different payload.');
    return structuredClone(existing.result) as T;
  }

  private save(owner: string, scope: string, digest: string, result: unknown) {
    this.pruneReceipts(owner);
    this.store.mutationIdempotency.set(scope, { digest, result: structuredClone(result) });
    this.receipts.push({ at: Date.now(), scope });
  }

  private item(owner: string, ref: string) {
    return this.store.artifacts.get(ref)?.owner_ref === owner ? this.store.artifacts.get(ref) : undefined;
  }

  private card(owner: string, ref: string, locked: boolean) {
    const card = this.artifacts.spatialIndex(owner, locked, { refs: ref, limit: '1' }).items[0];
    return card;
  }

  private materialize(owner: string, locked: boolean, response: StoredBatchReceipt, replayed = false): AssetBatchResponse {
    const results = response.results.map((result) => {
      if (result.outcome !== 'applied' && result.outcome !== 'conflict') return result;
      const item = this.card(owner, result.artifact_ref, locked);
      if (!item) return result;
      const { excerpt: _excerpt, ...safeItem } = item;
      return !hasForbiddenHostPathDeep(safeItem) ? { ...result, item: safeItem } : result;
    });
    return assetBatchResponseSchema.parse({ ...response, results, ...(replayed ? { replayed: true } : {}) });
  }

  batch(owner: string, raw: unknown, key: string | undefined, locked: boolean, assertWritable: () => void): AssetBatchResponse {
    assertWritable();
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before editing artifacts.', false, 'unlock_device');
    const idempotencyKey = this.requireIdempotencyKey(key, 'Asset batch mutation');
    const request = schemaParse<AssetBatchRequest>(assetBatchRequestSchema, raw);
    const digest = computeDigest(canonicalJson(request));
    const scope = `${owner}:artifact_batch:${idempotencyKey}`;
    if (request.intent !== 'seen') {
      const prior = this.replay<StoredBatchReceipt>(scope, digest);
      if (prior) return this.materialize(owner, locked, prior, true);
    }
    const restore = request.intent === 'undo' || request.intent === 'redo';
    const seen = request.intent === 'seen';
    const batchRef = id('abt');
    const staged: Array<{ artifact: StoredArtifact; next: StoredArtifact }> = [];
    const inverse: NonNullable<AssetBatchResponse['inverse']>['ops'] = [];
    const results: AssetBatchItemResult[] = [];
    for (const op of request.ops) {
      const artifact = this.item(owner, op.artifact_ref);
      if (!artifact) { results.push({ artifact_ref: op.artifact_ref, outcome: 'not_found', reason: 'not_found' }); continue; }
      const revision = artifact.revision ?? 1;
      if (op.expected_revision !== undefined && op.expected_revision !== revision) {
        results.push({ artifact_ref: op.artifact_ref, outcome: 'conflict', reason: 'revision_mismatch', current_revision: revision });
        continue;
      }
      if (op.expect && !assetFieldsMatchExpect(artifact, op.expect)) {
        results.push({ artifact_ref: op.artifact_ref, outcome: 'conflict', reason: 'expect_mismatch', current_revision: revision });
        continue;
      }
      const parsedSet = (restore ? assetFieldRestoreSchema : assetFieldSetSchema).parse(op.set);
      const applied = applyAssetFieldSet(artifact, parsedSet, restore ? 'restore' : 'forward', now(), { sanitizeText: (value) => stripSecretText(value).text });
      if (!applied.ok) { results.push({ artifact_ref: op.artifact_ref, outcome: 'invalid', reason: applied.reason }); continue; }
      if (!applied.changed) { results.push({ artifact_ref: op.artifact_ref, outcome: 'noop', revision_before: revision }); continue; }
      const next = { ...artifact, ...applied.next, revision: seen ? revision : revision + 1 } as StoredArtifact;
      staged.push({ artifact, next });
      const undo = seen ? null : buildAssetInverseOp(op.artifact_ref, artifact, next, applied.touched);
      if (undo) inverse.push(undo);
      results.push({ artifact_ref: op.artifact_ref, outcome: 'applied', revision_before: revision, revision_after: next.revision, ...(!seen && !undo ? { undoable: false } : {}), ...(request.intent === 'note' ? { note_after: next.note ?? null } : {}) });
    }
    const appliedCount = staged.length;
    const noop = results.filter((result) => result.outcome === 'noop').length;
    const conflicts = results.filter((result) => result.outcome === 'conflict').length;
    const failed = results.length - appliedCount - noop - conflicts;
    if (request.atomic && (conflicts > 0 || failed > 0)) {
      throw new ControlPlaneApiError(409, 'batch_conflict', 'Atomic asset batch has conflicts.', false, 'fetch_latest_and_repreview', undefined, { results });
    }
    const pileTouched = request.intent === 'pile' || request.intent === 'unpile' || (request.intent === 'undo' || request.intent === 'redo') && staged.some(({ artifact, next }) => artifact.pile_ref !== next.pile_ref || artifact.pile_cover !== next.pile_cover || artifact.pile_order !== next.pile_order);
    if (pileTouched) {
      const pileRefs = new Set<string>();
      for (const { artifact, next } of staged) {
        if (artifact.pile_ref) pileRefs.add(artifact.pile_ref);
        if (next.pile_ref) pileRefs.add(next.pile_ref);
      }
      const projected = new Map<string, StoredArtifact>();
      for (const artifact of this.store.artifacts.values()) if (artifact.owner_ref === owner) projected.set(artifact.artifact_ref, artifact);
      for (const { next } of staged) projected.set(next.artifact_ref, next);
      for (const pileRef of pileRefs) {
        const members = [...projected.values()].filter((artifact) => artifact.owner_ref === owner && artifact.pile_ref === pileRef);
        if (members.length > 0 && members.filter((artifact) => artifact.pile_cover === true).length !== 1) {
          throw new ControlPlaneApiError(409, 'pile_invariant', 'Each pile must have exactly one cover.', false, 'inspect_status');
        }
      }
    }
    for (const { next } of staged) this.store.artifacts.set(next.artifact_ref, next);
    const libraryRevision = appliedCount ? this.mutate(owner) : (this.librarySeq.get(owner) ?? 0);
    const status = appliedCount === 0 && (conflicts > 0 || failed > 0) ? 'rejected' : appliedCount > 0 && (conflicts > 0 || failed > 0) ? 'partial' : 'applied';
    const response = assetBatchResponseSchema.parse({
      schema: ASSET_BATCH_SCHEMA, batch_ref: batchRef, intent: request.intent, status, applied: appliedCount, noop, conflicts, failed,
      results, inverse: inverse.length ? { ops: inverse } : null, library_revision: libraryRevision,
    });
    if (request.intent !== 'seen') this.save(owner, scope, digest, compactBatch(response));
    if (appliedCount > 0) this.store.emit('artifact.batch_updated', batchRef, { owner_ref: owner, artifact_ref: batchRef }, { intent: request.intent, applied: appliedCount, refs: results.filter((result) => result.outcome === 'applied').slice(0, 64).map((result) => result.artifact_ref), library_revision: libraryRevision });
    const projected = this.materialize(owner, locked, compactBatch(response));
    return request.intent === 'note'
      ? assetBatchResponseSchema.parse({ ...projected, results: projected.results.map((result, index) => ({ ...result, ...(response.results[index]?.note_after !== undefined ? { note_after: response.results[index]?.note_after } : {}) })) })
      : projected;
  }

  derived(owner: string, raw: unknown, key: string | undefined, locked: boolean, assertWritable: () => void): AssetDerivedResponse {
    assertWritable();
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before editing artifacts.', false, 'unlock_device');
    const idempotencyKey = this.requireIdempotencyKey(key, 'Derived artifact mutation');
    const request = schemaParse<AssetDerivedRequest>(assetDerivedRequestSchema, raw);
    const digest = computeDigest(canonicalJson(request));
    const scope = `${owner}:artifact_derived:${idempotencyKey}`;
    const prior = this.replay<AssetDerivedResponse>(scope, digest);
    if (prior) return assetDerivedResponseSchema.parse(prior);
    const results: AssetDerivedResponse['results'] = request.items.map(({ artifact_ref, palette }) => {
      const artifact = this.item(owner, artifact_ref);
      if (!artifact) return { artifact_ref, outcome: 'not_found' as const };
      if (artifact.kind !== 'image' && !artifact.mime.startsWith('image/')) return { artifact_ref, outcome: 'unsupported_kind' as const };
      if (artifact.mime === 'image/svg+xml') return { artifact_ref, outcome: 'unsupported_kind' as const };
      if (artifact.palette?.sampler === palette.sampler) return { artifact_ref, outcome: 'exists' as const };
      artifact.palette = { hsl: palette.hsl.map((hsl) => [...hsl] as [number, number, number]), weights: [...palette.weights], sampler: palette.sampler, sample_px: palette.sample_px };
      return { artifact_ref, outcome: 'stored' as const };
    });
    const stored = results.some((result) => result.outcome === 'stored');
    const libraryRevision = stored ? this.mutate(owner) : (this.librarySeq.get(owner) ?? 0);
    const response = assetDerivedResponseSchema.parse({ schema: ASSET_DERIVED_SCHEMA, results, library_revision: libraryRevision });
    this.save(owner, scope, digest, response);
    if (stored) {
      const derivedRef = id('derived');
      this.store.emit('artifact.derived_updated', derivedRef, { owner_ref: owner, artifact_ref: derivedRef }, { refs: results.filter((result) => result.outcome === 'stored').map((result) => result.artifact_ref), library_revision: libraryRevision });
    }
    return response;
  }

  dupGroupOf(owner: string, ref: string): string | undefined {
    const artifact = this.item(owner, ref);
    if (!artifact || artifact.trashed_at) return undefined;
    const digest = this.digestFor(artifact);
    const index = this.digestIndex.get(owner);
    if (!index || index.seq !== (this.librarySeq.get(owner) ?? 0)) this.rebuildDigestIndex(owner);
    const refs = this.digestIndex.get(owner)?.groups.get(digest) ?? [];
    if (refs.length < 2) return undefined;
    return `dup_${computeDigest(`${owner}:${digest}`).slice(-16)}`;
  }

  private digestFor(artifact: StoredArtifact) {
    const existing = this.digestByRef.get(artifact.artifact_ref);
    if (existing) return existing;
    let digest: string;
    try {
      const bytes = this.artifacts.readRawBytes(artifact.owner_ref, artifact.artifact_ref, false).bytes;
      digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    } catch {
      const raw = artifact.content;
      const value = raw && 'text' in raw ? raw.text : raw && 'blob' in raw ? raw.blob : raw && 'fixture' in raw ? raw.fixture : `${artifact.kind}:${artifact.title}`;
      digest = computeDigest(value);
    }
    this.digestByRef.set(artifact.artifact_ref, digest);
    return digest;
  }

  private rebuildDigestIndex(owner: string) {
    const groups = new Map<string, string[]>();
    for (const artifact of this.store.artifacts.values()) {
      if (artifact.owner_ref !== owner || !artifact.artifact_ref.startsWith('art_') || artifact.trashed_at) continue;
      const digest = this.digestFor(artifact);
      groups.set(digest, [...(groups.get(digest) ?? []), artifact.artifact_ref]);
    }
    this.digestIndex.set(owner, { seq: this.librarySeq.get(owner) ?? 0, groups });
  }

  duplicateProposal(owner: string, raw: unknown, key: string | undefined, locked: boolean, assertWritable: () => void, steward: { createProposal(owner: string, input: { action_kind: 'archive_artifact'; title: string; summary: string; risk_score: number; affected_assets: Array<{ asset_ref: string; domain: 'artifact_knowledge'; display_name: string; opaque_ref?: string }>; estimated_reclaim_bytes: number; estimated_savings_summary: string; irreversible_note: string }): CleanupProposal }): CleanupProposal {
    assertWritable();
    if (locked) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before creating cleanup proposals.', false, 'unlock_device');
    const idempotencyKey = this.requireIdempotencyKey(key, 'Duplicate proposal');
    const request = schemaParse<{ schema: typeof ASSET_DUPLICATE_PROPOSAL_SCHEMA; groups: Array<{ dup_group: string; keep_ref: string; member_refs: string[] }> }>(assetDuplicateProposalRequestSchema, raw);
    const digest = computeDigest(canonicalJson(request));
    const scope = `${owner}:artifact_duplicate_proposal:${idempotencyKey}`;
    const prior = this.replay<CleanupProposal>(scope, digest);
    if (prior) return prior;
    const affected: Array<{ asset_ref: string; domain: 'artifact_knowledge'; display_name: string; opaque_ref?: string }> = [];
    for (const group of request.groups) {
      const requested = [...new Set(group.member_refs)].sort();
      if (requested.length !== group.member_refs.length || !requested.includes(group.keep_ref)) throw new ControlPlaneApiError(409, 'group_changed', 'Duplicate group changed.', true, 'fetch_latest_and_repreview');
      const current = [...this.store.artifacts.values()].filter((artifact) => artifact.owner_ref === owner && !artifact.trashed_at && this.dupGroupOf(owner, artifact.artifact_ref) === group.dup_group).map((artifact) => artifact.artifact_ref).sort();
      if (current.length !== requested.length || current.some((ref, index) => ref !== requested[index])) throw new ControlPlaneApiError(409, 'group_changed', 'Duplicate group changed.', true, 'fetch_latest_and_repreview');
      for (const ref of requested) {
        if (ref === group.keep_ref) continue;
        const artifact = this.item(owner, ref);
        if (!artifact || artifact.trashed_at) throw new ControlPlaneApiError(409, 'group_changed', 'Duplicate group changed.', true, 'fetch_latest_and_repreview');
        affected.push({ asset_ref: ref, domain: 'artifact_knowledge', display_name: assetCardTextView(artifact.title, 200) ?? ref, opaque_ref: ref });
      }
    }
    const proposal = steward.createProposal(owner, {
      action_kind: 'archive_artifact',
      title: '整理重复资产（移入回收站）',
      summary: `整理重复项（不释放磁盘空间），待移入回收站 ${affected.length} 项。`,
      risk_score: 15,
      affected_assets: affected,
      estimated_reclaim_bytes: 0,
      estimated_savings_summary: '整理重复项（不释放磁盘空间）',
      irreversible_note: '仅移入回收站，可恢复；不删除文件',
    });
    this.save(owner, scope, digest, proposal);
    return proposal;
  }

  tagSuggestions(owner: string, ref: string, limit: number, locked: boolean): AssetTagSuggestions {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new ControlPlaneApiError(400, 'invalid_argument', 'limit must be between 1 and 10.');
    const target = this.item(owner, ref);
    if (!target) throw new ControlPlaneApiError(404, 'not_found', 'Artifact not found.');
    const response = { schema: ASSET_TAG_SUGGESTIONS_SCHEMA, artifact_ref: ref, device_locked: locked, suggestions: [] as AssetTagSuggestions['suggestions'] };
    if (isPrivateLocked(target, locked)) return response;
    const present = new Set((target.tags ?? []).map((tag) => tag.toLowerCase()));
    const candidates = new Map<string, { tag: string; source: AssetTagSuggestions['suggestions'][number]['source']; weight: number; frequency: number }>();
    const priority = { same_run: 3, same_collection: 2, same_bot: 1, library_top: 0 };
    const owned = [...this.store.artifacts.values()].filter((artifact) => artifact.owner_ref === owner && artifact.artifact_ref.startsWith('art_') && artifact !== target && !artifact.trashed_at && !(locked && artifact.sensitivity === 'private'));
    owned.forEach((artifact, index) => {
      const sameRun = !!target.run_ref && artifact.run_ref === target.run_ref;
      const sameCollection = !!target.collection && !!artifact.collection && isInCollectionScope(artifact.collection, target.collection, true);
      const sameBot = !!target.bot_ref && artifact.bot_ref === target.bot_ref;
      const source = sameRun ? 'same_run' : sameCollection ? 'same_collection' : sameBot ? 'same_bot' : 'library_top';
      const weight = (sameRun ? 3 : 0) + (sameCollection ? 2 : 0) + (sameBot ? 1 : 0) + (index < 20 ? 0.5 : 0);
      for (const rawTag of assetCardTags(artifact.tags)) {
        const tag = assetCardTextView(rawTag, 24);
        if (!tag || present.has(tag.toLowerCase())) continue;
        const key = tag.toLowerCase();
        const previous = candidates.get(key);
        candidates.set(key, { tag: previous?.tag ?? tag, source: previous && priority[previous.source] > priority[source] ? previous.source : source, weight: (previous?.weight ?? 0) + weight, frequency: (previous?.frequency ?? 0) + 1 });
      }
    });
    const ranked = [...candidates.values()].sort((a, b) => b.weight - a.weight || b.frequency - a.frequency || a.tag.localeCompare(b.tag)).slice(0, limit);
    const max = ranked[0]?.weight ?? 1;
    response.suggestions = ranked.map(({ tag, source, weight }) => ({ tag, source, score: Math.min(1, weight / max) }));
    return assetTagSuggestionsSchema.parse(response);
  }
}
