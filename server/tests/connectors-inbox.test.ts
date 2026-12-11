import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createCipheriv, createHash, createHmac, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { connectorV2RecordSchema } from '../../packages/contracts/src/connectors-v2.js';
import { channelsFor } from '../src/channels/service.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ConnectorStore } from '../src/channels/connector-store.js';

const owner = 'connector-test-' + crypto.randomUUID();
const control = createSeededControlPlane(undefined, owner);
const channel = channelsFor(control);
let server: ReturnType<typeof createServer>;
const saved = { mode: process.env.PA_AUTH_MODE, private: process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS };
beforeAll(() => { process.env.PA_AUTH_MODE = 'dev_owner'; process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS = '1'; server = createServer(control); });
afterAll(() => {
  server.stop(true);
  channel.testFetch = undefined; channel.dnsLookup = undefined;
  for (const [k, v] of Object.entries({ PA_AUTH_MODE: saved.mode, LARES_CHANNEL_ALLOW_PRIVATE_EGRESS: saved.private })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
async function call(path: string, method = 'GET', input?: unknown, options: { owner?: string | null; headers?: Record<string,string> } = {}) {
  const headers: Record<string,string> = { 'content-type': 'application/json', ...options.headers };
  if (options.owner !== null) headers['x-user-ref'] = options.owner || owner;
  const response = await fetch(new URL('/v1/' + path, server.url), { method, headers, body: input === undefined ? undefined : JSON.stringify(input) });
  return { status: response.status, data: await response.json() as any };
}
async function create(kind: string, config: Record<string, unknown>, name = kind) {
  const res = await call('connectors', 'POST', { kind, name, config, dlp_mode: 'scoped_full' });
  expect(res.status).toBe(201);
  expect(res.data.connector.kind).toBe(kind);
  return res.data.connector.id as string;
}
const seconds = () => String(Math.floor(Date.now() / 1000));
const mac = (key: string, msg: string) => createHmac('sha256', key).update(msg).digest('hex');
const pub = (headers: Record<string,string>) => ({ headers, owner: null });

test('registry CRUD, compatibility, owner isolation and fail-closed sanitized mail probes', async () => {
  const user = 'private-user@example.test';
  const pass = 'fixture-sensitive';
  const id = await create('email', { imap_host: '127.0.0.1', imap_port: 1, smtp_host: 'localhost', username: user, password: pass });
  const path = 'connectors/' + id;
  expect((await call('connectors', 'GET', undefined, { owner: null })).status).toBe(401);
  const list = await call('connectors');
  expect(Object.keys(list.data).sort()).toEqual(['items', 'schema', 'total']);
  expect(list.data.schema).toBe('lares.connector.v2');
  expect(list.data.total).toBe(list.data.items.length);
  for (const row of list.data.items) expect(connectorV2RecordSchema.strict().parse(row)).toEqual(row);
  expect(list.data.items.find((c: any) => c.id === id).health_state).toBe('unknown');
  expect(JSON.stringify(list.data)).not.toContain(pass);
  expect(JSON.stringify(list.data)).not.toContain(user);
  expect((await call(path, 'PATCH', { config: { imap_port: -4 } })).status).toBe(400);
  expect((await call(path, 'PATCH', { name: 'Operations' })).data.connector.name).toBe('Operations');
  expect((await call(path + '/test', 'POST')).status).toBe(502);
  expect((await call(path, 'PATCH', { config: { password: null } })).status).toBe(200);
  expect((await call(path + '/test', 'POST')).status).toBe(409);
  const logs = await call(path + '/deliveries');
  expect(logs.data.logs).toHaveLength(2);
  expect(logs.data.logs.every((l: any) => l.status === 'failed')).toBe(true);
  for (const v of [pass, user]) expect(JSON.stringify(logs.data)).not.toContain(v);
  expect((await call(path + '/deliveries', 'GET', undefined, { owner: 'other' })).status).toBe(404);
  expect((await call(path, 'DELETE', undefined, { owner: 'other' })).status).toBe(404);
  expect((await call(path, 'DELETE')).status).toBe(200);
  expect((await call(path + '/test', 'POST')).status).toBe(404);
});

test('authenticated ingress applies first matching route once, triages and writes replies with replay protection', async () => {
  const secret = 'fixture-sign';
  const sent: unknown[] = [];
  let unknown = false;
  const sink = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    const raw = await req.text();
    const ts = req.headers.get('x-lares-timestamp');
    expect(req.headers.get('x-lares-signature')).toBe('sha256=' + mac(secret, ts + '.' + raw));
    sent.push(JSON.parse(raw));
    return new Response(null, { status: unknown ? 503 : 204 });
  } });
  try {
    const id = await create('webhook', { url: sink.url.href, secret });
    const conn = 'connectors/' + id;
    const hook = 'channels/webhook/webhook?connector_id=' + id;
    const bot = control.createBot(owner, { display_name: 'Inbox Test' }, 'inbox-test-bot').bot.bot_ref;
    const tpl = control.todos.create(owner, { title: 'Template', priority: 'p1' }, 'template').todo.todo_ref;
    const rules = [ { id: 'triage', enabled: true, target_kind: 'task_template', target_ref: tpl, target_label: 'Incident', match_channel: 'ops', match_keyword: 'urgent', match_sender: 'Alice' }, { id: 'bot', enabled: true, match_keyword: 'delegate', target_kind: 'bot', target_ref: bot, target_label: 'Bot' }, { id: 'inbox', enabled: true, target_kind: 'inbox', target_ref: 'default-inbox', target_label: 'Inbox' } ];
    expect((await call(conn + '/routes', 'PUT', { routes: rules })).data.routes).toEqual(rules);
    expect((await call(conn + '/routes', 'PUT', { routes: [rules[0], rules[0]] })).status).toBe(400);
    const inbound = async (event: string, text: string, key = secret) => {
      const p = { event_id: event, sender: 'Alice', text, thread_ref: 'ops' };
      const ts = seconds();
      return call(hook, 'POST', p, pub({ 'x-lares-timestamp': ts, 'x-lares-signature': mac(key, ts + '.' + JSON.stringify(p)) }));
    };
    expect((await inbound('one', 'urgent incident', 'bad')).status).toBe(401);
    expect((await Promise.all([inbound('one', 'urgent incident'), inbound('one', 'urgent incident')])).map(r => r.status)).toEqual([200,200]);
    await inbound('two', 'delegate to bot'); await inbound('three', 'plain message');
    const list = await call('inbox?channel=webhook&status=unread');
    expect(list.data.items).toHaveLength(3);
    const one = list.data.items.find((i: any) => i.body.startsWith('urgent'));
    const two = list.data.items.find((i: any) => i.body.startsWith('delegate'));
    const three = list.data.items.find((i: any) => i.body.startsWith('plain'));
    expect(control.todos.get(owner, one.linked_task_ref).priority).toBe('p1');
    expect(two.linked_bot_ref).toBe(bot);
    const item = 'inbox/' + three.id;
    const task = await call(item + '/convert-to-task', 'POST');
    expect(task.data.item.linked_task_ref).toBeTruthy();
    expect((await call(item + '/convert-to-task', 'POST')).data.item.linked_task_ref).toBe(task.data.item.linked_task_ref);
    expect((await call(item + '/dispatch-agent', 'POST', { bot_ref: bot })).data.item.linked_bot_ref).toBe(bot);
    expect((await call(item + '/settle', 'POST', {}, { owner: 'other' })).status).toBe(404);
    expect((await call(item + '/snooze', 'POST', { until: '1999-01-01' })).status).toBe(400);
    expect((await call(item + '/snooze', 'POST', { snooze_until: new Date(Date.now() + 3600000).toISOString() })).data.item.status).toBe('snoozed');
    expect((await call('inbox?status=snoozed&channel=webhook')).data.items[0].id).toBe(three.id);
    expect((await call(item + '/settle', 'POST')).data.item.status).toBe('settled');
    expect((await call('inbox/read', 'POST', { item_ids: [three.id], read: false })).data.marked).toEqual([three.id]);
    expect((await call(conn + '/test', 'POST')).data.ok).toBe(true);
    const opts = { headers: { 'idempotency-key': 'first' } };
    const first = await call(item + '/reply', 'POST', { text: 'ack' }, opts);
    expect(first.data.delivery.status).toBe('ok');
    expect((await call(item + '/reply', 'POST', { text: 'ack' }, opts)).data.delivery.id).toBe(first.data.delivery.id);
    expect((await call(item + '/reply', 'POST', { text: 'different' }, opts)).status).toBe(409);
    unknown = true;
    expect((await call(item + '/reply', 'POST', { text: 'second' })).data.error.code).toBe('reconcile_required');
    expect((await call(item + '/reply', 'POST', { text: 'third' })).status).toBe(409);
    expect(sent).toHaveLength(3);
    expect((await call(conn + '/test', 'POST')).data.error.code).toBe('reconcile_required');
    expect((await call(conn + '/test', 'POST')).status).toBe(409);
    expect(sent).toHaveLength(3);
    expect((await call(conn + '/deliveries')).data.logs.filter((l: any) => l.direction === 'inbound')).toHaveLength(3);
    await call(conn, 'PATCH', { enabled: false });
    expect((await inbound('four', 'disabled')).status).toBe(401);
  } finally { sink.stop(true); }
});

test('Feishu verifies encrypted challenge, fresh raw-body signatures, message and approval replies', async () => {
  const key = 'fixture-encrypt'; const token = 'fixture-verify'; const secret = 'fixture-app-secret';
  const id = await create('feishu', { app_id: 'cli_fixture', app_secret: secret, encrypt_key: key, verification_token: token });
  const path = 'channels/feishu/webhook';
  const challenge = { type: 'url_verification', challenge: 'echo-this', token };
  expect((await call(path, 'POST', { ...challenge, token: 'wrong' }, pub({}))).status).toBe(401);
  const iv = Buffer.alloc(16, 2); const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(key).digest(), iv);
  const encrypted = { encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(challenge)), cipher.final()]).toString('base64') };
  expect((await call(path, 'POST', encrypted, pub({}))).data).toEqual({ challenge: 'echo-this' });
  const signature = (data: unknown, ts = seconds()) => pub({ 'x-lark-request-timestamp': ts, 'x-lark-request-nonce': 'nonce', 'x-lark-signature': createHash('sha256').update(ts + 'nonce' + key + JSON.stringify(data)).digest('hex') });
  const event = { header: { app_id: 'cli_fixture', event_id: 'e1', event_type: 'im.message.receive_v1', token }, event: { sender: { sender_id: { open_id: 'ou_1' } }, message: { message_id: 'om_msg', chat_id: 'ops', content: JSON.stringify({ text: 'hello' }) } } };
  expect((await call(path, 'POST', event, pub({}))).status).toBe(401);
  expect((await call(path, 'POST', event, signature(event, '1'))).status).toBe(401);
  expect((await call(path, 'POST', { ...event, extra: true }, signature(event))).status).toBe(401);
  expect((await call(path, 'POST', event, signature(event))).data).toEqual({ code: 0 });
  const card = { header: { ...event.header, event_id: 'e2', event_type: 'card.action.trigger' }, event: { operator: { open_id: 'ou_1' }, context: { open_message_id: 'om_card', open_chat_id: 'ops' }, action: { value: { title: 'Review decision' } } } };
  expect((await call(path, 'POST', card, signature(card))).status).toBe(200);
  channel.dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
  const requests: string[] = [];
  channel.testFetch = async (input, init) => {
    const endpoint = new URL(String(input)).pathname;
    requests.push(init?.method + ' ' + endpoint);
    if (endpoint.endsWith('/internal')) { expect(JSON.parse(String(init?.body)).app_secret).toBe(secret); return Response.json({ code: 0, tenant_access_token: 'fixture-access' }); }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-access');
    return Response.json({ code: 0 });
  };
  try {
    expect((await call('connectors/' + id + '/test', 'POST')).status).toBe(200);
    for (const type of ['approval', 'feishu']) {
      const items = (await call('inbox?channel=' + type)).data.items;
      const i = items.find((i: any) => i.connector_id === id);
      expect((await call('inbox/' + i.id + '/reply', 'POST', { text: 'received' })).status).toBe(200);
    }
    expect(requests).toContain('PATCH /open-apis/im/v1/messages/om_card');
    expect(requests).toContain('POST /open-apis/im/v1/messages/om_msg/reply');
  } finally { channel.dnsLookup = undefined; channel.testFetch = undefined; }
});
test('IMAP/SMTP over verified TLS, unread MIME normalization, dedupe and threaded writeback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lares-mail-test-'));
  const ca = tls.getCACertificates('default');
  const servers: tls.Server[] = [];
  const mail = ['From: Alice <alice@example.test>', 'To: ops@example.test', 'Subject: =?utf-8?B?5bel5Y2V?=', 'Message-ID: <fixture@example.test>', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', Buffer.from('a support request').toString('base64')].join('\r\n');
  const sent: string[] = [];
  const pass = 'fixture-mail-pass';
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(dir, 'key'), '-out', join(dir, 'cert')], { stdio: 'ignore' });
    const cert = readFileSync(join(dir, 'cert'), 'utf8');
    tls.setDefaultCACertificates([...ca, cert]);
    const ports: number[] = [];
    for (const kind of ['imap', 'smtp']) {
      const service = tls.createServer({ cert, key: readFileSync(join(dir, 'key')) }, socket => {
        socket.on('error', () => {});
        const respond = (line: string) => socket.write(line + '\r\n');
        respond(kind === 'imap' ? '* OK fixture' : '220 fixture');
        let buffer = ''; let content: string[] | undefined; let authed = false;
        socket.on('data', data => {
          buffer += data.toString();
          let i: number;
          while ((i = buffer.indexOf('\r\n')) >= 0) {
            const line = buffer.slice(0, i); buffer = buffer.slice(i + 2);
            if (kind === 'imap') {
              if (line === 'A1 LOGIN "ops@example.test" "' + pass + '"') { authed = true; respond('A1 OK login'); }
              else if (!authed) respond('A1 NO refused');
              else if (line === 'A1 EXAMINE INBOX') respond('* OK [UIDVALIDITY 42] valid\r\nA1 OK examined');
              else if (line === 'A1 UID SEARCH UNSEEN') respond('* SEARCH 7\r\nA1 OK searched');
              else if (line === 'A1 UID FETCH 7 (BODY.PEEK[])') respond('* 1 FETCH (BODY[] {' + Buffer.byteLength(mail) + '}\r\n' + mail + ')\r\nA1 OK fetched');
              else respond('A1 BAD command');
            } else if (content) {
              if (line === '.') { sent.push(content.join('\r\n')); content = undefined; respond('250 queued'); } else content.push(line);
            } else if (line.startsWith('EHLO ')) respond('250-fixture\r\n250 AUTH PLAIN');
            else if (line === 'AUTH PLAIN ' + Buffer.from('\0ops@example.test\0' + pass).toString('base64')) { authed = true; respond('235 ok'); }
            else if (!authed) respond('535 refused');
            else if (line === 'DATA') { content = []; respond('354 go'); }
            else if (['NOOP', 'MAIL FROM:<ops@example.test>', 'RCPT TO:<alice@example.test>'].includes(line)) respond('250 ok');
            else respond('501 unexpected');
          }
        });
      });
      servers.push(service); service.listen(0, '127.0.0.1'); await once(service, 'listening');
      ports.push((service.address() as AddressInfo).port);
    }
    const id = await create('email', { imap_host: '127.0.0.1', smtp_host: '127.0.0.1', imap_port: ports[0], smtp_port: ports[1], username: 'ops@example.test', password: pass });
    const path = 'connectors/' + id;
    expect((await call(path + '/test', 'POST')).status).toBe(200);
    expect((await call(path + '/sync', 'POST')).data.scanned).toBe(1);
    expect((await call(path + '/sync', 'POST')).status).toBe(200);
    const items = (await call('inbox?channel=email')).data.items.filter((i: any) => i.connector_id === id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ subject: '工单', body: 'a support request', thread_ref: '<fixture@example.test>' });
    expect((await call('inbox/' + items[0].id + '/reply', 'POST', { text: 'acknowledged' })).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('In-Reply-To: <fixture@example.test>');
    expect(sent[0]).toContain(Buffer.from('acknowledged').toString('base64'));
    await call(path, 'PATCH', { config: { smtp_password: 'wrong' } });
    expect((await call(path + '/test', 'POST')).status).toBe(502);
    expect(sent).toHaveLength(1);
  } finally {
    for (const srv of servers) srv.close();
    tls.setDefaultCACertificates(ca);
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

test('native signature formats for all generic adapters and their outbound provider envelopes', async () => {
  const key = 'fixture-generic'; const ts = seconds();
  const keys = generateKeyPairSync('ed25519');
  const pubkey = keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex');
  const requests: { host: string; path: string; body: any }[] = [];
  channel.dnsLookup = async () => [{ address: '8.8.8.8', family: 4 }];
  channel.testFetch = async (url, init) => {
    const u = new URL(String(url));
    requests.push({ host: u.host, path: u.pathname, body: JSON.parse(String(init?.body || '{}')) });
    return Response.json(u.host === 'api.telegram.org' ? { ok: true } : { errcode: 0 });
  };
  try {
    for (const kind of ['slack', 'discord', 'wecom', 'github', 'gitea', 'telegram'] as const) {
      const repo = ['github', 'gitea'].includes(kind);
      const config = kind === 'discord' ? { public_key: pubkey, url: 'https://sink.example.test/' } : kind === 'telegram' ? { webhook_secret: key, bot_token: '100:fixture' } : repo ? { signing_secret: key, repo: 'org/project', token: 'fixture-access', url: 'https://repo.example.test' } : { signing_secret: key, url: 'https://sink.example.test/' };
      const id = await create(kind, config);
      const payload = repo ? { sender: { login: 'Alice' }, repository: { full_name: 'org/project' }, issue: { number: 5, title: 'Work', body: 'Ticket' } } : kind === 'telegram' ? { update_id: 23, message: { text: 'hello', chat: { id: 123 }, from: { username: 'alice' } } } : { text: 'hello', event_id: kind, thread_ref: 'ops' };
      const raw = JSON.stringify(payload);
      const headers: Record<string,string> = {};
      if (kind === 'discord') { headers['x-signature-timestamp'] = ts; headers['x-signature-ed25519'] = sign(null, Buffer.from(ts + raw), keys.privateKey).toString('hex'); }
      else if (kind === 'slack') { headers['x-slack-request-timestamp'] = ts; headers['x-slack-signature'] = 'v0=' + mac(key, 'v0:' + ts + ':' + raw); }
      else if (kind === 'github') headers['x-hub-signature-256'] = 'sha256=' + mac(key, raw);
      else if (kind === 'gitea') headers['x-gitea-signature'] = mac(key, raw);
      else if (kind === 'telegram') headers['x-telegram-bot-api-secret-token'] = key;
      else { headers['x-lares-timestamp'] = ts; headers['x-lares-signature'] = mac(key, ts + '\n' + raw); }
      const url = 'channels/' + kind + '/webhook?connector_id=' + id;
      expect((await call(url, 'POST', payload, pub({}))).status).toBe(401);
      expect((await call(url, 'POST', payload, pub(headers))).status).toBe(200);
      const item = (await call('inbox?channel=' + kind)).data.items[0];
      expect(item.connector_id).toBe(id);
      expect((await call('inbox/' + item.id + '/reply', 'POST', { text: 'hello back' })).status).toBe(200);
      const last = requests.at(-1)!;
      if (repo) { expect(last.path).toEndWith('/repos/org/project/issues/5/comments'); expect(last.body.body).toBe('hello back'); }
      else if (kind === 'discord') expect(last.body.content).toBe('hello back');
      else if (kind === 'wecom') expect(last.body.text.content).toBe('hello back');
      else expect(last.body.text).toBe('hello back');
    }
  } finally { channel.dnsLookup = undefined; channel.testFetch = undefined; }
});

test('PGlite reattach preserves owner scoped rows, callbacks and reply reservations', async () => {
  const opened = await createPgliteAssistantDb(':memory:');
  try {
    const s = new ConnectorStore(); await s.attach(opened.db);
    await s.write(owner, async rows => {
      await rows.put('connector', { id: 'conn_test', kind: 'webhook', enabled: true, config: { secret: 'fixture-key' }, status: 'connected', name: 'test', routes: [] });
      await rows.put('inbox', { id: 'i', channel: 'webhook', connector_id: 'conn_test', sender: 'A', subject: 'S', preview: 'P', status: 'unread', created_at: new Date().toISOString(), pending_reply: 'in-flight' });
    });
    const next = new ConnectorStore(); await next.attach(opened.db);
    expect(await next.read('other').get('inbox', 'i')).toBeUndefined();
    expect((await next.read(owner).get('inbox','i'))?.pending_reply).toBe('in-flight');
    await next.write(owner, rows => rows.put('delivery', { id: 'd', connector_id: 'conn_test', direction: 'inbound', status: 'ok', summary: 'received', created_at: new Date().toISOString() }));
    expect((await next.read(owner).messageCounts()).get('conn_test')).toBe(1);
    expect((await next.read(owner).deliveries('conn_test'))[0].id).toBe('d');
    expect((await next.callbacks('webhook', 'conn_test')).map(c => c.owner)).toEqual([owner]);
    expect(await next.callbacks('webhook', 'wrong')).toEqual([]);
  } finally { await opened.close(); }
});
