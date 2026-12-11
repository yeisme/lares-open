import { isAssetRecordSensitive } from './uri-resolver.js';
import type { AssetAndMemoryService } from './asset-and-memory-service.js';
import { createHash } from 'node:crypto';
import {
  ASSET_DOMAINS,
  ASSET_RECORD_SCHEMA,
  ASSET_SUBSCRIPTION_SCHEMA,
  ASSET_SUMMARY_SCHEMA,
  DEFAULT_SUBSCRIPTION_REMIND_DAYS,
  isAssetDomain,
  isAssetHealthState,
  opaqueGrantTokenSchema,
  parseAssetRecord,
  parseSubscriptionCreateInput,
  subscriptionItemSchema,
  type AssetDomain,
  type AssetDomainSummary,
  type AssetHealthState,
  type AssetRecord,
  type AssetRecordList,
  type AssetSummary,
  type SubscriptionCategory,
  type SubscriptionItem,
  type SubscriptionList,
  type SubscriptionStatus,
} from '../../../packages/contracts/src/assets-hub.js';
import { ControlPlaneApiError } from '../errors.js';
import type { AssetHubPersistenceStore } from './store.js';

const HOST_ABS_PATH_RE = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/;
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
const DAY_MS = 86_400_000;

export interface AssetUpsertInput {
  owner_ref: string;
  domain: AssetDomain;
  collector_id: string;
  external_key: string;
  display_name: string;
  health_state: AssetHealthState;
  summary?: string;
  opaque_ref?: string;
  size_bytes?: number;
  tags?: string[];
  metadata?: Record<string, unknown>;
  observed_at?: string;
}

export interface AssetUpsertResult {
  record: AssetRecord;
  created: boolean;
  changed: boolean;
}

export interface AssetRecordListQuery {
  domain?: AssetDomain;
  health_state?: AssetHealthState;
  collector_id?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AssetSummaryOptions {
  redactedSkippedTotal?: number;
  pendingProposalsCount?: number;
  nowIso?: string;
}

function normalizeOwnerRef(ownerRef: string): string {
  const trimmed = ownerRef.trim();
  if (!trimmed) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'owner_ref must be a non-empty string.');
  }
  return trimmed;
}

function normalizePagination(limit?: number, offset?: number): { limit: number; offset: number } {
  const safeLimit =
    limit === undefined || !Number.isFinite(limit)
      ? DEFAULT_PAGE_LIMIT
      : Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.trunc(limit)));
  const safeOffset =
    offset === undefined || !Number.isFinite(offset) ? 0 : Math.max(0, Math.trunc(offset));
  return { limit: safeLimit, offset: safeOffset };
}

function makeCompositeKey(ownerRef: string, domain: AssetDomain, externalKey: string): string {
  return `${ownerRef}\0${domain}\0${externalKey}`;
}

function makeDeterministicAssetRef(ownerRef: string, domain: AssetDomain, externalKey: string): string {
  const digest = createHash('sha256')
    .update(`${ownerRef}|${domain}|${externalKey}`)
    .digest('hex')
    .slice(0, 16);
  return `ast_${domain}_${digest}`;
}

function assertOpaqueRef(opaqueRef: string | undefined): void {
  if (opaqueRef === undefined) return;
  const parsed = opaqueGrantTokenSchema.safeParse(opaqueRef);
  if (!parsed.success) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      'opaque_ref must be an opaque token and must not contain a raw host path.',
    );
  }
}

function assertNoHostPathInExternalKey(externalKey: string): void {
  if (HOST_ABS_PATH_RE.test(externalKey.trim())) {
    throw new ControlPlaneApiError(
      400,
      'invalid_argument',
      'external_key must not be a raw host absolute path; use an opaque identifier.',
    );
  }
}

function stableEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Owner-scoped read-only asset ledger spanning all 5 asset domains:
 * `file_workspace`, `artifact_knowledge`, `compute_node`, `model_quota`, `subscription_custom`.
 */
export class AssetRegistry {
  private readonly byKey = new Map<string, AssetRecord>();
  private readonly byRef = new Map<string, AssetRecord>();
  private readonly redactedSkippedByOwnerCollector = new Map<string, Map<string, number>>();
  private persistence?: AssetHubPersistenceStore;

  constructor(persistence?: AssetHubPersistenceStore, private readonly governance?: AssetAndMemoryService) {
    this.persistence = persistence;
  }

  attachPersistence(persistence: AssetHubPersistenceStore): void {
    this.persistence = persistence;
  }

  /** Hydrates a persisted record into memory without writing back to DB. */
  hydrateRecord(record: AssetRecord): void {
    const compositeKey = makeCompositeKey(record.owner_ref, record.domain, record.external_key);
    this.byKey.set(compositeKey, record);
    this.byRef.set(record.asset_ref, record);
    if (this.governance && !this.governance.hasHistory(record.owner_ref, record.asset_ref)) {
      this.governance.publish(record.owner_ref, record.asset_ref, record.display_name, { ...record, sensitive_path_blocked: isAssetRecordSensitive(record) }, record.domain === 'file_workspace');
    }
  }

  upsert(input: AssetUpsertInput, nowIso: string = new Date().toISOString()): AssetUpsertResult {
    const ownerRef = normalizeOwnerRef(input.owner_ref);
    if (!isAssetDomain(input.domain)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', `Unsupported asset domain: ${String(input.domain)}`);
    }
    if (!isAssetHealthState(input.health_state)) {
      throw new ControlPlaneApiError(
        400,
        'invalid_argument',
        `Unsupported asset health_state: ${String(input.health_state)}`,
      );
    }
    assertOpaqueRef(input.opaque_ref);
    assertNoHostPathInExternalKey(input.external_key);

    const compositeKey = makeCompositeKey(ownerRef, input.domain, input.external_key.trim());
    const existing = this.byKey.get(compositeKey);
    const observedAt = input.observed_at ?? nowIso;

    const candidate: AssetRecord = {
      schema: ASSET_RECORD_SCHEMA,
      asset_ref: existing?.asset_ref ?? makeDeterministicAssetRef(ownerRef, input.domain, input.external_key.trim()),
      owner_ref: ownerRef,
      domain: input.domain,
      collector_id: input.collector_id.trim(),
      external_key: input.external_key.trim(),
      display_name: input.display_name.trim(),
      health_state: input.health_state,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
      ...(input.opaque_ref !== undefined ? { opaque_ref: input.opaque_ref } : {}),
      ...(input.size_bytes !== undefined ? { size_bytes: input.size_bytes } : {}),
      ...(input.tags !== undefined ? { tags: [...input.tags] } : {}),
      ...(input.metadata !== undefined ? { metadata: { ...input.metadata } } : {}),
      observed_at: observedAt,
      updated_at: nowIso,
    };

    const parsed = parseAssetRecord(candidate);
    if (!parsed.ok) {
      throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason, false, 'fix_input', undefined, {
        issues: parsed.issues,
      });
    }

    const changed =
      !existing ||
      existing.display_name !== parsed.value.display_name ||
      existing.health_state !== parsed.value.health_state ||
      existing.summary !== parsed.value.summary ||
      existing.opaque_ref !== parsed.value.opaque_ref ||
      existing.size_bytes !== parsed.value.size_bytes ||
      existing.collector_id !== parsed.value.collector_id ||
      !stableEqual(existing.tags, parsed.value.tags) ||
      !stableEqual(existing.metadata, parsed.value.metadata);

    if (changed) this.governance?.publish(ownerRef, parsed.value.asset_ref, parsed.value.display_name, { ...parsed.value, sensitive_path_blocked: isAssetRecordSensitive(parsed.value) }, parsed.value.domain === 'file_workspace');
    this.byKey.set(compositeKey, parsed.value);
    this.byRef.set(parsed.value.asset_ref, parsed.value);
    this.persistence?.persistAssetRecord(parsed.value);

    return {
      record: parsed.value,
      created: !existing,
      changed,
    };
  }

  getRecord(ownerRef: string, assetRef: string): AssetRecord | undefined {
    const owner = normalizeOwnerRef(ownerRef);
    const record = this.byRef.get(assetRef);
    if (!record || record.owner_ref !== owner) return undefined;
    return record;
  }

  removeByKey(ownerRef: string, domain: AssetDomain, externalKey: string): boolean {
    const owner = normalizeOwnerRef(ownerRef);
    const key = makeCompositeKey(owner, domain, externalKey.trim());
    const existing = this.byKey.get(key);
    if (!existing) return false;
    this.byKey.delete(key);
    this.byRef.delete(existing.asset_ref);
    this.persistence?.deleteAssetRecord(owner, existing.asset_ref);
    return true;
  }

  pruneCollectorMissing(
    ownerRef: string,
    collectorId: string,
    activeCompositeSet: ReadonlySet<string>,
  ): number {
    const owner = normalizeOwnerRef(ownerRef);
    let removed = 0;
    for (const [key, record] of this.byKey.entries()) {
      if (record.owner_ref !== owner || record.collector_id !== collectorId) continue;
      if (!activeCompositeSet.has(`${record.domain}\0${record.external_key}`)) {
        this.byKey.delete(key);
        this.byRef.delete(record.asset_ref);
        this.persistence?.deleteAssetRecord(owner, record.asset_ref);
        removed += 1;
      }
    }
    return removed;
  }

  setCollectorRedactedSkipped(ownerRef: string, collectorId: string, count: number): void {
    const owner = normalizeOwnerRef(ownerRef);
    let byCollector = this.redactedSkippedByOwnerCollector.get(owner);
    if (!byCollector) {
      byCollector = new Map();
      this.redactedSkippedByOwnerCollector.set(owner, byCollector);
    }
    byCollector.set(collectorId, Math.max(0, Math.trunc(count)));
  }

  getRedactedSkippedTotal(ownerRef: string): number {
    const owner = normalizeOwnerRef(ownerRef);
    const byCollector = this.redactedSkippedByOwnerCollector.get(owner);
    if (!byCollector) return 0;
    let total = 0;
    for (const count of byCollector.values()) total += count;
    return total;
  }

  listRecords(ownerRef: string, query: AssetRecordListQuery = {}): AssetRecordList {
    const owner = normalizeOwnerRef(ownerRef);
    const { limit, offset } = normalizePagination(query.limit, query.offset);
    const needle = query.q?.trim().toLowerCase();

    const matched: AssetRecord[] = [];
    for (const record of this.byKey.values()) {
      if (record.owner_ref !== owner) continue;
      if (query.domain && record.domain !== query.domain) continue;
      if (query.health_state && record.health_state !== query.health_state) continue;
      if (query.collector_id && record.collector_id !== query.collector_id) continue;
      if (needle) {
        const hay = `${record.display_name} ${record.summary ?? ''} ${record.external_key}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      matched.push(record);
    }

    matched.sort((a, b) => {
      if (a.observed_at !== b.observed_at) return b.observed_at.localeCompare(a.observed_at);
      return a.asset_ref.localeCompare(b.asset_ref);
    });

    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
    };
  }

  getSummary(ownerRef: string, options: AssetSummaryOptions = {}): AssetSummary {
    const owner = normalizeOwnerRef(ownerRef);
    const observedAt = options.nowIso ?? new Date().toISOString();
    const byHealth = { healthy: 0, warning: 0, critical: 0, unknown: 0 };

    const domainMap = new Map<AssetDomain, AssetDomainSummary>();
    for (const domain of ASSET_DOMAINS) {
      domainMap.set(domain, {
        domain,
        total: 0,
        healthy: 0,
        warning: 0,
        critical: 0,
        unknown: 0,
      });
    }

    let totalAssets = 0;
    for (const record of this.byKey.values()) {
      if (record.owner_ref !== owner) continue;
      totalAssets += 1;
      byHealth[record.health_state] += 1;
      const bucket = domainMap.get(record.domain)!;
      bucket.total += 1;
      bucket[record.health_state] += 1;
      if (!bucket.last_observed_at || record.observed_at > bucket.last_observed_at) {
        bucket.last_observed_at = record.observed_at;
      }
    }

    return {
      schema: ASSET_SUMMARY_SCHEMA,
      observed_at: observedAt,
      total_assets: totalAssets,
      by_health: byHealth,
      domains: ASSET_DOMAINS.map((domain) => domainMap.get(domain)!),
      redacted_skipped_total: options.redactedSkippedTotal ?? this.getRedactedSkippedTotal(owner),
      pending_proposals_count: Math.max(0, Math.trunc(options.pendingProposalsCount ?? 0)),
    };
  }
}

// ---------------------------------------------------------------- SubscriptionStore

export interface SubscriptionListQuery {
  status?: SubscriptionStatus;
  category?: SubscriptionCategory;
  limit?: number;
  offset?: number;
}

function parseExpiryMs(isoDateOrDateTime: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoDateOrDateTime)) {
    return Date.parse(`${isoDateOrDateTime}T23:59:59.999Z`);
  }
  return Date.parse(isoDateOrDateTime);
}

export function deriveSubscriptionStatus(
  expiresAt: string,
  remindDaysBefore: number,
  nowIso: string = new Date().toISOString(),
  cancelled = false,
): SubscriptionStatus {
  if (cancelled) return 'cancelled';
  const nowMs = Date.parse(nowIso);
  const expMs = parseExpiryMs(expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expMs)) return 'active';
  if (expMs < nowMs) return 'expired';
  const daysRemaining = (expMs - nowMs) / DAY_MS;
  if (daysRemaining <= remindDaysBefore) return 'expiring_soon';
  return 'active';
}

export function daysUntilExpiry(expiresAt: string, nowIso: string = new Date().toISOString()): number {
  const nowMs = Date.parse(nowIso);
  const expMs = parseExpiryMs(expiresAt);
  return (expMs - nowMs) / DAY_MS;
}

/**
 * Owner-scoped CRUD ledger for personal subscriptions, domains, servers, SaaS, and API keys.
 */
export class SubscriptionStore {
  private readonly items = new Map<string, SubscriptionItem>();
  private persistence?: AssetHubPersistenceStore;

  constructor(persistence?: AssetHubPersistenceStore) {
    this.persistence = persistence;
  }

  attachPersistence(persistence: AssetHubPersistenceStore): void {
    this.persistence = persistence;
  }

  /** Hydrates a persisted subscription into memory without writing back to DB. */
  hydrate(item: SubscriptionItem): void {
    this.items.set(item.subscription_ref, item);
  }

  create(ownerRef: string, rawInput: unknown, nowIso: string = new Date().toISOString()): SubscriptionItem {
    const owner = normalizeOwnerRef(ownerRef);
    const parsed = parseSubscriptionCreateInput(rawInput);
    if (!parsed.ok) {
      throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason, false, 'fix_input', undefined, {
        issues: parsed.issues,
      });
    }

    const data = parsed.value;
    const subscriptionRef = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const remindDays = data.remind_days_before ?? DEFAULT_SUBSCRIPTION_REMIND_DAYS;
    const status = deriveSubscriptionStatus(data.expires_at, remindDays, nowIso, false);

    const item = subscriptionItemSchema.parse({
      schema: ASSET_SUBSCRIPTION_SCHEMA,
      subscription_ref: subscriptionRef,
      owner_ref: owner,
      ...data,
      remind_days_before: remindDays,
      status,
      created_at: nowIso,
      updated_at: nowIso,
    });

    this.items.set(subscriptionRef, item);
    this.persistence?.persistSubscription(item);
    return item;
  }

  find(ownerRef: string, subscriptionRef: string, nowIso?: string): SubscriptionItem | undefined {
    const owner = normalizeOwnerRef(ownerRef);
    const item = this.items.get(subscriptionRef);
    if (!item || item.owner_ref !== owner) return undefined;
    if (!nowIso) return item;
    return {
      ...item,
      status: deriveSubscriptionStatus(item.expires_at, item.remind_days_before, nowIso, item.status === 'cancelled'),
    };
  }

  get(ownerRef: string, subscriptionRef: string, nowIso?: string): SubscriptionItem {
    const item = this.find(ownerRef, subscriptionRef, nowIso);
    if (!item) {
      throw new ControlPlaneApiError(404, 'not_found', `Subscription ${subscriptionRef} was not found.`);
    }
    return item;
  }

  list(ownerRef: string, query: SubscriptionListQuery = {}, nowIso?: string): SubscriptionList {
    const owner = normalizeOwnerRef(ownerRef);
    const { limit, offset } = normalizePagination(query.limit, query.offset);

    const matched: SubscriptionItem[] = [];
    for (const rawItem of this.items.values()) {
      if (rawItem.owner_ref !== owner) continue;
      const item = nowIso
        ? {
            ...rawItem,
            status: deriveSubscriptionStatus(
              rawItem.expires_at,
              rawItem.remind_days_before,
              nowIso,
              rawItem.status === 'cancelled',
            ),
          }
        : rawItem;
      if (query.status && item.status !== query.status) continue;
      if (query.category && item.category !== query.category) continue;
      matched.push(item);
    }

    matched.sort((a, b) => a.expires_at.localeCompare(b.expires_at) || a.subscription_ref.localeCompare(b.subscription_ref));
    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
    };
  }

  patch(
    ownerRef: string,
    subscriptionRef: string,
    rawPatch: unknown,
    nowIso: string = new Date().toISOString(),
  ): SubscriptionItem {
    const existing = this.get(ownerRef, subscriptionRef);
    if (!rawPatch || typeof rawPatch !== 'object' || Array.isArray(rawPatch)) {
      throw new ControlPlaneApiError(400, 'invalid_argument', 'Patch payload must be a JSON object.');
    }
    const patchObj = rawPatch as Record<string, unknown>;
    const wantsCancelled = patchObj.status === 'cancelled';

    const mergedInput = {
      name: patchObj.name !== undefined ? patchObj.name : existing.name,
      category: patchObj.category !== undefined ? patchObj.category : existing.category,
      provider: patchObj.provider !== undefined ? patchObj.provider : existing.provider,
      cost_amount: patchObj.cost_amount !== undefined ? patchObj.cost_amount : existing.cost_amount,
      currency: patchObj.currency !== undefined ? patchObj.currency : existing.currency,
      billing_cycle: patchObj.billing_cycle !== undefined ? patchObj.billing_cycle : existing.billing_cycle,
      expires_at: patchObj.expires_at !== undefined ? patchObj.expires_at : existing.expires_at,
      renew_at: patchObj.renew_at !== undefined ? patchObj.renew_at : existing.renew_at,
      remind_days_before:
        patchObj.remind_days_before !== undefined ? patchObj.remind_days_before : existing.remind_days_before,
      auto_renew: patchObj.auto_renew !== undefined ? patchObj.auto_renew : existing.auto_renew,
      notes: patchObj.notes !== undefined ? patchObj.notes : existing.notes,
      external_key: patchObj.external_key !== undefined ? patchObj.external_key : existing.external_key,
    };

    const parsed = parseSubscriptionCreateInput(mergedInput);
    if (!parsed.ok) {
      throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason, false, 'fix_input', undefined, {
        issues: parsed.issues,
      });
    }

    const cancelled = wantsCancelled || (patchObj.status === undefined && existing.status === 'cancelled');
    const status = deriveSubscriptionStatus(
      parsed.value.expires_at,
      parsed.value.remind_days_before,
      nowIso,
      cancelled,
    );

    const updated = subscriptionItemSchema.parse({
      schema: ASSET_SUBSCRIPTION_SCHEMA,
      subscription_ref: existing.subscription_ref,
      owner_ref: existing.owner_ref,
      ...parsed.value,
      status,
      created_at: existing.created_at,
      updated_at: nowIso,
    });

    this.items.set(existing.subscription_ref, updated);
    this.persistence?.persistSubscription(updated);
    return updated;
  }

  delete(ownerRef: string, subscriptionRef: string): { deleted: true; subscription_ref: string } {
    const existing = this.get(ownerRef, subscriptionRef);
    this.items.delete(existing.subscription_ref);
    this.persistence?.deleteSubscription(existing.owner_ref, existing.subscription_ref);
    return { deleted: true, subscription_ref: existing.subscription_ref };
  }
}
