import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer } from '../src/core.js';

const priorAsyncWorker = process.env.PA_ASYNC_WORKER;
process.env.PA_ASYNC_WORKER = 'true';
const server = createServer(createSeededControlPlane(undefined, 'alice'), 0);
const call = (path: string, init: RequestInit = {}) => fetch(`http://localhost:${server.port}${path}`, {
  ...init,
  headers: { 'x-user-ref': 'alice', 'content-type': 'application/json', ...(init.headers ?? {}) },
});

afterAll(() => {
  server.stop();
  if (priorAsyncWorker === undefined) delete process.env.PA_ASYNC_WORKER;
  else process.env.PA_ASYNC_WORKER = priorAsyncWorker;
});

test('capabilities advertises async lanes, queue fairness, projection cache, and limits', async () => {
  const response = await call('/v1/capabilities');
  expect(response.status).toBe(200);
  const body = await response.json() as { projection_version: string; features: Record<string, boolean>; limits: Record<string, number> };
  expect(body.projection_version).toMatch(/^capabilities:v\d+$/);
  expect(body.features.async_dispatch).toBe(true);
  expect(body.features.queue_fairness).toBe(false);
  expect(body.features.interaction_lanes).toBe(true);
  expect(body.features.projection_cache).toBe(true);
  expect(body.limits.max_queue_items).toBeGreaterThan(0);
  expect(body.limits.max_queue_depth).toBeGreaterThan(0);
  expect(body.limits.projection_cache_ttl_ms).toBeGreaterThan(0);
});

test('GET projections provide stable ETag and honor If-None-Match', async () => {
  const first = await call('/v1/queue');
  expect(first.status).toBe(200);
  const etag = first.headers.get('etag');
  expect(etag).toBeTruthy();
  const body = await first.json() as { projection_version: string; items: unknown[] };
  expect(body.projection_version).toMatch(/^queue:v\d+$/);
  expect(Array.isArray(body.items)).toBe(true);
  const cached = await call('/v1/queue', { headers: { 'if-none-match': etag! } });
  expect(cached.status).toBe(304);
  expect(cached.headers.get('etag')).toBe(etag);
});

test('queue and bot/team status never fabricate running', async () => {
  const control = createSeededControlPlane(undefined, 'alice');
  control.store.runs.clear();
  const empty = createServer(control, 0);
  const emptyCall = (path: string) => fetch(`http://localhost:${empty.port}${path}`, { headers: { 'x-user-ref': 'alice' } });
  try {
    const queue = await (await emptyCall('/v1/queue')).json() as { items: { status: string }[] };
    expect(queue.items).toEqual([]);
    const bot = await (await emptyCall('/v1/bot-chats/bot_hermes_steward/status')).json() as { status: string; projection_version: string };
    expect(bot.status).toBe('idle');
    expect(bot.projection_version).toMatch(/^bot-chat-status:bot_hermes_steward:v\d+$/);
    const team = await (await emptyCall('/v1/agent-teams/team_daily_steward/status')).json() as { status: string; projection_version: string };
    expect(team.status).toBe('idle');
    expect(team.projection_version).toMatch(/^agent-team-status:team_daily_steward:v\d+$/);
  } finally {
    empty.stop();
  }
});
