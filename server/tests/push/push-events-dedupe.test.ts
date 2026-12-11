import { createECDH } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../../src/core.js';
import { channelsFor } from '../../src/channels/service.js';
import { channelStore } from '../../src/channels/store.js';
import { pushStore } from '../../src/push/store.js';
import { payloadForEvent, pushSender } from '../../src/push/sender.js';
import { b64u } from '../../src/push/webpush.js';
import { decrypt } from './helpers.js';

const OWNER = 'push-dedupe-owner';
const ENV = ['NODE_ENV', 'PA_AUTH_MODE', 'PA_PUSH_ENABLED'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

let fake: ReturnType<typeof Bun.serve>;
let received: Array<{ payload: Record<string, string> }> = [];
const ua = createECDH('prime256v1');
const authSecret = Buffer.alloc(16, 5);

beforeEach(() => {
  ua.generateKeys();
  received = [];
  channelStore.reset();
  pushStore.reset();
  pushSender.clearDedupe();
  pushSender.now = () => Date.now();
  process.env.NODE_ENV = 'test';
  process.env.PA_AUTH_MODE = 'dev_owner';
  process.env.PA_PUSH_ENABLED = '1';

  fake = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (req) => {
      const body = Buffer.from(await req.arrayBuffer());
      const payload = JSON.parse(decrypt(body, ua.getPrivateKey(), ua.getPublicKey(), authSecret).toString());
      received.push({ payload });
      return new Response(null, { status: 201 });
    },
  });

  pushStore.upsert({
    endpoint: `http://127.0.0.1:${fake.port}/push/sub1`,
    owner_ref: OWNER,
    p256dh: b64u(ua.getPublicKey()),
    auth: b64u(authSecret),
  });
});

afterEach(() => {
  fake.stop(true);
  channelStore.reset();
  pushStore.reset();
  pushSender.clearDedupe();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('Push event mapping, approval per-ref tag, shouldSend-before-write & isolation', () => {
  test('payloadForEvent maps silent_push, connector threads, unknown runs, steward events, and per-ref approval tag', () => {
    expect(
      payloadForEvent({
        event_type: 'chat.message_posted',
        aggregate_ref: 'bot_1',
        correlation: { owner_ref: OWNER },
        data: { author_kind: 'bot', thread_kind: 'bot', silent_push: true },
      }),
    ).toBeNull();

    expect(
      payloadForEvent({
        event_type: 'chat.message_posted',
        aggregate_ref: 'cn_1',
        correlation: { owner_ref: OWNER },
        data: { author_kind: 'bot', thread_kind: 'connector' },
      }),
    ).toMatchObject({ url: '#/bots/connector/cn_1', tag: 'chat:cn_1' });

    expect(
      payloadForEvent({
        event_type: 'approval.created',
        aggregate_ref: 'ap_unique_1',
        correlation: { owner_ref: OWNER },
        data: {},
      }),
    ).toMatchObject({ tag: 'approval:ap_unique_1' });

    expect(
      payloadForEvent({
        event_type: 'run.status_changed',
        aggregate_ref: 'run_unk',
        correlation: { owner_ref: OWNER, run_ref: 'run_unk' },
        data: { status: 'unknown' },
      }),
    ).toMatchObject({ title: '有运行需要你核对', tag: 'run:run_unk' });

    expect(
      payloadForEvent({
        event_type: 'steward.brief_delivered',
        aggregate_ref: 'brief_1',
        correlation: { owner_ref: OWNER, bot_ref: 'bot_steward' },
        data: { day: '2026-11-14', bot_ref: 'bot_steward' },
      }),
    ).toMatchObject({ title: '今日晨报已送达', url: '#/bots/bot/bot_steward', tag: 'steward:brief:2026-11-14' });
  });

  test('P0 two distinct approval.created events within 30s push BOTH; same ref within 30s dedupes', async () => {
    const control = new ControlPlane();
    const server = createServer(control, 0, '127.0.0.1');
    try {
      control.store.emit('approval.created', 'ap_1', { owner_ref: OWNER }, {});
      control.store.emit('approval.created', 'ap_2', { owner_ref: OWNER }, {});
      control.store.emit('approval.created', 'ap_1', { owner_ref: OWNER }, {}); // 同一 ref 在 30s 内重复
      await pushSender.flush();
      expect(received.map((r) => r.payload.tag).sort()).toEqual(['approval:ap_1', 'approval:ap_2']);
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('deduplicates repeated event_id and dedupe_key', async () => {
    const control = new ControlPlane();
    const server = createServer(control, 0, '127.0.0.1');
    try {
      const evt = {
        event_id: 'evt_dup_1',
        event_type: 'approval.created',
        aggregate_ref: 'ap_ev_1',
        correlation: { owner_ref: OWNER },
        data: {},
      };
      pushSender.handleEvent(evt);
      pushSender.handleEvent(evt);
      await pushSender.flush();
      expect(received).toHaveLength(1);

      control.store.emit('steward.nudge_sent', 'n1', { owner_ref: OWNER }, { dedupe_key: 'nudge:2026-11-14' });
      control.store.emit('steward.nudge_sent', 'n2', { owner_ref: OWNER }, { dedupe_key: 'nudge:2026-11-14' });
      await pushSender.flush();
      expect(received).toHaveLength(2);
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('P1 shouldSend-before-write: event blocked by quiet hours or kill switch is NOT swallowed on replay + killSwitch leaves audit', async () => {
    const control = new ControlPlane();
    const svc = channelsFor(control);
    svc.now = () => new Date('2026-11-14T23:30:00Z');
    const server = createServer(control, 0, '127.0.0.1');

    try {
      // 1. 免打扰期间发送非紧急消息 -> 被拦截并记录，不写入去重/限流表
      svc.updateSettings(
        OWNER,
        { quiet_hours: { enabled: true, start_hour: 22, end_hour: 7, timezone: 'UTC', bypass_quiet_for_urgent: true } },
        0,
      );
      const blockedEvt = {
        event_id: 'evt_quiet_replay',
        event_type: 'chat.message_posted',
        aggregate_ref: 'bot_q',
        correlation: { owner_ref: OWNER },
        data: { author_kind: 'bot', thread_kind: 'bot' },
      };
      // 直接触发该 store 的订阅者（走 per-store policy）
      for (const sub of control.store.subscribers) sub(blockedEvt as never);
      await pushSender.flush();
      expect(received).toHaveLength(0);
      expect(svc.store.listDeliveries(OWNER, 5)[0]).toMatchObject({
        channel: 'web_push',
        status: 'skipped',
        reason: 'quiet_hours',
      });

      // 免打扰结束（同一 5 分钟窗口内重放同一 event_id / 同 tag）-> 不得被永久吞掉，应成功发送
      svc.now = () => new Date('2026-11-14T08:00:00Z');
      for (const sub of control.store.subscribers) sub(blockedEvt as never);
      await pushSender.flush();
      expect(received).toHaveLength(1);

      // 2. Kill-switch 拦截也要留审计记录，且关闭后同 tag 新事件在窗口内仍可发
      control.store.killSwitches.notification = true;
      control.store.emit('approval.created', 'ap_ks', { owner_ref: OWNER }, {});
      await pushSender.flush();
      expect(received).toHaveLength(1);
      expect(svc.store.listDeliveries(OWNER, 5)[0]).toMatchObject({
        channel: 'web_push',
        status: 'skipped',
        reason: 'notification_kill_switch',
      });

      control.store.killSwitches.notification = false;
      control.store.emit('approval.created', 'ap_ks', { owner_ref: OWNER }, {});
      await pushSender.flush();
      expect(received).toHaveLength(2);
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('P0 per-ControlPlane policy isolation: second ControlPlane does not overwrite first ControlPlane killSwitch policy', async () => {
    const c1 = new ControlPlane();
    const c2 = new ControlPlane();
    const s1 = createServer(c1, 0, '127.0.0.1');
    const s2 = createServer(c2, 0, '127.0.0.1');
    try {
      // 只拉下 c2 的熔断开关，c1 保持开启——验证创建 s2 没有覆盖 s1 的策略闭包
      c2.store.killSwitches.notification = true;
      c1.store.emit('approval.created', 'ap_c1', { owner_ref: OWNER }, {});
      c2.store.emit('approval.created', 'ap_c2', { owner_ref: OWNER }, {});
      await pushSender.flush();
      expect(received.map((r) => r.payload.tag)).toEqual(['approval:ap_c1']);
    } finally {
      s1.stop(true);
      s2.stop(true);
      c1.dispose();
      c2.dispose();
    }
  });
});
