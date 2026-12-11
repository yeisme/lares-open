import { afterEach, beforeEach, expect, test } from 'bun:test';
import { normalizeCapabilities } from '../../packages/contracts/src/index.js';
import { executeCliArgs } from '../src/cli.js';
import { attachLaresV4Db, commerceHub, LaresV4Store } from '../src/commerce/index.js';
import { ControlPlane, createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ensureWorkspaceAuthorization } from '../src/db/migrate.js';
import { resolveExtensionFlagsFromEnv } from '../src/extensions/capability-gate.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { paneServiceFor } from '../src/panes/index.js';
import { scenarioServiceFor } from '../src/scenarios/index.js';
import { executeNativeTool } from '../src/runtime/native-tools.js';
import { attachWorkspaceDb } from '../src/workspaces/host.js';

const owner = 'yeisme';
const bot = 'bot_hermes_steward';
const switches = [
  'LARES_ENABLE_VERTICAL_EXTENSIONS', 'LARES_ENABLE_VERTICAL_MODULES',
  'LARES_ENABLE_COMMERCE', 'LARES_ENABLE_MEDIA', 'LARES_ENABLE_SCENARIOS',
  'LARES_ENABLE_DEV_HOST', 'LARES_ENABLE_VISUAL_OFFICE_3D', 'LARES_ENABLE_VISUAL_GALLERY_SPATIAL',
];
const saved = new Map<string, string | undefined>();
let control: ReturnType<typeof createSeededControlPlane>;
let server: ReturnType<typeof createServer>;
let mcp: PersonalAssistantMcpServer;

beforeEach(() => {
  for (const key of switches) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  control = createSeededControlPlane(undefined, owner);
  server = createServer(control);
  mcp = new PersonalAssistantMcpServer(control, owner);
});

afterEach(() => {
  server.stop(true);
  control.dispose();
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function call(path: string, method = 'GET', headers: Record<string, string> = {}) {
  return fetch(new URL(path, server.url), { method, headers: { 'x-user-ref': owner, ...headers } });
}

const verticals = [
  { flag: 'vertical_commerce', env: 'LARES_ENABLE_COMMERCE', path: '/v1/commerce/entitlement', field: 'tier', cli: ['commerce', 'entitlement'], action: 'commerce.entitlement.get' },
  { flag: 'vertical_media', env: 'LARES_ENABLE_MEDIA', path: '/v1/media/jobs', field: 'jobs', cli: ['media', 'list'], action: 'media.generate' },
  { flag: 'vertical_scenarios', env: 'LARES_ENABLE_SCENARIOS', path: '/v1/scenarios/matrix', field: 'scenarios', cli: ['crew', 'matrix'], action: 'crew.session.create' },
] as const;

for (const setting of [undefined, 'LARES_ENABLE_VERTICAL_MODULES', ...verticals.map(v => v.env)]) {
  test(`HTTP, Web, CLI and MCP agree with ${setting ?? 'default OFF'}`, async () => {
    if (setting) process.env[setting] = '1';
    const flags = resolveExtensionFlagsFromEnv();
    const response = await call('/v1/capabilities');
    expect(response.status).toBe(200);
    const caps = await response.json() as { features: typeof flags };
    expect(caps.features).toMatchObject(flags);
    expect(normalizeCapabilities(caps).features).toMatchObject(flags);
    expect(mcp.capabilities(owner).features).toMatchObject(flags);
    const actions = mcp.search(owner, { include_live_resources: false }).actions.map(a => a.action);
    for (const v of verticals) {
      const enabled = setting === v.env || setting === 'LARES_ENABLE_VERTICAL_MODULES';
      expect(caps.features[v.flag]).toBe(enabled);
      const route = await call(v.path);
      expect(route.status).toBe(enabled ? 200 : 404);
      if (enabled) expect(await route.json()).toHaveProperty(v.field);
      const cli = await executeCliArgs([...v.cli, '--json'], control, owner);
      expect(cli.exitCode).toBe(enabled ? 0 : 2);
      expect(actions.includes(v.action)).toBe(enabled);
      if (!enabled) await expect(mcp.execute(owner, { action: v.action })).rejects.toMatchObject({ code: 'UNKNOWN_ACTION' });
    }
    expect(mcp.capabilities().features.scenario_crews_v1).toBe(flags.vertical_scenarios);
    if (flags.vertical_scenarios) {
      expect(JSON.parse(mcp.readResource(owner, 'pa://scenarios/matrix').contents[0]!.text).scenarios).toHaveLength(3);
    } else {
      expect(() => mcp.readResource(owner, 'pa://scenarios/matrix')).toThrow('Unknown MCP resource');
    }
  });
}

test('revalidation delivers changed flags and preserves fallback for older servers', async () => {
  const first = await call('/v1/capabilities');
  const etag = first.headers.get('etag');
  expect(etag).toBeTruthy();
  expect((await call('/v1/capabilities', 'GET', { 'if-none-match': etag! })).status).toBe(304);
  process.env.LARES_ENABLE_DEV_HOST = '1';
  process.env.LARES_ENABLE_VERTICAL_EXTENSIONS = '1';
  process.env.LARES_ENABLE_COMMERCE = '0';
  process.env.LARES_ENABLE_VISUAL_GALLERY_SPATIAL = '1';
  process.env.LARES_ENABLE_VISUAL_OFFICE_3D = '1';
  const next = await call('/v1/capabilities', 'GET', { 'if-none-match': etag! });
  expect(next.status).toBe(200);
  expect(next.headers.get('etag')).not.toBe(etag);
  expect(normalizeCapabilities(await next.json()).features).toMatchObject(resolveExtensionFlagsFromEnv());
  const legacy = normalizeCapabilities({ features: { worktrees: true } }).features;
  expect(legacy.dev_host_git).toBeUndefined();
  expect(legacy.vertical_media).toBeUndefined();
});

test('media side entrances reject before provider access or native approval', async () => {
  for (const [method, path] of [
    ['POST', '/v1/ecosystem/image-generate'], ['POST', '/v1/aigora/media/generate'],
    ['GET', '/v1/aigora/media/jobs/missing'], ['POST', '/v1/aigora/media/archive'], ['POST', '/v1/aigora/media/stt'],
  ] as const) {
    const res = await call(path, method);
    expect(res.status).toBe(501);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(await res.json()).toMatchObject({ error: { code: 'extension_disabled', extension: 'vertical_media' } });
  }
  for (const tool of ['media_generate_image', 'media_generate_video', 'media_generate_audio']) {
    const out = await executeNativeTool({ control, owner, botRef: bot, threadKey: 'bot:' + bot }, tool, { prompt: 'test' });
    expect(out.status).toBe('blocked');
    expect(JSON.parse(out.content)).toMatchObject({ error: 'extension_disabled', extension: 'vertical_media', status: 501 });
  }
  expect((await call('/v1/aigora/auth/status')).status).toBe(200);
  const store = commerceHub(control).store;
  store.put('media_job', { ref: 'past_job', owner_ref: owner, bot_ref: bot, revision: 1 });
  store.put('crew_session', { ref: 'past_crew', owner_ref: owner, thread_kind: 'bot', thread_ref: bot, revision: 1, scenario_id: 'lares-scenario-screenplay', status: 'active' });
  const deck = await call('/v1/threads/bot/' + bot + '/pane-deck');
  expect(await deck.json()).toMatchObject({ recommended_pane: 'bot_profile_compact' });
});

test('core hosted panes enforce the persisted tier without initializing a credit ledger', () => {
  const store = commerceHub(control).store;
  const panes = paneServiceFor(control);
  const publish = (key: string) => panes.publishWebApp(owner, key, { title: key, html: '<p>test</p>' });
  publish('core-pane');
  expect(store.get('entitlement', owner)).toBeUndefined();
  commerceHub(control).commerce.configureEntitlement(owner, { billing_mode: 'managed_cloud', tier: 'free' });
  publish('second');
  publish('third');
  expect(() => publish('over-quota')).toThrow('allows at most 3 active hosted webapps');
});

test('scenario-only crews can edit their scripts and cannot submit media jobs', async () => {
  process.env.LARES_ENABLE_SCENARIOS = '1';
  const crews = scenarioServiceFor(control);
  const crew = crews.createCrewSession(owner, { scenario_id: 'lares-scenario-manga-drama', thread_kind: 'bot', thread_ref: bot });
  crews.freezeAnchor(owner, crew.session_ref, 'anchor_lead_1', 'eikona://artifact/test');
  const edit = await crews.rerollShotSlot(owner, crew.session_ref, 'shot_1', { slot: 'dialogue', dialogue_override: 'Revised line' });
  expect(edit.rerolled_shot.dialogue).toBe('Revised line');
  const disabled = { code: 'extension_disabled', status: 501 };
  await expect(crews.renderEpisodeBatch(owner, crew.session_ref, { confirmed: true })).rejects.toMatchObject(disabled);
  await expect(crews.rerollShotSlot(owner, crew.session_ref, 'shot_1', { slot: 'video_clip', confirmed: true })).rejects.toMatchObject(disabled);
  expect(commerceHub(control).store.list('media_job', owner)).toEqual([]);
});

test('startup loads core pane data and only the enabled vertical records', async () => {
  const opened = await createPgliteAssistantDb('memory://');
  try {
    const seed = new LaresV4Store();
    await seed.attach(opened.db);
    const row = { ref: 'old', owner_ref: owner, revision: 1 };
    for (const kind of ['hosted_site', 'media_job', 'crew_session'] as const) seed.put(kind, row);
    await seed.settle();

    for (const v of verticals) {
      process.env[v.env] = '1';
      const fresh = new ControlPlane();
      try {
        await attachLaresV4Db(fresh, opened.db);
        const store = commerceHub(fresh).store;
        expect(store.get('hosted_site', row.ref, owner)).toMatchObject(row);
        expect(Boolean(store.get('media_job', row.ref, owner))).toBe(v.flag === 'vertical_media');
        expect(Boolean(store.get('crew_session', row.ref, owner))).toBe(v.flag === 'vertical_scenarios');
      } finally {
        fresh.dispose();
        delete process.env[v.env];
      }
    }
  } finally { await opened.close(); }
});

test('core inbox, bots, teams, triage, assets and audit work with every extension off', async () => {
  const db = await createPgliteAssistantDb('memory://');
  try {
    await ensureWorkspaceAuthorization(db.db, owner);
    await attachWorkspaceDb(control, db.db);
    for (const [path, expected] of [
      ['/v1/inbox', { items: expect.any(Array) }],
      ['/v1/bots/' + bot + '/continuity', { bot_ref: bot }],
      ['/v1/agent-teams', expect.arrayContaining([expect.objectContaining({ team_ref: 'team_daily_steward' })])],
      ['/v1/triage', { intakes: expect.any(Array) }],
      ['/v1/artifacts', { artifacts: expect.any(Array) }],
      ['/v1/audit', { verification: { valid: true } }],
    ] as const) {
      const res = await call(path);
      expect(res.status, path).toBe(200);
      expect(await res.json()).toMatchObject(expected);
    }
    for (const [action, args, params] of [
      ['inbox.list', ['inbox', 'list'], {}], ['bot.continuity.get', ['bot', 'continuity', bot], { bot_ref: bot }],
      ['team.list', ['team', 'list'], {}], ['triage.list', ['triage', 'list'], {}], ['asset.search', ['asset', 'search'], {}],
    ] as const) {
      const cli = await executeCliArgs([...args, '--json'], control, owner);
      expect(cli.exitCode).toBe(0);
      expect(cli.envelope).toMatchObject({ command: action, status: 'success' });
      expect(await mcp.execute(owner, { action, params })).toMatchObject({ action, status: 'success' });
    }
  } finally { await db.close(); }
}, 15000);
