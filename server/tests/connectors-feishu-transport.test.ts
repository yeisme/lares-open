import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { ControlPlane, createServer } from '../src/core.js';
import { channelsFor } from '../src/channels/service.js';
import { attachChannelDb, channelStore } from '../src/channels/store.js';
import { openDualModeAssistantDb } from '../src/db/client.js';
import {
  assertFeishuBaseUrl,
  createFeishuOpenApiTransport,
  inferReceiveIdType,
} from '../src/connectors-office/feishu-transport.js';

const OWNER = 'feishu-transport-owner';
const OTHER = 'feishu-other-owner';
const PUBLIC_DNS = async () => [{ address: '93.184.216.34', family: 4 }];
const ENV = [
  'NODE_ENV',
  'PA_AUTH_MODE',
  'PA_OWNER_REF',
  'PA_FEISHU_APP_ID',
  'PA_FEISHU_APP_SECRET',
  'PA_FEISHU_CHAT_ID',
  'LARES_FEISHU_APP_ID',
  'LARES_FEISHU_APP_SECRET',
  'LARES_FEISHU_CHAT_ID',
  'LARES_CHANNEL_ALLOW_PRIVATE_EGRESS',
];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

beforeEach(() => {
  channelStore.reset();
  for (const k of ENV) delete process.env[k];
  process.env.NODE_ENV = 'test';
  process.env.PA_AUTH_MODE = 'dev_owner';
});

afterEach(() => {
  channelStore.reset();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Feishu OpenAPI outbound transport', () => {
  test('infers receive_id_type from recipient id prefix', () => {
    expect(inferReceiveIdType('oc_group_1')).toBe('chat_id');
    expect(inferReceiveIdType('ou_user_1')).toBe('open_id');
    expect(inferReceiveIdType('on_union_1')).toBe('union_id');
    expect(inferReceiveIdType('alice@example.com')).toBe('email');
  });

  test('caches tenant_access_token, handles task & calendar actions, and never leaks secrets', async () => {
    let authCalls = 0;
    let nowMs = 1_700_000_000_000;
    const seen: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];

    const transport = createFeishuOpenApiTransport({
      resolveCredentials: () => ({
        app_id: 'cli_live',
        app_secret: 'sec_super_secret_987',
        user_access_token: 'u_tok_secret_654',
        base_url: 'https://feishu.mock',
      }),
      lookupFn: PUBLIC_DNS,
      now: () => nowMs,
      testFetch: async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seen.push({ url, auth: headers.get('authorization'), body });
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          authCalls++;
          return Response.json({ code: 0, tenant_access_token: `tat_${authCalls}`, expire: 120 });
        }
        if (url.includes('/im/v1/messages')) return Response.json({ code: 0, data: { message_id: 'om_123' } });
        if (url.includes('/task/v2/tasks')) return Response.json({ code: 0, data: { task: { guid: 'tsk_1' } } });
        if (url.includes('/calendar/v4/calendars/primary/events')) return Response.json({ code: 0, data: { event: { event_id: 'evt_1' } } });
        return new Response('bad', { status: 400 });
      },
    });

    const m1 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'ou_alice', text: 'hi' } });
    expect(m1).toEqual({ kind: 'ok', provider_message_id: 'om_123' });
    expect(seen.at(-1)?.url).toContain('receive_id_type=open_id');
    expect(seen.at(-1)?.auth).toBe('Bearer tat_1');

    const m2 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_room', text: 'hello' } });
    expect(m2).toEqual({ kind: 'ok', provider_message_id: 'om_123' });
    expect(authCalls).toBe(1);

    nowMs += 65_000;
    await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_room', text: 'refresh' } });
    expect(authCalls).toBe(2);
    expect(seen.at(-1)?.auth).toBe('Bearer tat_2');

    const t = await transport({ action: 'createTask', identity: 'user_identity', payload: { summary: '交周报', due_at: '2026-11-15T10:00:00Z' } });
    expect(t).toEqual({ kind: 'ok', provider_message_id: 'tsk_1' });
    expect(seen.at(-1)?.auth).toBe('Bearer u_tok_secret_654');

    const cal = await transport({
      action: 'createCalendarEvent',
      identity: 'user_identity',
      payload: { summary: '评审', starts_at: '2026-11-15T10:00:00Z', ends_at: '2026-11-15T11:00:00Z' },
    });
    expect(cal).toEqual({ kind: 'ok', provider_message_id: 'evt_1' });
  });

  test('maps 4xx to non-retryable error without leaking secrets, network error / 5xx to timeout, and forbids loopback in production', async () => {
    expect(() => assertFeishuBaseUrl('http://127.0.0.1:8080', { production: true })).toThrow('feishu_base_url_loopback_forbidden');
    expect(() => assertFeishuBaseUrl('http://[::1]:8080', { production: true })).toThrow('feishu_base_url_loopback_forbidden');
    expect(() => assertFeishuBaseUrl('http://[::ffff:127.0.0.1]:8080', { production: true })).toThrow('feishu_base_url_loopback_forbidden');

    let mode: '400' | '502' | 'throw' = '400';
    const transport = createFeishuOpenApiTransport({
      resolveCredentials: () => ({ app_id: 'cli_a', app_secret: 'sec_leak_guard', base_url: 'https://feishu.mock' }),
      lookupFn: PUBLIC_DNS,
      testFetch: async (input) => {
        if (String(input).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tat_x', expire: 7200 });
        if (mode === 'throw') throw new Error('ECONNRESET sec_leak_guard');
        if (mode === '502') return new Response('bad gateway', { status: 502 });
        return Response.json({ code: 230001, msg: 'invalid chat_id' }, { status: 400 });
      },
    });
    const errRes = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_bad', text: 'hi' } });
    expect(errRes).toEqual({ kind: 'error', retryable: false, detail: 'feishu_api_230001' });
    expect(JSON.stringify(errRes)).not.toContain('sec_leak_guard');

    mode = '502';
    expect(await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_bad', text: 'hi' } })).toEqual({ kind: 'timeout' });

    mode = 'throw';
    expect(await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_bad', text: 'hi' } })).toEqual({ kind: 'timeout' });
  });

  test('HTTP /v1/connectors/feishu/outbound wiring, dry_run, idempotency, 5xx -> 202 unknown, and per-owner credential isolation', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.dnsLookup = PUBLIC_DNS;
    let apiMode: 'ok' | '502' = 'ok';
    let outboundCalls = 0;

    svc.testFetch = async (input) => {
      const url = String(input);
      if (url.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tat_live', expire: 7200 });
      outboundCalls++;
      if (apiMode === '502') return new Response('gateway timeout', { status: 502 });
      return Response.json({ code: 0, data: { message_id: 'om_http_1' } });
    };

    const server = createServer(control, 0, '127.0.0.1');
    const call = (path: string, init: RequestInit = {}, user = OWNER) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        ...init,
        headers: { 'x-user-ref': user, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    try {
      expect(
        (
          await call('/v1/connectors/feishu/outbound', {
            method: 'POST',
            body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'hi' }),
          })
        ).status,
      ).toBe(400);

      expect(
        (
          await call('/v1/connectors/feishu/outbound', {
            method: 'POST',
            headers: { 'idempotency-key': 'out_unconf' },
            body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'hi' }),
          })
        ).status,
      ).toBe(503);

      const dryRes = await call('/v1/connectors/feishu/outbound', {
        method: 'POST',
        headers: { 'idempotency-key': 'out_dry' },
        body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'hi', dry_run: true }),
      });
      expect(dryRes.status).toBe(200);
      expect(((await dryRes.json()) as { status: string }).status).toBe('dry_run');

      // 只给 OWNER 配飞书凭据
      await call('/v1/channels/settings', {
        method: 'PUT',
        body: JSON.stringify({
          expected_revision: 0,
          channels: {
            feishu: {
              enabled: true,
              app_id: 'cli_wired',
              app_secret: 'sec_wired_xyz_123',
              default_chat_id: 'oc_1',
              base_url: 'https://feishu.mock',
            },
          },
        }),
      });

      // P0 隔离：OTHER（非默认 owner）绝不能读到 OWNER 的飞书凭据状态或用其发消息
      const otherGet = await (await call('/v1/channels/settings', {}, OTHER)).json() as {
        settings: { channels: { feishu: { app_secret_set: boolean; ready: boolean } } };
      };
      expect(otherGet.settings.channels.feishu.app_secret_set).toBe(false);
      expect(otherGet.settings.channels.feishu.ready).toBe(false);
      expect(
        (
          await call(
            '/v1/connectors/feishu/outbound',
            {
              method: 'POST',
              headers: { 'idempotency-key': 'other_denied' },
              body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'should fail' }),
            },
            OTHER,
          )
        ).status,
      ).toBe(503);

      const send1 = await call('/v1/connectors/feishu/outbound', {
        method: 'POST',
        headers: { 'idempotency-key': 'out_live_1' },
        body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: '已发送' }),
      });
      expect(send1.status).toBe(200);
      expect(((await send1.json()) as { status: string }).status).toBe('sent');

      const replay = await call('/v1/connectors/feishu/outbound', {
        method: 'POST',
        headers: { 'idempotency-key': 'out_live_1' },
        body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: '已发送' }),
      });
      expect(replay.status).toBe(200);
      expect(outboundCalls).toBe(1);

      expect(
        (
          await call('/v1/connectors/feishu/outbound', {
            method: 'POST',
            headers: { 'idempotency-key': 'out_live_1' },
            body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'changed' }),
          })
        ).status,
      ).toBe(409);

      apiMode = '502';
      const unk = await call('/v1/connectors/feishu/outbound', {
        method: 'POST',
        headers: { 'idempotency-key': 'out_unk_1' },
        body: JSON.stringify({ action: 'sendMessage', chat_id: 'oc_1', text: 'timeout check' }),
      });
      expect(unk.status).toBe(202);
      expect(await unk.json()).toMatchObject({ status: 'unknown', reconcile_required: true });
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('P0-2 SSRF: Feishu transport rejects domains resolving to 127.0.0.1 / 10.x or failing DNS, and ignores LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1 in production', async () => {
    let fetchCalls = 0;
    let resolvedAddrs: Array<{ address: string; family: number }> = [{ address: '127.0.0.1', family: 4 }];
    let shouldThrowDns = false;

    const transport = createFeishuOpenApiTransport({
      resolveCredentials: () => ({ app_id: 'cli_a', app_secret: 'sec_a', base_url: 'https://evil-feishu.example' }),
      lookupFn: async () => {
        if (shouldThrowDns) throw new Error('ENOTFOUND');
        return resolvedAddrs;
      },
      testFetch: async () => {
        fetchCalls++;
        return Response.json({ code: 0, tenant_access_token: 't', expire: 7200 });
      },
    });

    // 1. 解析到 127.0.0.1 被拒
    const r1 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_1', text: 'hi' } });
    expect(r1).toEqual({ kind: 'error', retryable: false, detail: 'feishu_base_url_blocked_target' });
    expect(fetchCalls).toBe(0);

    // 2. 多条 A 记录中任一命中 10.x 被拒
    resolvedAddrs = [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.8', family: 4 }];
    const r2 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_1', text: 'hi' } });
    expect(r2).toEqual({ kind: 'error', retryable: false, detail: 'feishu_base_url_blocked_target' });
    expect(fetchCalls).toBe(0);

    // 3. DNS 解析失败 fail-closed
    shouldThrowDns = true;
    const r3 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_1', text: 'hi' } });
    expect(r3).toEqual({ kind: 'error', retryable: false, detail: 'feishu_base_url_dns_failed' });
    expect(fetchCalls).toBe(0);

    // 4. 生产环境下 LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1 被忽略并记 warn
    shouldThrowDns = false;
    resolvedAddrs = [{ address: '10.1.2.3', family: 4 }];
    process.env.NODE_ENV = 'production';
    process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS = '1';
    const warns: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => warns.push(args.map(String).join(' '));
    try {
      const r4 = await transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_1', text: 'hi' } });
      expect(r4).toEqual({ kind: 'error', retryable: false, detail: 'feishu_base_url_loopback_forbidden' });
      expect(fetchCalls).toBe(0);
      expect(warns.some((w) => w.includes('LARES_CHANNEL_ALLOW_PRIVATE_EGRESS'))).toBe(true);
    } finally {
      console.warn = origWarn;
    }
  });

  test('P1-3 unknown receipt on /v1/connectors/feishu/outbound does not resend after DB restart', async () => {
    const dir = mkdtempSync(`${tmpdir()}/lares-feishu-unk-`);
    try {
      const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o1.db);
      const c1 = new ControlPlane();
      const s1 = channelsFor(c1);
      s1.dnsLookup = PUBLIC_DNS;
      let calls1 = 0;
      s1.testFetch = async (input) => {
        if (String(input).includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
        calls1++;
        return new Response('bad gateway', { status: 502 });
      };
      s1.updateSettings(
        OWNER,
        { channels: { feishu: { enabled: true, app_id: 'cli_a', app_secret: 'sec_123456', default_chat_id: 'oc_1', base_url: 'https://feishu.mock' } } },
        0,
      );
      const r1 = await s1.feishuAdapterFor(OWNER).sendOutbound({
        action: 'sendMessage',
        chat_id: 'oc_1',
        text: 'hello',
        idempotency_key: 'feishu_unk_restart_1',
      });
      expect(r1).toMatchObject({ status: 'unknown', reconcile_required: true });
      expect(calls1).toBe(1);
      await channelStore.settle();
      c1.dispose();
      await o1.close();

      channelStore.reset();
      const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
      await attachChannelDb(o2.db);
      const c2 = new ControlPlane();
      const s2 = channelsFor(c2);
      s2.dnsLookup = PUBLIC_DNS;
      let calls2 = 0;
      s2.testFetch = async () => {
        calls2++;
        return Response.json({ code: 0, data: { message_id: 'om_should_not_send' } });
      };
      const r2 = await s2.feishuAdapterFor(OWNER).sendOutbound({
        action: 'sendMessage',
        chat_id: 'oc_1',
        text: 'hello',
        idempotency_key: 'feishu_unk_restart_1',
      });
      expect(r2).toMatchObject({ status: 'unknown', reconcile_required: true });
      expect(calls2).toBe(0);
      c2.dispose();
      await o2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('P1-e pinned resolution is per-call: interleaved calls with different base URLs never cross wires', async () => {
    const http = await import('node:http');
    const hitsA: string[] = [];
    const hitsB: string[] = [];
    const serverA = http.createServer((req, res) => {
      hitsA.push(String(req.headers.host ?? ''));
      if (String(req.url).includes('/auth/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'tat_a', expire: 7200 }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { message_id: 'om_a' } }));
    });
    const serverB = http.createServer((req, res) => {
      hitsB.push(String(req.headers.host ?? ''));
      if (String(req.url).includes('/auth/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'tat_b', expire: 7200 }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { message_id: 'om_b' } }));
    });
    const listen = (srv: import('node:http').Server) => new Promise<number>((resolve) => srv.listen(0, '127.0.0.1', () => resolve((srv.address() as import('node:net').AddressInfo).port)));
    const portA = await listen(serverA);
    const portB = await listen(serverB);

    // 同一个 adapter：凭据在两次调用之间变化（模拟配置变更 / 并发不同 owner），
    // pinned 必须是按调用的，不能是 adapter 级共享可变状态。
    let call = 0;
    const transport = createFeishuOpenApiTransport({
      resolveCredentials: () => {
        call += 1;
        return call === 1
          ? { app_id: 'cli_a', app_secret: 'sec_a_123456', base_url: `http://feishu-a.test:${portA}` }
          : { app_id: 'cli_b', app_secret: 'sec_b_123456', base_url: `http://feishu-b.test:${portB}` };
      },
      lookupFn: async (host: string) => [{ address: '127.0.0.1', family: 4 }],
    });
    process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS = '1';

    try {
      const [ra, rb] = await Promise.all([
        transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_a', text: 'to-a' } }),
        transport({ action: 'sendMessage', identity: 'bot_identity', payload: { chat_id: 'oc_b', text: 'to-b' } }),
      ]);
      expect(ra).toMatchObject({ kind: 'ok' });
      expect(rb).toMatchObject({ kind: 'ok' });
      // A 的请求只到 A（Host 保持 feishu-a.test），B 的只到 B
      expect(hitsA.every((h) => h.startsWith('feishu-a.test'))).toBe(true);
      expect(hitsB.every((h) => h.startsWith('feishu-b.test'))).toBe(true);
      expect(hitsA.length).toBeGreaterThan(0);
      expect(hitsB.length).toBeGreaterThan(0);
    } finally {
      delete process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS;
      await new Promise<void>((r) => serverA.close(() => r()));
      await new Promise<void>((r) => serverB.close(() => r()));
    }
  });
});
