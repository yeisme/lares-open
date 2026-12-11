import { describe, expect, test } from 'bun:test';
import {
  ASSET_DOMAINS,
  DEFAULT_SUBSCRIPTION_REMIND_DAYS,
  type CleanupProposal,
} from '../../packages/contracts/src/assets-hub.js';
import {
  AssetCollectorManager,
  AssetRegistry,
  FleetComputeCollector,
  StewardPatrolService,
  SubscriptionCollector,
  SubscriptionStore,
  UsageQuotaCollector,
  WorkspaceArtifactCollector,
  computeProposalDigest,
  dispatchAssetHubRoutes,
  type AssetHubRuntime,
  type AttentionInboxAlert,
  type CleanupRunKernelExecutor,
  type FleetNodeSnapshot,
  type UsageQuotaSnapshot,
  type WorkspaceEntrySnapshot,
} from '../src/assets-hub/index.js';
import { ControlPlaneApiError } from '../src/errors.js';

const OWNER_A = 'owner_alice';
const OWNER_B = 'owner_bob';
const T0 = '2026-11-27T09:00:00.000Z';
const T1 = '2026-11-27T10:00:00.000Z';
const T_AFTER_COOLDOWN = '2026-11-28T10:00:01.000Z';

function buildTestRuntime(options?: {
  workspaceByOwner?: Record<string, WorkspaceEntrySnapshot[]>;
  fleetByOwner?: Record<string, FleetNodeSnapshot[]>;
  usageByOwner?: Record<string, UsageQuotaSnapshot[]>;
  executor?: CleanupRunKernelExecutor;
  inboxAlerts?: AttentionInboxAlert[];
  isEnabled?: () => boolean;
}): AssetHubRuntime {
  const registry = new AssetRegistry();
  const subscriptions = new SubscriptionStore();

  const workspaceCollector = new WorkspaceArtifactCollector({
    provider: (owner) => options?.workspaceByOwner?.[owner] ?? [],
  });
  const fleetCollector = new FleetComputeCollector({
    provider: (owner) => options?.fleetByOwner?.[owner] ?? [],
  });
  const usageCollector = new UsageQuotaCollector({
    provider: (owner) => options?.usageByOwner?.[owner] ?? [],
  });
  const subscriptionCollector = new SubscriptionCollector({ store: subscriptions });

  const collectors = new AssetCollectorManager(registry, [
    workspaceCollector,
    fleetCollector,
    usageCollector,
    subscriptionCollector,
  ]);

  const steward = new StewardPatrolService({
    registry,
    subscriptions,
    executor: options?.executor,
    inboxSink: options?.inboxAlerts
      ? (alert) => {
          options.inboxAlerts!.push(alert);
        }
      : undefined,
  });

  return {
    registry,
    subscriptions,
    collectors,
    steward,
    isEnabled: options?.isEnabled ?? (() => true),
  };
}

async function callRoute(
  runtime: AssetHubRuntime,
  owner: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  const url = new URL(`http://127.0.0.1:4321${path}`);
  const req = new Request(url.toString(), {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await dispatchAssetHubRoutes(req, url, owner, runtime);
  if (!res) {
    throw new Error(`Route not matched: ${method} ${path}`);
  }
  return res;
}

describe('AssetRegistry & 5-domain ledger', () => {
  test('upserts across all 5 domains, computes summary, paginates, and rejects raw host paths', () => {
    const registry = new AssetRegistry();

    const samples = [
      { domain: 'file_workspace' as const, key: 'ws_1', name: 'Lares Monorepo', health: 'healthy' as const, opaque: 'grant_ws_001' },
      { domain: 'artifact_knowledge' as const, key: 'art_1', name: 'Architecture Spec', health: 'healthy' as const, opaque: 'grant_art_001' },
      { domain: 'compute_node' as const, key: 'node_1', name: 'Mac Studio', health: 'warning' as const },
      { domain: 'model_quota' as const, key: 'quota_1', name: 'Claude Opus Budget', health: 'critical' as const },
      { domain: 'subscription_custom' as const, key: 'sub_1', name: 'lares.dev domain', health: 'unknown' as const },
    ];

    for (const s of samples) {
      registry.upsert(
        {
          owner_ref: OWNER_A,
          domain: s.domain,
          collector_id: `collector_${s.domain}`,
          external_key: s.key,
          display_name: s.name,
          health_state: s.health,
          opaque_ref: s.opaque,
        },
        T0,
      );
    }

    const summary = registry.getSummary(OWNER_A, { nowIso: T0, pendingProposalsCount: 2 });
    expect(summary.total_assets).toBe(5);
    expect(summary.by_health).toEqual({ healthy: 2, warning: 1, critical: 1, unknown: 1 });
    expect(summary.domains.map((d) => d.domain)).toEqual([...ASSET_DOMAINS]);
    expect(summary.pending_proposals_count).toBe(2);

    const page1 = registry.listRecords(OWNER_A, { limit: 2, offset: 0 });
    expect(page1.total).toBe(5);
    expect(page1.items).toHaveLength(2);

    const page2 = registry.listRecords(OWNER_A, { limit: 2, offset: 2 });
    expect(page2.total).toBe(5);
    expect(page2.items).toHaveLength(2);
    expect(page2.items[0]!.asset_ref).not.toBe(page1.items[0]!.asset_ref);

    // Reject raw host paths in opaque_ref and external_key
    for (const badPath of ['/Users/alice/repo', '~/secret-dir', 'C:\\Users\\alice\\repo']) {
      expect(() =>
        registry.upsert({
          owner_ref: OWNER_A,
          domain: 'file_workspace',
          collector_id: 'collector_workspace_artifacts',
          external_key: 'safe_key',
          display_name: 'Bad Ref',
          health_state: 'healthy',
          opaque_ref: badPath,
        }),
      ).toThrow(ControlPlaneApiError);
    }

    expect(() =>
      registry.upsert({
        owner_ref: OWNER_A,
        domain: 'file_workspace',
        collector_id: 'collector_workspace_artifacts',
        external_key: '/Users/alice/raw-path',
        display_name: 'Bad Key',
        health_state: 'healthy',
      }),
    ).toThrow(ControlPlaneApiError);
  });

  test('enforces idempotent sync by (owner_ref, domain, external_key) and cross-owner isolation', async () => {
    const nodeSnapshot: FleetNodeSnapshot = {
      node_id: 'mac-mini',
      display_name: 'Mac Mini',
      online: true,
      disk_usage_percent: 50,
    };
    const runtime = buildTestRuntime({
      fleetByOwner: {
        [OWNER_A]: [nodeSnapshot],
      },
    });

    const sync1 = await runtime.collectors.sync(OWNER_A, { nowIso: T0 });
    expect(sync1.total).toBe(4);
    const list1 = runtime.registry.listRecords(OWNER_A, { domain: 'compute_node' });
    expect(list1.total).toBe(1);
    expect(list1.items[0]!.health_state).toBe('healthy');
    const originalRef = list1.items[0]!.asset_ref;

    // Second sync with updated disk usage updates in place without duplicating
    nodeSnapshot.disk_usage_percent = 91;
    await runtime.collectors.sync(OWNER_A, { nowIso: T1 });
    const list2 = runtime.registry.listRecords(OWNER_A, { domain: 'compute_node' });
    expect(list2.total).toBe(1);
    expect(list2.items[0]!.asset_ref).toBe(originalRef);
    expect(list2.items[0]!.health_state).toBe('critical');
    expect(list2.items[0]!.observed_at).toBe(T1);

    // Cross-owner isolation: OWNER_B sees nothing and cannot get OWNER_A's asset
    expect(runtime.registry.listRecords(OWNER_B).total).toBe(0);
    expect(runtime.registry.getRecord(OWNER_B, originalRef)).toBeUndefined();
    expect(runtime.registry.getSummary(OWNER_B).total_assets).toBe(0);
  });
});

describe('Sensitive path denylist enforcement', () => {
  test('blocks .ssh/, .env*, *.pem, *.key and extended denylist and increments redacted_skipped_count', async () => {
    const runtime = buildTestRuntime({
      workspaceByOwner: {
        [OWNER_A]: [
          { relative_path: 'src/index.ts', opaque_ref: 'grant_ws_src', display_name: 'index.ts', size_bytes: 1200 },
          { relative_path: 'docs/report.md', opaque_ref: 'grant_art_doc', display_name: 'report.md', domain: 'artifact_knowledge' },
          { relative_path: '.env.local', opaque_ref: 'grant_env_1', display_name: '.env.local' },
          { relative_path: '.ssh/config', opaque_ref: 'grant_ssh_1', display_name: 'config' },
          { relative_path: 'certs/prod.pem', opaque_ref: 'grant_pem_1', display_name: 'prod.pem' },
          { relative_path: 'keys/id_rsa.key', opaque_ref: 'grant_key_1', display_name: 'id_rsa.key' },
          { relative_path: '.aws/credentials', opaque_ref: 'grant_aws_1', display_name: 'credentials' },
          { relative_path: '.kube/config', opaque_ref: 'grant_kube_1', display_name: 'config' },
          { relative_path: 'nested/id_ed25519', opaque_ref: 'grant_ed_1', display_name: 'id_ed25519' },
        ],
      },
    });

    const synced = await runtime.collectors.sync(OWNER_A, {
      collector_ids: ['collector_workspace_artifacts'],
      nowIso: T0,
    });
    expect(synced.total).toBe(1);
    expect(synced.items[0]!.redacted_skipped_count).toBe(7);
    expect(synced.items[0]!.upserted_count).toBe(2);

    const records = runtime.registry.listRecords(OWNER_A);
    expect(records.total).toBe(2);
    const serialized = JSON.stringify(records.items);
    expect(serialized).not.toContain('.env');
    expect(serialized).not.toContain('.ssh');
    expect(serialized).not.toContain('.pem');
    expect(serialized).not.toContain('id_rsa');
    expect(serialized).not.toContain('credentials');
    expect(serialized).not.toContain('id_ed25519');

    const summary = runtime.registry.getSummary(OWNER_A, { nowIso: T0 });
    expect(summary.redacted_skipped_total).toBe(7);
  });
});

describe('SubscriptionStore CRUD & Zod validation', () => {
  test('creates with default remind_days_before=7, validates negative cost and invalid ISO dates with 400, and isolates owners', () => {
    const store = new SubscriptionStore();

    const created = store.create(
      OWNER_A,
      {
        name: 'lares.dev',
        category: 'domain',
        cost_amount: 18,
        currency: 'USD',
        billing_cycle: 'yearly',
        expires_at: '2026-12-01',
      },
      T0,
    );
    expect(created.remind_days_before).toBe(DEFAULT_SUBSCRIPTION_REMIND_DAYS);
    expect(created.status).toBe('expiring_soon');

    // Negative cost rejected with 400
    try {
      store.create(OWNER_A, {
        name: 'Bad Cost',
        cost_amount: -5,
        currency: 'USD',
        billing_cycle: 'monthly',
        expires_at: '2027-01-01',
      });
      throw new Error('Expected 400 for negative cost');
    } catch (err) {
      expect(err).toBeInstanceOf(ControlPlaneApiError);
      expect((err as ControlPlaneApiError).status).toBe(400);
    }

    // Invalid ISO date rejected with 400
    try {
      store.create(OWNER_A, {
        name: 'Bad Date',
        cost_amount: 10,
        currency: 'USD',
        billing_cycle: 'monthly',
        expires_at: '2026-02-30',
      });
      throw new Error('Expected 400 for invalid ISO date');
    } catch (err) {
      expect(err).toBeInstanceOf(ControlPlaneApiError);
      expect((err as ControlPlaneApiError).status).toBe(400);
    }

    // Cross-owner 404 isolation
    expect(store.list(OWNER_B).total).toBe(0);
    expect(() => store.get(OWNER_B, created.subscription_ref)).toThrow(ControlPlaneApiError);
    expect(() => store.delete(OWNER_B, created.subscription_ref)).toThrow(ControlPlaneApiError);

    // Owner A can patch and delete
    const patched = store.patch(OWNER_A, created.subscription_ref, { expires_at: '2027-12-01' }, T0);
    expect(patched.status).toBe('active');
    expect(store.delete(OWNER_A, created.subscription_ref).deleted).toBe(true);
    expect(store.list(OWNER_A).total).toBe(0);
  });
});

describe('StewardPatrolService brief, anomaly cooldown & CleanupProposal lifecycle', () => {
  test('provides RoutineService templates, detects disk/budget/subscription anomalies, and deduplicates within cooldown', async () => {
    const inboxAlerts: AttentionInboxAlert[] = [];
    const runtime = buildTestRuntime({
      fleetByOwner: {
        [OWNER_A]: [{ node_id: 'devbox-1', display_name: 'DevBox 1', online: true, disk_usage_percent: 91.5 }],
      },
      usageByOwner: {
        [OWNER_A]: [{ quota_id: 'bot_coder', display_name: 'Coder Bot', spent_usd: 82, budget_usd: 100 }],
      },
      inboxAlerts,
    });

    runtime.subscriptions.create(
      OWNER_A,
      {
        name: 'Cloudflare Pro',
        category: 'saas',
        cost_amount: 20,
        currency: 'USD',
        billing_cycle: 'monthly',
        expires_at: '2026-12-01',
        remind_days_before: 7,
      },
      T0,
    );

    const templates = runtime.steward.getPatrolRoutineTemplates({
      target: { kind: 'bot', ref: 'bot_steward' },
      timezone: 'Asia/Shanghai',
    });
    expect(templates.daily.triggers[0]).toEqual({ kind: 'cron', expr: '0 9 * * *', timezone: 'Asia/Shanghai' });
    expect(templates.weekly.triggers[0]).toEqual({ kind: 'cron', expr: '0 10 * * 1', timezone: 'Asia/Shanghai' });

    await runtime.collectors.sync(OWNER_A, { nowIso: T0 });

    // First patrol catches all 3 anomalies
    const brief1 = await runtime.steward.runPatrol(OWNER_A, {
      cadence: 'daily',
      routine_ref: 'rtn_steward_daily',
      firing_ref: 'fir_001',
      nowIso: T0,
    });
    expect(brief1.anomalies.map((a) => a.kind).sort()).toEqual([
      'budget_high',
      'disk_high',
      'subscription_expiring',
    ]);
    expect(inboxAlerts).toHaveLength(3);

    // Second patrol inside 24h cooldown deduplicates all 3 anomalies
    const brief2 = await runtime.steward.runPatrol(OWNER_A, { cadence: 'daily', nowIso: T1 });
    expect(brief2.anomalies).toHaveLength(0);
    expect(inboxAlerts).toHaveLength(3);

    // Third patrol after cooldown window fires again
    const brief3 = await runtime.steward.runPatrol(OWNER_A, { cadence: 'daily', nowIso: T_AFTER_COOLDOWN });
    expect(brief3.anomalies).toHaveLength(3);
    expect(inboxAlerts).toHaveLength(6);

    // Cross-owner brief isolation
    expect(runtime.steward.listBriefs(OWNER_B).total).toBe(0);
    expect(() => runtime.steward.getBrief(OWNER_B, brief1.brief_ref)).toThrow(ControlPlaneApiError);
  });

  test('enforces fail-closed CleanupProposal digest approval, zero side effects on reject/expire/mismatch, and unknown without retry', async () => {
    const executedProposals: CleanupProposal[] = [];
    let mode: 'success' | 'interrupt_throw' | 'interrupt_unknown' = 'success';

    const executor: CleanupRunKernelExecutor = {
      async executeCleanup(proposal) {
        executedProposals.push(proposal);
        if (mode === 'interrupt_throw') {
          throw new Error('node connection interrupted mid-execution');
        }
        if (mode === 'interrupt_unknown') {
          return { outcome: 'unknown', run_ref: 'run_partial_1', reason: 'transport lost' };
        }
        return { outcome: 'executed', run_ref: 'run_clean_1', receipt_ref: 'rcpt_clean_1' };
      },
    };

    const runtime = buildTestRuntime({ executor });
    const baseInput = {
      action_kind: 'delete_cache' as const,
      title: 'Prune stale build cache',
      summary: 'Reclaim 2.4 GB of stale build cache',
      risk_score: 35,
      affected_assets: [
        {
          asset_ref: 'ast_file_workspace_001',
          domain: 'file_workspace' as const,
          display_name: 'build-cache',
          opaque_ref: 'grant_cache_001',
        },
      ],
      estimated_reclaim_bytes: 2_400_000_000,
      irreversible_note: 'Deleted cache directories cannot be restored and must be rebuilt.',
      expires_at: '2026-11-28T09:00:00.000Z',
    };

    // Deterministic digest
    const proposal1 = runtime.steward.createProposal(OWNER_A, baseInput, T0);
    expect(proposal1.status).toBe('pending_approval');
    expect(proposal1.proposal_digest).toBe(
      computeProposalDigest({
        owner_ref: OWNER_A,
        action_kind: baseInput.action_kind,
        title: baseInput.title,
        affected_assets: baseInput.affected_assets,
        irreversible_note: baseInput.irreversible_note,
        estimated_reclaim_bytes: baseInput.estimated_reclaim_bytes,
      }),
    );

    // Mismatched digest fails closed with zero side effects
    await expect(
      runtime.steward.decideProposal(
        OWNER_A,
        proposal1.proposal_ref,
        { decision: 'approve', proposal_digest: 'sha256:wrong_digest' },
        OWNER_A,
        T1,
      ),
    ).rejects.toThrow(ControlPlaneApiError);
    expect(executedProposals).toHaveLength(0);

    // Rejected proposal produces zero side effects
    const rejected = await runtime.steward.decideProposal(
      OWNER_A,
      proposal1.proposal_ref,
      { decision: 'reject', proposal_digest: proposal1.proposal_digest, note: 'Keep cache for now' },
      OWNER_A,
      T1,
    );
    expect(rejected.status).toBe('rejected');
    expect(executedProposals).toHaveLength(0);

    // Expired proposal transitions to expired with zero side effects
    const proposalExpired = runtime.steward.createProposal(OWNER_A, baseInput, T0);
    await expect(
      runtime.steward.decideProposal(
        OWNER_A,
        proposalExpired.proposal_ref,
        { decision: 'approve', proposal_digest: proposalExpired.proposal_digest },
        OWNER_A,
        '2026-11-29T00:00:00.000Z',
      ),
    ).rejects.toThrow(ControlPlaneApiError);
    expect(runtime.steward.getProposal(OWNER_A, proposalExpired.proposal_ref, '2026-11-29T00:00:00.000Z').status).toBe(
      'expired',
    );
    expect(executedProposals).toHaveLength(0);

    // Approved proposal with matching digest invokes RunKernel executor once and records receipt
    const proposalApprove = runtime.steward.createProposal(OWNER_A, baseInput, T0);
    const executed = await runtime.steward.decideProposal(
      OWNER_A,
      proposalApprove.proposal_ref,
      { decision: 'approve', proposal_digest: proposalApprove.proposal_digest },
      OWNER_A,
      T1,
    );
    expect(executed.status).toBe('executed');
    expect(executed.run_ref).toBe('run_clean_1');
    expect(executed.receipt_ref).toBe('rcpt_clean_1');
    expect(executedProposals).toHaveLength(1);

    // Interrupted execution maps to unknown with reconcile_required=true and NO auto-retry
    mode = 'interrupt_throw';
    const proposalInterrupted = runtime.steward.createProposal(OWNER_A, baseInput, T0);
    const unknownState = await runtime.steward.decideProposal(
      OWNER_A,
      proposalInterrupted.proposal_ref,
      { decision: 'approve', proposal_digest: proposalInterrupted.proposal_digest },
      OWNER_A,
      T1,
    );
    expect(unknownState.status).toBe('unknown');
    expect(unknownState.reconcile_required).toBe(true);
    expect(executedProposals).toHaveLength(2);

    // Re-deciding an unknown proposal fails closed with reconcile_required (no retry!)
    await expect(
      runtime.steward.decideProposal(
        OWNER_A,
        proposalInterrupted.proposal_ref,
        { decision: 'approve', proposal_digest: proposalInterrupted.proposal_digest },
        OWNER_A,
        T1,
      ),
    ).rejects.toThrow(ControlPlaneApiError);
    expect(executedProposals).toHaveLength(2);
  });
});

describe('HTTP routes (dispatchAssetHubRoutes)', () => {
  test('gates routes with LARES_ASSET_HUB_ENABLED=false returning 503', async () => {
    const prev = process.env.LARES_ASSET_HUB_ENABLED;
    process.env.LARES_ASSET_HUB_ENABLED = 'false';
    try {
      const runtime = buildTestRuntime({ isEnabled: undefined });
      // Remove explicit override so env gate is tested directly
      delete runtime.isEnabled;

      const res = await callRoute(runtime, OWNER_A, 'GET', '/v1/assets/summary');
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('asset_hub_disabled');
    } finally {
      if (prev === undefined) delete process.env.LARES_ASSET_HUB_ENABLED;
      else process.env.LARES_ASSET_HUB_ENABLED = prev;
    }
  });

  test('serves all ASSET_HUB_API routes with { items, total } envelopes, owner isolation, and validation', async () => {
    const runtime = buildTestRuntime({
      workspaceByOwner: {
        [OWNER_A]: [
          { relative_path: 'README.md', opaque_ref: 'grant_readme', display_name: 'README.md' },
          { relative_path: '.env', opaque_ref: 'grant_env', display_name: '.env' },
        ],
      },
      executor: {
        async executeCleanup() {
          return { outcome: 'executed', run_ref: 'run_http_1', receipt_ref: 'rcpt_http_1' };
        },
      },
    });

    // POST /v1/assets/subscriptions (400 on negative cost)
    const badSubRes = await callRoute(runtime, OWNER_A, 'POST', '/v1/assets/subscriptions', {
      name: 'Invalid',
      cost_amount: -1,
      currency: 'USD',
      billing_cycle: 'monthly',
      expires_at: '2026-12-31',
    });
    expect(badSubRes.status).toBe(400);

    // POST /v1/assets/subscriptions (201 valid)
    const subRes = await callRoute(runtime, OWNER_A, 'POST', '/v1/assets/subscriptions', {
      name: 'OpenAI Plus',
      category: 'ai_subscription',
      cost_amount: 20,
      currency: 'USD',
      billing_cycle: 'monthly',
      expires_at: '2026-12-31',
    });
    expect(subRes.status).toBe(201);
    const createdSub = (await subRes.json()) as { subscription_ref: string; remind_days_before: number };
    expect(createdSub.remind_days_before).toBe(7);

    // Cross-owner GET /v1/assets/subscriptions/:ref -> 404
    const crossSubRes = await callRoute(
      runtime,
      OWNER_B,
      'GET',
      `/v1/assets/subscriptions/${createdSub.subscription_ref}`,
    );
    expect(crossSubRes.status).toBe(404);

    // POST /v1/assets/sync & GET /v1/assets/records & GET /v1/assets/summary & GET /v1/assets/collectors
    const syncRes = await callRoute(runtime, OWNER_A, 'POST', '/v1/assets/sync', {});
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as { items: unknown[]; total: number };
    expect(syncJson.total).toBe(4);

    const collectorsRes = await callRoute(runtime, OWNER_A, 'GET', '/v1/assets/collectors');
    expect(collectorsRes.status).toBe(200);
    const collectorsJson = (await collectorsRes.json()) as { items: Array<{ mode: string }>; total: number };
    expect(collectorsJson.total).toBe(4);
    expect(collectorsJson.items.every((c) => c.mode === 'readonly')).toBe(true);

    const recordsRes = await callRoute(runtime, OWNER_A, 'GET', '/v1/assets/records?limit=10&offset=0');
    expect(recordsRes.status).toBe(200);
    const recordsJson = (await recordsRes.json()) as { items: unknown[]; total: number };
    expect(recordsJson.total).toBe(2);

    const summaryRes = await callRoute(runtime, OWNER_A, 'GET', '/v1/assets/summary');
    expect(summaryRes.status).toBe(200);
    const summaryJson = (await summaryRes.json()) as { total_assets: number; redacted_skipped_total: number };
    expect(summaryJson.total_assets).toBe(2);
    expect(summaryJson.redacted_skipped_total).toBe(1);

    // Steward briefs & proposals routes
    const brief = await runtime.steward.runPatrol(OWNER_A, { cadence: 'manual', nowIso: T0 });
    const briefsRes = await callRoute(runtime, OWNER_A, 'GET', '/v1/steward/briefs');
    expect(briefsRes.status).toBe(200);
    expect(((await briefsRes.json()) as { total: number }).total).toBe(1);

    const briefCrossRes = await callRoute(runtime, OWNER_B, 'GET', `/v1/steward/briefs/${brief.brief_ref}`);
    expect(briefCrossRes.status).toBe(404);

    const proposal = runtime.steward.createProposal(
      OWNER_A,
      {
        action_kind: 'delete_cache',
        title: 'Clean temp cache',
        summary: 'Remove temp cache',
        risk_score: 20,
        affected_assets: [
          {
            asset_ref: 'ast_1',
            domain: 'file_workspace',
            display_name: 'cache',
            opaque_ref: 'grant_cache',
          },
        ],
        irreversible_note: 'Permanent deletion of temp cache.',
      },
      new Date().toISOString(),
    );

    const proposalsRes = await callRoute(runtime, OWNER_A, 'GET', '/v1/steward/proposals');
    expect(proposalsRes.status).toBe(200);
    expect(((await proposalsRes.json()) as { total: number }).total).toBe(1);

    // Mismatched digest over HTTP -> 409
    const badDecideRes = await callRoute(
      runtime,
      OWNER_A,
      'POST',
      `/v1/steward/proposals/${proposal.proposal_ref}/decision`,
      { decision: 'approve', proposal_digest: 'sha256:mismatch' },
    );
    expect(badDecideRes.status).toBe(409);

    // Valid approval over HTTP -> 200 executed
    const okDecideRes = await callRoute(
      runtime,
      OWNER_A,
      'POST',
      `/v1/steward/proposals/${proposal.proposal_ref}/decision`,
      { decision: 'approve', proposal_digest: proposal.proposal_digest },
    );
    expect(okDecideRes.status).toBe(200);
    const decidedJson = (await okDecideRes.json()) as { status: string; receipt_ref: string };
    expect(decidedJson.status).toBe('executed');
    expect(decidedJson.receipt_ref).toBe('rcpt_http_1');

    // Onboarding state + 423 fail-closed when device_locked=true
    const onbGet = await callRoute(runtime, OWNER_A, 'GET', '/v1/onboarding/assets');
    expect(onbGet.status).toBe(200);

    const onbLocked = await callRoute(runtime, OWNER_A, 'POST', '/v1/onboarding/assets/bootstrap', {
      host_environment: 'desktop_mygo',
      device_locked: true,
      workspace_grants: [
        {
          grant_token: 'grant_ws_locked',
          display_label: 'Workspace',
          access_mode: 'readonly',
          granted_at: T0,
        },
      ],
    });
    expect(onbLocked.status).toBe(423);
  });
});
