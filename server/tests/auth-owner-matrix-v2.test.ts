import { afterEach, describe, expect, test } from 'bun:test';
import { authStore } from '../src/auth/store.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { assetHubFor } from '../src/http/server.js';
import { hiringFor } from '../src/hiring/service.js';
import { memoryFor } from '../src/memory/memory-service.js';
import { OFFICIAL_LARES_PACKS, importPack } from '../src/packs/service.js';
import { proactiveStoreFor } from '../src/proactive/http-routes.js';

const OWNER_A = 'matrix-v2-owner-a';
const OWNER_B = 'matrix-v2-owner-b';
const A_MARKER = 'owner-a-private-marker';
const savedEnv = { authMode: process.env.PA_AUTH_MODE, nodeEnv: process.env.NODE_ENV, trustProxy: process.env.PA_TRUST_PROXY_AUTH, hiring: process.env.LARES_HIRING_ORG_ENABLED, assets: process.env.LARES_ASSET_HUB_ENABLED };
const servers: Array<ReturnType<typeof createServer>> = [];

function restoreEnv(): void {
  for (const [key, value] of Object.entries({ PA_AUTH_MODE: savedEnv.authMode, NODE_ENV: savedEnv.nodeEnv, PA_TRUST_PROXY_AUTH: savedEnv.trustProxy, LARES_HIRING_ORG_ENABLED: savedEnv.hiring, LARES_ASSET_HUB_ENABLED: savedEnv.assets })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
}

async function seedOwnerA() {
  const control = createSeededControlPlane(undefined, OWNER_A);
  const ctx = hiringFor(control);
  const candidate = ctx.hiring.createCandidate(OWNER_A, { role_id: 'role_chief_of_staff', display_name: A_MARKER, job_description: `${A_MARKER} candidate` }, 'matrix-v2-candidate').candidate;
  await ctx.hiring.runTrial(OWNER_A, candidate.candidate_ref, { prompt: 'readonly audit' });
  ctx.hiring.hireCandidate(OWNER_A, candidate.candidate_ref, {});
  memoryFor(control).createEntry(OWNER_A, { scope_kind: 'user_core', title: A_MARKER, content: `${A_MARKER} memory` });
  const hub = assetHubFor(control);
  hub.registry.upsert({ owner_ref: OWNER_A, domain: 'artifact_knowledge', collector_id: 'matrix-v2', external_key: `asset:${A_MARKER}`, display_name: A_MARKER, summary: `${A_MARKER} summary`, health_state: 'healthy' });
  await hub.steward.runPatrol(OWNER_A, { cadence: 'manual', nowIso: '2026-11-28T00:00:00.000Z' });
  const artifact = control.artifacts.createArtifact(OWNER_A, { kind: 'markdown', title: A_MARKER, mime: 'text/markdown', sensitivity: 'private', collection: 'matrix-v2', preview: { excerpt: A_MARKER }, content: { text: A_MARKER } });
  await control.office.plugins.installPlugin(OWNER_A, { id: 'matrix-v2-preview', tier: 'ui_sandbox', permissions: ['artifact.read'], ui_slots: [{ slot_kind: 'asset_preview', viewer_id: 'matrix-v2-viewer', title: A_MARKER, mime_types: ['text/markdown'], extensions: ['md'], entry_html: '<!doctype html><html><body>matrix-v2</body></html>', permissions: ['artifact.read'] }] });
  control.office.plugins.enablePlugin(OWNER_A, 'matrix-v2-preview', 1);
  importPack(OWNER_A, OFFICIAL_LARES_PACKS[0]!, control);
  const proactive = await proactiveStoreFor(control, OWNER_A);
  proactive.publish('report.ready', { marker: A_MARKER });
  const server = createServer(control, 0);
  servers.push(server);
  return { base: `http://127.0.0.1:${server.port}`, artifactRef: artifact.artifact_ref, candidateRef: candidate.candidate_ref };
}

function headersFor(mode: 'dev_owner' | 'proxy', owner: string): Record<string, string> { return mode === 'proxy' ? { 'x-authenticated-user': owner } : { 'x-user-ref': owner }; }

async function request(base: string, path: string, headers: Record<string, string>, init: RequestInit = {}) {
  const response = await fetch(`${base}${path}`, { ...init, headers: { accept: 'application/json', ...headers, ...(init.headers ?? {}) } });
  const raw = await response.text();
  let body: unknown = {};
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = raw; }
  return { response, body, raw };
}

async function assertIsolation(mode: 'dev_owner' | 'proxy' | 'session') {
  process.env.PA_AUTH_MODE = mode;
  process.env.NODE_ENV = 'test';
  if (mode === 'proxy') process.env.PA_TRUST_PROXY_AUTH = 'true';
  const { base, artifactRef, candidateRef } = await seedOwnerA();
  const a = mode === 'session'
    ? { authorization: `Bearer ${authStore.bootstrap(OWNER_A, 'matrix-v2-device-a').token}`, 'x-user-ref': OWNER_B }
    : headersFor(mode, OWNER_A);
  const b = mode === 'session'
    ? { authorization: `Bearer ${authStore.bootstrap(OWNER_B, 'matrix-v2-device-b').token}`, 'x-user-ref': OWNER_A }
    : headersFor(mode, OWNER_B);
  const routes: Array<{ path: string; method?: string; body?: unknown; own?: (raw: string, body: any) => void; other?: (raw: string, body: any, status: number) => void }> = [
    { path: '/v1/hiring/candidates', own: (raw) => expect(raw).toContain(A_MARKER), other: (raw, body) => { expect(body.items ?? body).toEqual([]); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/org/chart', own: (raw) => expect(raw).toContain(A_MARKER), other: (raw, body) => { expect(body.total ?? body.items?.length ?? 0).toBe(0); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/byoa/adapters', other: (raw) => expect(raw).not.toContain(A_MARKER) },
    { path: '/v1/assets/summary', own: (_raw, body) => expect(body.total_assets).toBe(1), other: (raw, body) => { expect(body.total_assets).toBe(0); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/assets/records', own: (raw) => expect(raw).toContain(A_MARKER), other: (raw, body) => { expect(body.items).toEqual([]); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/steward/briefs', other: (raw) => expect(raw).not.toContain(A_MARKER) },
    { path: '/v1/memory/entries', own: (raw) => expect(raw).toContain(A_MARKER), other: (raw, body) => { expect(body.items).toEqual([]); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/memory/skills', other: (raw, body) => { expect(body.items).toEqual([]); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/packs', other: (raw) => expect(raw).not.toContain(A_MARKER) },
    { path: '/v1/packs/export', own: (raw) => expect(raw).toContain(OWNER_A), other: (raw) => expect(raw).not.toContain(OWNER_A) },
    { path: '/v1/proactive/snapshot', other: (raw) => expect(raw).not.toContain(A_MARKER) },
    { path: '/v1/asset-preview-slots', own: (raw) => expect(raw).toContain('matrix-v2-preview'), other: (raw, body) => { expect(body.items).toEqual([]); expect(raw).not.toContain('matrix-v2-preview'); } },
    { path: '/v1/artifacts/spatial-index', own: (raw) => expect(raw).toContain(artifactRef), other: (raw) => { expect(raw).not.toContain(artifactRef); expect(raw).not.toContain(A_MARKER); } },
    { path: '/v1/artifacts/' + artifactRef + '/tag-suggestions', own: (raw) => expect(raw).toContain('suggestions'), other: (raw) => expect(raw).not.toContain(A_MARKER) },
    { path: '/v1/artifacts/spatial-index?refs=' + artifactRef, own: (raw) => expect(raw).toContain(artifactRef), other: (raw) => expect(raw).not.toContain(artifactRef) },
    { path: '/v1/assets/resolve', method: 'POST', body: { uris: [`lares://asset/${artifactRef}`] }, other: (raw, body) => { expect(body.items?.[0]?.status).toBe('not_found'); expect(raw).not.toContain(A_MARKER); } },
    { path: `/v1/hiring/candidates/${candidateRef}`, other: (_raw, _body, status) => expect(status).toBe(404) },
  ];
  for (const route of routes) {
    const init = route.method ? { method: route.method, body: JSON.stringify(route.body), headers: { 'content-type': 'application/json' } } : {};
    const own = await request(base, route.path, a, init);
    expect(own.response.status).toBeGreaterThanOrEqual(200);
    expect(own.response.status).toBeLessThan(300);
    route.own?.(own.raw, own.body);
    const other = await request(base, route.path, b, init);
    expect([200, 404]).toContain(other.response.status);
    route.other?.(other.raw, other.body, other.response.status);
  }
}

describe('owner/auth matrix for Waves 1-13 routes', () => {
  afterEach(() => { for (const server of servers.splice(0)) server.stop(true); authStore.reset(); restoreEnv(); });
  test('dev_owner isolates all owner-scoped route projections', async () => { await assertIsolation('dev_owner'); });
  test('proxy isolates all owner-scoped route projections', async () => { await assertIsolation('proxy'); });
  test('session ignores spoofed owner headers and isolates all route projections', async () => { await assertIsolation('session'); });
});

describe('asset library M2 owner isolation', () => {
  test('pile and duplicate proposal writes cannot cross owners', () => {
    const control = createSeededControlPlane(undefined, OWNER_A);
    const foreignRef = [...control.store.artifacts.values()].find((artifact) => artifact.owner_ref === OWNER_A)?.artifact_ref;
    expect(foreignRef).toBeTruthy();
    expect(() => control.assetLibrary.batch(OWNER_B, { schema: 'lares.asset_batch.v1', intent: 'pile', atomic: true, ops: [{ artifact_ref: foreignRef, expected_revision: 1, set: { pile_ref: 'pile_ownercheck', pile_cover: true, pile_order: 0 } }] }, 'owner-pile-cross', false, () => control.assertWritable())).toThrow('Atomic asset batch has conflicts.');
    expect(() => control.assetLibrary.duplicateProposal(OWNER_B, { schema: 'lares.asset_duplicate_proposal.v1', groups: [{ dup_group: 'dup_0000000000000000', keep_ref: foreignRef, member_refs: [foreignRef, 'art_missing_ref'] }] }, 'owner-dedupe-cross', false, () => control.assertWritable(), assetHubFor(control).steward)).toThrow('Duplicate group changed.');
    control.dispose();
  });
});

describe('asset library M3 board owner isolation', () => {
  test('owner B cannot read or mutate owner A boards or artifacts', async () => {
    const previous = process.env.PA_AUTH_MODE; process.env.PA_AUTH_MODE = 'dev_owner';
    const control = createSeededControlPlane(undefined, OWNER_A);
    const artifact = control.artifacts.webLink(OWNER_A, A_MARKER, 'https://example.com/owner-a');
    const server = createServer(control, 0, '127.0.0.1'); servers.push(server);
    const create = await request('http://127.0.0.1:' + server.port, '/v1/asset-boards', { 'x-user-ref': OWNER_A }, { method: 'POST', headers: { 'idempotency-key': 'matrix-board-create', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Owner A Board' }) });
    expect(create.response.status).toBe(201);
    const boardRef = (create.body as { board_ref: string }).board_ref;
    const foreignGet = await request('http://127.0.0.1:' + server.port, '/v1/asset-boards/' + boardRef, { 'x-user-ref': OWNER_B });
    expect(foreignGet.response.status).toBe(404);
    const foreignPatch = await request('http://127.0.0.1:' + server.port, '/v1/asset-boards/' + boardRef, { 'x-user-ref': OWNER_B }, { method: 'PATCH', headers: { 'idempotency-key': 'matrix-board-patch', 'if-match': '"r1"', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Hijack' }) });
    expect(foreignPatch.response.status).toBe(404);
    const foreignItems = await request('http://127.0.0.1:' + server.port, '/v1/asset-boards/' + boardRef + '/items', { 'x-user-ref': OWNER_B }, { method: 'PATCH', headers: { 'idempotency-key': 'matrix-board-items', 'if-match': '"r1"', 'content-type': 'application/json' }, body: JSON.stringify({ upserts: [{ artifact_ref: artifact.artifact_ref, x: 0, y: 0, w: 10, h: 10 }] }) });
    expect(foreignItems.response.status).toBe(404);
    if (previous === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = previous;
  });
});
