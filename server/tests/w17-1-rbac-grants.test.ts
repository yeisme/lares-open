import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { WorkspaceGrantsApi } from '../../packages/api-client/src/workspace-grants-api.js';
import type { ApprovalGrantInput } from '../../packages/contracts/src/workspace-rbac.js';
import { createSeededControlPlane } from '../src/core.js';
import { createAssistantDb, createPgliteAssistantDb } from '../src/db/client.js';
import { ensureWorkspaceAuthorization, migrateAssistantDb } from '../src/db/migrate.js';
import { actorIdentities, resourceAcls, workspaceMembers, workspaces } from '../src/db/schema.js';
import { resolveActorContext } from '../src/http/auth.js';
import { attachAssetBoardsDb, createServer } from '../src/http/server.js';
import { authStore } from '../src/auth/store.js';
import { ApprovalGrantLedger, standingGrantLedgers } from '../src/approvals/grants.js';

const owner = 'desktop-owner';
const personal = 'ws_personal';
const path = '/v1/approvals/grants';
const control = createSeededControlPlane(undefined, owner);
const saved = { PA_AUTH_MODE: process.env.PA_AUTH_MODE, PA_OWNER_REF: process.env.PA_OWNER_REF };
let opened: Awaited<ReturnType<typeof createPgliteAssistantDb>>;
let server: ReturnType<typeof createServer>;
let team: string;
const bot = 'bot_research_lead';
const input: ApprovalGrantInput = { subject_kind: 'bot', subject_ref: bot, capability_scope: 'tool', pattern: 'read_report',
  ask_mode: 'on_miss', security_mode: 'allowlist', max_uses: 2 };
const action = { subject_kind: 'bot' as const, subject_ref: bot, capability_scope: 'tool' as const, action: input.pattern };

function call(route: string, method = 'GET', body?: unknown, user = owner, workspace = personal, headers: Record<string, string> = {}) {
  return fetch(new URL(route, server.url), { method, headers: { 'content-type': 'application/json', 'x-authenticated-user': user,
    'x-workspace-ref': workspace, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function json(route: string, method = 'GET', body?: unknown, user = owner, workspace = personal) {
  const response = await call(route, method, body, user, workspace);
  expect(response.ok).toBe(true);
  return response.json();
}

beforeAll(async () => {
  process.env.PA_AUTH_MODE = 'proxy';
  process.env.PA_OWNER_REF = owner;
  opened = await createPgliteAssistantDb('memory://');
  await migrateAssistantDb(opened.db);
  await attachAssetBoardsDb(control, opened.db);
  control.runtime.persistence = 'pglite';
  server = createServer(control);
  team = (await json('/v1/workspaces', 'POST', { name: 'Editorial' })).workspace_ref;
  for (const [user_ref, role, actor_kind] of [
    ['reader', 'viewer', 'human'], ['writer', 'operator', 'human'], ['staff', 'member', 'human'],
    ['assistant', 'admin', 'bot_actor'], ['child', 'admin', 'human'], ['plugin', 'admin', 'human'],
  ]) {
    const provenance = user_ref === 'child' ? { caller_depth: 1, caller_source: 'session' }
      : user_ref === 'plugin' ? { caller_depth: 0, caller_source: 'herdr_plugin' } : undefined;
    await json('/v1/workspaces/' + team + '/members', 'POST', { user_ref, role, actor_kind, provenance }, owner, team);
  }
}, 15000);
afterAll(async () => {
  server?.stop(true);
  control.dispose();
  authStore.reset();
  await opened?.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('migration seeds one personal owner, binds a paired device, and cannot rebind it on restart', async () => {
  await ensureWorkspaceAuthorization(opened.db, 'different-owner');
  expect(await opened.db.select().from(workspaces).where(eq(workspaces.workspace_ref, personal))).toHaveLength(1);
  expect(await opened.db.select().from(workspaceMembers).where(eq(workspaceMembers.workspace_ref, personal)))
    .toMatchObject([{ user_ref: owner, role: 'owner' }]);
  process.env.PA_AUTH_MODE = 'session';
  try {
    const device = authStore.bootstrap(owner, 'Local desktop');
    const actor = await resolveActorContext(new Request('http://localhost/v1/goals', {
      headers: { authorization: 'Bearer ' + device.token, 'x-user-ref': 'reader' },
    }), opened.db);
    expect(actor).toMatchObject({ workspace_ref: personal, user_ref: owner, role: 'owner', actor_kind: 'human', actor_ref: 'actor_local_owner' });
  } finally { process.env.PA_AUTH_MODE = 'proxy'; }
});

test('membership and role are enforced on legacy routes and lists stay in their workspace', async () => {
  const route = '/v1/goals';
  const draft = { title: 'Shared only', success_criteria: 'Reviewed' };
  expect((await call(route, 'POST', draft, 'reader', team, { 'x-user-ref': owner, 'x-role': 'owner' })).status).toBe(403);
  expect((await call(route, 'POST', draft, 'staff', team)).status).toBe(403);
  expect((await call(route, 'GET', undefined, 'writer', personal)).status).toBe(403);
  expect((await call(route, 'GET', undefined, 'outsider', team)).status).toBe(403);
  expect(await json(route, 'GET', undefined, 'reader', team)).toEqual([]);
  const goal = await json(route, 'POST', draft, 'writer', team);
  expect(await json(route, 'GET', undefined, 'reader', team)).toMatchObject([{ ref: goal.ref }]);
  expect((await json(route)).some((g: { ref: string }) => g.ref === goal.ref)).toBe(false);
  expect((await call('/v1/bots/' + bot, 'PATCH', {}, 'writer', team)).status).toBe(403);
  expect((await call('/v1/system/metrics', 'GET', undefined, 'reader', team)).status).toBe(403);
  expect((await call('/v1/mcp', 'POST', {}, 'writer', team)).status).toBe(403);
  expect((await call('/v1/workspaces/' + personal + '/members', 'GET', undefined, 'reader', team)).status).toBe(403);
});

test('resource ACLs restrict the named resource and aggregate responses', async () => {
  const teamRef = 'team_daily_steward';
  await opened.db.insert(resourceAcls).values({ acl_id: 'acl-test', workspace_ref: personal, resource_kind: 'team_ref',
    resource_ref: teamRef, principal_kind: 'role', principal_ref: 'admin', permission: 'read' });
  try {
    expect((await call('/v1/agent-teams/' + teamRef + '/messages')).status).toBe(403);
    expect((await call('/v1/agent-teams')).status).toBe(403);
    await opened.db.update(resourceAcls).set({ principal_kind: 'bot', principal_ref: owner }).where(eq(resourceAcls.acl_id, 'acl-test'));
    expect((await call('/v1/agent-teams/' + teamRef + '/messages', 'GET', undefined, owner, personal, { 'x-actor-kind': 'bot_actor' })).status).toBe(403);
    await opened.db.update(resourceAcls).set({ principal_kind: 'role', principal_ref: 'owner' }).where(eq(resourceAcls.acl_id, 'acl-test'));
    expect((await call('/v1/agent-teams/' + teamRef + '/messages')).status).toBe(200);
    expect((await call('/v1/agent-teams/' + teamRef + '/messages', 'POST', { body: 'requires use' })).status).toBe(403);
  } finally { await opened.db.delete(resourceAcls).where(eq(resourceAcls.acl_id, 'acl-test')); }
});

test('top-level checks use bound provenance and audit denied grant and membership mutations', async () => {
  const before = (await json(path, 'GET', undefined, owner, team)).grants.length;
  for (const user of ['child', 'plugin', 'assistant']) {
    for (const [route, data] of [[path, input], ['/v1/workspaces/' + team + '/members', { user_ref: 'extra', role: 'admin' }]] as const) {
      const r = await call(route, 'POST', data, user, team, { 'x-caller-depth': '0', 'x-actor-kind': 'human', 'x-caller-source': 'session' });
      expect(r.status).toBe(403);
      expect((await r.json()).error.code).toBe('top_level_only_violation');
    }
  }
  expect((await json(path, 'GET', undefined, owner, team)).grants.length).toBe(before);
  expect((await call('/v1/goals', 'GET', undefined, 'extra', team)).status).toBe(403);
  expect(control.store.events.filter(e => e.event_type === 'workspace.access_denied' && e.data.reason === 'top_level_only_violation')).toHaveLength(6);
});

test('client CRUD validates live responses and isolates revoked rules in the ledger', async () => {
  const client = new WorkspaceGrantsApi(server.url.origin, ((url, init) => {
    const headers = new Headers(init?.headers);
    headers.set('x-authenticated-user', owner);
    return fetch(url, { ...init, headers });
  }) as typeof fetch);
  expect((await client.listWorkspaces()).ok).toBe(true);
  const made = await client.createGrant(team, input);
  expect(made.ok).toBe(true);
  if (!made.ok) throw Error(made.message);
  const ref = made.data.grant_ref;
  expect(await client.getGrant(personal, ref)).toMatchObject({ ok: false, http_status: 403 });
  expect(await client.updateGrant(team, ref, { max_uses: 3 })).toMatchObject({ ok: true, data: { remaining_uses: 3 } });
  const revoked = await client.revokeGrant(team, ref);
  expect(revoked.ok && revoked.data.revoked_at).toBeTruthy();
  const repeated = await json(path + '/' + ref + '/revoke', 'POST', {}, owner, team);
  expect(repeated.revoked_at).toBe(revoked.ok && revoked.data.revoked_at);
  expect(await client.updateGrant(team, ref, { ask_mode: 'off' })).toMatchObject({ ok: false, http_status: 409 });
  expect((await call(path, 'POST', input, 'writer', team)).status).toBe(403);
});

test('concurrent consumption respects the cap, expiration boundary, pattern and revocation', async () => {
  const ledger = standingGrantLedgers.get(control)!;
  const grant = await json(path, 'POST', input);
  expect(await ledger.consume(owner, { ...action, action: 'other' })).toBe('unmatched');
  const decisions = await Promise.all(Array.from({ length: 8 }, () => ledger.consume(owner, action)));
  expect(decisions.filter(d => d === 'allow')).toHaveLength(2);
  expect(await json(path + '/' + grant.grant_ref)).toMatchObject({ used_count: 2, remaining_uses: 0 });
  const expired = await json(path, 'POST', { ...input, expires_at: new Date().toISOString() });
  expect(await ledger.consume(owner, action)).toBe('ask');
  expect((await json(path + '/' + expired.grant_ref)).used_count).toBe(0);
  const revoked = await json(path, 'POST', { ...input, max_uses: null });
  expect(revoked.remaining_uses).toBeNull();
  await json(path + '/' + revoked.grant_ref, 'DELETE');
  expect(await ledger.consume(owner, action)).toBe('ask');
});

test('runtime bridge spends a single-use option, queues locked and exhausted actions, and restores configured mode after unlock', async () => {
  const grant = await json(path, 'POST', { ...input, capability_scope: 'command', pattern: 'bun test', ask_mode: 'off', max_uses: 1 });
  const spec = { runtime_ref: 'rt_codex', display_name: 'Codex' };
  const request = { threadKey: 'bot:' + bot, owner, botRef: bot, toolName: 'shell: bun test', summary: 'run tests',
    options: [{ optionId: 'persistent', name: 'Always', kind: 'allow_always' }, { optionId: 'once', name: 'Once', kind: 'allow_once' }] };
  // Use the same facade callback as the ACP and Codex drivers.
  const bridge = () => control['bridgeRuntimePermission'](spec, request);
  const queueAndDeny = async () => {
    const result = bridge();
    let approval;
    for (let i = 0; i < 100 && !approval; i++) {
      await Bun.sleep(5);
      approval = [...control.store.approvals.values()].find(a => a.kind === 'runtime_permission' && a.status === 'pending');
    }
    expect(approval).toBeDefined();
    control.decideApproval(owner, approval!.ref, 'denied');
    expect((await result).decision).toBe('denied');
  };
  control.store.deviceLocked.set(owner, true);
  try {
    expect(await json(path + '/' + grant.grant_ref)).toMatchObject({ ask_mode: 'always', configured_ask_mode: 'off' });
    await queueAndDeny();
    expect((await json(path + '/' + grant.grant_ref)).used_count).toBe(0);
  } finally { control.store.deviceLocked.set(owner, false); }
  expect(await bridge()).toEqual({ decision: 'approved', optionId: 'once' });
  await queueAndDeny();
  expect(await json(path + '/' + grant.grant_ref)).toMatchObject({ ask_mode: 'off', used_count: 1 });
});

const pgUrl = process.env.PA_TEST_DATABASE_URL;
(pgUrl ? test : test.skip)('PostgreSQL grants serialize the last use across independent connections and persist revocation', async () => {
  const first = createAssistantDb(pgUrl);
  const second = createAssistantDb(pgUrl);
  try {
    await migrateAssistantDb(first.db);
    const workspace_ref = 'ws_' + crypto.randomUUID();
    await first.db.insert(workspaces).values({ workspace_ref, mode: 'team', name: 'Concurrent ledger', slug: workspace_ref, owner_user_ref: owner });
    await first.db.insert(workspaceMembers).values({ workspace_ref, user_ref: owner, role: 'owner' });
    await first.db.insert(actorIdentities).values({ workspace_ref, subject_ref: owner, actor_id: 'actor_' + crypto.randomUUID(),
      actor_kind: 'human', display_name: owner });
    const actor = await resolveActorContext(new Request('http://localhost/v1/workspaces', {
      headers: { 'x-authenticated-user': owner, 'x-workspace-ref': workspace_ref },
    }), first.db);
    const a = new ApprovalGrantLedger(first.db, () => false);
    const b = new ApprovalGrantLedger(second.db, () => false);
    const grant = await a.create(actor, { ...input, max_uses: 1 });
    const attempts = await Promise.all([a.consume(actor.owner_ref, action), b.consume(actor.owner_ref, action)]);
    expect(attempts.sort()).toEqual(['allow', 'ask']);
    expect(await b.get(actor, grant.grant_ref)).toMatchObject({ used_count: 1, remaining_uses: 0 });
    await b.revoke(actor, grant.grant_ref);
    expect((await a.get(actor, grant.grant_ref)).revoked_at).toBeTruthy();
  } finally { await Promise.all([first.client.end(), second.client.end()]); }
});

test('connector egress and memory-write grants apply only to their runtime capability', async () => {
  for (const [scope, tool] of [['memory_write', 'memory_save'], ['connector_egress', 'office_send_message']] as const) {
    const rule = await json(path, 'POST', { ...input, pattern: tool, capability_scope: scope, max_uses: 1 });
    const ledger = standingGrantLedgers.get(control)!;
    expect(await ledger.consume(owner, { ...action, action: tool })).toBe('unmatched');
    const result = await control['bridgeRuntimePermission']({ runtime_ref: 'rt_codex', display_name: 'Codex' }, {
      threadKey: 'bot:' + bot, owner, botRef: bot, toolName: tool, summary: tool,
      options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' }],
    });
    expect(result).toEqual({ decision: 'approved', optionId: 'once' });
    expect((await json(path + '/' + rule.grant_ref)).remaining_uses).toBe(0);
  }
});
