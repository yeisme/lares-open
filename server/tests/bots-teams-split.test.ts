import { afterAll, beforeAll, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createSeededControlPlane, createServer} from '../src/core.js';

/**
 * Bots / Teams 拆分兼容性证据：搬迁前录制 /v1/agent-teams、/v1/bots、/v1/bot-chats 的
 * 状态码与 JSON 键形状（值只保留类型），搬迁后逐一比对，保证线缆不变。
 * 首次运行（fixture 不存在）时写入 fixture。
 */
const FIXTURE = join(import.meta.dir, 'fixtures/bots-teams-split.routes.json');

type Shape = string | Shape[] | {[k: string]: Shape};
function shape(value: unknown, depth = 0): Shape {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [shape(value[0], depth + 1)] : [];
  if (typeof value === 'object' && depth < 6) {
    const out: Record<string, Shape> = {};
    for (const k of Object.keys(value as object).sort()) out[k] = shape((value as Record<string, unknown>)[k], depth + 1);
    return out;
  }
  return typeof value;
}

test('bots/teams routes keep status codes and JSON key shapes', async () => {
  const server = createServer(createSeededControlPlane(undefined, 'alice'), 0);
  const record: Array<{call: string; status: number; body: Shape}> = [];
  const c = async (method: string, path: string, init: {body?: unknown; headers?: Record<string, string>} = {}) => {
    const res = await fetch('http://localhost:' + server.port + path, {
      method,
      headers: {'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.headers ?? {})},
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    record.push({call: `${method} ${path}`.replace(/(bot|team)_[0-9a-f]{16,}/g, '$1_<new>'), status: res.status, body: shape(parsed)});
    return parsed as Record<string, any>;
  };
  try {
    const T = 'team_daily_steward';
    await c('GET', '/v1/teams/playbooks');
    await c('GET', '/v1/agent-teams/playbooks');
    await c('GET', '/v1/agent-teams');
    const created = await c('POST', '/v1/agent-teams', {headers: {'Idempotency-Key': 'split1'}, body: {display_name: '拆分队', lead_bot_ref: 'bot_pinax_archivist'}});
    await c('POST', '/v1/agent-teams', {headers: {'Idempotency-Key': 'split1'}, body: {display_name: '拆分队', lead_bot_ref: 'bot_pinax_archivist'}});
    const newTeam = created.team_ref ?? 'missing';
    await c('GET', `/v1/agent-teams/${newTeam}`);
    await c('GET', '/v1/agent-teams/team_missing');
    await c('PATCH', `/v1/agent-teams/${newTeam}`, {headers: {'If-Match': '9'}, body: {purpose: 'x'}});
    await c('PATCH', `/v1/agent-teams/${newTeam}`, {headers: {'If-Match': '1'}, body: {purpose: '拆分验证'}});
    await c('POST', `/v1/agent-teams/${newTeam}/members`, {body: {member_ref: 'bot_research_lead', kind: 'bot'}});
    await c('DELETE', `/v1/agent-teams/${newTeam}/members/bot_research_lead`);
    await c('DELETE', `/v1/agent-teams/${newTeam}/members/bot_pinax_archivist`);
    await c('POST', `/v1/agent-teams/${newTeam}/pause`);
    await c('POST', `/v1/agent-teams/${newTeam}/dispatch`, {headers: {'Idempotency-Key': 'split-d0'}, body: {}});
    await c('POST', `/v1/agent-teams/${newTeam}/resume`);
    await c('GET', `/v1/agent-teams/${T}/status`);
    await c('GET', `/v1/agent-teams/${T}/messages?limit=2`);
    await c('POST', `/v1/agent-teams/${T}/messages`, {headers: {'Idempotency-Key': 'split-tm'}, body: {body: '大家好'}});
    await c('POST', `/v1/agent-teams/${T}/messages`, {body: {body: 'x'}});
    await c('POST', `/v1/agent-teams/${T}/dispatch`, {headers: {'Idempotency-Key': 'split-d1'}, body: {brief: '拆分验证'}});
    await c('POST', `/v1/agent-teams/${T}/dispatch`, {headers: {'Idempotency-Key': 'split-d1'}, body: {brief: '拆分验证'}});

    await c('POST', '/v1/bots', {body: {display_name: 'a', job: 'inbox'}});
    const bot = await c('POST', '/v1/bots', {headers: {'Idempotency-Key': 'split-b'}, body: {display_name: '拆分管家', job: 'inbox'}});
    const B = bot.bot?.bot_ref ?? 'missing';
    await c('PATCH', `/v1/bots/${B}`, {headers: {'If-Match': '7'}, body: {display_name: 'x'}});
    await c('PATCH', `/v1/bots/${B}`, {headers: {'If-Match': '1'}, body: {display_name: '新管家'}});
    await c('GET', '/v1/bot-chats/bot_hermes_steward/status');
    await c('GET', '/v1/bot-chats/bot_missing/status');
    const sent = await c('POST', '/v1/bot-chats/bot_hermes_steward/messages', {headers: {'Idempotency-Key': 'split-bm'}, body: {body: '今天安排'}});
    await c('GET', '/v1/bot-chats/bot_hermes_steward/messages?limit=3');
    await c('GET', '/v1/bot-chats/bot_hermes_steward/commands');
    await c('POST', '/v1/bot-chats/bot_hermes_steward/fork', {headers: {'Idempotency-Key': 'split-f'}, body: {from_message_ref: sent.message?.message_ref}});
    await c('GET', '/v1/bot-chats/connector:conn_missing/messages');
  } finally {
    server.stop();
  }

  if (!existsSync(FIXTURE)) {
    writeFileSync(FIXTURE, JSON.stringify(record, null, 2) + '\n');
    console.log(`recorded ${record.length} calls → ${FIXTURE}`);
  }
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8')) as typeof record;
  expect(record.map((r) => r.call)).toEqual(expected.map((r) => r.call));
  for (let i = 0; i < expected.length; i++) {
    expect({call: record[i]!.call, status: record[i]!.status}).toEqual({call: expected[i]!.call, status: expected[i]!.status});
    expect(record[i]!.body).toEqual(expected[i]!.body);
  }
});
