import {describe, expect, test} from 'bun:test';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ControlPlaneApiError, createSeededControlPlane, FakeHermesAdapter} from '../src/core.js';
import {probeHermesGateway, probeOpenClaw, todoFromInbound} from '../src/connectors.js';

const owner = 'yeisme';
const fresh = (fake = true) => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  control.artifacts.stepDelayMs = null;
  control.fakeConnectors = fake;
  return control;
};
const errCode = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return `${(err as ControlPlaneApiError).status}:${(err as ControlPlaneApiError).code}:${(err as ControlPlaneApiError).recovery}`;
  }
  return 'no_error';
};
const home = (state?: unknown) => {
  const dir = mkdtempSync(join(tmpdir(), 'pa-hermes-'));
  if (state !== undefined) writeFileSync(join(dir, 'gateway_state.json'), typeof state === 'string' ? state : JSON.stringify(state));
  return dir;
};

describe('assistant.connector.v1', () => {
  test('missing or unreadable Hermes state is unknown, never guessed', () => {
    for (const dir of [home(), home('{not json')]) {
      const [feishu] = probeHermesGateway(dir);
      expect(feishu).toMatchObject({connector_ref: 'cn_hermes_feishu', state: 'unknown', setup_hint: 'hermes gateway setup'});
      expect(feishu.capabilities).toEqual({inbound: false, send: false, todo_sync: false});
    }
  });

  test('Hermes platforms map to connectors; a dead gateway cannot claim connected', () => {
    const items = probeHermesGateway(home({
      pid: process.pid,
      platforms: {feishu: {state: 'disconnected', error_message: 'app secret missing'}, slack: {state: 'connected'}, api_server: {state: 'connected'}},
    }));
    expect(items.map((i) => i.connector_ref).sort()).toEqual(['cn_hermes_feishu', 'cn_hermes_slack']);
    expect(items.find((i) => i.platform === 'feishu')!.state).toBe('disconnected');
    expect(items.find((i) => i.platform === 'slack')!.capabilities.send).toBe(true);
    const dead = probeHermesGateway(home({pid: 999999999, platforms: {feishu: {state: 'connected'}}}));
    expect(dead[0].state).toBe('unknown');
  });

  test('OpenClaw without its binary is not_installed with no capabilities', () => {
    const c = probeOpenClaw('definitely-not-openclaw-bin');
    expect(c).toMatchObject({connector_ref: 'cn_openclaw', state: 'not_installed'});
    expect(c.capabilities.send).toBe(false);
  });

  test('inbound todo prefix parser', () => {
    expect(todoFromInbound('待办：周五交报告')).toBe('周五交报告');
    expect(todoFromInbound('TODO: ship it')).toBe('ship it');
    expect(todoFromInbound('周五交报告')).toBeUndefined();
  });

  test('fake connector is listed only in fake mode', () => {
    expect(fresh(true).listConnectors(owner)[0].connector_ref).toBe('cn_fake_feishu');
    expect(fresh(false).listConnectors(owner).some((c) => c.driver === 'fake')).toBe(false);
  });

  test('real drivers refuse test messages with owner authorization recovery', async () => {
    const c = fresh();
    expect(await errCode(() => c.connectorTestMessage(owner, 'cn_openclaw', {}, 'k'))).toBe('403:permission_denied:owner_authorization_required');
    expect(await errCode(() => c.connectorTestMessage(owner, 'cn_nope', {}, 'k'))).toBe('404:not_found:inspect_status');
  });

  test('fake test message and inbound todo sync, idempotent', async () => {
    const c = fresh();
    c.listConnectors(owner);
    const sent = c.connectorTestMessage(owner, 'cn_fake_feishu', {body: '你好'}, 't1');
    expect(sent.message.thread).toEqual({kind: 'connector', ref: 'cn_fake_feishu'});
    const inbound = c.simulateConnectorInbound(owner, 'cn_fake_feishu', {body: '待办：订周会会议室', author: '小林'}, 'i1');
    expect(inbound.todo).toMatchObject({title: '订周会会议室', source: 'connector', connector_ref: 'cn_fake_feishu'});
    const again = c.simulateConnectorInbound(owner, 'cn_fake_feishu', {body: '待办：订周会会议室'}, 'i1');
    expect(again.replayed).toBe(true);
    expect(c.todos.list(owner).filter((t) => t.title === '订周会会议室').length).toBe(1);
    const plain = c.simulateConnectorInbound(owner, 'cn_fake_feishu', {body: '收到'}, 'i2');
    expect(plain.todo).toBeUndefined();
    const {messages} = c.listConnectorMessages(owner, 'cn_fake_feishu');
    expect(messages.map((m) => m.author.kind)).toContain('external');
    expect(messages.at(-1)!.body).toBe('收到');
  });

  test('connector threads are per owner', () => {
    const c = fresh();
    c.listConnectors(owner);
    c.simulateConnectorInbound(owner, 'cn_fake_feishu', {body: '只给 yeisme'}, 'o1');
    expect(c.listConnectorMessages('stranger', 'cn_fake_feishu').messages).toEqual([]);
  });
});
