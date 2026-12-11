import { afterEach, describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { createHttpHandler } from '../src/http/server.js';

const ORIG_HIRING = process.env.LARES_HIRING_ORG_ENABLED;
const ORIG_ASSETS = process.env.LARES_ASSET_HUB_ENABLED;

function restoreEnv(): void {
  if (ORIG_HIRING === undefined) delete process.env.LARES_HIRING_ORG_ENABLED;
  else process.env.LARES_HIRING_ORG_ENABLED = ORIG_HIRING;
  if (ORIG_ASSETS === undefined) delete process.env.LARES_ASSET_HUB_ENABLED;
  else process.env.LARES_ASSET_HUB_ENABLED = ORIG_ASSETS;
}

afterEach(() => {
  restoreEnv();
});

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
        'X-User-Ref': opts.owner ?? 'owner_a',
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    }),
  );
  expect(res).toBeDefined();
  return res!;
}

describe('HTTP Server Wiring: Hiring, Org Governance, BYOA & Personal Asset Hub', () => {
  test('exposes capability flags and serves owner-scoped hiring, org, byoa, assets, and steward routes', async () => {
    delete process.env.LARES_HIRING_ORG_ENABLED;
    delete process.env.LARES_ASSET_HUB_ENABLED;

    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    // 1. Capabilities expose all 4 feature flags matching routines_v1 style
    const caps = control.capabilities();
    expect(caps.features.hiring_org_v1).toBe(true);
    expect(caps.features.byoa_adapters_v1).toBe(true);
    expect(caps.features.asset_hub_v1).toBe(true);
    expect(caps.features.steward_patrol_v1).toBe(true);

    // 2. GET /v1/hiring/roles -> { items, total: 8 }
    const rolesRes = await send(handler, 'GET', '/v1/hiring/roles');
    expect(rolesRes.status).toBe(200);
    const rolesBody = (await rolesRes.json()) as { items: unknown[]; total: number };
    expect(rolesBody.total).toBe(8);
    expect(rolesBody.items).toHaveLength(8);

    // 3. Candidate creation + cross-owner 404 isolation
    const createRes = await send(handler, 'POST', '/v1/hiring/candidates', {
      headers: { 'Idempotency-Key': 'wire-cand-1' },
      body: {
        role_id: 'role_chief_of_staff',
        display_name: 'Wired Chief',
        job_description: 'Coordinate operations',
      },
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { candidate_ref: string };

    const ownGet = await send(handler, 'GET', `/v1/hiring/candidates/${created.candidate_ref}`, { owner: 'owner_a' });
    expect(ownGet.status).toBe(200);

    const crossGet = await send(handler, 'GET', `/v1/hiring/candidates/${created.candidate_ref}`, { owner: 'owner_b' });
    expect(crossGet.status).toBe(404);

    // 4. GET /v1/org/chart & GET /v1/byoa/adapters
    const chartRes = await send(handler, 'GET', '/v1/org/chart');
    expect(chartRes.status).toBe(200);
    const chartBody = (await chartRes.json()) as { schema: string; roots: unknown[]; total: number };
    expect(chartBody.schema).toBe('lares.org_chart.v1');
    expect(chartBody.total).toBe(0);

    const byoaRes = await send(handler, 'GET', '/v1/byoa/adapters');
    expect(byoaRes.status).toBe(200);
    const byoaBody = (await byoaRes.json()) as { items: unknown[]; total: number };
    expect(byoaBody.total).toBe(6);

    // 5. GET /v1/assets/summary & cross-owner subscription isolation
    const summaryRes = await send(handler, 'GET', '/v1/assets/summary');
    expect(summaryRes.status).toBe(200);
    const summaryBody = (await summaryRes.json()) as { schema: string; total_assets: number };
    expect(summaryBody.schema).toBe('lares.asset_summary.v1');

    const subCreateRes = await send(handler, 'POST', '/v1/assets/subscriptions', {
      owner: 'owner_a',
      body: {
        name: 'Domain Renewal',
        category: 'domain',
        provider: 'Cloudflare',
        cost_amount: 12,
        currency: 'USD',
        billing_cycle: 'yearly',
        expires_at: '2027-01-01',
      },
    });
    expect(subCreateRes.status).toBe(201);

    const subListA = (await (await send(handler, 'GET', '/v1/assets/subscriptions', { owner: 'owner_a' })).json()) as {
      items: unknown[];
      total: number;
    };
    expect(subListA.total).toBe(1);

    const subListB = (await (await send(handler, 'GET', '/v1/assets/subscriptions', { owner: 'owner_b' })).json()) as {
      items: unknown[];
      total: number;
    };
    expect(subListB.total).toBe(0);

    // 6. GET /v1/steward/briefs (preserves legacy `briefs` AND exposes `{ items, total }`) & /v1/steward/proposals
    const briefsRes = await send(handler, 'GET', '/v1/steward/briefs');
    expect(briefsRes.status).toBe(200);
    const briefsBody = (await briefsRes.json()) as { briefs: unknown[]; items: unknown[]; total: number };
    expect(Array.isArray(briefsBody.briefs)).toBe(true);
    expect(Array.isArray(briefsBody.items)).toBe(true);
    expect(typeof briefsBody.total).toBe('number');

    const proposalsRes = await send(handler, 'GET', '/v1/steward/proposals');
    expect(proposalsRes.status).toBe(200);
    const proposalsBody = (await proposalsRes.json()) as { items: unknown[]; total: number };
    expect(proposalsBody.total).toBe(0);
  });

  test('returns 503 and flips capability flags false when LARES_HIRING_ORG_ENABLED=false or LARES_ASSET_HUB_ENABLED=false', async () => {
    process.env.LARES_HIRING_ORG_ENABLED = 'false';
    process.env.LARES_ASSET_HUB_ENABLED = 'false';

    const control = new ControlPlane();
    const handler = createHttpHandler(control);

    const caps = control.capabilities();
    expect(caps.features.hiring_org_v1).toBe(false);
    expect(caps.features.byoa_adapters_v1).toBe(false);
    expect(caps.features.asset_hub_v1).toBe(false);
    expect(caps.features.steward_patrol_v1).toBe(false);

    expect((await send(handler, 'GET', '/v1/hiring/roles')).status).toBe(503);
    expect((await send(handler, 'GET', '/v1/org/chart')).status).toBe(503);
    expect((await send(handler, 'GET', '/v1/byoa/adapters')).status).toBe(503);
    expect((await send(handler, 'GET', '/v1/assets/summary')).status).toBe(503);
    expect((await send(handler, 'GET', '/v1/steward/proposals')).status).toBe(503);
  });
});
