import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { AssetGovernanceApi, type AssetGovernanceTransport } from '../../packages/api-client/src/asset-governance-api.js';
import type { TransportResult } from '../../packages/api-client/src/transport-result.js';
import { AssetGovernanceMock } from '../../packages/api-mocks/src/asset-governance-mock.js';
import { formatLaresAssetUri, hasForbiddenHostPathDeep } from '../../packages/contracts/src/asset-uri.js';
import { ControlPlane } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { assetVersions, memoryProposals } from '../src/db/schema.js';
import { createServer, attachAssetBoardsDb } from '../src/http/server.js';
import { attachMemoryDb, memoryFor } from '../src/memory/memory-service.js';
import { assetAndMemoryFor, handleMemoryApprovalCommand, type AssetActor } from '../src/assets-hub/asset-and-memory-service.js';

const owner = 'w17-asset-owner';
const workspace = 'ws_personal';
const actor: AssetActor = { owner_ref: owner, workspace_ref: workspace, user_ref: owner, actor_kind: 'human', caller_depth: 0,
  caller_source: 'session', device_locked: false, role: 'owner' };
const saved = { PA_OWNER_REF: process.env.PA_OWNER_REF, PA_AUTH_MODE: process.env.PA_AUTH_MODE };
let cp: ControlPlane;
let db: Awaited<ReturnType<typeof createPgliteAssistantDb>>;
let server: ReturnType<typeof createServer>;
let api: AssetGovernanceApi;
function data<T>(res: TransportResult<T>): T { if (!res.ok) throw new Error(JSON.stringify(res.error)); return res.data; }
async function call(path: string, method: string, body?: unknown, headers: Record<string, string> = {}) {
  return fetch(new URL(path, server.url), { method, headers: { 'x-authenticated-user': owner, 'x-workspace-ref': workspace,
    'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
beforeAll(async () => {
  process.env.PA_AUTH_MODE = 'proxy';
  process.env.PA_OWNER_REF = owner;
  cp = new ControlPlane();
  db = await createPgliteAssistantDb('memory://');
  await migrateAssistantDb(db.db);
  await attachMemoryDb(cp, db.db);
  await attachAssetBoardsDb(cp, db.db);
  server = createServer(cp, 0);
  api = new AssetGovernanceApi(server.url.origin, ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('x-authenticated-user', owner);
    return fetch(input, { ...init, headers });
  }) as typeof fetch, workspace);
}, 20000);
afterAll(async () => {
  server?.stop(true);
  cp?.dispose();
  await db?.close();
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
});

test('untrusted entry writes persist pending diffs, approval commits once and rejection preserves the live revision', async () => {
  const service = assetAndMemoryFor(cp.store);
  expect(handleMemoryApprovalCommand(service, actor, '/memory approval on')?.enabled).toBe(true);
  const pending = await call('/v1/memory/entries', 'POST', { scope_kind: 'bot_core', bot_ref: 'bot_one', content: 'first' }, { 'x-caller-depth': '1' });
  expect(pending.status).toBe(202);
  const proposal = await pending.json();
  expect(proposal).toMatchObject({ status: 'pending_memory_proposal', diff_summary: { before: null, proposed: 'first' } });
  expect(memoryFor(cp).listEntries(owner)).toHaveLength(0);
  expect(data(await api.listMemoryProposals()).items[0]?.proposal_ref).toBe(proposal.proposal_ref);
  const decide = '/v1/memory/proposals/' + proposal.proposal_ref + '/approve';
  expect((await call(decide, 'POST', {}, { 'x-caller-source': 'herdr_plugin' })).status).toBe(403);
  const decisions = await Promise.all([api.approveMemoryProposal(proposal.proposal_ref), api.approveMemoryProposal(proposal.proposal_ref)]);
  expect(decisions.map(r => data(r).status)).toEqual(['approved', 'approved']);
  const entry = memoryFor(cp).getEntry(owner, proposal.memory_key);
  expect(entry.content).toBe('first');
  expect(data(await api.listAssetVersions(formatLaresAssetUri(entry.entry_ref))).items).toMatchObject([{ approval_receipt_ref: proposal.proposal_ref }]);
  expect(cp.store.events.some(e => e.event_type === 'memory.proposal.approved')).toBe(true);
  const rejected = await call('/v1/memory/entries/' + entry.entry_ref, 'PATCH', { content: 'second' }, { 'x-caller-depth': '2' });
  expect(rejected.status).toBe(202);
  const patch = await rejected.json();
  expect(patch.diff_summary).toEqual({ before: 'first', proposed: 'second' });
  expect(data(await api.rejectMemoryProposal(patch.proposal_ref)).status).toBe('rejected');
  expect(memoryFor(cp).getEntry(owner, entry.entry_ref)).toEqual(entry);
  expect(await db.db.select().from(memoryProposals)).toHaveLength(2);
  const reopened = new ControlPlane();
  try {
    await attachMemoryDb(reopened, db.db);
    expect(memoryFor(reopened).governance.mode(owner).enabled).toBe(true);
    expect(memoryFor(reopened).getEntry(owner, entry.entry_ref)).toEqual(entry);
    expect(memoryFor(reopened).governance.listProposals(actor).map(p => p.status).sort()).toEqual(['approved', 'rejected']);
  } finally { reopened.dispose(); }
  expect(handleMemoryApprovalCommand(service, actor, '/memory approval off')?.enabled).toBe(false);
});

test('all eight URI kinds require a scoped ACL, support pins and preserve immutable history across rollback', async () => {
  const svc = assetAndMemoryFor(cp.store);
  for (const prefix of ['art', 'ast', 'skl', 'mem', 'app', 'tpl', 'preset', 'cpk']) {
    const ref = prefix + '_versioned';
    const uri = formatLaresAssetUri(ref);
    const first = svc.publish(owner, ref, 'First', { text: 'v1', nested: { path: '/Users/private/file' } });
    const next = svc.publish(owner, ref, 'Second', { text: 'v2' });
    const head = data(await api.resolveAsset(ref));
    expect(head.version_id).toBe(next.version_id);
    const pinned = data(await api.resolveAsset(uri + '@' + first.version_id));
    expect(pinned.content_json.text).toBe('v1');
    expect(hasForbiddenHostPathDeep(pinned)).toBe(false);
    expect(await api.resolveAsset(ref + '@no_such_version')).toMatchObject({ ok: false, http_status: 404 });
    const restored = data(await api.rollbackAssetVersion(uri, first.version_id));
    expect(restored).toMatchObject({ version_number: 3, content_digest: first.content_digest });
    expect(restored.version_id).not.toBe(first.version_id);
    expect(data(await api.listAssetVersions(uri)).items.map(v => v.version_id)).toEqual([first.version_id, next.version_id, restored.version_id]);
  }
  const uri = 'lares://asset/cpk_versioned';
  expect(await api.resolveAsset('skl_unregistered')).toMatchObject({ ok: false, http_status: 403 });
  expect((await call('/v1/assets/resolve', 'POST', { uri, workspace_ref: 'ws_foreign' })).status).toBe(403);
  cp.store.deviceLocked.set(owner, true);
  try {
    for (const pin of ['', '@' + dataFromFirst(await db.db.select().from(assetVersions), uri)]) {
      expect(await api.resolveAsset(uri + pin)).toMatchObject({ ok: false, http_status: 423 });
    }
    expect(await api.listAssetVersions(uri)).toMatchObject({ ok: false, http_status: 423 });
  } finally { cp.store.deviceLocked.set(owner, false); }
  data(await api.revokeAssetAcl(uri, { subject_kind: 'user', subject_ref: owner }));
  expect(await api.resolveAsset(uri)).toMatchObject({ ok: false, http_status: 403 });
  expect(await api.grantAssetAcl(uri, { subject_kind: 'user', subject_ref: owner, access_level: 'admin' })).toMatchObject({ ok: false, http_status: 403 });
});
function dataFromFirst(rows: { asset_uri: string; version_id: string }[], uri: string) { return rows.find(r => r.asset_uri === uri)!.version_id; }

test('workspace membership and asset ACLs apply to the authenticated bot on both resolver forms', async () => {
  const team = (await (await call('/v1/workspaces', 'POST', { name: 'Knowledge team' })).json()).workspace_ref;
  const teamHeaders = { 'x-workspace-ref': team };
  const botHeaders = { ...teamHeaders, 'x-authenticated-user': 'bot_reader' };
  expect((await call('/v1/workspaces/' + team + '/members', 'POST', { user_ref: 'bot_reader', actor_kind: 'bot_actor', role: 'member' }, teamHeaders)).ok).toBe(true);
  const created = await call('/v1/memory/entries', 'POST', { title: 'Private', content: 'workspace-only' }, teamHeaders);
  expect(created.status).toBe(201);
  const ref = (await created.json()).entry_ref;
  const uri = formatLaresAssetUri(ref);
  const read = () => call('/v1/assets/resolve', 'POST', { uri }, botHeaders);
  expect((await read()).status).toBe(403);
  const acl = '/v1/assets/' + encodeURIComponent(uri) + '/acl';
  const grant = { subject_kind: 'bot', subject_ref: 'bot_reader', access_level: 'read' };
  expect((await call(acl, 'POST', grant, teamHeaders)).ok).toBe(true);
  expect((await read()).status).toBe(200);
  expect((await call('/v1/assets/resolve', 'POST', { uri })).status).toBe(403);
  expect((await call(acl, 'POST', { ...grant, access_level: 'admin' }, botHeaders)).status).toBe(403);
  expect((await call(acl, 'DELETE', grant, teamHeaders)).ok).toBe(true);
  expect((await read()).status).toBe(403);
  const batch = await call('/v1/assets/resolve', 'POST', { uris: [uri] }, botHeaders);
  expect((await batch.json()).items[0]).toMatchObject({ status: 'denied', error_code: 'permission_denied' });
  expect((await call('/v1/memory/approval-mode', 'PUT', { enabled: false }, botHeaders)).status).toBe(403);
});

test('office and native facade writes use the same gate; stale diffs cannot overwrite a human edit', async () => {
  data(await api.setMemoryApprovalMode(true));
  const mem = memoryFor(cp);
  expect(() => mem.createEntry(owner, { scope_kind: 'bot_core', bot_ref: 'bot_native', content: 'native' })).toThrow('Memory write needs human approval');
  const native = data(await api.listMemoryProposals()).items.find(p => p.bot_ref === 'bot_native')!;
  expect(mem.listEntries(owner, { botRef: 'bot_native' }).some(m => m.entry_ref === native.memory_key)).toBe(false);
  data(await api.rejectMemoryProposal(native.proposal_ref));
  const write = await call('/v1/office/memories', 'POST', { content: 'office version one' }, { 'x-caller-depth': '1', 'idempotency-key': 'office-one' });
  expect(write.status).toBe(202);
  const pending = await write.json();
  expect(cp.office.memory.listMemories(owner).memories.some(m => m.memory_ref === pending.memory_key)).toBe(false);
  data(await api.approveMemoryProposal(pending.proposal_ref));
  const uri = formatLaresAssetUri(pending.memory_key);
  expect(data(await api.resolveAsset(uri)).content_json.content).toBe('office version one');
  const editPath = '/v1/office/memories/' + pending.memory_key;
  const edit = await call(editPath, 'PATCH', { content: 'review me' }, { 'x-caller-source': 'herdr_plugin', 'if-match': '1' });
  expect(edit.status).toBe(202);
  const staged = await edit.json();
  expect((await call(editPath, 'PATCH', { content: 'new human edit' }, { 'if-match': '1' })).ok).toBe(true);
  expect(await api.approveMemoryProposal(staged.proposal_ref)).toMatchObject({ ok: false, http_status: 409 });
  expect(cp.office.memory.getMemory(owner, pending.memory_key).content).toBe('new human edit');
  const versions = data(await api.listAssetVersions(uri)).items;
  expect(versions).toHaveLength(2);
  await expect(db.db.execute(sql`UPDATE asset_versions SET title = 'rewritten' WHERE version_id = ${versions[0]!.version_id}`)).rejects.toThrow();
  data(await api.setMemoryApprovalMode(false));
});

test('live and explicit mock implement the same Studio and governance transport workflow', async () => {
  for (const transport of [api, new AssetGovernanceMock({ owner, workspace })] satisfies AssetGovernanceTransport[]) {
    expect(data(await transport.setMemoryApprovalMode(false)).enabled).toBe(false);
    const saved = data(await transport.createBotMemory({ bot_ref: 'bot_edit', content: 'revision one' }));
    if (!('entry_ref' in saved)) throw new Error('Expected direct write');
    const uri = formatLaresAssetUri(saved.entry_ref);
    data(await transport.updateBotMemory(saved.entry_ref, { content: 'revision two', expected_revision: 1 }));
    const versions = data(await transport.listAssetVersions(uri)).items;
    const rollback = data(await transport.rollbackAssetVersion(uri, versions[0]!.version_id));
    expect(rollback.content_json.content).toBe('revision one');
    expect(data(await transport.listBotMemory('bot_edit')).items.find(e => e.entry_ref === saved.entry_ref)?.content).toBe('revision one');
    const grant = { subject_kind: 'bot', subject_ref: 'bot_edit', access_level: 'read' } as const;
    expect(data(await transport.grantAssetAcl(uri, grant))).toMatchObject(grant);
    expect(data(await transport.listAssetAcl(uri)).items).toHaveLength(2);
    expect(data(await transport.revokeAssetAcl(uri, grant)).revoked_at).toBeTruthy();
    const draft = data(await transport.proposeBotSkill({ bot_ref: 'bot_edit', title: 'Review', skill_markdown: '# Review' }));
    if (!('entry_ref' in draft)) throw new Error('Expected draft');
    data(await transport.approveBotSkill(draft.entry_ref));
    expect(data(await transport.listBotSkills('bot_edit')).items.some(s => s.title === 'Review')).toBe(true);
    data(await transport.deleteBotMemory(saved.entry_ref));
  }
});
