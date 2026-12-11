import {
  ALL_SENSITIVE_PATH_DENYLIST,
  DEFAULT_SENSITIVE_PATH_DENYLIST,
  isSensitivePathDenied,
  opaqueGrantTokenSchema,
  type AssetCollectorList,
  type AssetCollectorStatus,
  type AssetCollectorView,
  type AssetDomain,
  type AssetHealthState,
  type AssetSyncResult,
  type AssetSyncResultList,
} from '../../../packages/contracts/src/assets-hub.js';
import type { AssetRegistry, AssetUpsertInput, SubscriptionStore } from './registry.js';

export interface AssetCollectorBatch {
  records: Omit<AssetUpsertInput, 'owner_ref' | 'collector_id'>[];
  redacted_skipped_count: number;
  warnings?: string[];
}

/**
 * Standardized read-only AssetCollector interface.
 * Built-in collectors MUST only read and NEVER mutate host files, nodes, or remote resources.
 */
export interface AssetCollector {
  readonly collector_id: string;
  readonly display_name: string;
  readonly domain: AssetDomain;
  readonly mode: 'readonly';
  readonly enabled: boolean;
  collect(ownerRef: string, nowIso: string): Promise<AssetCollectorBatch>;
}

// ---------------------------------------------------------------- 1. Workspace & Artifacts Collector

export interface WorkspaceEntrySnapshot {
  /** Workspace-relative path (checked against sensitive path denylist; never stored if denied). */
  relative_path: string;
  /** Opaque grant token from localbridge/lares-node (raw host paths are rejected). */
  opaque_ref: string;
  display_name: string;
  domain?: 'file_workspace' | 'artifact_knowledge';
  external_key?: string;
  size_bytes?: number;
  stale_cache_bytes?: number;
  tags?: string[];
  summary?: string;
  health_state?: AssetHealthState;
  metadata?: Record<string, unknown>;
}

export type WorkspaceSnapshotProvider = (
  ownerRef: string,
) => Promise<readonly WorkspaceEntrySnapshot[]> | readonly WorkspaceEntrySnapshot[];

export interface WorkspaceArtifactCollectorOptions {
  provider: WorkspaceSnapshotProvider;
  extraDenylist?: readonly string[];
  enabled?: boolean;
}

/**
 * Read-only workspace and AI artifact collector.
 * Hard-enforces `DEFAULT_SENSITIVE_PATH_DENYLIST` (`.ssh/`, `.env*`, `*.pem`, `*.key`)
 * plus extended credential patterns (`ALL_SENSITIVE_PATH_DENYLIST`).
 */
export class WorkspaceArtifactCollector implements AssetCollector {
  readonly collector_id = 'collector_workspace_artifacts';
  readonly display_name = 'Workspace & Artifacts Collector';
  readonly domain: AssetDomain = 'file_workspace';
  readonly mode = 'readonly' as const;
  readonly enabled: boolean;

  private readonly provider: WorkspaceSnapshotProvider;
  private readonly denylist: readonly string[];

  constructor(options: WorkspaceArtifactCollectorOptions) {
    this.provider = options.provider;
    this.enabled = options.enabled ?? true;
    this.denylist = [
      ...DEFAULT_SENSITIVE_PATH_DENYLIST,
      ...ALL_SENSITIVE_PATH_DENYLIST,
      ...(options.extraDenylist ?? []),
    ];
  }

  async collect(ownerRef: string, nowIso: string): Promise<AssetCollectorBatch> {
    const entries = await this.provider(ownerRef);
    const records: Omit<AssetUpsertInput, 'owner_ref' | 'collector_id'>[] = [];
    const warnings: string[] = [];
    let redactedSkippedCount = 0;

    for (const entry of entries) {
      // Hard-enforce sensitive path denylist on both relative_path and display_name
      if (
        isSensitivePathDenied(entry.relative_path, this.denylist) ||
        isSensitivePathDenied(entry.display_name, this.denylist)
      ) {
        redactedSkippedCount += 1;
        continue;
      }

      // Reject raw host absolute paths in opaque_ref
      if (!opaqueGrantTokenSchema.safeParse(entry.opaque_ref).success) {
        redactedSkippedCount += 1;
        warnings.push('skipped_non_opaque_workspace_ref');
        continue;
      }

      const domain: AssetDomain = entry.domain === 'artifact_knowledge' ? 'artifact_knowledge' : 'file_workspace';
      const externalKey = entry.external_key?.trim() || `${domain}:${entry.opaque_ref}`;

      const safeMetadata: Record<string, unknown> = {
        ...(entry.metadata ?? {}),
        ...(entry.stale_cache_bytes !== undefined ? { stale_cache_bytes: entry.stale_cache_bytes } : {}),
      };
      // Never leak raw paths or secret fields in metadata
      delete safeMetadata.host_path;
      delete safeMetadata.absolute_path;
      delete safeMetadata.raw_content;

      records.push({
        domain,
        external_key: externalKey,
        display_name: entry.display_name.trim(),
        health_state: entry.health_state ?? 'healthy',
        ...(entry.summary ? { summary: entry.summary } : {}),
        opaque_ref: entry.opaque_ref,
        ...(entry.size_bytes !== undefined ? { size_bytes: entry.size_bytes } : {}),
        ...(entry.tags ? { tags: [...entry.tags] } : {}),
        ...(Object.keys(safeMetadata).length > 0 ? { metadata: safeMetadata } : {}),
        observed_at: nowIso,
      });
    }

    return {
      records,
      redacted_skipped_count: redactedSkippedCount,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }
}

// ---------------------------------------------------------------- 2. Fleet Compute & Ports Collector

export interface FleetNodeSnapshot {
  node_id: string;
  display_name: string;
  online: boolean;
  /** Disk usage percentage (0-100); omit when unknown (never zero-fill). */
  disk_usage_percent?: number;
  memory_usage_percent?: number;
  listening_ports?: number[];
  idle_ports?: number[];
  zombie_tasks?: string[];
  opaque_ref?: string;
}

export type FleetSnapshotProvider = (
  ownerRef: string,
) => Promise<readonly FleetNodeSnapshot[]> | readonly FleetNodeSnapshot[];

export class FleetComputeCollector implements AssetCollector {
  readonly collector_id = 'collector_fleet_compute';
  readonly display_name = 'Fleet Compute & Ports Collector';
  readonly domain: AssetDomain = 'compute_node';
  readonly mode = 'readonly' as const;
  readonly enabled: boolean;

  private readonly provider: FleetSnapshotProvider;

  constructor(options: { provider: FleetSnapshotProvider; enabled?: boolean }) {
    this.provider = options.provider;
    this.enabled = options.enabled ?? true;
  }

  async collect(ownerRef: string, nowIso: string): Promise<AssetCollectorBatch> {
    const nodes = await this.provider(ownerRef);
    const records: Omit<AssetUpsertInput, 'owner_ref' | 'collector_id'>[] = [];

    for (const node of nodes) {
      let healthState: AssetHealthState = 'healthy';
      if (!node.online) {
        healthState = 'critical';
      } else if (node.disk_usage_percent === undefined) {
        healthState = 'unknown';
      } else if (node.disk_usage_percent > 85) {
        healthState = 'critical';
      } else if (node.disk_usage_percent >= 75 || (node.idle_ports && node.idle_ports.length > 0)) {
        healthState = 'warning';
      }

      const summaryParts: string[] = [node.online ? 'online' : 'offline'];
      if (node.disk_usage_percent !== undefined) {
        summaryParts.push(`disk ${node.disk_usage_percent.toFixed(1)}%`);
      }
      if (node.listening_ports?.length) {
        summaryParts.push(`${node.listening_ports.length} listening ports`);
      }

      records.push({
        domain: 'compute_node',
        external_key: `node:${node.node_id}`,
        display_name: node.display_name,
        health_state: healthState,
        summary: summaryParts.join(', '),
        ...(node.opaque_ref ? { opaque_ref: node.opaque_ref } : {}),
        metadata: {
          node_id: node.node_id,
          online: node.online,
          ...(node.disk_usage_percent !== undefined ? { disk_usage_percent: node.disk_usage_percent } : {}),
          ...(node.memory_usage_percent !== undefined ? { memory_usage_percent: node.memory_usage_percent } : {}),
          ...(node.listening_ports ? { listening_ports: [...node.listening_ports] } : {}),
          ...(node.idle_ports ? { idle_ports: [...node.idle_ports] } : {}),
          ...(node.zombie_tasks ? { zombie_tasks: [...node.zombie_tasks] } : {}),
        },
        observed_at: nowIso,
      });
    }

    return { records, redacted_skipped_count: 0 };
  }
}

// ---------------------------------------------------------------- 3. Usage & Budget Quota Collector

export interface UsageQuotaSnapshot {
  quota_id: string;
  display_name: string;
  bot_ref?: string;
  provider?: string;
  spent_usd?: number;
  budget_usd?: number;
  /** Budget utilization percentage (0-100+); computed from spent/budget if omitted. */
  budget_utilization_percent?: number;
  total_tokens?: number;
}

export type UsageQuotaProvider = (
  ownerRef: string,
) => Promise<readonly UsageQuotaSnapshot[]> | readonly UsageQuotaSnapshot[];

export class UsageQuotaCollector implements AssetCollector {
  readonly collector_id = 'collector_usage_quota';
  readonly display_name = 'Model Usage & Budget Collector';
  readonly domain: AssetDomain = 'model_quota';
  readonly mode = 'readonly' as const;
  readonly enabled: boolean;

  private readonly provider: UsageQuotaProvider;

  constructor(options: { provider: UsageQuotaProvider; enabled?: boolean }) {
    this.provider = options.provider;
    this.enabled = options.enabled ?? true;
  }

  async collect(ownerRef: string, nowIso: string): Promise<AssetCollectorBatch> {
    const snapshots = await this.provider(ownerRef);
    const records: Omit<AssetUpsertInput, 'owner_ref' | 'collector_id'>[] = [];

    for (const snap of snapshots) {
      const utilization =
        snap.budget_utilization_percent !== undefined
          ? snap.budget_utilization_percent
          : snap.spent_usd !== undefined && snap.budget_usd !== undefined && snap.budget_usd > 0
            ? (snap.spent_usd / snap.budget_usd) * 100
            : undefined;

      let healthState: AssetHealthState = 'healthy';
      if (utilization === undefined) {
        healthState = 'unknown';
      } else if (utilization >= 100) {
        healthState = 'critical';
      } else if (utilization >= 80) {
        healthState = 'warning';
      }

      const summary =
        utilization !== undefined
          ? `budget ${utilization.toFixed(1)}% used`
          : snap.total_tokens !== undefined
            ? `${snap.total_tokens} tokens observed`
            : 'quota telemetry pending';

      records.push({
        domain: 'model_quota',
        external_key: `quota:${snap.quota_id}`,
        display_name: snap.display_name,
        health_state: healthState,
        summary,
        metadata: {
          quota_id: snap.quota_id,
          ...(snap.bot_ref ? { bot_ref: snap.bot_ref } : {}),
          ...(snap.provider ? { provider: snap.provider } : {}),
          ...(snap.spent_usd !== undefined ? { spent_usd: snap.spent_usd } : {}),
          ...(snap.budget_usd !== undefined ? { budget_usd: snap.budget_usd } : {}),
          ...(utilization !== undefined ? { budget_utilization_percent: utilization } : {}),
          ...(snap.total_tokens !== undefined ? { total_tokens: snap.total_tokens } : {}),
        },
        observed_at: nowIso,
      });
    }

    return { records, redacted_skipped_count: 0 };
  }
}

// ---------------------------------------------------------------- 4. Custom Subscriptions Collector

export class SubscriptionCollector implements AssetCollector {
  readonly collector_id = 'collector_subscriptions';
  readonly display_name = 'Custom Subscriptions Collector';
  readonly domain: AssetDomain = 'subscription_custom';
  readonly mode = 'readonly' as const;
  readonly enabled: boolean;

  private readonly store: SubscriptionStore;

  constructor(options: { store: SubscriptionStore; enabled?: boolean }) {
    this.store = options.store;
    this.enabled = options.enabled ?? true;
  }

  async collect(ownerRef: string, nowIso: string): Promise<AssetCollectorBatch> {
    const { items } = this.store.list(ownerRef, { limit: 200, offset: 0 }, nowIso);
    const records: Omit<AssetUpsertInput, 'owner_ref' | 'collector_id'>[] = items.map((sub) => {
      let healthState: AssetHealthState = 'healthy';
      if (sub.status === 'expired') healthState = 'critical';
      else if (sub.status === 'expiring_soon') healthState = 'warning';

      return {
        domain: 'subscription_custom',
        external_key: sub.external_key ?? `subscription:${sub.subscription_ref}`,
        display_name: sub.name,
        health_state: healthState,
        summary: `${sub.cost_amount} ${sub.currency}/${sub.billing_cycle} · expires ${sub.expires_at}`,
        metadata: {
          subscription_ref: sub.subscription_ref,
          category: sub.category,
          provider: sub.provider,
          cost_amount: sub.cost_amount,
          currency: sub.currency,
          billing_cycle: sub.billing_cycle,
          expires_at: sub.expires_at,
          remind_days_before: sub.remind_days_before,
          auto_renew: sub.auto_renew,
          status: sub.status,
        },
        observed_at: nowIso,
      };
    });

    return { records, redacted_skipped_count: 0 };
  }
}

// ---------------------------------------------------------------- Collector Coordinator

interface CollectorRuntimeState {
  status: AssetCollectorStatus;
  last_sync_at?: string;
  last_error_code?: string;
  asset_count: number;
  redacted_skipped_count: number;
}

export interface SyncCollectorsOptions {
  collector_ids?: string[];
  domain?: AssetDomain;
  nowIso?: string;
}

export class AssetCollectorManager {
  private readonly collectors = new Map<string, AssetCollector>();
  private readonly statesByOwner = new Map<string, Map<string, CollectorRuntimeState>>();

  constructor(
    private readonly registry: AssetRegistry,
    initialCollectors: readonly AssetCollector[] = [],
  ) {
    for (const collector of initialCollectors) {
      this.register(collector);
    }
  }

  register(collector: AssetCollector): void {
    this.collectors.set(collector.collector_id, collector);
  }

  private getState(ownerRef: string, collectorId: string): CollectorRuntimeState {
    let byCollector = this.statesByOwner.get(ownerRef);
    if (!byCollector) {
      byCollector = new Map();
      this.statesByOwner.set(ownerRef, byCollector);
    }
    let state = byCollector.get(collectorId);
    if (!state) {
      state = { status: 'idle', asset_count: 0, redacted_skipped_count: 0 };
      byCollector.set(collectorId, state);
    }
    return state;
  }

  listCollectors(ownerRef: string): AssetCollectorList {
    const items: AssetCollectorView[] = [];
    for (const collector of this.collectors.values()) {
      const state = this.getState(ownerRef, collector.collector_id);
      items.push({
        collector_id: collector.collector_id,
        display_name: collector.display_name,
        domain: collector.domain,
        mode: 'readonly',
        enabled: collector.enabled,
        status: collector.enabled ? state.status : 'unavailable',
        ...(state.last_sync_at ? { last_sync_at: state.last_sync_at } : {}),
        ...(state.last_error_code ? { last_error_code: state.last_error_code } : {}),
        asset_count: state.asset_count,
        redacted_skipped_count: state.redacted_skipped_count,
      });
    }
    return { items, total: items.length };
  }

  async sync(ownerRef: string, options: SyncCollectorsOptions = {}): Promise<AssetSyncResultList> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const filterIds = options.collector_ids ? new Set(options.collector_ids) : undefined;
    const results: AssetSyncResult[] = [];

    for (const collector of this.collectors.values()) {
      if (!collector.enabled) continue;
      if (filterIds && !filterIds.has(collector.collector_id)) continue;
      if (options.domain && collector.domain !== options.domain) continue;

      const state = this.getState(ownerRef, collector.collector_id);
      state.status = 'syncing';

      try {
        const batch = await collector.collect(ownerRef, nowIso);
        const activeKeys = new Set<string>();
        let upsertedCount = 0;
        let unchangedCount = 0;

        for (const item of batch.records) {
          const res = this.registry.upsert(
            {
              ...item,
              owner_ref: ownerRef,
              collector_id: collector.collector_id,
              observed_at: item.observed_at ?? nowIso,
            },
            nowIso,
          );
          activeKeys.add(`${res.record.domain}\0${res.record.external_key}`);
          if (res.created || res.changed) {
            upsertedCount += 1;
          } else {
            unchangedCount += 1;
          }
        }

        const removedCount = this.registry.pruneCollectorMissing(ownerRef, collector.collector_id, activeKeys);
        this.registry.setCollectorRedactedSkipped(ownerRef, collector.collector_id, batch.redacted_skipped_count);

        state.status = 'ok';
        state.last_sync_at = nowIso;
        state.last_error_code = undefined;
        state.asset_count = activeKeys.size;
        state.redacted_skipped_count = batch.redacted_skipped_count;

        results.push({
          collector_id: collector.collector_id,
          domain: collector.domain,
          synced_at: nowIso,
          upserted_count: upsertedCount,
          unchanged_count: unchangedCount,
          removed_count: removedCount,
          redacted_skipped_count: batch.redacted_skipped_count,
          ...(batch.warnings?.length ? { warnings: batch.warnings } : {}),
        });
      } catch (err) {
        state.status = 'degraded';
        state.last_sync_at = nowIso;
        state.last_error_code = err instanceof Error ? err.name : 'collector_error';
        results.push({
          collector_id: collector.collector_id,
          domain: collector.domain,
          synced_at: nowIso,
          upserted_count: 0,
          unchanged_count: 0,
          removed_count: 0,
          redacted_skipped_count: state.redacted_skipped_count,
          warnings: [err instanceof Error ? err.message : 'Collector sync failed'],
        });
      }
    }

    return { items: results, total: results.length };
  }
}
