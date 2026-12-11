import { afterEach, beforeEach, expect, test } from 'bun:test';
import { ControlPlane, createServer } from '../../src/core.js';
import { authStore } from '../../src/auth/store.js';

const saved = { mode: process.env.PA_AUTH_MODE, node: process.env.NODE_ENV, owner: process.env.PA_OWNER_REF, setup: process.env.PA_SETUP_CODE };
let server: ReturnType<typeof createServer>;
let base = '';
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

beforeEach(() => {
  authStore.reset();
  process.env.PA_AUTH_MODE = 'session';
  process.env.NODE_ENV = 'test';
  delete process.env.PA_OWNER_REF;
  process.env.PA_SETUP_CODE = 'ABCD-2345';
  authStore.ensureSetupCode();
  server = createServer(new ControlPlane(), 0, '127.0.0.1');
  base = `http://127.0.0.1:${server.port}`;
});
afterEach(() => {
  server.stop(true);
  authStore.reset();
  for (const [k, v] of Object.entries({ PA_AUTH_MODE: saved.mode, NODE_ENV: saved.node, PA_OWNER_REF: saved.owner, PA_SETUP_CODE: saved.setup })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

async function boot(): Promise<{ token: string; owner_ref: string; device: { device_id: string } }> {
  const r = await post('/v1/auth/bootstrap', { device_name: 'desktop' });
  expect(r.status).toBe(201);
  return r.json() as never;
}

test('session reports bootstrap available then authenticated', async () => {
  let s = await (await fetch(base + '/v1/auth/session')).json() as Record<string, unknown>;
  expect(s).toMatchObject({ mode: 'session', authenticated: false, bootstrap_available: true });
  const b = await boot();
  expect(b.token.startsWith('pat_')).toBe(true);
  expect(b.owner_ref).toBe('owner');
  s = await (await fetch(base + '/v1/auth/session', { headers: bearer(b.token) })).json() as Record<string, unknown>;
  expect(s).toMatchObject({ authenticated: true, owner_ref: 'owner', bootstrap_available: false });
  expect((s.device as { current: boolean }).current).toBe(true);
});

test('bootstrap: loopback ok, second attempt 409, forwarded request needs setup code', async () => {
  const bad = await post('/v1/auth/bootstrap', { device_name: 'x', setup_code: 'WRONG' }, { 'x-forwarded-for': '203.0.113.9' });
  expect(bad.status).toBe(403);
  const good = await post('/v1/auth/bootstrap', { device_name: 'phone', setup_code: 'abcd-2345' }, { 'x-forwarded-for': '203.0.113.9' });
  expect(good.status).toBe(201);
  const again = await post('/v1/auth/bootstrap', { device_name: 'desktop' });
  expect(again.status).toBe(409);
  expect(((await again.json()) as { error: { code: string } }).error.code).toBe('already_bootstrapped');
});

test('unauthenticated and invalid tokens are 401', async () => {
  expect((await fetch(base + '/v1/goals')).status).toBe(401);
  expect((await fetch(base + '/v1/goals', { headers: bearer('pat_nope') })).status).toBe(401);
  expect((await fetch(base + '/v1/auth/devices')).status).toBe(401);
});

test('pairing: success, single use, expiry, live limit', async () => {
  const a = await boot();
  const mk = async () => post('/v1/auth/pairing-codes', {}, bearer(a.token));
  const r = await mk();
  expect(r.status).toBe(201);
  const { code, expires_at } = await r.json() as { code: string; expires_at: string };
  expect(code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  expect(Date.parse(expires_at) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  const paired = await post('/v1/auth/pair', { code, device_name: 'phone' });
  expect(paired.status).toBe(201);
  const p = await paired.json() as { token: string; owner_ref: string };
  expect(p.owner_ref).toBe('owner');
  expect((await fetch(base + '/v1/goals', { headers: bearer(p.token) })).status).toBe(200);
  const reuse = await post('/v1/auth/pair', { code, device_name: 'tablet' });
  expect(reuse.status).toBe(401);
  expect(((await reuse.json()) as { error: { code: string } }).error.code).toBe('pairing_code_invalid');

  const expiring = await (await mk()).json() as { code: string };
  const t0 = Date.now();
  authStore.now = () => t0 + 5 * 60_000 + 1;
  expect((await post('/v1/auth/pair', { code: expiring.code, device_name: 'late' })).status).toBe(401);
  authStore.now = () => Date.now();

  for (let i = 0; i < 5; i++) expect((await mk()).status).toBe(201);
  expect((await mk()).status).toBe(429);
});

test('pair and bootstrap are rate limited per IP', async () => {
  await boot();
  let last = 0;
  for (let i = 0; i < 11; i++) last = (await post('/v1/auth/pair', { code: 'ZZZZZZZZ', device_name: 'x' })).status;
  expect(last).toBe(429);
});

test('access_token only works on GET events and artifact content', async () => {
  const a = await boot();
  const q = `access_token=${a.token}`;
  expect((await fetch(`${base}/v1/ui/events?${q}`, { signal: AbortSignal.timeout(300) }).then((r) => r.status).catch(() => 200))).toBe(200);
  expect((await fetch(`${base}/v1/goals?${q}`)).status).toBe(401);
  expect((await fetch(`${base}/v1/artifacts/art_x/content?${q}`)).status).not.toBe(401);
  const res = await fetch(`${base}/v1/auth/pairing-codes?${q}`, { method: 'POST' });
  expect(res.status).toBe(401);
  expect((await post('/v1/goals', {}, {}) ).status).toBe(401);
});

test('devices list and revoke (including self sign-out)', async () => {
  const a = await boot();
  const code = (await (await post('/v1/auth/pairing-codes', {}, bearer(a.token))).json() as { code: string }).code;
  const b = await (await post('/v1/auth/pair', { code, device_name: 'phone' })).json() as { token: string; device: { device_id: string } };
  const list = await (await fetch(base + '/v1/auth/devices', { headers: bearer(a.token) })).json() as { devices: { name: string; current: boolean }[] };
  expect(list.devices.map((d) => [d.name, d.current])).toEqual([['desktop', true], ['phone', false]]);
  const del = await fetch(`${base}/v1/auth/devices/${b.device.device_id}`, { method: 'DELETE', headers: bearer(a.token) });
  expect(del.status).toBe(204);
  expect((await fetch(base + '/v1/goals', { headers: bearer(b.token) })).status).toBe(401);
  expect((await fetch(`${base}/v1/auth/devices/${a.device.device_id}`, { method: 'DELETE', headers: bearer(a.token) })).status).toBe(204);
  expect((await fetch(base + '/v1/goals', { headers: bearer(a.token) })).status).toBe(401);
});

test('CORS preflight allows Authorization', async () => {
  const r = await fetch(base + '/v1/goals', { method: 'OPTIONS' });
  expect(r.headers.get('access-control-allow-headers')).toContain('Authorization');
});

test('dev_owner mode is unchanged and reports session shape', async () => {
  process.env.PA_AUTH_MODE = 'dev_owner';
  expect((await fetch(base + '/v1/goals', { headers: { 'x-user-ref': 'alice' } })).status).toBe(200);
  expect((await fetch(base + '/v1/goals')).status).toBe(401);
  const s = await (await fetch(base + '/v1/auth/session', { headers: { 'x-user-ref': 'alice' } })).json() as Record<string, unknown>;
  expect(s).toEqual({ mode: 'dev_owner', authenticated: true, owner_ref: 'alice', bootstrap_available: false });
  expect((await post('/v1/auth/bootstrap', { device_name: 'x' })).status).toBe(404);
});

test('auth state persists through the database and reloads', async () => {
  const { createPgliteAssistantDb } = await import('../../src/db/client.js');
  const { AuthStore } = await import('../../src/auth/store.js');
  const { db, close } = await createPgliteAssistantDb('memory://');
  const a = new AuthStore();
  await a.attach(db);
  const { token } = a.bootstrap('owner', 'desktop');
  const code = a.createPairingCode('owner')!.code;
  await a.settle();
  const b = new AuthStore();
  await b.attach(db);
  expect(b.hasOwner()).toBe(true);
  expect(b.authenticate(token)?.owner_ref).toBe('owner');
  expect(b.pair(code, 'phone')?.owner_ref).toBe('owner');
  await close();
});

test('browser cookie transport: HttpOnly cookie, no token in body, cross-site writes refused, logout clears', async () => {
  const r = await post('/v1/auth/bootstrap', { device_name: 'browser', transport: 'cookie' });
  expect(r.status).toBe(201);
  const body = await r.json() as Record<string, unknown>;
  expect(body.token).toBeUndefined();
  const setCookie = r.headers.get('set-cookie') ?? '';
  expect(setCookie).toMatch(/^pa_session=pat_[^;]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Strict/);
  const cookie = setCookie.split(';')[0];

  expect((await fetch(base + '/v1/goals', { headers: { cookie } })).status).toBe(200);
  // same-origin write ok
  const same = await post('/v1/auth/pairing-codes', {}, { cookie, origin: base });
  expect(same.status).toBe(201);
  // cross-site write with only the cookie is refused
  const cross = await post('/v1/auth/pairing-codes', {}, { cookie, origin: 'https://evil.example' });
  expect(cross.status).toBe(401);
  // a same-origin proxy that rewrites Host: the browser still says same-origin
  const proxied = await post('/v1/auth/pairing-codes', {}, { cookie, origin: 'http://127.0.0.1:4238', 'sec-fetch-site': 'same-origin' });
  expect(proxied.status).toBe(201);
  const crossSite = await post('/v1/auth/pairing-codes', {}, { cookie, 'sec-fetch-site': 'cross-site' });
  expect(crossSite.status).toBe(401);

  const out = await post('/v1/auth/logout', {}, { cookie, origin: base });
  expect(out.status).toBe(204);
  expect(out.headers.get('set-cookie')).toMatch(/^pa_session=; Max-Age=0/);
  expect((await fetch(base + '/v1/goals', { headers: { cookie } })).status).toBe(401);
});

test('bearer pairing still returns the token for native shells', async () => {
  const b = await boot();
  const code = await (await post('/v1/auth/pairing-codes', {}, bearer(b.token))).json() as { code: string };
  const r = await post('/v1/auth/pair', { code: code.code, device_name: 'phone' });
  expect(r.status).toBe(201);
  expect(((await r.json()) as { token: string }).token.startsWith('pat_')).toBe(true);
});
