import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { ControlPlane, ControlPlaneApiError, HermesRunsHttpAdapter, type ActionIntentStatus } from '../src/core.js';
import { executeCliArgs } from '../src/cli.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { CredentialRefProxy, privateHost, type HostResolver } from '../src/plugins/credential-proxy.js';

const owner = 'alice';
const prevEnv = { m: process.env.HERMES_MODE, k: process.env.HERMES_API_KEY };
afterAll(() => { if (prevEnv.m !== undefined) process.env.HERMES_MODE = prevEnv.m; if (prevEnv.k !== undefined) process.env.HERMES_API_KEY = prevEnv.k; });
const t2 = (cp: ControlPlane, key = 'k1') => cp.submitActionIntent(owner, { payload: { summary: '向产品评审群发送周报汇总' } }, key).intent;
const approve = (cp: ControlPlane, i: { resource_id: string; revision: number; payload_digest: string }) =>
  cp.approveActionIntent(owner, i.resource_id, { intent_revision: i.revision, payload_digest: i.payload_digest, decision: 'approve' });
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as ControlPlaneApiError).code; } return 'no_throw'; };

async function nativePending() {
  delete process.env.HERMES_MODE; delete process.env.HERMES_API_KEY;
  const cp = new ControlPlane(undefined, new HermesRunsHttpAdapter());
  const { bot } = cp.createBot(owner, { display_name: 'b', job: 'chief_of_staff' }, 'nb');
  cp.createGoal(owner, { title: '发送项目周报给评审组', success_criteria: '群内收到且归档' }, 'g_t2');
  cp.sendBotMessage(owner, bot.bot_ref, { body: '对外发送飞书消息给产品组：周报已定稿请查收' }, 'm1');
  await cp.flushReplies();
  const approval = cp.snapshot(owner).approvals.find((a) => a.status === 'pending')!;
  return { cp, approval, meta: cp.paNative.getPendingApproval(approval.ref)! };
}

describe('H1 approveActionIntent requires a pending status', () => {
  const statuses: ActionIntentStatus[] = ['proposed', 'executing', 'succeeded', 'failed', 'unknown', 'reconcile_required', 'cancelled'];
  for (const status of statuses) {
    test(`rejects ${status} with 409 intent_not_pending`, () => {
      const cp = new ControlPlane();
      const intent = t2(cp);
      cp.store.actionIntents.get(intent.resource_id)!.status = status;
      try { approve(cp, intent); throw new Error('no_throw'); } catch (e) {
        expect(e).toBeInstanceOf(ControlPlaneApiError);
        const err = e as ControlPlaneApiError;
        expect([err.status, err.code, err.retryable, err.recovery]).toEqual([409, 'intent_not_pending', false, 'fetch_latest']);
      }
      expect(cp.store.actionIntents.get(intent.resource_id)!.status).toBe(status);
    });
  }
  test('awaiting_approval still approves to succeeded', () => {
    const cp = new ControlPlane();
    const intent = t2(cp);
    const out = approve(cp, intent);
    expect(out.intent.status).toBe('succeeded');
    expect(out.intent.receipt_ref).toBeTruthy();
  });
});

describe('H3 approval persists before execution and recovers', () => {
  test('throwing executor leaves failed + error code, never succeeded', () => {
    const cp = new ControlPlane();
    cp.executeApprovedIntent = () => { throw new Error('boom'); };
    const intent = t2(cp);
    expect(code(() => approve(cp, intent))).toBe('intent_execution_failed');
    const stored = cp.store.actionIntents.get(intent.resource_id)!;
    expect(stored.status).toBe('failed');
    expect(stored.execution_error_code).toBe('execution_failed');
    expect(stored.receipt_ref).toBeTruthy();
  });
  test('intermediate approved state is visible to the executor and retry reuses receipt_ref', () => {
    const cp = new ControlPlane();
    const seen: string[] = [];
    let fail = true;
    cp.executeApprovedIntent = (i) => { seen.push(`${i.status}:${i.receipt_ref}`); if (fail) throw new Error('x'); };
    const intent = t2(cp);
    // simulate a crash after the approved state was persisted (status stays approved) then resume
    const stored = cp.store.actionIntents.get(intent.resource_id)!;
    stored.status = 'approved'; stored.revision++; stored.receipt_ref = 'rcpt_fixed';
    fail = false;
    const out = approve(cp, stored);
    expect(seen).toEqual(['approved:rcpt_fixed']);
    expect(out.intent.status).toBe('succeeded');
    expect(out.intent.receipt_ref).toBe('rcpt_fixed');
  });
  test('native approval: throwing callback leaves approval pending, intent failed (terminal), one receipt, no retry', async () => {
    const { cp, approval, meta } = await nativePending();
    const intent = cp.store.actionIntents.get(meta.intentRef)!;
    const run = cp.store.runs.get(approval.run_ref)!;
    const runBefore = { status: run.status, revision: run.revision };
    const original = cp.paNative.onApprovalDecided.bind(cp.paNative);
    cp.paNative.onApprovalDecided = () => { throw new Error('callback down'); };
    const guards = { expected_digest: meta.payloadDigest, expected_revision: meta.intentRevision };
    expect(() => cp.decideApproval(owner, approval.ref, 'approved', undefined, guards)).toThrow('callback down');
    expect(cp.store.approvals.get(approval.ref)!.status).toBe('pending');
    expect({ status: run.status, revision: run.revision }).toEqual(runBefore);
    expect(intent.status).toBe('failed');
    expect(intent.execution_error_code).toBe('execution_failed');
    expect(intent.receipt_ref).toMatch(/^rcpt_native/);
    cp.paNative.onApprovalDecided = original;
    expect(code(() => cp.decideApproval(owner, approval.ref, 'approved', undefined, { expected_digest: meta.payloadDigest, expected_revision: intent.revision }))).toBe('resource_terminal');
    expect(intent.status).toBe('failed');
  });
  test('post-execution narration failure does not undo an executed approval', async () => {
    const { cp, approval, meta } = await nativePending();
    const intent = cp.store.actionIntents.get(meta.intentRef)!;
    const host = (cp.paNative as unknown as { host: { recordNativeStep: () => void } }).host;
    host.recordNativeStep = () => { throw new Error('narration down'); };
    const out = cp.decideApproval(owner, approval.ref, 'approved', undefined, { expected_digest: meta.payloadDigest, expected_revision: meta.intentRevision });
    expect(out?.status).toBe('approved');
    expect(intent.status).toBe('succeeded');
  });
  test('executor receives receipt_ref as idempotency key; second resume from approved is refused', () => {
    const cp = new ControlPlane();
    const keys: string[] = [];
    cp.executeApprovedIntent = (_i, ctx) => { keys.push(`${ctx.idempotency_key}#${ctx.attempt}`); };
    const intent = t2(cp);
    const stored = cp.store.actionIntents.get(intent.resource_id)!;
    stored.status = 'approved'; stored.revision++; stored.receipt_ref = 'rcpt_k'; stored.execution_attempts = 1;
    approve(cp, stored);
    expect(keys).toEqual(['rcpt_k#2']);
    const again = t2(cp, 'k2');
    const s2 = cp.store.actionIntents.get(again.resource_id)!;
    s2.status = 'approved'; s2.revision++; s2.execution_attempts = 2;
    expect(code(() => approve(cp, s2))).toBe('execution_attempts_exhausted');
  });
});

describe('A1 runtime approval restart reconciliation', () => {
  test('deciding a persisted runtime approval after restart denies instead of faking approval', () => {
    const cp = new ControlPlane();
    const goal = cp.createGoal(owner, { title: 'runtime approval restart', success_criteria: 'approval is reconciled' }, 'g_restart');
    const run = {
      ref: 'run_restart_approval', owner_ref: owner, goal_ref: goal.ref, role: 'lead' as const,
      status: 'waiting_approval' as const, queue_state: 'claimed' as const, trigger: 'chat_tool',
      session_authority: 'personal_assistant_api_session' as const, idempotency_key: 'restart-approval',
      summary: 'waiting for runtime permission', revision: 1, runtime_ref: 'rt_pa_native',
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    };
    cp.store.runs.set(run.ref, run);
    const approval = cp.requestApproval(owner, run.ref, 'shell', 'runtime_permission')!;
    const decided = cp.decideApproval(owner, approval.ref, 'approved');
    expect(decided?.status).toBe('denied');
    expect(decided?.feedback).toBe('restart_reconcile');
    expect(cp.store.runs.get(run.ref)?.status).toBe('failed');
  });
});

describe('H2 MCP and CLI never auto-supply Tier 2 guards', () => {
  test('MCP decide without guards -> 412 guard_required with preview, intent unchanged', async () => {
    const { cp, approval, meta } = await nativePending();
    const mcp = new PersonalAssistantMcpServer(cp, owner);
    const before = cp.store.actionIntents.get(meta.intentRef)!.revision;
    await expect(mcp.execute(owner, { action: 'approval.decide', params: { approval_ref: approval.ref, decision: 'approved' } })).rejects.toMatchObject({ status: 412, code: 'guard_required', details: { preview: { risk_tier: 2 } } });
    expect(cp.store.approvals.get(approval.ref)!.status).toBe('pending');
    expect(cp.store.actionIntents.get(meta.intentRef)!.status).toBe('awaiting_approval');
    expect(cp.store.actionIntents.get(meta.intentRef)!.revision).toBe(before);
  });
  test('MCP preview then decide with returned guards succeeds; stale digest mismatches', async () => {
    const { cp, approval, meta } = await nativePending();
    const mcp = new PersonalAssistantMcpServer(cp, owner);
    const { preview } = (await mcp.execute(owner, { action: 'approval.preview', params: { approval_ref: approval.ref } })).data as { preview: { payload_digest: string; intent_revision: number; digest_short: string; risk_tier: number } };
    expect(meta.payloadDigest).toContain(preview.digest_short);
    await expect(mcp.execute(owner, { action: 'approval.decide', params: { approval_ref: approval.ref, decision: 'approved', payload_digest: 'sha256:stale', intent_revision: preview.intent_revision } })).rejects.toMatchObject({ code: 'approval_digest_mismatch' });
    expect(cp.store.approvals.get(approval.ref)!.status).toBe('pending');
    const out = await mcp.execute(owner, { action: 'approval.decide', params: { approval_ref: approval.ref, decision: 'approved', payload_digest: preview.payload_digest, intent_revision: preview.intent_revision } });
    expect((out.data as { approval: { status: string } }).approval.status).toBe('approved');
  });
  test('approval.decide is catalogued confirm_required', async () => {
    const { ACTION_CATALOG } = await import('../src/team-playbooks.js');
    expect(ACTION_CATALOG.find((a) => a.action === 'approval.decide')!.confirm_required).toBe(true);
    expect(ACTION_CATALOG.find((a) => a.action === 'approval.preview')!.mutating).toBe(false);
  });
  test('CLI decide on non-TTY without --digest/--revision -> 412 and nothing changes; --yes does not bypass', async () => {
    const { cp, approval } = await nativePending();
    const stdinDesc = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdoutDesc = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    try {
      for (const extra of [[], ['--yes']]) {
        const res = await executeCliArgs(['approval', 'decide', approval.ref, '--decision', 'approved', '--owner', owner, ...extra], cp);
        expect(res.exitCode).not.toBe(0);
        expect(res.stdout + res.stderr).toContain('guard_required');
        expect(cp.store.approvals.get(approval.ref)!.status).toBe('pending');
      }
    } finally {
      if (stdinDesc) Object.defineProperty(process.stdin, 'isTTY', stdinDesc);
      else delete (process.stdin as { isTTY?: boolean }).isTTY;
      if (stdoutDesc) Object.defineProperty(process.stdout, 'isTTY', stdoutDesc);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });
  test('CLI preview then decide with explicit guards', async () => {
    const { cp, approval } = await nativePending();
    const pv = await executeCliArgs(['approval', 'preview', approval.ref, '--owner', owner], cp);
    expect(pv.exitCode).toBe(0);
    const f = pv.envelope!.facts as { payload_digest: string; intent_revision: number; digest_short: string };
    const res = await executeCliArgs(['approval', 'decide', approval.ref, '--decision', 'approved', '--digest', f.payload_digest, '--revision', String(f.intent_revision), '--owner', owner], cp);
    expect(res.exitCode).toBe(0);
    expect(res.envelope?.summary).toMatch(/tier 2, target .*digest [0-9a-f]{8}/);
    expect(cp.store.approvals.get(approval.ref)!.status).toBe('approved');
  });
});

describe('H4 blocked address table', () => {
  const blockedAddrs = ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.0.1', '169.254.169.254', '0.0.0.0', '0.1.2.3', '100.64.0.1', '100.127.255.254', '198.18.0.1', '198.19.255.1', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '::7f00:1', '::a00:1', 'fc00::1', 'fd12::1', 'fe80::1', 'febf::1', 'fec0::1', 'ff02::1', 'ff00::',
    '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::1', '64:ff9b:1:ffff::1', '2002:7f00:1::', '2002:0a00:0001::1', '2002:c0a8:0101::', '2002:a9fe:a9fe::1', 'localhost', 'foo.localhost'];
  for (const a of blockedAddrs) test(`blocks ${a}`, () => expect(privateHost(a)).toBe(true));
  const allowed = ['93.184.216.34', '8.8.8.8', '100.63.255.255', '100.128.0.1', '198.17.0.1', '198.20.0.1', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111', '2001:4860:4860::8888', '2002:5db8:d822::1', '64:ff9b::808:808', '[2606:4700::1]'];
  for (const a of allowed) test(`allows ${a}`, () => expect(privateHost(a)).toBe(false));
});

describe('H4 credential proxy pins resolved addresses', () => {
  const calls: { url: string; headers: Headers; init: Record<string, unknown> }[] = [];
  afterEach(() => { calls.length = 0; });
  const make = (resolver: HostResolver, responder?: (url: string) => Response) =>
    new CredentialRefProxy().create({
      permissions: ['secrets.ref', 'network.allowlist'],
      networkAllowlist: ['api.example.com', 'cdn.example.com'],
      resolver,
      fetchImpl: async (input, init) => { calls.push({ url: String(input), headers: new Headers(init?.headers), init: init as Record<string, unknown> }); return responder?.(String(input)) ?? new Response('ok'); },
    });
  const pub: HostResolver = async () => [{ address: '93.184.216.34', family: 4 }];
  test('connects to the pinned IP keeping Host and SNI, redirect manual', async () => {
    const res = await make(pub).fetch({ url: 'https://api.example.com/x' });
    expect(await res.text()).toBe('ok');
    expect(calls[0]!.url).toBe('https://93.184.216.34/x');
    expect(calls[0]!.headers.get('host')).toBe('api.example.com');
    expect(calls[0]!.init.redirect).toBe('manual');
    expect((calls[0]!.init.tls as { serverName: string }).serverName).toBe('api.example.com');
  });
  for (const bad of ['127.0.0.1', '100.64.0.9', '64:ff9b::7f00:1', '2002:0a00:0001::', '::ffff:127.0.0.1', 'fd00::1']) {
    test(`rejects when any resolved address is ${bad}`, async () => {
      const resolver: HostResolver = async () => [{ address: '93.184.216.34', family: 4 }, { address: bad, family: bad.includes(':') ? 6 : 4 }];
      await expect(make(resolver).fetch({ url: 'https://api.example.com/' })).rejects.toMatchObject({ code: 'plugin_permission_denied' });
      expect(calls).toHaveLength(0);
    });
  }
  test('resolver failure denies', async () => {
    await expect(make(async () => { throw new Error('nx'); }).fetch({ url: 'https://api.example.com/' })).rejects.toMatchObject({ code: 'plugin_permission_denied' });
  });
  test('re-validates each redirect hop (rebinding on second host)', async () => {
    const resolver: HostResolver = async (h) => [{ address: h === 'cdn.example.com' ? '192.168.1.5' : '93.184.216.34', family: 4 }];
    const proxy = make(resolver, (u) => u.includes('93.184') ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/y' } }) : new Response('x'));
    await expect(proxy.fetch({ url: 'https://api.example.com/' })).rejects.toMatchObject({ code: 'plugin_permission_denied' });
    expect(calls).toHaveLength(1);
  });
  test('redirect to a non-allowlisted host is denied and credentials are not forwarded cross-host', async () => {
    const proxy = make(pub, () => new Response(null, { status: 302, headers: { location: 'https://evil.test/' } }));
    await expect(proxy.fetch({ url: 'https://api.example.com/' })).rejects.toMatchObject({ code: 'plugin_permission_denied' });
  });
  test('followed allowed redirect drops the credential for the other host', async () => {
    const p = new CredentialRefProxy();
    const ref = p.put('sekret');
    const px = p.create({ permissions: ['secrets.ref', 'network.allowlist'], networkAllowlist: ['api.example.com', 'cdn.example.com'], resolver: pub,
      fetchImpl: async (input, init) => { calls.push({ url: String(input), headers: new Headers(init?.headers), init: init as Record<string, unknown> }); return calls.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://cdn.example.com/y' } }) : new Response('done'); } });
    expect(await (await px.fetch({ url: 'https://api.example.com/', credentialRef: ref })).text()).toBe('done');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer sekret');
    expect(calls[1]!.headers.get('authorization')).toBeNull();
    expect(calls[1]!.headers.get('host')).toBe('cdn.example.com');
  });
  test('cross-host redirect forwards only safe headers and refuses 307/308 with a body', async () => {
    const mk = (status: number) => new CredentialRefProxy().create({ permissions: ['secrets.ref', 'network.allowlist'], networkAllowlist: ['api.example.com', 'cdn.example.com'], resolver: pub,
      fetchImpl: async (input, init) => { calls.push({ url: String(input), headers: new Headers(init?.headers), init: init as Record<string, unknown> }); return calls.length === 1 ? new Response(null, { status, headers: { location: 'https://cdn.example.com/y' } }) : new Response('done'); } });
    const hdrs = { Cookie: 'a=b', 'X-Custom': '1', Accept: 'text/plain', 'User-Agent': 'ua', 'Content-Type': 'application/json', 'Proxy-Authorization': 'x' };
    expect(await (await mk(302).fetch({ url: 'https://api.example.com/', method: 'POST', body: '{}', headers: hdrs })).text()).toBe('done');
    const h = calls[1]!.headers;
    expect([h.get('cookie'), h.get('x-custom'), h.get('proxy-authorization')]).toEqual([null, null, null]);
    expect([h.get('accept'), h.get('user-agent')]).toEqual(['text/plain', 'ua']);
    calls.length = 0;
    await expect(mk(307).fetch({ url: 'https://api.example.com/', method: 'POST', body: '{}' })).rejects.toMatchObject({ code: 'plugin_permission_denied' });
    expect(calls).toHaveLength(1);
  });
});
