import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createECDH, createPublicKey, verify } from 'node:crypto';
import { ControlPlane, createServer } from '../../src/core.js';
import { authStore } from '../../src/auth/store.js';
import { channelsFor } from '../../src/channels/service.js';
import { channelStore } from '../../src/channels/store.js';
import { pushStore } from '../../src/push/store.js';
import { pushSender, payloadForEvent } from '../../src/push/sender.js';
import { b64u, fromB64u } from '../../src/push/webpush.js';
import { decrypt } from './helpers.js';

const ENV = ['PA_AUTH_MODE', 'NODE_ENV', 'PA_OWNER_REF', 'PA_SETUP_CODE', 'PA_PUSH_ENABLED', 'PA_VAPID_PUBLIC_KEY', 'PA_VAPID_PRIVATE_KEY'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let server: ReturnType<typeof createServer>;
let control: ControlPlane;
let base = '';
type Got = { status?: number; headers: Headers; payload: Record<string, string> };
let received: Got[] = [];
let respondWith = 201;
let fake: ReturnType<typeof Bun.serve>;
const ua = createECDH('prime256v1');
const authSecret = Buffer.alloc(16, 9);
const endpoint = () => `http://127.0.0.1:${fake.port}/push/abc`;
const sub = (ep = endpoint()) => ({ endpoint: ep, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(authSecret) } });
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-user-ref': 'u1', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  ua.generateKeys(); received = []; respondWith = 201;
  authStore.reset(); pushStore.reset(); channelStore.reset(); pushSender.now = () => Date.now(); pushSender.clearDedupe();
  process.env.PA_AUTH_MODE = 'dev_owner'; process.env.NODE_ENV = 'test';
  delete process.env.PA_PUSH_ENABLED; delete process.env.PA_VAPID_PUBLIC_KEY; delete process.env.PA_VAPID_PRIVATE_KEY;
  fake = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async (req) => {
    const body = Buffer.from(await req.arrayBuffer());
    const payload = JSON.parse(decrypt(body, ua.getPrivateKey(), ua.getPublicKey(), authSecret).toString());
    received.push({ headers: req.headers, payload });
    return new Response(null, { status: respondWith });
  } });
  control = new ControlPlane();
  server = createServer(control, 0, '127.0.0.1');
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(() => {
  pushSender.testFetch = undefined;
  pushSender.dnsLookup = undefined;
  server.stop(true); fake.stop(true); authStore.reset(); pushStore.reset(); channelStore.reset(); pushSender.clearDedupe();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const chatEvent = (ref = 'bot_1') => control.store.emit('chat.message_posted', ref, { bot_ref: ref, owner_ref: 'u1' }, { author_kind: 'bot', thread_kind: 'bot', preview: 'SECRET TEXT' });

test('public key is stable, persisted in memory, and env override wins', async () => {
  const a = await (await call('GET', '/v1/push/public-key')).json() as { public_key: string };
  const b = await (await call('GET', '/v1/push/public-key')).json() as { public_key: string };
  expect(a.public_key).toBe(b.public_key);
  expect(fromB64u(a.public_key).length).toBe(65);
  process.env.PA_VAPID_PUBLIC_KEY = 'pub'; process.env.PA_VAPID_PRIVATE_KEY = 'priv';
  expect((await (await call('GET', '/v1/push/public-key')).json() as { public_key: string }).public_key).toBe('pub');
});

test('subscription validation, idempotency, cap and owner scoping', async () => {
  expect((await call('POST', '/v1/push/subscriptions', { ...sub('https://push.example/x'), keys: { p256dh: 'AA', auth: 'AA' } })).status).toBe(400);
  expect((await call('POST', '/v1/push/subscriptions', sub('http://evil.example/x'))).status).toBe(400);
  expect((await call('POST', '/v1/push/subscriptions', sub())).status).toBe(201);
  expect((await call('POST', '/v1/push/subscriptions', sub())).status).toBe(201);
  expect(pushStore.list('u1').length).toBe(1);
  expect((await call('POST', '/v1/push/subscriptions', sub(), { 'x-user-ref': 'u2' })).status).toBe(429);
  for (let i = 1; i < 10; i++) expect((await call('POST', '/v1/push/subscriptions', sub(`https://push.example/${i}`))).status).toBe(201);
  expect((await call('POST', '/v1/push/subscriptions', sub('https://push.example/11'))).status).toBe(429);
  expect((await call('DELETE', '/v1/push/subscriptions', { endpoint: 'https://push.example/1' }, { 'x-user-ref': 'u2' })).status).toBe(204);
  expect(pushStore.list('u1').length).toBe(10);
  expect((await call('DELETE', '/v1/push/subscriptions', { endpoint: 'https://push.example/1' })).status).toBe(204);
  expect(pushStore.list('u1').length).toBe(9);
});

test('POST /v1/push/test delivers an encrypted, VAPID-signed message to the fake endpoint', async () => {
  expect((await call('POST', '/v1/push/test')).status).toBe(409);
  await call('POST', '/v1/push/subscriptions', sub());
  const r = await (await call('POST', '/v1/push/test')).json();
  expect(r).toEqual({ sent: 1, removed: 0, failed: 0 });
  const g = received[0];
  expect(g.payload).toMatchObject({ title: '测试通知', url: '#/', tag: 'test' });
  expect(g.headers.get('content-encoding')).toBe('aes128gcm');
  expect(g.headers.get('ttl')).toBe('3600');
  expect(g.headers.get('urgency')).toBe('normal');
  const m = g.headers.get('authorization')!.match(/^vapid t=([^,]+), k=(.+)$/)!;
  const { public_key } = await (await call('GET', '/v1/push/public-key')).json() as { public_key: string };
  expect(m[2]).toBe(public_key);
  const [h, c, s] = m[1].split('.');
  const pub = fromB64u(public_key);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: 'jwk' });
  expect(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, fromB64u(s))).toBe(true);
  expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ aud: `http://127.0.0.1:${fake.port}`, sub: 'mailto:owner@localhost' });
});

test('events push privacy-safe payloads, rate-limit per tag, and ignore non-bot/other events', async () => {
  await call('POST', '/v1/push/subscriptions', sub());
  chatEvent(); chatEvent();
  control.store.emit('chat.message_posted', 'bot_1', { owner_ref: 'u1' }, { author_kind: 'user' });
  control.store.emit('goal.created', 'g1', { owner_ref: 'u1' }, {});
  control.store.emit('approval.created', 'ap1', { owner_ref: 'u1', run_ref: 'r1' }, { summary: 'SECRET SUMMARY' });
  control.store.emit('run.status_changed', 'r1', { owner_ref: 'u1', run_ref: 'r1' }, { status: 'failed', summary: 'SECRET' });
  control.store.emit('run.status_changed', 'r2', { owner_ref: 'u1', run_ref: 'r2' }, { status: 'running' });
  control.store.emit('chat.message_posted', 'bot_9', { owner_ref: 'other' }, { author_kind: 'bot' });
  await pushSender.flush();
  expect(received.map((g) => g.payload.tag).sort()).toEqual(['approval:ap1', 'chat:bot_1', 'run:r1']);
  expect(JSON.stringify(received)).not.toContain('SECRET');
  const chat = received.find((g) => g.payload.tag === 'chat:bot_1')!;
  expect(chat.payload).toEqual({ title: 'Bot 回复了你', body: '打开查看', url: '#/bots/bot/bot_1', tag: 'chat:bot_1' });
  expect(received.find((g) => g.payload.tag === 'approval:ap1')!.headers.get('urgency')).toBe('high');
  // after the window passes, the same tag pushes again
  pushSender.now = () => Date.now() + 31_000;
  chatEvent(); await pushSender.flush();
  expect(received.length).toBe(4);
});

test('404/410 from the push service removes the subscription; other failures keep it', async () => {
  await call('POST', '/v1/push/subscriptions', sub());
  respondWith = 500;
  expect(await (await call('POST', '/v1/push/test')).json()).toEqual({ sent: 0, removed: 0, failed: 1 });
  expect(pushStore.list('u1').length).toBe(1);
  respondWith = 410;
  expect(await (await call('POST', '/v1/push/test')).json()).toEqual({ sent: 0, removed: 1, failed: 0 });
  expect(pushStore.list('u1').length).toBe(0);
});

test('disabled without subscriptions or PA_PUSH_ENABLED; payloadForEvent ignores events without owner', async () => {
  chatEvent(); await pushSender.flush();
  expect(received.length).toBe(0);
  expect(payloadForEvent({ event_type: 'approval.created', aggregate_ref: 'a', correlation: {}, data: {} })).toBeNull();
});

test('session mode: subscription is bound to the device and removed on revoke/logout', async () => {
  process.env.PA_AUTH_MODE = 'session'; process.env.PA_SETUP_CODE = 'ABCD-2345'; authStore.ensureSetupCode();
  const post = (path: string, body: unknown, t?: string) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) });
  expect((await post('/v1/push/subscriptions', sub())).status).toBe(401);
  const boot = await (await post('/v1/auth/bootstrap', { device_name: 'desk' })).json() as { token: string; device: { device_id: string } };
  const code = await (await post('/v1/auth/pairing-codes', {}, boot.token)).json() as { code: string };
  const phone = await (await post('/v1/auth/pair', { code: code.code, device_name: 'phone' })).json() as { token: string; device: { device_id: string } };
  expect((await post('/v1/push/subscriptions', sub(), phone.token)).status).toBe(201);
  expect(pushStore.list('owner')[0].device_id).toBe(phone.device.device_id);
  const del = await fetch(`${base}/v1/auth/devices/${phone.device.device_id}`, { method: 'DELETE', headers: { authorization: `Bearer ${boot.token}` } });
  expect(del.status).toBe(204);
  expect(pushStore.list('owner').length).toBe(0);
  // logout path
  expect((await post('/v1/push/subscriptions', sub(), boot.token)).status).toBe(201);
  expect((await post('/v1/auth/logout', {}, boot.token)).status).toBe(204);
  expect(pushStore.list('owner').length).toBe(0);
});

test('VAPID keys and subscriptions persist across restarts (PGlite)', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { openDualModeAssistantDb } = await import('../../src/db/client.js');
  const dir = mkdtempSync(`${tmpdir()}/pa-push-`);
  try {
    const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await pushStore.attach(o1.db);
    const key = pushStore.vapid().publicKey;
    pushStore.upsert({ endpoint: 'https://push.example/p', owner_ref: 'u1', device_id: 'dev_1', p256dh: b64u(ua.getPublicKey()), auth: b64u(authSecret) });
    await pushStore.settle();
    await o1.close();
    pushStore.reset();
    const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await pushStore.attach(o2.db);
    expect(pushStore.vapid().publicKey).toBe(key);
    expect(pushStore.list('u1')[0]).toMatchObject({ endpoint: 'https://push.example/p', device_id: 'dev_1' });
    pushStore.removeForDevice('u1', 'dev_1'); await pushStore.settle();
    await o2.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('P0-1 /v1/push/test obeys kill switch, device lock, quiet hours & channel toggle with audit', async () => {
  await call('POST', '/v1/push/subscriptions', sub());
  const svc = channelsFor(control);
  svc.now = () => new Date('2026-11-14T23:30:00Z');

  // 1. 锁屏 -> 423 + 审计 + 0 次推送
  control.store.deviceLocked.set('u1', true);
  const lockedRes = await call('POST', '/v1/push/test');
  expect(lockedRes.status).toBe(423);
  expect((await lockedRes.json()).error).toMatchObject({ code: 'device_locked', details: { reason: 'device_locked' } });
  expect(received).toHaveLength(0);
  expect(svc.store.listDeliveries('u1', 5)[0]).toMatchObject({ channel: 'web_push', status: 'skipped', reason: 'device_locked' });
  control.store.deviceLocked.set('u1', false);

  // 2. 熔断 -> 409 + 审计 + 0 次推送
  control.store.killSwitches.notification = true;
  const ksRes = await call('POST', '/v1/push/test');
  expect(ksRes.status).toBe(409);
  expect((await ksRes.json()).error).toMatchObject({ code: 'notification_kill_switch', details: { reason: 'notification_kill_switch' } });
  expect(received).toHaveLength(0);
  expect(svc.store.listDeliveries('u1', 5)[0]).toMatchObject({ channel: 'web_push', status: 'suppressed', reason: 'notification_kill_switch' });
  control.store.killSwitches.notification = false;

  // 3. 通道关闭 -> 409 + 审计 + 0 次推送
  svc.updateSettings('u1', { channels: { web_push: { enabled: false } } }, 0);
  const disRes = await call('POST', '/v1/push/test');
  expect(disRes.status).toBe(409);
  expect((await disRes.json()).error).toMatchObject({ code: 'web_push_disabled', details: { reason: 'web_push_disabled' } });
  expect(received).toHaveLength(0);

  // 4. quiet hours -> 409 + 审计 + 0 次推送
  svc.updateSettings('u1', { channels: { web_push: { enabled: true } }, quiet_hours: { enabled: true, start_hour: 22, end_hour: 7, timezone: 'UTC' } }, 1);
  const qRes = await call('POST', '/v1/push/test');
  expect(qRes.status).toBe(409);
  expect((await qRes.json()).error).toMatchObject({ code: 'quiet_hours', details: { reason: 'quiet_hours' } });
  expect(received).toHaveLength(0);
});

test('P1-1 & P0-2 Web Push sets redirect:error and blocks endpoints resolving to 127.0.0.1 / 10.x', async () => {
  const seenInits: Array<RequestInit | undefined> = [];
  pushSender.testFetch = async (_input, init) => {
    seenInits.push(init);
    return new Response(null, { status: 201 });
  };
  pushSender.dnsLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  await call('POST', '/v1/push/subscriptions', sub('https://push.example/ok'));
  const okOut = await pushSender.sendToOwner('u1', { title: 't', body: 'b', url: '#/', tag: 't1' });
  expect(okOut).toEqual({ sent: 1, removed: 0, failed: 0 });
  expect(seenInits).toHaveLength(1);
  expect(seenInits[0]?.redirect).toBe('error');

  // 域名解析到 127.0.0.1 / 10.x 被拒，不发起 fetch
  pushStore.reset();
  pushStore.upsert({ endpoint: 'https://evil-push.example/sub', owner_ref: 'u1', p256dh: b64u(ua.getPublicKey()), auth: b64u(authSecret) });
  pushSender.dnsLookup = async () => [{ address: '127.0.0.1', family: 4 }];
  expect(await pushSender.sendToOwner('u1', { title: 't', body: 'b', url: '#/', tag: 't2' })).toEqual({ sent: 0, removed: 0, failed: 1 });
  pushSender.dnsLookup = async () => [{ address: '10.0.0.5', family: 4 }];
  expect(await pushSender.sendToOwner('u1', { title: 't', body: 'b', url: '#/', tag: 't3' })).toEqual({ sent: 0, removed: 0, failed: 1 });
  expect(seenInits).toHaveLength(1);
});
