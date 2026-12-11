import { and, asc, eq } from 'drizzle-orm';
import type {
  AssetRecord,
  CleanupProposal,
  StewardBrief,
  SubscriptionItem,
} from '../../../packages/contracts/src/assets-hub.js';
import type { AssistantDb } from '../db/client.js';
import { ensureAssetHubTables } from '../db/migrate.js';
import {
  assistantAssetRecords,
  assistantAssetSubscriptions,
  assistantStewardBriefs,
  assistantStewardProposals,
} from '../db/schema.js';

const parseJson = <T>(v: unknown): T => (typeof v === 'string' ? JSON.parse(v) : v) as T;

export interface AssetHubHydrationTarget {
  hydrateAssetRecord(record: AssetRecord): void;
  hydrateSubscription(item: SubscriptionItem): void;
  hydrateBrief(brief: StewardBrief): void;
  hydrateProposal(proposal: CleanupProposal): void;
}

/**
 * Durable PGlite/PostgreSQL write-through persistence store for Personal Asset Hub & Steward Patrol:
 * - `assistant_asset_records`
 * - `assistant_asset_subscriptions`
 * - `assistant_steward_briefs`
 * - `assistant_steward_proposals`
 *
 * Fail-closed: write errors are recorded in `lastWriteError` and rethrown on `settle()`.
 * Fresh databases remain cleanly empty (zero fake seeded rows).
 */
export class AssetHubPersistenceStore {
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  private pendingErrors: unknown[] = [];
  /** Last write-through failure; surfaced to operators/tests and rethrown on `settle()`. */
  lastWriteError?: unknown;

  async attach(db: AssistantDb, target: AssetHubHydrationTarget): Promise<void> {
    await ensureAssetHubTables(db);
    this.db = db;

    const recordRows = await db
      .select()
      .from(assistantAssetRecords)
      .orderBy(asc(assistantAssetRecords.observedAt));
    for (const row of recordRows) {
      const rec = parseJson<AssetRecord>(row.dataJson);
      target.hydrateAssetRecord({
        ...rec,
        asset_ref: row.assetRef,
        owner_ref: row.ownerRef,
        domain: row.domain as AssetRecord['domain'],
        collector_id: row.collectorId,
        external_key: row.externalKey,
        health_state: row.healthState as AssetRecord['health_state'],
      });
    }

    const subRows = await db
      .select()
      .from(assistantAssetSubscriptions)
      .orderBy(asc(assistantAssetSubscriptions.createdAt));
    for (const row of subRows) {
      const item = parseJson<SubscriptionItem>(row.dataJson);
      target.hydrateSubscription({
        ...item,
        subscription_ref: row.subscriptionRef,
        owner_ref: row.ownerRef,
        category: row.category as SubscriptionItem['category'],
        status: row.status as SubscriptionItem['status'],
        expires_at: row.expiresAt,
      });
    }

    const briefRows = await db
      .select()
      .from(assistantStewardBriefs)
      .orderBy(asc(assistantStewardBriefs.createdAt));
    for (const row of briefRows) {
      const brief = parseJson<StewardBrief>(row.dataJson);
      target.hydrateBrief({
        ...brief,
        brief_ref: row.briefRef,
        owner_ref: row.ownerRef,
        cadence: row.cadence as StewardBrief['cadence'],
      });
    }

    const proposalRows = await db
      .select()
      .from(assistantStewardProposals)
      .orderBy(asc(assistantStewardProposals.createdAt));
    for (const row of proposalRows) {
      const proposal = parseJson<CleanupProposal>(row.dataJson);
      target.hydrateProposal({
        ...proposal,
        proposal_ref: row.proposalRef,
        owner_ref: row.ownerRef,
        status: row.status as CleanupProposal['status'],
        proposal_digest: row.proposalDigest,
      });
    }
  }

  isAttached(): boolean {
    return this.db !== undefined;
  }

  reset(): void {
    this.db = undefined;
    this.pending = [];
    this.pendingErrors = [];
    this.lastWriteError = undefined;
  }

  async settle(): Promise<void> {
    while (this.pending.length > 0) {
      const batch = this.pending.splice(0, this.pending.length);
      await Promise.all(batch);
    }
    if (this.pendingErrors.length > 0) {
      const errors = this.pendingErrors.splice(0, this.pendingErrors.length);
      const first = errors[0];
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  private track(op: Promise<unknown>): void {
    const guarded = op.catch((err) => {
      this.lastWriteError = err;
      this.pendingErrors.push(err);
      console.error('[assets-hub-store] db write failed:', err);
    });
    this.pending.push(guarded);
  }

  persistAssetRecord(record: AssetRecord): void {
    if (!this.db) return;
    const data = structuredClone(record);
    const values = {
      assetRef: record.asset_ref,
      ownerRef: record.owner_ref,
      domain: record.domain,
      collectorId: record.collector_id,
      externalKey: record.external_key,
      healthState: record.health_state,
      dataJson: data,
      observedAt: new Date(record.observed_at),
      updatedAt: new Date(record.updated_at),
    };
    this.track(
      this.db
        .insert(assistantAssetRecords)
        .values(values)
        .onConflictDoUpdate({
          target: assistantAssetRecords.assetRef,
          set: {
            collectorId: values.collectorId,
            healthState: values.healthState,
            dataJson: data,
            observedAt: values.observedAt,
            updatedAt: values.updatedAt,
          },
        }),
    );
  }

  deleteAssetRecord(ownerRef: string, assetRef: string): void {
    if (!this.db) return;
    this.track(
      this.db
        .delete(assistantAssetRecords)
        .where(and(eq(assistantAssetRecords.ownerRef, ownerRef), eq(assistantAssetRecords.assetRef, assetRef))),
    );
  }

  persistSubscription(item: SubscriptionItem): void {
    if (!this.db) return;
    const data = structuredClone(item);
    const values = {
      subscriptionRef: item.subscription_ref,
      ownerRef: item.owner_ref,
      category: item.category,
      status: item.status,
      expiresAt: item.expires_at,
      dataJson: data,
      createdAt: new Date(item.created_at),
      updatedAt: new Date(item.updated_at),
    };
    this.track(
      this.db
        .insert(assistantAssetSubscriptions)
        .values(values)
        .onConflictDoUpdate({
          target: assistantAssetSubscriptions.subscriptionRef,
          set: {
            category: values.category,
            status: values.status,
            expiresAt: values.expiresAt,
            dataJson: data,
            updatedAt: values.updatedAt,
          },
        }),
    );
  }

  deleteSubscription(ownerRef: string, subscriptionRef: string): void {
    if (!this.db) return;
    this.track(
      this.db
        .delete(assistantAssetSubscriptions)
        .where(
          and(
            eq(assistantAssetSubscriptions.ownerRef, ownerRef),
            eq(assistantAssetSubscriptions.subscriptionRef, subscriptionRef),
          ),
        ),
    );
  }

  persistBrief(brief: StewardBrief): void {
    if (!this.db) return;
    const data = structuredClone(brief);
    const values = {
      briefRef: brief.brief_ref,
      ownerRef: brief.owner_ref,
      cadence: brief.cadence,
      dataJson: data,
      createdAt: new Date(brief.created_at),
    };
    this.track(
      this.db
        .insert(assistantStewardBriefs)
        .values(values)
        .onConflictDoUpdate({
          target: assistantStewardBriefs.briefRef,
          set: {
            cadence: values.cadence,
            dataJson: data,
          },
        }),
    );
  }

  persistProposal(proposal: CleanupProposal): void {
    if (!this.db) return;
    const data = structuredClone(proposal);
    const values = {
      proposalRef: proposal.proposal_ref,
      ownerRef: proposal.owner_ref,
      status: proposal.status,
      proposalDigest: proposal.proposal_digest,
      expiresAt: new Date(proposal.expires_at),
      dataJson: data,
      createdAt: new Date(proposal.created_at),
      updatedAt: new Date(proposal.updated_at),
    };
    this.track(
      this.db
        .insert(assistantStewardProposals)
        .values(values)
        .onConflictDoUpdate({
          target: assistantStewardProposals.proposalRef,
          set: {
            status: values.status,
            expiresAt: values.expiresAt,
            dataJson: data,
            updatedAt: values.updatedAt,
          },
        }),
    );
  }
}
