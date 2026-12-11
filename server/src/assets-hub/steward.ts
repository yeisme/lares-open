import { createHash } from 'node:crypto';
import {
  CLEANUP_PROPOSAL_SCHEMA,
  DEFAULT_SUBSCRIPTION_REMIND_DAYS,
  STEWARD_BRIEF_SCHEMA,
  cleanupProposalSchema,
  parseProposalDecisionInput,
  stewardBriefSchema,
  verifyProposalDecision,
  type AffectedAsset,
  type CleanupActionKind,
  type CleanupProposal,
  type CleanupProposalList,
  type CleanupProposalStatus,
  type StewardAnomaly,
  type StewardBrief,
  type StewardBriefList,
  type StewardPatrolCadence,
} from '../../../packages/contracts/src/assets-hub.js';
import { ControlPlaneApiError } from '../errors.js';
import type { RoutineInput, RoutineTarget } from '../routines/types.js';
import { daysUntilExpiry, type AssetRegistry, type SubscriptionStore } from './registry.js';
import type { AssetHubPersistenceStore } from './store.js';

const DEFAULT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;

export const DISK_HIGH_THRESHOLD_PERCENT = 85;
export const BUDGET_HIGH_THRESHOLD_PERCENT = 80;

export interface AttentionInboxAlert {
  alert_id: string;
  owner_ref: string;
  brief_ref: string;
  anomaly: StewardAnomaly;
  delivered_at: string;
}

export type AttentionInboxSink = (alert: AttentionInboxAlert) => void | Promise<void>;

export type ProposalCreatedListener = (proposal: CleanupProposal) => void;

export type RunKernelExecutionResult =
  | { outcome: 'executed'; run_ref: string; receipt_ref: string }
  | { outcome: 'unknown'; run_ref?: string; reason?: string };

/**
 * Injected RunKernel execution port for approved cleanup proposals.
 * Never invoked unless `verifyProposalDecision()` passes with a matching `proposal_digest`.
 */
export interface CleanupRunKernelExecutor {
  executeCleanup(proposal: CleanupProposal): Promise<RunKernelExecutionResult>;
}

export interface CreateCleanupProposalInput {
  brief_ref?: string;
  action_kind: CleanupActionKind;
  title: string;
  summary: string;
  risk_score: number;
  affected_assets: AffectedAsset[];
  estimated_reclaim_bytes?: number;
  estimated_savings_summary?: string;
  irreversible_note: string;
  expires_at?: string;
}

export interface StewardPatrolRunOptions {
  cadence?: StewardPatrolCadence;
  routine_ref?: string;
  firing_ref?: string;
  nowIso?: string;
  cooldownMs?: number;
}

export interface StewardPatrolServiceOptions {
  registry: AssetRegistry;
  subscriptions?: SubscriptionStore;
  executor?: CleanupRunKernelExecutor;
  inboxSink?: AttentionInboxSink;
  onProposalCreated?: ProposalCreatedListener;
  defaultCooldownMs?: number;
  persistence?: AssetHubPersistenceStore;
}

export interface PatrolRoutineTemplateOptions {
  target: RoutineTarget;
  timezone?: string;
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

/**
 * Computes a deterministic SHA-256 `proposal_digest` over the immutable proposal terms.
 */
export function computeProposalDigest(input: {
  owner_ref: string;
  action_kind: CleanupActionKind;
  title: string;
  affected_assets: AffectedAsset[];
  irreversible_note: string;
  estimated_reclaim_bytes?: number;
}): string {
  const canonical = JSON.stringify({
    owner_ref: input.owner_ref,
    action_kind: input.action_kind,
    title: input.title.trim(),
    affected_assets: input.affected_assets.map((a) => ({
      asset_ref: a.asset_ref,
      domain: a.domain,
      display_name: a.display_name,
      opaque_ref: a.opaque_ref ?? null,
    })),
    irreversible_note: input.irreversible_note.trim(),
    estimated_reclaim_bytes: input.estimated_reclaim_bytes ?? null,
  });
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

/**
 * Standard Routine definitions for Steward daily & weekly patrol.
 * Scheduling is delegated exclusively to `RoutineService` — no internal `setInterval` exists here.
 */
export function buildStewardPatrolRoutineTemplates(options: PatrolRoutineTemplateOptions): {
  daily: RoutineInput;
  weekly: RoutineInput;
} {
  const timezone = options.timezone ?? 'UTC';
  return {
    daily: {
      display_name: 'Steward Daily Asset Patrol',
      prompt:
        'Run read-only personal asset patrol across workspace, fleet compute, model quota, and subscriptions; publish StewardBrief and raise CleanupProposals for owner approval.',
      target: options.target,
      triggers: [{ kind: 'cron', expr: '0 9 * * *', timezone }],
      state: 'active',
      overlap: 'skip',
      missed: 'skip',
      max_fires_per_hour: 2,
    },
    weekly: {
      display_name: 'Steward Weekly Deep Asset Review',
      prompt:
        'Run weekly read-only asset hygiene audit covering disk pressure, idle ports, LLM budget trends, and upcoming renewals; publish StewardBrief and CleanupProposals.',
      target: options.target,
      triggers: [{ kind: 'cron', expr: '0 10 * * 1', timezone }],
      state: 'active',
      overlap: 'skip',
      missed: 'catch_up_once',
      max_fires_per_hour: 2,
    },
  };
}

/**
 * Steward Asset Patrol & Controlled Cleanup Proposal service.
 *
 * Invariants:
 * - Zero internal timers (`setInterval` / `setTimeout`); scheduled strictly via `RoutineService`.
 * - Patrol is strictly read-only and produces traceable `StewardBrief` records with anomaly cooldown deduplication.
 * - All cleanup/mutation actions are created as `pending_approval` `CleanupProposal`s protected by
 *   `verifyProposalDecision()` (matching `proposal_digest` required).
 * - Rejected/expired/mismatched proposals produce zero side effects.
 * - Interrupted execution maps to `unknown` (`reconcile_required: true`) with zero auto-retry.
 */
export class StewardPatrolService {
  private readonly registry: AssetRegistry;
  private readonly subscriptions?: SubscriptionStore;
  private readonly executor?: CleanupRunKernelExecutor;
  private readonly inboxSink?: AttentionInboxSink;
  private readonly defaultCooldownMs: number;
  private persistence?: AssetHubPersistenceStore;

  private readonly briefs = new Map<string, StewardBrief>();
  private readonly proposals = new Map<string, CleanupProposal>();
  private readonly cooldownLedger = new Map<string, number>();
  private readonly deliveredAlertsByOwner = new Map<string, AttentionInboxAlert[]>();
  private readonly proposalCreatedListeners = new Set<ProposalCreatedListener>();

  constructor(options: StewardPatrolServiceOptions) {
    this.registry = options.registry;
    this.subscriptions = options.subscriptions;
    this.executor = options.executor;
    this.inboxSink = options.inboxSink;
    if (options.onProposalCreated) {
      this.proposalCreatedListeners.add(options.onProposalCreated);
    }
    this.defaultCooldownMs = options.defaultCooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.persistence = options.persistence;
  }

  onProposalCreated(listener: ProposalCreatedListener): () => void {
    this.proposalCreatedListeners.add(listener);
    return () => {
      this.proposalCreatedListeners.delete(listener);
    };
  }

  attachPersistence(persistence: AssetHubPersistenceStore): void {
    this.persistence = persistence;
  }

  /** Hydrates a persisted brief into memory without writing back to DB. */
  hydrateBrief(brief: StewardBrief): void {
    this.briefs.set(brief.brief_ref, brief);
  }

  /** Hydrates a persisted cleanup proposal into memory without writing back to DB. */
  hydrateProposal(proposal: CleanupProposal): void {
    this.proposals.set(proposal.proposal_ref, proposal);
  }

  getPatrolRoutineTemplates(options: PatrolRoutineTemplateOptions): { daily: RoutineInput; weekly: RoutineInput } {
    return buildStewardPatrolRoutineTemplates(options);
  }

  getDeliveredInboxAlerts(ownerRef: string): AttentionInboxAlert[] {
    return [...(this.deliveredAlertsByOwner.get(ownerRef) ?? [])];
  }

  async runPatrol(ownerRef: string, options: StewardPatrolRunOptions = {}): Promise<StewardBrief> {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const cooldownMs = options.cooldownMs ?? this.defaultCooldownMs;
    const cadence: StewardPatrolCadence = options.cadence ?? 'manual';

    const { items: records } = this.registry.listRecords(ownerRef, { limit: MAX_PAGE_LIMIT, offset: 0 });
    const summary = this.registry.getSummary(ownerRef, {
      nowIso,
      pendingProposalsCount: this.countPendingProposals(ownerRef, nowIso),
    });

    const rawAnomalies: StewardAnomaly[] = [];
    const seenSubRefs = new Set<string>();

    for (const record of records) {
      const meta = record.metadata ?? {};

      // 1. Compute node disk > 85%
      if (record.domain === 'compute_node' && typeof meta.disk_usage_percent === 'number') {
        if (meta.disk_usage_percent > DISK_HIGH_THRESHOLD_PERCENT) {
          rawAnomalies.push({
            anomaly_id: `anm_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
            kind: 'disk_high',
            severity: meta.disk_usage_percent >= 95 ? 'critical' : 'warning',
            domain: 'compute_node',
            title: `High disk usage on ${record.display_name}`,
            detail: `Disk usage reached ${meta.disk_usage_percent.toFixed(1)}% (threshold > ${DISK_HIGH_THRESHOLD_PERCENT}%).`,
            asset_refs: [record.asset_ref],
            cooldown_key: `${ownerRef}:disk_high:${record.asset_ref}`,
          });
        }
      }

      // 2. Bot / model budget >= 80%
      if (record.domain === 'model_quota' && typeof meta.budget_utilization_percent === 'number') {
        if (meta.budget_utilization_percent >= BUDGET_HIGH_THRESHOLD_PERCENT) {
          rawAnomalies.push({
            anomaly_id: `anm_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
            kind: 'budget_high',
            severity: meta.budget_utilization_percent >= 100 ? 'critical' : 'warning',
            domain: 'model_quota',
            title: `Budget threshold reached for ${record.display_name}`,
            detail: `Budget utilization is ${meta.budget_utilization_percent.toFixed(1)}% (threshold >= ${BUDGET_HIGH_THRESHOLD_PERCENT}%).`,
            asset_refs: [record.asset_ref],
            cooldown_key: `${ownerRef}:budget_high:${record.asset_ref}`,
          });
        }
      }

      // 3. Subscription expiring <= remind_days_before (from synced registry records)
      if (record.domain === 'subscription_custom' && typeof meta.expires_at === 'string') {
        if (meta.status !== 'cancelled') {
          const remindDays =
            typeof meta.remind_days_before === 'number' ? meta.remind_days_before : DEFAULT_SUBSCRIPTION_REMIND_DAYS;
          const remaining = daysUntilExpiry(meta.expires_at, nowIso);
          if (remaining <= remindDays) {
            if (typeof meta.subscription_ref === 'string') seenSubRefs.add(meta.subscription_ref);
            rawAnomalies.push({
              anomaly_id: `anm_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
              kind: 'subscription_expiring',
              severity: remaining <= 1 ? 'critical' : 'warning',
              domain: 'subscription_custom',
              title:
                remaining < 0
                  ? `Subscription expired: ${record.display_name}`
                  : `Subscription expiring soon: ${record.display_name}`,
              detail:
                remaining < 0
                  ? `Expired on ${meta.expires_at}.`
                  : `Expires on ${meta.expires_at} (${Math.max(0, Math.ceil(remaining))} days remaining, remind window ${remindDays}d).`,
              asset_refs: [record.asset_ref],
              cooldown_key: `${ownerRef}:subscription_expiring:${record.asset_ref}`,
            });
          }
        }
      }
    }

    // Also inspect SubscriptionStore directly in case subscriptions haven't been synced into registry yet
    if (this.subscriptions) {
      const { items: subs } = this.subscriptions.list(ownerRef, { limit: MAX_PAGE_LIMIT, offset: 0 }, nowIso);
      for (const sub of subs) {
        if (sub.status === 'cancelled' || seenSubRefs.has(sub.subscription_ref)) continue;
        const remaining = daysUntilExpiry(sub.expires_at, nowIso);
        if (remaining <= sub.remind_days_before) {
          rawAnomalies.push({
            anomaly_id: `anm_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
            kind: 'subscription_expiring',
            severity: remaining <= 1 ? 'critical' : 'warning',
            domain: 'subscription_custom',
            title:
              remaining < 0 ? `Subscription expired: ${sub.name}` : `Subscription expiring soon: ${sub.name}`,
            detail:
              remaining < 0
                ? `Expired on ${sub.expires_at}.`
                : `Expires on ${sub.expires_at} (${Math.max(0, Math.ceil(remaining))} days remaining, remind window ${sub.remind_days_before}d).`,
            asset_refs: [sub.subscription_ref],
            cooldown_key: `${ownerRef}:subscription_expiring:${sub.subscription_ref}`,
          });
        }
      }
    }

    // Cooldown deduplication
    const activeAnomalies: StewardAnomaly[] = [];
    for (const anomaly of rawAnomalies) {
      const key = anomaly.cooldown_key ?? `${ownerRef}:${anomaly.kind}:${anomaly.asset_refs.join(',')}`;
      const lastAlertedMs = this.cooldownLedger.get(key);
      if (lastAlertedMs !== undefined && nowMs - lastAlertedMs < cooldownMs) {
        continue;
      }
      this.cooldownLedger.set(key, nowMs);
      activeAnomalies.push(anomaly);
    }

    const briefRef = `brf_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const headline =
      activeAnomalies.length > 0
        ? `Steward ${cadence} patrol detected ${activeAnomalies.length} anomaly item(s) across ${summary.total_assets} asset(s).`
        : `Steward ${cadence} patrol complete: ${summary.total_assets} asset(s) inspected, no new anomalies.`;

    const brief = stewardBriefSchema.parse({
      schema: STEWARD_BRIEF_SCHEMA,
      brief_ref: briefRef,
      owner_ref: ownerRef,
      ...(options.routine_ref ? { routine_ref: options.routine_ref } : {}),
      ...(options.firing_ref ? { firing_ref: options.firing_ref } : {}),
      cadence,
      observed_at: nowIso,
      headline,
      domain_summaries: summary.domains,
      anomalies: activeAnomalies,
      asset_refs: records.map((r) => r.asset_ref),
      created_at: nowIso,
    });

    this.briefs.set(brief.brief_ref, brief);
    this.persistence?.persistBrief(brief);

    // Deliver non-deduplicated anomalies to Attention Inbox
    if (activeAnomalies.length > 0) {
      let bucket = this.deliveredAlertsByOwner.get(ownerRef);
      if (!bucket) {
        bucket = [];
        this.deliveredAlertsByOwner.set(ownerRef, bucket);
      }
      for (const anomaly of activeAnomalies) {
        const alert: AttentionInboxAlert = {
          alert_id: `alrt_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
          owner_ref: ownerRef,
          brief_ref: brief.brief_ref,
          anomaly,
          delivered_at: nowIso,
        };
        bucket.push(alert);
        if (this.inboxSink) {
          await this.inboxSink(alert);
        }
      }
    }

    return brief;
  }

  listBriefs(ownerRef: string, options: { limit?: number; offset?: number } = {}): StewardBriefList {
    const { limit, offset } = normalizePagination(options.limit, options.offset);
    const matched = [...this.briefs.values()]
      .filter((brief) => brief.owner_ref === ownerRef)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || a.brief_ref.localeCompare(b.brief_ref));

    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
    };
  }

  getBrief(ownerRef: string, briefRef: string): StewardBrief {
    const brief = this.briefs.get(briefRef);
    if (!brief || brief.owner_ref !== ownerRef) {
      throw new ControlPlaneApiError(404, 'not_found', `Steward brief ${briefRef} was not found.`);
    }
    return brief;
  }

  // ---------------------------------------------------------------- CleanupProposal lifecycle

  createProposal(
    ownerRef: string,
    input: CreateCleanupProposalInput,
    nowIso: string = new Date().toISOString(),
  ): CleanupProposal {
    const expiresAt =
      input.expires_at ?? new Date(Date.parse(nowIso) + DEFAULT_PROPOSAL_TTL_MS).toISOString();
    const proposalDigest = computeProposalDigest({
      owner_ref: ownerRef,
      action_kind: input.action_kind,
      title: input.title,
      affected_assets: input.affected_assets,
      irreversible_note: input.irreversible_note,
      estimated_reclaim_bytes: input.estimated_reclaim_bytes,
    });

    const proposalRef = `prp_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const parsed = cleanupProposalSchema.safeParse({
      schema: CLEANUP_PROPOSAL_SCHEMA,
      proposal_ref: proposalRef,
      owner_ref: ownerRef,
      ...(input.brief_ref ? { brief_ref: input.brief_ref } : {}),
      checkpoint_id: `chk_steward_${proposalRef}`,
      status: 'pending_approval',
      action_kind: input.action_kind,
      title: input.title,
      summary: input.summary,
      proposal_digest: proposalDigest,
      risk_score: input.risk_score,
      affected_assets: input.affected_assets,
      ...(input.estimated_reclaim_bytes !== undefined
        ? { estimated_reclaim_bytes: input.estimated_reclaim_bytes }
        : {}),
      ...(input.estimated_savings_summary ? { estimated_savings_summary: input.estimated_savings_summary } : {}),
      irreversible_note: input.irreversible_note,
      expires_at: expiresAt,
      created_at: nowIso,
      updated_at: nowIso,
    });

    if (!parsed.success) {
      const reason = parsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`).join('; ');
      throw new ControlPlaneApiError(400, 'invalid_argument', reason);
    }

    this.proposals.set(parsed.data.proposal_ref, parsed.data);
    this.persistence?.persistProposal(parsed.data);
    for (const listener of this.proposalCreatedListeners) {
      try {
        listener(parsed.data);
      } catch {
        // ignore listener failure
      }
    }
    return parsed.data;
  }

  private refreshExpiry(proposal: CleanupProposal, nowIso: string): CleanupProposal {
    if (proposal.status === 'pending_approval') {
      const nowMs = Date.parse(nowIso);
      const expMs = Date.parse(proposal.expires_at);
      if (!Number.isNaN(nowMs) && !Number.isNaN(expMs) && nowMs >= expMs) {
        const expired: CleanupProposal = {
          ...proposal,
          status: 'expired',
          updated_at: nowIso,
        };
        this.proposals.set(proposal.proposal_ref, expired);
        this.persistence?.persistProposal(expired);
        return expired;
      }
    }
    return proposal;
  }

  countPendingProposals(ownerRef: string, nowIso: string = new Date().toISOString()): number {
    let count = 0;
    for (const raw of this.proposals.values()) {
      if (raw.owner_ref !== ownerRef) continue;
      const current = this.refreshExpiry(raw, nowIso);
      if (current.status === 'pending_approval') count += 1;
    }
    return count;
  }

  listProposals(
    ownerRef: string,
    options: { status?: CleanupProposalStatus; limit?: number; offset?: number; nowIso?: string } = {},
  ): CleanupProposalList {
    const nowIso = options.nowIso ?? new Date().toISOString();
    const { limit, offset } = normalizePagination(options.limit, options.offset);

    const matched: CleanupProposal[] = [];
    for (const raw of this.proposals.values()) {
      if (raw.owner_ref !== ownerRef) continue;
      const current = this.refreshExpiry(raw, nowIso);
      if (options.status && current.status !== options.status) continue;
      matched.push(current);
    }

    matched.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.proposal_ref.localeCompare(b.proposal_ref));
    return {
      items: matched.slice(offset, offset + limit),
      total: matched.length,
    };
  }

  getProposal(ownerRef: string, proposalRef: string, nowIso: string = new Date().toISOString()): CleanupProposal {
    const proposal = this.proposals.get(proposalRef);
    if (!proposal || proposal.owner_ref !== ownerRef) {
      throw new ControlPlaneApiError(404, 'not_found', `Cleanup proposal ${proposalRef} was not found.`);
    }
    return this.refreshExpiry(proposal, nowIso);
  }

  async decideProposal(
    ownerRef: string,
    proposalRef: string,
    rawInput: unknown,
    decidedBy: string = ownerRef,
    nowIso: string = new Date().toISOString(),
  ): Promise<CleanupProposal> {
    const proposal = this.proposals.get(proposalRef);
    if (!proposal || proposal.owner_ref !== ownerRef) {
      throw new ControlPlaneApiError(404, 'not_found', `Cleanup proposal ${proposalRef} was not found.`);
    }

    const parsed = parseProposalDecisionInput(rawInput);
    if (!parsed.ok) {
      throw new ControlPlaneApiError(400, 'invalid_argument', parsed.reason, false, 'fix_input', undefined, {
        issues: parsed.issues,
      });
    }

    const verdict = verifyProposalDecision(proposal, parsed.value, nowIso);
    if (!verdict.ok) {
      if (verdict.code === 'approval_expired') {
        const expired: CleanupProposal = {
          ...proposal,
          status: 'expired',
          updated_at: nowIso,
        };
        this.proposals.set(proposal.proposal_ref, expired);
        this.persistence?.persistProposal(expired);
        throw new ControlPlaneApiError(409, 'approval_expired', 'Cleanup proposal has expired; no action taken.');
      }
      if (verdict.code === 'approval_digest_mismatch') {
        throw new ControlPlaneApiError(
          409,
          'approval_digest_mismatch',
          'proposal_digest does not match target proposal; decision rejected fail-closed.',
        );
      }
      if (verdict.code === 'reconcile_required') {
        throw new ControlPlaneApiError(
          409,
          'reconcile_required',
          'Proposal execution status is unknown; reconcile required before any further action.',
        );
      }
      throw new ControlPlaneApiError(
        409,
        'resource_terminal',
        `Proposal is in terminal state (${proposal.status}) and cannot be decided again.`,
      );
    }

    if (parsed.value.decision === 'reject') {
      const rejected: CleanupProposal = {
        ...proposal,
        status: 'rejected',
        decided_at: nowIso,
        decided_by: decidedBy,
        ...(parsed.value.note !== undefined ? { decision_note: parsed.value.note } : {}),
        updated_at: nowIso,
      };
      this.proposals.set(proposal.proposal_ref, rejected);
      this.persistence?.persistProposal(rejected);
      return rejected;
    }

    // Approved: persist approved transition first, then invoke injected RunKernel executor port once (no auto-retry).
    const approved: CleanupProposal = {
      ...proposal,
      status: 'approved',
      decided_at: nowIso,
      decided_by: decidedBy,
      ...(parsed.value.note !== undefined ? { decision_note: parsed.value.note } : {}),
      updated_at: nowIso,
    };
    this.proposals.set(proposal.proposal_ref, approved);
    this.persistence?.persistProposal(approved);

    if (!this.executor) {
      const unknownProposal: CleanupProposal = {
        ...approved,
        status: 'unknown',
        reconcile_required: true,
        updated_at: nowIso,
      };
      this.proposals.set(proposal.proposal_ref, unknownProposal);
      this.persistence?.persistProposal(unknownProposal);
      return unknownProposal;
    }

    try {
      const execResult = await this.executor.executeCleanup(approved);
      if (execResult.outcome === 'executed') {
        const executed: CleanupProposal = {
          ...approved,
          status: 'executed',
          run_ref: execResult.run_ref,
          receipt_ref: execResult.receipt_ref,
          reconcile_required: false,
          updated_at: nowIso,
        };
        this.proposals.set(proposal.proposal_ref, executed);
        this.persistence?.persistProposal(executed);
        return executed;
      }

      const unknownProposal: CleanupProposal = {
        ...approved,
        status: 'unknown',
        ...(execResult.run_ref ? { run_ref: execResult.run_ref } : {}),
        reconcile_required: true,
        updated_at: nowIso,
      };
      this.proposals.set(proposal.proposal_ref, unknownProposal);
      this.persistence?.persistProposal(unknownProposal);
      return unknownProposal;
    } catch {
      // Interrupted execution MUST map to `unknown` without auto-retry.
      const unknownProposal: CleanupProposal = {
        ...approved,
        status: 'unknown',
        reconcile_required: true,
        updated_at: nowIso,
      };
      this.proposals.set(proposal.proposal_ref, unknownProposal);
      this.persistence?.persistProposal(unknownProposal);
      return unknownProposal;
    }
  }
}
