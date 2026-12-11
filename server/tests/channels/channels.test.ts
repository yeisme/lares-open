import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createECDH } from 'node:crypto';
import http from 'node:http';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane, ControlPlaneApiError, createServer } from '../../src/core.js';
import { attachChannelDb, channelStore } from '../../src/channels/store.js';
import { channelsFor } from '../../src/channels/service.js';
import { pinnedOutboundRequest } from '../../src/channels/egress.js';
import { openDualModeAssistantDb } from '../../src/db/client.js';
import { pushStore } from '../../src/push/store.js';
import { pushSender } from '../../src/push/sender.js';
import { b64u } from '../../src/push/webpush.js';
import { stewardFor } from '../../src/steward/service.js';
import { stewardStore } from '../../src/steward/store.js';
import { decrypt } from '../push/helpers.js';

const OWNER = 'channel-owner';
const PUBLIC_DNS = async () => [{ address: '93.184.216.34', family: 4 }];
const ENV = [
  'NODE_ENV',
  'PA_AUTH_MODE',
  'PA_OWNER_REF',
  'PA_PUSH_ENABLED',
  'PA_FEISHU_APP_ID',
  'PA_FEISHU_APP_SECRET',
  'PA_FEISHU_CHAT_ID',
  'PA_FEISHU_BASE_URL',
  'LARES_FEISHU_APP_ID',
  'LARES_FEISHU_APP_SECRET',
  'LARES_FEISHU_CHAT_ID',
  'LARES_FEISHU_BASE_URL',
  'LARES_CHANNEL_ALLOW_PRIVATE_EGRESS',
  'TZ',
];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const errCode = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof ControlPlaneApiError) return `${err.status}:${err.code}`;
    return String(err);
  }
  return 'no_error';
};

beforeEach(() => {
  channelStore.reset();
  pushStore.reset();
  stewardStore.reset();
  pushSender.clearDedupe();
  pushSender.now = () => Date.now();
  for (const key of ENV) delete process.env[key];
  process.env.NODE_ENV = 'test';
  process.env.PA_AUTH_MODE = 'dev_owner';
  process.env.TZ = 'UTC';
});

afterEach(() => {
  channelStore.reset();
  pushStore.reset();
  stewardStore.reset();
  pushSender.clearDedupe();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('channel settings, SSRF, short-secret redaction & validation', () => {
  test('P0-1/P0-2 native webhook socket pins validated IP, preserves Host, and uses IPv6 family', async () => {
    const requests: Array<{ host: string | undefined; address: string }> = [];
    const server = http.createServer((req, res) => {
      requests.push({ host: req.headers.host, address: (req.socket.remoteAddress ?? '') });
      res.writeHead(200).end('ok');
    });
    const ipv6Server = http.createServer((_req, res) => res.writeHead(200).end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => ipv6Server.listen(0, '::1', resolve));
    const port = (server.address() as { port: number }).port;
    const ipv6Port = (ipv6Server.address() as { port: number }).port;
    let lookupCalls = 0;
    const lookup = async () => {
      lookupCalls++;
      // The second value models a DNS rebinding result. Native request must not use it.
      return [{ address: '127.0.0.1', family: 4 }, { address: '127.0.0.2', family: 4 }];
    };
    try {
      const response = await pinnedOutboundRequest(`http://hook.example:${port}/probe`, { method: 'POST', body: 'x', lookupFn: lookup, allowPrivate: true });
      expect(response.status).toBe(200);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.host).toBe(`hook.example:${port}`);
      expect(requests[0]?.address).toBe('127.0.0.1');
      expect(lookupCalls).toBe(1);
      const ipv6 = await pinnedOutboundRequest(`http://[::1]:${ipv6Port}/ipv6`, { lookupFn: async () => [{ address: '::1', family: 6 }], allowPrivate: true });
      expect(ipv6.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => ipv6Server.close(() => resolve()));
    }
  });
  test('enforces revision preconditions, short-secret masking (<=8 => ••••), secret retention, and owner isolation', () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    expect(svc.getSettings(OWNER).revision).toBe(0);

    expect(errCode(() => svc.updateSettings(OWNER, { channels: { feishu: { enabled: true } } }, undefined))).toBe(
      '428:precondition_required',
    );
    expect(errCode(() => svc.updateSettings(OWNER, { channels: { feishu: { enabled: true } } }, 0))).toBe(
      '400:channel_not_configured',
    );
    expect(errCode(() => svc.updateSettings(OWNER, { channels: { webhook: { enabled: true } } }, 0))).toBe(
      '400:channel_not_configured',
    );
    expect(errCode(() => svc.updateSettings(OWNER, { quiet_hours: { timezone: 'Mars/Olympus' } }, 0))).toBe(
      '400:invalid_argument',
    );
    expect(errCode(() => svc.updateSettings(OWNER, { quiet_hours: { start_hour: 25 } }, 0))).toBe(
      '400:invalid_argument',
    );

    // 短密钥（<=8位）只显示 ••••，绝不泄露明文尾巴
    const shortView = svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { enabled: true, app_id: 'cli_s', app_secret: 'abcd', default_chat_id: 'oc_s' },
          webhook: { enabled: true, url: 'https://hooks.example.com/pa', secret: '12345678' },
        },
      },
      0,
    );
    expect(shortView.channels.feishu.app_secret_hint).toBe('••••');
    expect(shortView.channels.webhook.secret_hint).toBe('••••');
    expect(JSON.stringify(shortView)).not.toContain('abcd');
    expect(JSON.stringify(shortView)).not.toContain('12345678');

    // 长密钥（>8位）只显示末尾 4 位
    const longView = svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { app_secret: 'secret-not-returned', user_access_token: 'u-secret-token-xyz' },
          webhook: { secret: 'whsec_super_secret' },
        },
      },
      1,
    );
    expect(longView.revision).toBe(2);
    expect(longView.channels.feishu.app_secret_hint).toBe('…rned');
    expect(longView.channels.webhook.secret_hint).toBe('…cret');
    const serialized = JSON.stringify(longView);
    expect(serialized).not.toContain('secret-not-returned');
    expect(serialized).not.toContain('u-secret-token-xyz');
    expect(serialized).not.toContain('whsec_super_secret');

    // 冲突校验 + 保留既有密钥 + 清空校验
    expect(errCode(() => svc.updateSettings(OWNER, {}, 1))).toBe('409:revision_conflict');
    const v3 = svc.updateSettings(OWNER, { events: { bot_reply: false } }, 2);
    expect(v3.channels.feishu.app_secret_set).toBe(true);
    expect(v3.channels.webhook.secret_set).toBe(true);
    expect(errCode(() => svc.updateSettings(OWNER, { channels: { feishu: { app_secret: '' } } }, 3))).toBe(
      '400:channel_not_configured',
    );

    // Owner 隔离：非默认 owner 读不到默认 owner 的设置凭据
    const other = svc.getSettings('other-user');
    expect(other.channels.feishu.app_secret_set).toBe(false);
    expect(other.channels.feishu.ready).toBe(false);
    expect(other.channels.webhook.url_set).toBe(false);
    control.dispose();
  });

  test('SSRF blocks IPv6 loopback [::1], IPv4-mapped [::ffff:127.0.0.1], 0.0.0.0, private & metadata URLs', () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    const badUrls = [
      'http://[::1]:8080/hook',
      'http://[::ffff:127.0.0.1]:9000/hook',
      'http://0.0.0.0:8080/hook',
      'http://127.0.0.1:8080/hook',
      'http://localhost:8080/hook',
      'http://10.0.0.1/hook',
      'http://172.16.5.4/hook',
      'http://192.168.1.10/hook',
      'http://169.254.169.254/latest/meta-data',
      'http://[fe80::1]/hook',
      'http://[fc00::1]/hook',
      'https://user:pw@hooks.example.com/hook',
      'ftp://hooks.example.com/hook',
    ];
    for (const url of badUrls) {
      expect(errCode(() => svc.updateSettings(OWNER, { channels: { webhook: { url } } }, 0))).toBe(
        '400:invalid_argument',
      );
      expect(errCode(() => svc.updateSettings(OWNER, { channels: { feishu: { base_url: url } } }, 0))).toBe(
        '400:invalid_argument',
      );
    }
    control.dispose();
  });
});

describe('HTTP routes, privacy iron-rule, device lock, quiet hours & steward fanout', () => {
  test('HTTP /v1/channels/* handles non-numeric If-Match as 400, tests channels, and checks HMAC + redirect:error', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    const webhookHits: Array<{ sig: string | null; ts: string | null; body: string; redirect?: RequestRedirect }> = [];
    const feishuHits: Array<{ url: string; body: Record<string, unknown> }> = [];

    svc.testFetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith('https://feishu.test/')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        feishuHits.push({ url, body });
        if (url.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 't_tok', expire: 7200 });
        return Response.json({ code: 0, data: { message_id: 'om_test_1' } });
      }
      if (url.startsWith('https://hook.test/')) {
        const headers = new Headers(init?.headers);
        webhookHits.push({
          sig: headers.get('x-pa-signature'),
          ts: headers.get('x-pa-timestamp'),
          body: String(init?.body ?? ''),
          redirect: init?.redirect,
        });
        return new Response('ok', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const server = createServer(control, 0, '127.0.0.1');
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        ...init,
        headers: { 'x-user-ref': OWNER, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    try {
      const initGet = await call('/v1/channels');
      expect(initGet.status).toBe(200);
      const initJson = (await initGet.json()) as {
        schema: string;
        statuses: Array<{ channel: string; state: string }>;
      };
      expect(initJson.schema).toBe('lares.channels.v1');
      expect(initJson.statuses.find((s) => s.channel === 'in_app')?.state).toBe('ready');

      // 非法非数字 If-Match 返回 400（而非 428）
      const badIfMatch = await call('/v1/channels/settings', {
        method: 'PUT',
        headers: { 'if-match': '"not-a-number"' },
        body: JSON.stringify({ events: { bot_reply: false } }),
      });
      expect(badIfMatch.status).toBe(400);

      // 缺少 revision 返回 428
      expect((await call('/v1/channels/settings', { method: 'PUT', body: '{}' })).status).toBe(428);

      // 合法 If-Match 更新
      const putRes = await call('/v1/channels/settings', {
        method: 'PUT',
        headers: { 'if-match': 'W/"0"' },
        body: JSON.stringify({
          channels: {
            feishu: {
              enabled: true,
              app_id: 'cli_a',
              app_secret: 'sec_a_long_enough',
              default_chat_id: 'oc_room_1',
              base_url: 'https://feishu.test',
            },
            webhook: {
              enabled: true,
              url: 'https://hook.test/events',
              secret: 'wh_secret_123456',
            },
          },
        }),
      });
      expect(putRes.status).toBe(200);

      expect((await call('/v1/channels/sms/test', { method: 'POST', body: '{}' })).status).toBe(400);
      expect((await call('/v1/channels/in_app/test', { method: 'POST', body: '{}' })).status).toBe(200);
      expect(
        (
          await call('/v1/channels/feishu/test', {
            method: 'POST',
            headers: { 'idempotency-key': 'test-fs-1' },
            body: JSON.stringify({ text: 'Hello Feishu' }),
          })
        ).status,
      ).toBe(200);
      expect(feishuHits.some((h) => h.url.includes('/im/v1/messages'))).toBe(true);

      const hookRes = await call('/v1/channels/webhook/test', {
        method: 'POST',
        headers: { 'idempotency-key': 'test-wh-1' },
        body: '{}',
      });
      expect(hookRes.status).toBe(200);
      expect(webhookHits).toHaveLength(1);
      const hit = webhookHits[0]!;
      expect(hit.redirect).toBe('error');
      const expectedSig = `sha256=${createHmac('sha256', 'wh_secret_123456').update(`${hit.ts}.${hit.body}`).digest('hex')}`;
      expect(hit.sig).toBe(expectedSig);

      const dlvRes = await call('/v1/channels/deliveries?limit=10');
      expect(dlvRes.status).toBe(200);
      const { deliveries } = (await dlvRes.json()) as { deliveries: Array<{ status: string }> };
      expect(deliveries.filter((d) => d.status === 'sent').length).toBeGreaterThanOrEqual(3);
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('P0 privacy: external channels only emit count-level summaries (no brief text, todo title, preview, or run summary)', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    const feishuPayloads: string[] = [];
    const webhookPayloads: string[] = [];

    svc.testFetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      if (url.includes('/im/v1/messages')) {
        feishuPayloads.push(String(init?.body ?? ''));
        return Response.json({ code: 0, data: { message_id: 'om_priv' } });
      }
      if (url.startsWith('https://hook.test/')) {
        webhookPayloads.push(String(init?.body ?? ''));
        return new Response('ok', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: true, url: 'https://hook.test/events' },
        },
      },
      0,
    );

    control.todos.create(OWNER, { title: '机密合同评审', due_at: new Date(Date.now() - 3600_000).toISOString() }, 'todo_priv_1');
    control.store.emit('chat.message_posted', 'bot_1', { owner_ref: OWNER }, { author_kind: 'bot', thread_kind: 'bot', message_ref: 'm1', preview: 'SECRET_CHAT_PREVIEW' });
    control.store.emit('run.status_changed', 'run_1', { owner_ref: OWNER, run_ref: 'run_1' }, { status: 'completed', summary: 'SECRET_RUN_SUMMARY' });
    await svc.flush();

    const brief = await stewardFor(control).generateBrief(OWNER, 'manual');
    await svc.flush();

    const allOutbound = [...feishuPayloads, ...webhookPayloads].join('\n');
    expect(allOutbound).not.toContain('机密合同评审');
    expect(allOutbound).not.toContain('SECRET_CHAT_PREVIEW');
    expect(allOutbound).not.toContain('SECRET_RUN_SUMMARY');
    expect(allOutbound).not.toContain(brief.text);
    // 计数级摘要存在
    expect(allOutbound).toContain('管家晨报');
    expect(allOutbound).toContain('1 项已逾期');

    // chat 通道仍然承载完整内容；并发扇出顺序不固定，校验集合一致
    const storedBrief = stewardFor(control).briefs(OWNER, 1)[0]!;
    expect(storedBrief.text).toContain('机密合同评审');
    expect(storedBrief.channels.slice().sort()).toEqual(['chat', 'feishu', 'webhook']);
    expect(storedBrief.delivery).toHaveLength(2);
    expect(storedBrief.delivery).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'feishu', status: 'sent' }),
        expect.objectContaining({ channel: 'webhook', status: 'sent' }),
      ]),
    );
    control.dispose();
  });

  test('P0 device lock skips external channels with audit and never throws', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    let sends = 0;
    svc.testFetch = async () => {
      sends++;
      return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
    };
    svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: true, url: 'https://hook.test/events' },
        },
      },
      0,
    );
    control.store.deviceLocked.set(OWNER, true);

    control.store.emit('approval.created', 'ap_lock', { owner_ref: OWNER }, {});
    const briefRecords = await svc.deliverBrief(OWNER, {
      brief_ref: 'brief_lock',
      day: '2026-11-14',
      counts: { open_todos: 2, approvals_pending: 1, overdue: 0, needs_you: 0 },
    });

    const cur = (svc.store.getSettings(OWNER) ?? {}) as Record<string, any>;
    svc.store.putSettings(OWNER, {
      ...cur,
      channels: { ...(cur.channels ?? {}), web_push: { enabled: true } },
    });
    pushStore.upsert({ owner_ref: OWNER, endpoint: 'https://push.test/lock', p256dh: 'p', auth: 'a' });
    const briefWithPush = await svc.deliverBrief(OWNER, {
      brief_ref: 'brief_lock_push',
      day: '2026-11-14',
      counts: { open_todos: 2, approvals_pending: 1, overdue: 0, needs_you: 0 },
    });
    await svc.deliverNudge(OWNER, { count: 3, dedupe_key: 'nudge_lock_1' });
    await svc.flush();

    expect(sends).toBe(0);
    expect(briefRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'feishu', status: 'skipped', reason: 'device_locked' }),
        expect.objectContaining({ channel: 'webhook', status: 'skipped', reason: 'device_locked' }),
      ]),
    );
    expect(briefWithPush).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'feishu', status: 'skipped', reason: 'device_locked' }),
        expect.objectContaining({ channel: 'webhook', status: 'skipped', reason: 'device_locked' }),
        expect.objectContaining({ channel: 'web_push', status: 'skipped', reason: 'device_locked' }),
      ]),
    );
    const deliveries = svc.store.listDeliveries(OWNER, 20);
    expect(deliveries.some((d) => d.channel === 'feishu' && d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
    expect(deliveries.some((d) => d.channel === 'webhook' && d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
    expect(deliveries.some((d) => d.channel === 'web_push' && d.dedupe_key === 'steward:brief:2026-11-14:brief_lock_push' && d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
    expect(svc.evaluatePush(OWNER, { event_type: 'approval.created', aggregate_ref: 'ap_eval', correlation: { owner_ref: OWNER }, data: {} }, 'high')).toEqual({
      ok: false,
      reason: 'device_locked',
    });

    const nudgeDeliveries = svc.store.listDeliveries(OWNER, 50).filter((d) => d.dedupe_key === 'nudge_lock_1');
    expect(nudgeDeliveries.some((d) => d.channel === 'web_push' && d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
    control.dispose();
  });

  test('P1 non-blocking steward brief delivery, honest Brief.channels (5xx -> unknown, not in channels), and unified quiet hours', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    let releaseHang!: () => void;
    const hangPromise = new Promise<void>((r) => {
      releaseHang = r;
    });
    svc.testFetch = async (input) => {
      const url = String(input);
      if (url.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      if (url.includes('/im/v1/messages')) {
        await hangPromise;
        return new Response('bad gateway', { status: 502 });
      }
      if (url.startsWith('https://hook.test/')) {
        return new Response('ok', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    svc.updateSettings(
      OWNER,
      {
        quiet_hours: { enabled: true, start_hour: 9, end_hour: 11, timezone: 'UTC', bypass_quiet_for_urgent: true },
        channels: {
          feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: true, url: 'https://hook.test/events' },
        },
      },
      0,
    );

    // 1. 统一静默时段：channel_settings 设置 9-11 时，steward.tick 在 09:30 不发提醒
    const stSvc = stewardFor(control);
    stSvc.now = () => new Date('2026-11-14T09:30:00Z');
    svc.now = () => new Date('2026-11-14T09:30:00Z');
    control.todos.create(OWNER, { title: '将到期', due_at: '2026-11-14T09:50:00Z' }, 'todo_q1');
    const tickQuiet = await stSvc.tick(OWNER);
    expect(tickQuiet.nudges).toBe(0);

    // 切到静默窗口外（12:00）
    stSvc.now = () => new Date('2026-11-14T12:00:00Z');
    svc.now = () => new Date('2026-11-14T12:00:00Z');

    // 2. generateBrief 必须非阻塞：即便飞书挂起，generateBrief 立即返回
    const t0 = Date.now();
    const brief = await stSvc.generateBrief(OWNER, 'manual');
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(500);
    expect(brief.channels).toEqual(['chat']);

    // 放行飞书返回 502（-> unknown）
    releaseHang();
    await svc.flush();

    const updated = stSvc.briefs(OWNER, 1)[0]!;
    // Brief.channels 诚实：只包含确认 sent 的通道（chat + webhook），502 -> unknown 的 feishu 不计入
    expect(updated.channels).toEqual(['chat', 'webhook']);
    expect(updated.delivery).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'webhook', status: 'sent' }),
        expect.objectContaining({ channel: 'feishu', status: 'unknown' }),
      ]),
    );
    control.dispose();
  });

  test('dedupe slots cover web_push too, feishu idempotency key advances across windows, and per-instance isolation holds', async () => {
    const ua = createECDH('prime256v1');
    ua.generateKeys();
    const authSecret = Buffer.alloc(16, 7);
    const pushReceived: unknown[] = [];
    const fakePush = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: async (req) => {
        const body = Buffer.from(await req.arrayBuffer());
        pushReceived.push(JSON.parse(decrypt(body, ua.getPrivateKey(), ua.getPublicKey(), authSecret).toString()));
        return new Response(null, { status: 201 });
      },
    });

    const c1 = new ControlPlane();
    const c2 = new ControlPlane();
    const s1 = channelsFor(c1);
    s1.dnsLookup = PUBLIC_DNS;
    const s2 = channelsFor(c2);
    s2.dnsLookup = PUBLIC_DNS;
    const fsIdems: string[] = [];
    let tMs = Date.parse('2026-11-14T12:00:00Z');
    s1.now = () => new Date(tMs);
    s1.testFetch = async (input, init) => {
      if (String(input).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      fsIdems.push(String(init?.body ?? ''));
      return Response.json({ code: 0, data: { message_id: `om_${fsIdems.length}` } });
    };

    try {
      process.env.PA_PUSH_ENABLED = '1';
      pushStore.upsert({
        endpoint: `http://127.0.0.1:${fakePush.port}/sub`,
        owner_ref: OWNER,
        p256dh: b64u(ua.getPublicKey()),
        auth: b64u(authSecret),
      });
      s1.updateSettings(
        OWNER,
        {
          channels: {
            feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          },
        },
        0,
      );

      // 同一 brief 5 分钟内重复投递 -> web_push 和 feishu 均只投递 1 次
      await s1.deliverBrief(OWNER, { brief_ref: 'b_same', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      await s1.deliverBrief(OWNER, { brief_ref: 'b_same', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      expect(pushReceived).toHaveLength(1);
      expect(fsIdems).toHaveLength(1);

      // 超过 5 分钟去重窗口后再投同一 dedupeKey -> 飞书幂等序号递增，不会撞永久 receipts 导致漏推或 409
      tMs += 6 * 60_000;
      await s1.deliverBrief(OWNER, { brief_ref: 'b_same', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      expect(pushReceived).toHaveLength(2);
      expect(fsIdems).toHaveLength(2);

      // 实例隔离：c1 与 c2 是两个独立的 ChannelDeliveryService（各自维护去重槽与 adapter）
      expect(s1).not.toBe(s2);
      // c1 开启 killSwitch 不应影响 c2（不同 ControlPlane 实例）
      c1.store.killSwitches.notification = true;
      expect(s1.listStatuses(OWNER).every((st) => st.state === 'blocked')).toBe(true);
      expect(s2.listStatuses(OWNER).every((st) => st.state !== 'blocked')).toBe(true);
    } finally {
      fakePush.stop(true);
      c1.dispose();
      c2.dispose();
    }
  });

  test('persists settings and bounded deliveries across PGlite restart with serialized per-owner writes', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lares-channels-`);
    try {
      const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o1.db);
      const c1 = new ControlPlane();
      const s1 = channelsFor(c1);
      s1.updateSettings(
        OWNER,
        {
          events: { todo_review: false },
          channels: {
            feishu: {
              enabled: true,
              app_id: 'cli_persist',
              app_secret: 'sec_persist_9999',
              default_chat_id: 'oc_persist',
              base_url: 'https://open.feishu.cn',
            },
          },
        },
        0,
      );
      s1.updateSettings(OWNER, { events: { bot_reply: false } }, 1);
      await s1.testChannel(OWNER, 'in_app', { text: 'persist check' });
      await channelStore.settle();
      c1.dispose();
      await o1.close();

      channelStore.reset();
      const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o2.db);
      const c2 = new ControlPlane();
      const s2 = channelsFor(c2);
      const restored = s2.getSettings(OWNER);
      expect(restored.revision).toBe(2);
      expect(restored.events.todo_review).toBe(false);
      expect(restored.events.bot_reply).toBe(false);
      expect(restored.channels.feishu).toMatchObject({
        enabled: true,
        app_id: 'cli_persist',
        app_secret_set: true,
        app_secret_hint: '…9999',
        default_chat_id: 'oc_persist',
      });
      expect(s2.store.listDeliveries(OWNER, 10)).toHaveLength(1);
      c2.dispose();
      await o2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('P0-1 testChannel gates via gateExternal (423/409/400), forces fixed probe text, and P1-2 reuses receipt on Idempotency-Key retry', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    const sentPayloads: string[] = [];
    svc.testFetch = async (input, init) => {
      const u = String(input);
      if (u.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      sentPayloads.push(String(init?.body ?? ''));
      if (u.includes('/im/v1/messages')) return Response.json({ code: 0, data: { message_id: `om_${sentPayloads.length}` } });
      return new Response('ok', { status: 200 });
    };

    // 未配置返回 409
    await expect(svc.testChannel(OWNER, 'feishu')).rejects.toMatchObject({ status: 409, code: 'channel_not_configured' });
    await expect(svc.testChannel(OWNER, 'webhook')).rejects.toMatchObject({ status: 409, code: 'channel_not_configured' });

    svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { enabled: true, app_id: 'cli_a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: true, url: 'https://hook.test/events' },
        },
      },
      0,
    );

    // 锁屏 -> 423 + 写 skipped 审计 + 0 次外发
    control.store.deviceLocked.set(OWNER, true);
    await expect(svc.testChannel(OWNER, 'feishu', { text: 'USER_INJECTED' })).rejects.toMatchObject({ status: 423, code: 'device_locked' });
    await expect(svc.testChannel(OWNER, 'webhook', { text: 'USER_INJECTED' })).rejects.toMatchObject({ status: 423, code: 'device_locked' });
    expect(sentPayloads).toHaveLength(0);
    expect(svc.store.listDeliveries(OWNER, 10).filter((d) => d.status === 'skipped' && d.reason === 'device_locked')).toHaveLength(2);
    control.store.deviceLocked.set(OWNER, false);

    // 熔断 -> 409 + 写 suppressed 审计 + 0 次外发
    control.store.killSwitches.notification = true;
    await expect(svc.testChannel(OWNER, 'feishu')).rejects.toMatchObject({ status: 409, code: 'notification_kill_switch' });
    expect(sentPayloads).toHaveLength(0);
    expect(svc.store.listDeliveries(OWNER, 10).some((d) => d.status === 'suppressed' && d.reason === 'notification_kill_switch')).toBe(true);
    control.store.killSwitches.notification = false;

    // 固定探针文案：禁止任意用户文本外发 + 同一 Idempotency-Key 重试不重复外发
    const r1 = await svc.testChannel(OWNER, 'feishu', { text: 'SECRET_USER_TEXT', idempotency_key: 'idem_fs_1' });
    const r2 = await svc.testChannel(OWNER, 'feishu', { text: 'SECRET_USER_TEXT', idempotency_key: 'idem_fs_1' });
    expect(r1.status).toBe('sent');
    expect(r2.delivery.delivery_id).toBe(r1.delivery.delivery_id);
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]).not.toContain('SECRET_USER_TEXT');

    const w1 = await svc.testChannel(OWNER, 'webhook', { text: 'SECRET_HOOK_TEXT', idempotency_key: 'idem_wh_1' });
    const w2 = await svc.testChannel(OWNER, 'webhook', { text: 'SECRET_HOOK_TEXT', idempotency_key: 'idem_wh_1' });
    expect(w1.status).toBe('sent');
    expect(w2.delivery.delivery_id).toBe(w1.delivery.delivery_id);
    expect(sentPayloads).toHaveLength(2);
    expect(sentPayloads[1]).not.toContain('SECRET_HOOK_TEXT');
    control.dispose();
  });

  test('P1-1 disabled channels cannot be tested outbound even when URL/credentials exist', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    const sent: string[] = [];
    svc.testFetch = async (input, init) => {
      const u = String(input);
      if (u.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      sent.push(String(init?.body ?? ''));
      if (u.includes('/im/v1/messages')) return Response.json({ code: 0, data: { message_id: `om_${sent.length}` } });
      return new Response('ok', { status: 200 });
    };

    // 配置齐全但通道关闭
    svc.updateSettings(
      OWNER,
      {
        channels: {
          feishu: { enabled: false, app_id: 'cli_a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: false, url: 'https://hook.test/events' },
        },
      },
      0,
    );

    await expect(svc.testChannel(OWNER, 'feishu')).rejects.toMatchObject({ status: 409, code: 'channel_disabled' });
    await expect(svc.testChannel(OWNER, 'webhook')).rejects.toMatchObject({ status: 409, code: 'channel_disabled' });
    expect(sent).toHaveLength(0);
    expect(svc.store.listDeliveries(OWNER, 10).filter((d) => d.status === 'suppressed' && d.reason === 'channel_disabled')).toHaveLength(2);

    // 重新开启后可以测试（证明上面阻断来自开关而不是未配置）
    svc.updateSettings(OWNER, { channels: { feishu: { enabled: true }, webhook: { enabled: true } } }, 1);
    const ok = await svc.testChannel(OWNER, 'webhook', { idempotency_key: 'idem_reenable_1' });
    expect(ok.status).toBe('sent');
    expect(sent).toHaveLength(1);
    control.dispose();
  });

  test('P1-3b in_app test channel honors device lock, quiet hours and its own enabled switch (fresh Idempotency-Key)', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);

    control.store.deviceLocked.set(OWNER, true);
    await expect(svc.testChannel(OWNER, 'in_app', { idempotency_key: 'inapp_lock_1' })).rejects.toMatchObject({ status: 423, code: 'device_locked' });
    expect(control.store.notifications.size).toBe(0);
    expect(svc.store.listDeliveries(OWNER, 10).some((d) => d.channel === 'in_app' && d.status === 'skipped' && d.reason === 'device_locked')).toBe(true);
    control.store.deviceLocked.set(OWNER, false);

    control.store.killSwitches.notification = true;
    await expect(svc.testChannel(OWNER, 'in_app', { idempotency_key: 'inapp_kill_1' })).rejects.toMatchObject({ status: 409, code: 'notification_kill_switch' });
    expect(control.store.notifications.size).toBe(0);
    expect(svc.store.listDeliveries(OWNER, 20).some((d) => d.channel === 'in_app' && d.status === 'suppressed' && d.reason === 'notification_kill_switch')).toBe(true);
    control.store.killSwitches.notification = false;

    // 静默时段（当前小时落在窗口内）+ 关闭开关
    const hour = new Date().getHours();
    svc.updateSettings(OWNER, { quiet_hours: { enabled: true, start_hour: hour, end_hour: (hour + 2) % 24 } }, 0);
    await expect(svc.testChannel(OWNER, 'in_app', { idempotency_key: 'inapp_quiet_1' })).rejects.toMatchObject({ status: 409, code: 'quiet_hours' });
    expect(control.store.notifications.size).toBe(0);
    expect(svc.store.listDeliveries(OWNER, 20).some((d) => d.channel === 'in_app' && d.status === 'suppressed' && d.reason === 'quiet_hours')).toBe(true);

    svc.updateSettings(OWNER, { quiet_hours: { enabled: false }, channels: { in_app: { enabled: false } } }, 1);
    await expect(svc.testChannel(OWNER, 'in_app', { idempotency_key: 'inapp_off_1' })).rejects.toMatchObject({ status: 409, code: 'channel_disabled' });
    expect(control.store.notifications.size).toBe(0);
    expect(svc.store.listDeliveries(OWNER, 20).some((d) => d.channel === 'in_app' && d.status === 'suppressed' && d.reason === 'channel_disabled')).toBe(true);

    // 全部放行后仍可正常测试（证明上面阻断来自门禁而不是功能坏掉）
    svc.updateSettings(OWNER, { channels: { in_app: { enabled: true } } }, 2);
    const ok = await svc.testChannel(OWNER, 'in_app', { idempotency_key: 'inapp_ok_1' });
    expect(ok.status).toBe('sent');
    expect(control.store.notifications.size).toBe(1);
    control.dispose();
  });

  test('P0-2 SSRF: webhook rejects domain resolving to 127.0.0.1 or 10.x; production ignores LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    let hits = 0;
    svc.testFetch = async () => {
      hits++;
      return new Response('ok', { status: 200 });
    };
    svc.updateSettings(OWNER, { channels: { webhook: { enabled: true, url: 'https://rebind.example/hook' } } }, 0);

    svc.dnsLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    await svc.deliverBrief(OWNER, { brief_ref: 'ssrf_1', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
    expect(hits).toBe(0);
    expect(svc.store.listDeliveries(OWNER, 5)[0]).toMatchObject({ status: 'skipped', reason: 'webhook_blocked_target' });

    svc.dnsLookup = async () => [{ address: '93.184.216.34', family: 4 }, { address: '10.2.3.4', family: 4 }];
    await svc.deliverBrief(OWNER, { brief_ref: 'ssrf_2', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
    expect(hits).toBe(0);

    // 生产环境 LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1 不生效并记 warn
    process.env.NODE_ENV = 'production';
    process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS = '1';
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warns.push(args.map(String).join(' '));
    try {
      await svc.deliverBrief(OWNER, { brief_ref: 'ssrf_3', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      expect(hits).toBe(0);
      expect(warns.some((w) => w.includes('LARES_CHANNEL_ALLOW_PRIVATE_EGRESS'))).toBe(true);
    } finally {
      console.warn = origWarn;
    }
    control.dispose();
  });

  test('P0-3 env Feishu credentials apply only to default owner (PA_OWNER_REF ?? yeisme)', async () => {
    process.env.PA_OWNER_REF = 'yeisme';
    process.env.LARES_FEISHU_APP_ID = 'cli_env_only';
    process.env.LARES_FEISHU_APP_SECRET = 'sec_env_only_secret';
    process.env.LARES_FEISHU_CHAT_ID = 'oc_env_chat';

    const control = new ControlPlane();
    const svc = channelsFor(control);
    const defView = svc.getSettings('yeisme');
    expect(defView.channels.feishu.app_secret_set).toBe(true);
    expect(defView.channels.feishu.app_secret_source).toBe('env');
    expect(defView.channels.feishu.ready).toBe(true);

    const otherView = svc.getSettings('non-default-owner');
    expect(otherView.channels.feishu.app_id).toBe('');
    expect(otherView.channels.feishu.app_id_set).toBe(false);
    expect(otherView.channels.feishu.app_secret_set).toBe(false);
    expect(otherView.channels.feishu.app_secret_source).toBe('none');
    expect(otherView.channels.feishu.default_chat_id).toBe('');
    expect(otherView.channels.feishu.ready).toBe(false);
    expect(errCode(() => svc.updateSettings('non-default-owner', { channels: { feishu: { enabled: true } } }, 0))).toBe(
      '400:channel_not_configured',
    );
    await expect(svc.testChannel('non-default-owner', 'feishu')).rejects.toMatchObject({ status: 409, code: 'channel_not_configured' });
    control.dispose();
  });

  test('P1-3 monotonic feishu seq survives >2048 eviction & DB restart; unknown receipt never resends after restart', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lares-feishu-seq-`);
    try {
      const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o1.db);
      const c1 = new ControlPlane();
      const s1 = channelsFor(c1);
      s1.dnsLookup = PUBLIC_DNS;
      let sendCount = 0;
      let failUnknown = false;
      s1.testFetch = async (input) => {
        if (String(input).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
        sendCount++;
        if (failUnknown) return new Response('bad gateway', { status: 502 });
        return Response.json({ code: 0, data: { message_id: `om_${sendCount}` } });
      };
      s1.updateSettings(
        OWNER,
        { channels: { feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' } } },
        0,
      );

      // 超过 2048 次分配，序号单调不复用
      for (let i = 0; i < 2100; i++) {
        await channelStore.allocateFeishuSeq(OWNER);
      }
      const seqBeforeRestart = channelStore.currentFeishuSeq(OWNER);
      expect(seqBeforeRestart).toBe(2100);

      // 投递一次返回 502 -> unknown
      failUnknown = true;
      await s1.deliverBrief(OWNER, { brief_ref: 'brief_unk', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      expect(sendCount).toBe(1);
      expect(channelStore.currentFeishuSeq(OWNER)).toBe(2101);
      await channelStore.settle();
      c1.dispose();
      await o1.close();

      // 重启恢复
      channelStore.reset();
      const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o2.db);
      const c2 = new ControlPlane();
      const s2 = channelsFor(c2);
      s2.dnsLookup = PUBLIC_DNS;
      let postRestartSends = 0;
      s2.testFetch = async (input) => {
        if (String(input).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
        postRestartSends++;
        return Response.json({ code: 0, data: { message_id: 'om_after' } });
      };

      // 重启后序号不回退
      expect(channelStore.currentFeishuSeq(OWNER)).toBeGreaterThanOrEqual(2101);
      const nextSeq = await channelStore.allocateFeishuSeq(OWNER);
      expect(nextSeq).toBeGreaterThan(2101);

      // 重启后同一 unknown 回执只对账不重发
      const res = await s2.deliverBrief(OWNER, { brief_ref: 'brief_unk', day: '2026-11-14', counts: { open_todos: 1, approvals_pending: 0, overdue: 0, needs_you: 0 } });
      expect(postRestartSends).toBe(0);
      expect(res.find((r) => r.channel === 'feishu')).toMatchObject({ status: 'unknown', reconcile_required: true });
      c2.dispose();
      await o2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('P1-4 suppressed/skipped deliveries populate Brief.delivery while Brief.channels only counts sent', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    svc.updateSettings(
      OWNER,
      {
        quiet_hours: { enabled: true, start_hour: 0, end_hour: 23, timezone: 'UTC', bypass_quiet_for_urgent: true },
        channels: {
          feishu: { enabled: true, app_id: 'a', app_secret: 'sec_123456789', default_chat_id: 'oc_1', base_url: 'https://feishu.test' },
          webhook: { enabled: true, url: 'https://hook.test/events' },
        },
      },
      0,
    );
    svc.now = () => new Date('2026-11-14T12:00:00Z');
    const st = stewardFor(control);
    st.now = () => new Date('2026-11-14T12:00:00Z');

    const brief = await st.generateBrief(OWNER, 'manual');
    await svc.flush();
    const savedBrief = st.briefs(OWNER, 1)[0]!;
    expect(savedBrief.brief_ref).toBe(brief.brief_ref);
    expect(savedBrief.channels).toEqual(['chat']);
    expect(savedBrief.delivery).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'feishu', status: 'suppressed', reason: 'quiet_hours' }),
        expect.objectContaining({ channel: 'webhook', status: 'suppressed', reason: 'quiet_hours' }),
      ]),
    );
    control.dispose();
  });

  test('P1-6 per-owner attach window preserves quiet owners even with >500 noisy deliveries from another owner', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lares-attach-owner-`);
    try {
      const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o1.db);
      // 先给 ownerB 写 3 条较早回执
      for (let i = 0; i < 3; i++) {
        channelStore.appendDelivery({
          delivery_id: `dlv_b_${i}`,
          owner_ref: 'owner-b',
          channel: 'webhook',
          event_type: 'channel.test',
          status: 'sent',
          created_at: new Date(1_700_000_000_000 + i * 1000).toISOString(),
        });
      }
      // 再给 ownerA 写 550 条更新噪声回执（超过旧全局 500 上限）
      for (let i = 0; i < 550; i++) {
        channelStore.appendDelivery({
          delivery_id: `dlv_a_${i}`,
          owner_ref: 'owner-a',
          channel: 'webhook',
          event_type: 'channel.test',
          status: 'sent',
          created_at: new Date(1_700_001_000_000 + i * 1000).toISOString(),
        });
      }
      await channelStore.settle();
      await o1.close();

      channelStore.reset();
      const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o2.db);
      expect(channelStore.listDeliveries('owner-b', 10)).toHaveLength(3);
      expect(channelStore.listDeliveries('owner-a', 200)).toHaveLength(200);
      await o2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('P1-7 queue overflow never drops settings writes even with 257+ rapid settings writes', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lares-overflow-settings-`);
    try {
      const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o1.db);
      // 快速连续写入 270 次 settings（超过 MAX_PENDING_PER_OWNER=256）并混入 delivery
      for (let i = 1; i <= 270; i++) {
        channelStore.putSettings(OWNER, { revision: i, marker: `rev_${i}` });
        channelStore.appendDelivery({
          delivery_id: `dlv_mix_${i}`,
          owner_ref: OWNER,
          channel: 'in_app',
          event_type: 'channel.test',
          status: 'sent',
          created_at: new Date(1_700_000_000_000 + i * 10).toISOString(),
        });
      }
      await channelStore.settle();
      expect(channelStore.droppedDeliveryCount(OWNER)).toBeGreaterThan(0);
      expect(channelStore.deliveriesFor(OWNER).length).toBe(200);
      await o1.close();

      channelStore.reset();
      const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o2.db);
      expect(channelStore.getSettings<{ revision: number; marker: string }>(OWNER)).toEqual({
        revision: 270,
        marker: 'rev_270',
      });
      await o2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
