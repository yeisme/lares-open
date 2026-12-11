import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { fleetFor } from '../src/fleet/service.js';
import { attachHiringDb, hiringFor } from '../src/hiring/index.js';
import { assetHubFor, attachAssetHubDb, createHttpHandler } from '../src/http/server.js';
import { PostgresStore } from '../src/persistence.js';
import { attachBudgetsDb, budgetsFor } from '../src/routines/budgets.js';
import { attachRoutinesDb, routinesFor } from '../src/routines/service.js';

const OWNER_A = 'restart-owner-a';
const OWNER_B = 'restart-owner-b';

const tempDirs: string[] = [];
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) {
    await close().catch(() => undefined);
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempPgDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return join(dir, 'pgdata');
}

async function openInstance(pgDir: string, owner = OWNER_A) {
  const opened = await createPgliteAssistantDb(pgDir);
  const store = await PostgresStore.open(opened.db, owner);
  const control = new ControlPlane(store, new FakeHermesAdapter(), undefined, store.runtimeRepository);
  await attachRoutinesDb(control, opened.db);
  await attachBudgetsDb(control, opened.db);
  await attachHiringDb(control, opened.db);
  await attachAssetHubDb(control, opened.db);
  const handler = createHttpHandler(control);
  const close = async () => {
    await hiringFor(control).persistence.settle();
    await assetHubFor(control).persistence.settle();
    await budgetsFor(control).settle();
    await routinesFor(control).settle();
    await store.flushPersistence();
    await opened.close();
  };
  closers.push(close);
  return { opened, store, control, handler, close };
}

async function send(
  handler: ReturnType<typeof createHttpHandler>,
  method: string,
  path: string,
  opts: { owner?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
  const res = await handler(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: {
        'X-User-Ref': opts.owner ?? OWNER_A,
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

describe('Wave 6: Hiring & Asset Hub PGlite Restart Recovery + Real Control-Plane Wiring', () => {
  test('persists hiring, reporting, subscriptions, assets, briefs, and Steward proposals across restart with owner isolation', async () => {
    const pgDir = makeTempPgDir('lares-w6-restart-');

    // ---- Instance 1: Fresh DB must be cleanly empty (no fake seeded records) ----
    const inst1 = await openInstance(pgDir);

    const emptyCands = (await (await send(inst1.handler, 'GET', '/v1/hiring/candidates')).json()) as {
      items: unknown[];
      total: number;
    };
    expect(emptyCands.total).toBe(0);

    const emptyChart = (await (await send(inst1.handler, 'GET', '/v1/org/chart')).json()) as {
      roots: unknown[];
      total: number;
    };
    expect(emptyChart.total).toBe(0);

    const emptySubs = (await (await send(inst1.handler, 'GET', '/v1/assets/subscriptions')).json()) as {
      items: unknown[];
      total: number;
    };
    expect(emptySubs.total).toBe(0);

    const emptyRecords = (await (await send(inst1.handler, 'GET', '/v1/assets/records')).json()) as {
      items: unknown[];
      total: number;
    };
    expect(emptyRecords.total).toBe(0);

    const emptyProposals = (await (await send(inst1.handler, 'GET', '/v1/steward/proposals')).json()) as {
      items: unknown[];
      total: number;
    };
    expect(emptyProposals.total).toBe(0);

    // 1. Hire manager + direct report, then set reporting line
    const mgrCreate = (await (
      await send(inst1.handler, 'POST', '/v1/hiring/candidates', {
        headers: { 'Idempotency-Key': 'cand-mgr-1' },
        body: {
          role_id: 'role_chief_of_staff',
          display_name: 'Alice Chief',
          job_description: 'Lead company operations',
          proposed_budget: { runs_per_hour: 5, runs_per_day: 25, tokens_per_day: 200_000, warn_ratio: 0.8 },
        },
      })
    ).json()) as { candidate_ref: string };
    expect((await send(inst1.handler, 'POST', `/v1/hiring/candidates/${mgrCreate.candidate_ref}/trial`, { body: { prompt: 'Plan Q4 readonly' } })).status).toBe(200);
    const mgrHired = (await (
      await send(inst1.handler, 'POST', `/v1/hiring/candidates/${mgrCreate.candidate_ref}/hire`, { body: {} })
    ).json()) as { candidate: { candidate_ref: string; status: string; hired_bot_ref: string }; employee: { bot_ref: string } };
    expect(mgrHired.candidate.status).toBe('hired');
    const mgrBotRef = mgrHired.employee.bot_ref;

    const engCreate = (await (
      await send(inst1.handler, 'POST', '/v1/hiring/candidates', {
        headers: { 'Idempotency-Key': 'cand-eng-1' },
        body: {
          role_id: 'role_fullstack_engineer',
          display_name: 'Bob Engineer',
          job_description: 'Build backend services',
        },
      })
    ).json()) as { candidate_ref: string };
    expect((await send(inst1.handler, 'POST', `/v1/hiring/candidates/${engCreate.candidate_ref}/trial`, { body: { prompt: 'Audit schema readonly' } })).status).toBe(200);
    const engHired = (await (
      await send(inst1.handler, 'POST', `/v1/hiring/candidates/${engCreate.candidate_ref}/hire`, { body: {} })
    ).json()) as { employee: { bot_ref: string } };
    const engBotRef = engHired.employee.bot_ref;

    const repRes = await send(inst1.handler, 'PATCH', `/v1/org/bots/${engBotRef}/reporting`, {
      body: { manager_bot_ref: mgrBotRef },
    });
    expect(repRes.status).toBe(200);

    // 2. Create subscription + sync assets + run Steward patrol + create CleanupProposal
    const subRes = await send(inst1.handler, 'POST', '/v1/assets/subscriptions', {
      body: {
        name: 'Anthropic API Pro',
        category: 'api_key',
        provider: 'Anthropic',
        cost_amount: 100,
        currency: 'USD',
        billing_cycle: 'monthly',
        expires_at: '2026-12-01',
        remind_days_before: 14,
      },
    });
    expect(subRes.status).toBe(201);
    const createdSub = (await subRes.json()) as { subscription_ref: string; name: string; expires_at: string };

    const syncRes = await send(inst1.handler, 'POST', '/v1/assets/sync', { body: {} });
    expect(syncRes.status).toBe(200);

    const hub1 = assetHubFor(inst1.control);
    const brief = await hub1.steward.runPatrol(OWNER_A, { cadence: 'manual', nowIso: '2026-11-27T08:00:00.000Z' });
    const proposal = hub1.steward.createProposal(
      OWNER_A,
      {
        brief_ref: brief.brief_ref,
        action_kind: 'delete_cache',
        title: 'Clean build cache',
        summary: 'Reclaim 512MB stale build cache',
        risk_score: 20,
        affected_assets: [
          {
            asset_ref: 'ast_cache_01',
            domain: 'file_workspace',
            display_name: 'dist-cache',
            opaque_ref: 'grt_cache_01',
          },
        ],
        estimated_reclaim_bytes: 512 * 1024 * 1024,
        irreversible_note: 'Deletes cached build artifacts; source files untouched.',
      },
      '2026-11-27T08:00:00.000Z',
    );

    // Settle all writes and close Instance 1
    await inst1.close();
    closers.pop();

    // ---- Instance 2: Re-open PGlite at the same directory with fresh runtime ----
    const inst2 = await openInstance(pgDir);

    // Verify candidates & trial receipts restored
    const candA = (await (await send(inst2.handler, 'GET', `/v1/hiring/candidates/${mgrCreate.candidate_ref}`)).json()) as {
      candidate_ref: string;
      status: string;
      hired_bot_ref: string;
      display_name: string;
      last_trial_receipt?: { receipt_ref: string; status: string };
    };
    expect(candA.candidate_ref).toBe(mgrCreate.candidate_ref);
    expect(candA.status).toBe('hired');
    expect(candA.hired_bot_ref).toBe(mgrBotRef);
    expect(candA.display_name).toBe('Alice Chief');
    expect(candA.last_trial_receipt?.status).toBe('passed');

    const trialReceipts = hiringFor(inst2.control).hiring.getCandidateTrialReceipts(OWNER_A, mgrCreate.candidate_ref);
    expect(trialReceipts.total).toBe(1);
    expect(trialReceipts.items[0]!.status).toBe('passed');

    // Verify Org Chart reporting restored
    const chartRes = await send(inst2.handler, 'GET', '/v1/org/chart');
    expect(chartRes.status).toBe(200);
    const chart = (await chartRes.json()) as {
      total: number;
      roots: Array<{ bot_ref: string; direct_reports: Array<{ bot_ref: string; manager_bot_ref?: string | null }> }>;
    };
    expect(chart.total).toBe(2);
    expect(chart.roots).toHaveLength(1);
    expect(chart.roots[0]!.bot_ref).toBe(mgrBotRef);
    expect(chart.roots[0]!.direct_reports).toHaveLength(1);
    expect(chart.roots[0]!.direct_reports[0]!.bot_ref).toBe(engBotRef);
    expect(chart.roots[0]!.direct_reports[0]!.manager_bot_ref).toBe(mgrBotRef);

    // Verify Subscription restored
    const restoredSub = (await (
      await send(inst2.handler, 'GET', `/v1/assets/subscriptions/${createdSub.subscription_ref}`)
    ).json()) as { subscription_ref: string; name: string; expires_at: string; cost_amount: number };
    expect(restoredSub.subscription_ref).toBe(createdSub.subscription_ref);
    expect(restoredSub.name).toBe('Anthropic API Pro');
    expect(restoredSub.expires_at).toBe('2026-12-01');
    expect(restoredSub.cost_amount).toBe(100);

    // Verify synced AssetRecord restored
    const restoredRecords = (await (await send(inst2.handler, 'GET', '/v1/assets/records')).json()) as {
      items: Array<{ domain: string; display_name: string }>;
      total: number;
    };
    expect(restoredRecords.total).toBeGreaterThanOrEqual(1);
    expect(restoredRecords.items.some((r) => r.domain === 'subscription_custom' && r.display_name === 'Anthropic API Pro')).toBe(true);

    // Verify Steward Brief & CleanupProposal restored with exact digest
    const restoredBrief = (await (await send(inst2.handler, 'GET', `/v1/steward/briefs/${brief.brief_ref}`)).json()) as {
      brief_ref: string;
      headline: string;
      cadence: string;
    };
    expect(restoredBrief.brief_ref).toBe(brief.brief_ref);
    expect(restoredBrief.headline).toBe(brief.headline);
    expect(restoredBrief.cadence).toBe('manual');

    const restoredProposal = (await (
      await send(inst2.handler, 'GET', `/v1/steward/proposals/${proposal.proposal_ref}`)
    ).json()) as { proposal_ref: string; proposal_digest: string; status: string; title: string };
    expect(restoredProposal.proposal_ref).toBe(proposal.proposal_ref);
    expect(restoredProposal.proposal_digest).toBe(proposal.proposal_digest);
    expect(restoredProposal.title).toBe('Clean build cache');

    // Verify strict cross-owner isolation after restart
    expect((await send(inst2.handler, 'GET', `/v1/hiring/candidates/${mgrCreate.candidate_ref}`, { owner: OWNER_B })).status).toBe(404);
    expect((await send(inst2.handler, 'GET', `/v1/assets/subscriptions/${createdSub.subscription_ref}`, { owner: OWNER_B })).status).toBe(404);
    expect((await send(inst2.handler, 'GET', `/v1/steward/briefs/${brief.brief_ref}`, { owner: OWNER_B })).status).toBe(404);
    expect((await send(inst2.handler, 'GET', `/v1/steward/proposals/${proposal.proposal_ref}`, { owner: OWNER_B })).status).toBe(404);

    const chartB = (await (await send(inst2.handler, 'GET', '/v1/org/chart', { owner: OWNER_B })).json()) as { total: number };
    expect(chartB.total).toBe(0);
    const recordsB = (await (await send(inst2.handler, 'GET', '/v1/assets/records', { owner: OWNER_B })).json()) as { total: number };
    expect(recordsB.total).toBe(0);
  });

  test('wires real HTTP control-plane ports: hiring creates Bot + Budget, CoS approval creates Routine, asset sync pulls Fleet + Artifacts + Usage', async () => {
    const pgDir = makeTempPgDir('lares-w6-wiring-');
    const inst = await openInstance(pgDir);

    // 1. Hiring creates real Bot on control.store.bots & persists initial budget via BudgetService
    const createRes = await send(inst.handler, 'POST', '/v1/hiring/candidates', {
      headers: { 'Idempotency-Key': 'wire-bot-1' },
      body: {
        role_id: 'role_chief_of_staff',
        display_name: 'Wired CoS Bot',
        job_description: 'Own company routines',
        proposed_budget: {
          runs_per_hour: 4,
          runs_per_day: 20,
          tokens_per_day: 150_000,
          warn_ratio: 0.75,
        },
      },
    });
    expect(createRes.status).toBe(201);
    const { candidate_ref } = (await createRes.json()) as { candidate_ref: string };

    expect((await send(inst.handler, 'POST', `/v1/hiring/candidates/${candidate_ref}/trial`, { body: { prompt: 'Draft readonly roadmap' } })).status).toBe(200);
    const hireRes = await send(inst.handler, 'POST', `/v1/hiring/candidates/${candidate_ref}/hire`, { body: {} });
    expect(hireRes.status).toBe(200);
    const hired = (await hireRes.json()) as { employee: { bot_ref: string; display_name: string } };
    const botRef = hired.employee.bot_ref;

    // Verify real Bot exists in control.store.bots
    const realBot = inst.control.store.bots.get(botRef);
    expect(realBot).toBeDefined();
    expect(realBot!.owner_ref).toBe(OWNER_A);
    expect(realBot!.display_name).toBe('Wired CoS Bot');

    // Verify initial budget persisted via BudgetService
    const budgetStatus = budgetsFor(inst.control).get(OWNER_A, 'bot', botRef);
    expect(budgetStatus.budget.runs_per_hour).toBe(4);
    expect(budgetStatus.budget.runs_per_day).toBe(20);
    expect(budgetStatus.budget.tokens_per_day).toBe(150_000);
    expect(budgetStatus.budget.warn_ratio).toBe(0.75);

    // 2. Chief of Staff plan + approve creates real Routine via routinesFor(control)
    const planRes = await send(inst.handler, 'POST', '/v1/org/chief-of-staff/plan', {
      body: { objective: 'Ship Wave 6 cleanly with verified evidence' },
    });
    expect(planRes.status).toBe(201);
    const plan = (await planRes.json()) as { plan_ref: string; approval_digest: string };

    // Before approval: zero routines
    expect(routinesFor(inst.control).list(OWNER_A).total).toBe(0);

    const approveRes = await send(inst.handler, 'POST', `/v1/org/chief-of-staff/plans/${plan.plan_ref}/approve`, {
      body: { approval_digest: plan.approval_digest },
    });
    expect(approveRes.status).toBe(200);

    // After approval: real Routine exists in RoutineService and via GET /v1/routines
    const routinesHttp = (await (await send(inst.handler, 'GET', '/v1/routines')).json()) as {
      items: Array<{ routine_ref: string; target: { kind: string; ref: string }; state: string }>;
      total: number;
    };
    expect(routinesHttp.total).toBe(1);
    expect(routinesHttp.items[0]!.target.kind).toBe('bot');
    expect(routinesHttp.items[0]!.target.ref).toBe(botRef);
    expect(routinesHttp.items[0]!.state).toBe('active');

    // 3. Asset sync pulls real Fleet machines, Artifacts (with sensitive path denylist), and Usage/Budget quotas
    const hub = fleetFor(inst.control);
    hub.registerLocal(OWNER_A);

    inst.control.uploadArtifact(
      OWNER_A,
      { bytes: new TextEncoder().encode('# Architecture\n'), mime: 'text/markdown', title: 'architecture.md' },
      'art-safe-1',
    );
    inst.control.uploadArtifact(
      OWNER_A,
      { bytes: new TextEncoder().encode('SECRET=1'), mime: 'text/plain', title: '.env.production' },
      'art-secret-1',
    );
    inst.control.usage.recordUsage(OWNER_A, {
      runtime_kind: 'claude_code',
      provider_ref: 'anthropic',
      input_tokens: 1200,
      output_tokens: 800,
      cost_minor: 2,
      currency: 'USD',
    });

    const syncRes = await send(inst.handler, 'POST', '/v1/assets/sync', { body: {} });
    expect(syncRes.status).toBe(200);

    const recordsRes = (await (await send(inst.handler, 'GET', '/v1/assets/records')).json()) as {
      items: Array<{ domain: string; display_name: string; collector_id: string }>;
      total: number;
    };
    // Fleet compute node synced
    expect(recordsRes.items.some((r) => r.domain === 'compute_node' && r.collector_id === 'collector_fleet_compute')).toBe(true);
    // Safe artifact synced, sensitive .env.production strictly denied
    expect(recordsRes.items.some((r) => r.domain === 'artifact_knowledge' && r.display_name === 'architecture.md')).toBe(true);
    expect(recordsRes.items.some((r) => r.display_name.includes('.env'))).toBe(false);
    // Usage & Budget quota synced
    expect(recordsRes.items.some((r) => r.domain === 'model_quota' && r.collector_id === 'collector_usage_quota')).toBe(true);

    const summaryRes = (await (await send(inst.handler, 'GET', '/v1/assets/summary')).json()) as {
      redacted_skipped_total: number;
    };
    expect(summaryRes.redacted_skipped_total).toBeGreaterThanOrEqual(1);
  });

  test('fails closed on DB write errors instead of silently swallowing them', async () => {
    const pgDir = makeTempPgDir('lares-w6-failclosed-');
    const inst = await openInstance(pgDir);

    // Close the underlying PGlite connection while stores remain attached
    await inst.opened.close();
    closers.pop();

    // Trigger writes on both stores
    hiringFor(inst.control).hiring.createCandidate(
      OWNER_A,
      { role_id: 'role_qa_verifier', display_name: 'Closed DB Cand', job_description: 'Should fail write' },
      'closed-db-1',
    );
    assetHubFor(inst.control).subscriptions.create(OWNER_A, {
      name: 'Closed DB Sub',
      category: 'saas',
      provider: 'Test',
      cost_amount: 10,
      currency: 'USD',
      billing_cycle: 'monthly',
      expires_at: '2027-01-01',
    });

    await expect(hiringFor(inst.control).persistence.settle()).rejects.toThrow();
    expect(hiringFor(inst.control).persistence.lastWriteError).toBeDefined();

    await expect(assetHubFor(inst.control).persistence.settle()).rejects.toThrow();
    expect(assetHubFor(inst.control).persistence.lastWriteError).toBeDefined();
  });
});
