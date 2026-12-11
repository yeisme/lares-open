import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createHmac } from 'node:crypto';
import { CONNECTOR_HEALTH_STATES, connectorV2RecordSchema, type ConnectorV2ListResponse } from '../../../packages/contracts/src/connectors-v2.js';
import { createSeededControlPlane } from '../../src/core.js';
import { createHttpHandler } from '../../src/http/server.js';
import { createOfficeConnectorHost } from '../../src/connectors-office/index.js';
import { channelsFor } from '../../src/channels/service.js';
import { pinnedOutboundRequest } from '../../src/channels/egress.js';
import { ConnectorStore } from '../../src/channels/connector-store.js';
import type { Connector } from '../../src/channels/connector-types.js';
import { consumeCard, issueCard } from '../../src/channels/approval-cards.js';
import { createPgliteAssistantDb } from '../../src/db/client.js';

const savedAuth = process.env.PA_AUTH_MODE;
beforeEach(() => { process.env.PA_AUTH_MODE = 'dev_owner'; });
afterEach(() => {
  if (savedAuth === undefined) delete process.env.PA_AUTH_MODE;
  else process.env.PA_AUTH_MODE = savedAuth;
});

function fixture() {
  const owner = 'test-' + crypto.randomUUID();
  const control = createSeededControlPlane(undefined, owner);
  const gateway = channelsFor(control);
  const handle = createHttpHandler(control);
  const registry = gateway.registry(owner);
  const secret = 'fixture-signing-key';
  const bodies: Record<string, unknown>[] = [];
  gateway.dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
  gateway.testFetch = async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true });
  };
  async function call(path: string, method = 'GET', input?: unknown, headers: Record<string, string> = { 'x-user-ref': owner }) {
    const response = await handle(new Request('http://localhost/v1/' + path, {
      method, headers: { 'content-type': 'application/json', ...headers }, body: input === undefined ? undefined : JSON.stringify(input),
    }));
    return { status: response!.status, data: await response!.json() };
  }
  const connector = async () => (await registry.save(undefined, { name: 'Office', config: { secret, url: 'https://example.com/hooks' }, dlp_mode: 'scoped_full' }, 'webhook')).id;
  const webhook = (id: string, body: Record<string, unknown>, key = secret, ts = String(Math.floor(Date.now() / 1000))) =>
    call('channels/webhook/webhook?connector_id=' + id, 'POST', body, {
      'x-lares-timestamp': ts, 'x-lares-signature': createHmac('sha256', key).update(ts + '.' + JSON.stringify(body)).digest('hex'),
    });
  return { owner, control, gateway, registry, call, connector, webhook, bodies };
}

test('GET /v1/connectors strictly validates every item, projects all ten states and isolates owners', async () => {
  const f = fixture();
  const now = Date.now();
  const inputs: Record<(typeof CONNECTOR_HEALTH_STATES)[number], Partial<Connector>> = {
    ready: { status: 'connected' }, unconfigured: {}, unauthorized: { last_error: 'unauthorized' },
    expired_token: { last_error: 'expired_token' }, rate_limited: { retry_at: now + 30_000 },
    degraded: { status: 'degraded' }, unreachable: { last_error: 'network_unreachable' },
    reconcile_required: { unknown_delivery_refs: ['delivery1'] }, disabled: { enabled: false },
    unknown: { status: 'disconnected', config: { secret: 'private-value' } },
  };
  await f.registry.store.write(f.owner, async rows => {
    for (const state of CONNECTOR_HEALTH_STATES) {
      await rows.put('connector', { id: 'conn_' + state, kind: 'webhook', name: 'test', enabled: true, status: 'unconfigured', config: {}, routes: [], ...inputs[state] });
    }
  });
  const { data, status } = await f.call('connectors');
  expect(status).toBe(200);
  const list = data as ConnectorV2ListResponse;
  expect(Object.keys(list).sort()).toEqual(['items', 'schema', 'total']);
  expect(list.schema).toBe('lares.connector.v2');
  expect(new Set(list.items.map(i => i.id)).size).toBe(list.total);
  for (const item of list.items) expect(connectorV2RecordSchema.strict().parse(item)).toEqual(item);
  for (const state of CONNECTOR_HEALTH_STATES) expect(list.items.find(i => i.id === 'conn_' + state)?.health_state).toBe(state);
  expect(JSON.stringify(list)).not.toContain('private-value');
  expect(list.items.find(i => i.id === 'cn_dingtalk_stream')).toMatchObject({ kind: 'webhook', config_summary: { platform: 'dingtalk' } });
  const other = (await f.call('connectors', 'GET', undefined, { 'x-user-ref': f.owner + '2' })).data as ConnectorV2ListResponse;
  expect(other.items.some(i => i.id === 'conn_ready')).toBe(false);
});

test('office adapter status follows credential and probe changes without rebuilding the host', () => {
  let configured = false;
  let probe: 'ready' | 'unauthorized' | undefined;
  const host = createOfficeConnectorHost({ owner: 'test', streams: { adapterStatus: () => ({ configured, probe }) } });
  const states = () => host.connectorItems().filter(i => ['cn_wecom_stream', 'cn_slack_socket', 'cn_dingtalk_stream', 'fw_webhook'].includes(i.connector_ref)).map(i => i.health_state);
  expect(states()).toEqual(Array(4).fill('unconfigured'));
  configured = true;
  expect(states()).toEqual(Array(4).fill('unknown'));
  probe = 'ready';
  expect(states()).toEqual(Array(4).fill('ready'));
  probe = 'unauthorized';
  expect(states()).toEqual(Array(4).fill('unauthorized'));
});

test('private and mixed DNS answers never reach transport, public send resolves once', async () => {
  let sends = 0;
  let resolves = 0;
  const run = (addr: string) => pinnedOutboundRequest('https://example.com', {
    lookupFn: async () => { resolves++; return [{ address: '8.8.8.8', family: 4 }, { address: addr, family: addr.includes(':') ? 6 : 4 }]; },
    testFetch: async () => { sends++; return new Response(); },
  });
  for (const ip of ['10.2.3.4', '127.0.0.1', '::1', '169.254.169.254']) await expect(run(ip)).rejects.toThrow('blocked_target');
  expect(sends).toBe(0);
  resolves = 0;
  await run('8.8.4.4');
  expect([resolves, sends]).toEqual([1, 1]);
});

test('429 gates only its connector and persists Retry-After; 5xx/timeout leave unknown receipts and prevent resend', async () => {
  const f = fixture();
  const limited = await f.connector();
  let calls = 0;
  f.gateway.testFetch = async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '120' } }); };
  for (let n = 0; n < 2; n++) expect((await f.call('connectors/' + limited + '/test', 'POST')).status).toBe(429);
  expect(calls).toBe(1);
  const state = (await f.registry.list()).items.find(i => i.id === limited)!;
  expect(state.health_state).toBe('rate_limited');
  expect(state.diagnostic.retry_after_ms!).toBeGreaterThan(115000);
  for (const failure of ['timeout', '503']) {
    const id = await f.connector();
    f.gateway.testFetch = async () => { calls++; if (failure === 'timeout') throw new Error('timeout'); return new Response('', { status: 503 }); };
    const before = calls;
    for (let i = 0; i < 2; i++) expect((await f.call('connectors/' + id + '/test', 'POST')).status).toBe(409);
    expect(calls - before).toBe(1);
    const [log] = await f.registry.deliveries(id);
    expect(log).toMatchObject({ status: 'unknown', error: 'reconcile_required' });
    expect((await f.registry.list()).items.find(i => i.id === id)).toMatchObject({ health_state: 'reconcile_required', diagnostic: { unknown_delivery_refs: [log.id] }, stats_24h: { unknown: 1 } });
    const reconcile = 'connectors/' + id + '/reconcile';
    expect((await f.call(reconcile, 'POST')).status).toBe(409);
    const proof = { delivery_ref: log.id, outcome: 'no_effect_proven', evidence_ref: 'provider-receipt' };
    expect((await f.call(reconcile, 'POST', proof)).status).toBe(200);
    expect((await f.call(reconcile, 'POST', proof)).status).toBe(200);
    expect((await f.registry.deliveries(id))[0].status).toBe('failed');
    expect(calls - before).toBe(1);
  }
});

test('gateway DLP redacts configured event fields and downgrades scoped inbox replies under device lock', async () => {
  const f = fixture();
  const id = await f.connector();
  const privateText = 'Context alice@example.test secret=fixture-value +1 212 555 1212 ~/.ssh/id_rsa /a/.env.local C:\\dir\\cert.pem file.key';
  await f.webhook(id, { event_id: 'a', sender: 'alice', text: 'inbound', thread_ref: 'ops' });
  const [item] = await f.registry.store.read(f.owner).list('inbox');
  for (const mode of ['redacted_summary', 'scoped_full', 'count_only'] as const) {
    await f.registry.save(id, { dlp_mode: mode });
    await f.registry.reply(item.id, privateText + ' ' + 'x'.repeat(300), mode);
    const text = String(f.bodies.at(-1)?.text);
    if (mode === 'count_only') expect(text).toBe('1 message');
    else {
      expect(text).toStartWith('Context ');
      expect(text).not.toMatch(/alice|fixture-value|212|id_rsa|\.env|cert\.pem|file\.key/);
      if (mode === 'redacted_summary') expect(text.length).toBeLessThanOrEqual(240);
    }
  }
  await f.registry.save(id, { dlp_mode: 'scoped_full' });
  f.control.store.deviceLocked.set(f.owner, true);
  await f.registry.reply(item.id, privateText, 'locked');
  expect(f.bodies.at(-1)?.text).toBe('1 message');
  f.control.store.deviceLocked.set(f.owner, false);
  f.gateway.dnsLookup = async () => { f.control.store.deviceLocked.set(f.owner, true); return [{ address: '8.8.8.8', family: 4 }]; };
  const count = f.bodies.length;
  await expect(f.registry.reply(item.id, privateText, 'race')).rejects.toMatchObject({ code: 'device_locked' });
  expect(f.bodies).toHaveLength(count);
});

test('bound inbox dispatch, reverse routing and authenticated single-use card decision', async () => {
  const f = fixture();
  const id = await f.connector();
  const bot = f.control.createBot(f.owner, { display_name: 'Triage', job: 'custom' }, 'triage').bot.bot_ref;
  const binding = { external_thread_id: 'room', workspace_ref: 'work', target_kind: 'bot', target_ref: bot };
  const base = 'connectors/' + id;
  expect((await f.call(base + '/channel_bindings', 'PUT', binding)).status).toBe(200);
  expect((await f.webhook(id, { event_id: 'msg', sender: 'u', text: 'hello', thread_ref: 'room' })).status).toBe(200);
  const [inbox] = await f.registry.store.read(f.owner).list('inbox');
  expect(inbox.linked_bot_ref).toBe(bot);
  const reply = { ...binding, inbox_id: inbox.id, text: 'reply' };
  expect((await f.call(base + '/bound-reply', 'POST', { ...reply, workspace_ref: 'foreign' })).status).toBe(401);
  expect((await f.call(base + '/bound-reply', 'POST', reply)).status).toBe(200);
  expect(f.bodies).toEqual([{ text: 'reply', thread_ref: 'room' }]);

  const fromTarget = { workspace_ref: 'work', target_kind: 'bot', target_ref: bot, text: 'from bot' };
  for (let n = 0; n < 2; n++) expect((await f.call(base + '/bound-reply', 'POST', fromTarget)).status).toBe(200);
  expect(f.bodies).toHaveLength(2);
  expect(f.bodies[1]).toEqual({ text: 'from bot', thread_ref: 'room' });
  expect((await f.registry.store.read(f.owner).list('inbox'))).toHaveLength(1);

  const ref = 'approval';
  const at = new Date().toISOString();
  f.control.store.approvals.set(ref, { ref, run_ref: 'run', owner_ref: f.owner, status: 'pending', revision: 1, updated_at: at, created_at: at });
  const issued = await f.call(base + '/approval-cards', 'POST', { approval_ref: ref, external_thread_id: 'room', actor: 'owner-external' });
  expect(issued.status).toBe(200);
  const buttons = issued.data as { approve: string; deny: string };
  const payload = { type: 'approval_card', thread_ref: 'room', actor: 'owner-external', callback_token: buttons.deny };
  expect((await f.webhook(id, payload, 'wrong')).status).toBe(401);
  expect((await f.webhook(id, payload, undefined, '1')).status).toBe(401);
  expect((await f.webhook(id, { ...payload, actor: 'guest' })).status).toBe(401);
  expect((await f.webhook(id, { ...payload, callback_token: buttons.deny.replace('deny.', 'approve.') })).status).toBe(401);
  expect((await f.webhook(id, { ...payload, thread_ref: 'foreign' })).status).toBe(401);
  expect(f.control.store.approvals.get(ref)?.status).toBe('pending');
  expect((await Promise.all([f.webhook(id, payload), f.webhook(id, payload)])).map(r => r.status).sort()).toEqual([200,401]);
  expect((await f.webhook(id, { ...payload, callback_token: buttons.approve })).status).toBe(401);
  expect(f.control.store.approvals.get(ref)?.status).toBe('denied');
});

test('card consumption persists across database reattachment and expires after five minutes', async () => {
  const db = await createPgliteAssistantDb(':memory:');
  try {
    const first = new ConnectorStore();
    await first.attach(db.db);
    const ctx = { connector_id: 'test', thread: 'room', actor: 'owner' };
    const issue = () => first.write('owner', rows => issueCard(rows, 'fixture', { ...ctx, ref: 'approval' }, 1000));
    const card = await issue();
    const expired = await issue();
    const fresh = new ConnectorStore();
    await fresh.attach(db.db);
    const consume = (s: ConnectorStore, v: string, now: number) => s.write('owner', rows => consumeCard(rows, 'fixture', ctx, v, now));
    await expect(consume(fresh, expired.approve, 301000)).rejects.toMatchObject({ status: 401 });
    expect((await consume(fresh, card.approve, 2000)).action).toBe('approve');
    await expect(consume(first, card.deny, 2000)).rejects.toMatchObject({ status: 401 });
  } finally { await db.close(); }
});

test('configured notification webhook applies DLP at event fanout and keeps the breaker across gateway instances', async () => {
  const f = fixture();
  const modes = ['redacted_summary', 'scoped_full'] as const;
  for (const [revision, mode] of modes.entries()) {
    f.gateway.updateSettings(f.owner, { channels: { webhook: { enabled: true, url: 'https://example.com/hooks', dlp_mode: mode } } }, revision);
    f.gateway.onEvent(f.control.store.emit('chat.message_posted', 'bot', { owner_ref: f.owner }, {
      author_kind: 'bot', thread_kind: 'bot', message_ref: String(revision), preview: 'Preview a@example.org', body: 'Full content ~/.ssh/config',
    }));
    await f.gateway.flush();
    expect(f.bodies.at(-1)?.line).toBe(mode === 'redacted_summary' ? 'Preview [redacted]' : 'Full content [redacted]');
  }
  const bot = f.control.createBot(f.owner, { display_name: 'Scoped bot' }, 'scoped-bot').bot.bot_ref;
  const posted = f.control.store.addChatMessage('bot', bot, { author: { kind: 'bot' }, kind: 'text', body: 'Full stored reply' });
  f.gateway.onEvent(f.control.store.emit('chat.message_posted', bot, { owner_ref: f.owner }, {
    author_kind: 'bot', thread_kind: 'bot', message_ref: posted.message_ref, preview: 'Short preview',
  }));
  await f.gateway.flush();
  expect(f.bodies.at(-1)?.line).toBe('Full stored reply');
  f.control.store.deviceLocked.set(f.owner, true);
  f.gateway.onEvent(f.control.store.emit('chat.message_posted', 'bot', { owner_ref: f.owner }, {
    author_kind: 'bot', thread_kind: 'bot', message_ref: 'locked', preview: 'do not send', body: 'private',
  }));
  await f.gateway.flush();
  expect(f.bodies).toHaveLength(3);
  expect(f.gateway.store.listDeliveries(f.owner, 1)[0]).toMatchObject({ status: 'skipped', reason: 'device_locked' });
  f.control.store.deviceLocked.set(f.owner, false);
  let calls = 0;
  f.gateway.testFetch = async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '60' } }); };
  const limited = await f.gateway.testChannel(f.owner, 'webhook');
  expect(limited.delivery).toMatchObject({ reason: 'rate_limited', retry_after_ms: 60_000 });
  expect((await f.registry.list()).items.find(i => i.id === 'channel_webhook')?.health_state).toBe('rate_limited');
  const second = channelsFor(createSeededControlPlane(undefined, f.owner));
  second.testFetch = f.gateway.testFetch;
  second.dnsLookup = f.gateway.dnsLookup;
  expect((await second.testChannel(f.owner, 'webhook')).delivery.reason).toBe('rate_limited');
  expect(calls).toBe(1);
});

test('legacy Feishu intent callback requires an issued card and uses the control-plane decision guards', async () => {
  const f = fixture();
  const intent = f.control.submitActionIntent(f.owner, { effect: 'message.send', explicitness: 'explicit', payload: { summary: 'fixture' } }, 'test-intent').intent;
  const body = { intent_ref: intent.resource_id, action: 'approve', expected_revision: intent.revision, payload_digest: intent.payload_digest };
  const card = await f.call('connectors/feishu/approval-cards', 'POST', body);
  expect(card.status).toBe(200);
  const path = 'connectors/feishu/card-callback';
  expect((await f.call(path, 'POST', body)).status).toBe(401);
  const signed = { ...body, callback_token: (card.data as { approve: string }).approve };
  expect((await f.call(path, 'POST', signed)).status).toBe(200);
  expect(intent.status).toBe('succeeded');
  expect((await f.call(path, 'POST', signed)).status).toBe(409);
});

test('signed DingTalk stream updates the canonical adapter and routes its conversation to the bound target', async () => {
  const f = fixture();
  const secret = 'stream-fixture';
  const { id } = await f.registry.save(undefined, { name: 'DingTalk', config: { platform: 'dingtalk', signing_secret: secret } }, 'webhook');
  const bot = f.control.createBot(f.owner, { display_name: 'Stream bot' }, 'stream-bot').bot.bot_ref;
  await f.registry.bind(id, { external_thread_id: 'room', workspace_ref: 'workspace', target_kind: 'bot', target_ref: bot });
  const payload = { msgId: 'dm1', conversationId: 'room', senderStaffId: 'u1', text: { content: 'hello' } };
  const ts = String(Math.floor(Date.now() / 1000));
  const headers = { 'x-lares-timestamp': ts, 'x-lares-signature': createHmac('sha256', secret).update(ts + '.' + JSON.stringify(payload)).digest('hex') };
  const path = 'channels/dingtalk/webhook?connector_id=' + id;
  expect((await f.call(path, 'POST', payload, {})).status).toBe(401);
  expect((await f.call(path, 'POST', payload, headers)).status).toBe(200);
  const [entry] = await f.registry.store.read(f.owner).list('inbox');
  expect(entry).toMatchObject({ body: 'hello', sender: 'u1', linked_bot_ref: bot, binding: { channel_kind: 'dingtalk', external_thread_id: 'room' } });
  expect((await f.registry.list()).items.find(i => i.id === 'cn_dingtalk_stream')?.health_state).toBe('ready');
});
