import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeUiSnapshot, type BotPromptConfig, type PromptTemplateRecord } from '../../packages/contracts/src/index.js';
import { ControlPlane, createServer, FakeHermesAdapter } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { PostgresStore, restoreStore, serializeStore } from '../src/persistence.js';
import { StewardService } from '../src/steward/service.js';
import { StewardStore } from '../src/steward/store.js';
import { listSkillCatalog } from '../src/skills/catalog.js';

const owner = 'builder-test';
const config: BotPromptConfig = { system_prompt: 'Review {{ repo }} for {{who}}', variables: { repo: 'Lares', who: '{{repo}}' },
  injected_skill_ids: ['sk_pinax_notes'], knowledge_pocket_ids: [], output_style: 'strict' };

function api(control: ControlPlane) {
  const server = createServer(control, 0);
  return {
    close: () => server.stop(true),
    call: async (method: string, path: string, payload?: unknown, user = owner, key?: string) => {
      const response = await fetch('http://127.0.0.1:' + server.port + path, {
        method, headers: { 'content-type': 'application/json', 'x-user-ref': user, ...(key ? { 'idempotency-key': key } : {}) },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test('catalog scans YAML, separates colliding source ids, redacts before clipping, and ignores symlinks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lares-w7-skills-'));
  try {
    const options = { repoRoot: join(dir, 'repo'), userRoot: join(dir, 'user') };
    for (const root of [options.repoRoot, options.userRoot]) {
      await mkdir(join(root, 'review'), { recursive: true });
      await writeFile(join(root, 'review', 'SKILL.md'), [
        '---', 'name: "Review: /Users/hidden/team"', 'description: >-', '  核对结果', '  和 /home/hidden/notes',
        'tags: [review, /etc/hidden]', '---', 'Verify the diff.', 'Run "/Volumes/My Drive/hidden.md"',
        'Reference %2Fhome%2Fhidden%2Ftest', '审'.repeat(700),
      ].join('\r\n'));
    }
    await mkdir(join(options.repoRoot, 'outside'));
    await symlink(join(options.userRoot, 'review', 'SKILL.md'), join(options.repoRoot, 'outside', 'SKILL.md'));
    await symlink(join(options.userRoot, 'review'), join(options.repoRoot, 'dirlink'));
    await mkdir(join(options.repoRoot, 'broken'));
    await writeFile(join(options.repoRoot, 'broken', 'SKILL.md'), '---\nname: [\n---\ntext');
    const items = await listSkillCatalog({ ...options, q: '核对结果' });
    expect(items.map((s) => s.skill_id)).toEqual(['review', 'user:review']);
    for (const item of items) {
      expect(item.name).toContain('Review:');
      expect(item.description).toContain('核对结果 和');
      expect(item.tags).toContain('review');
      expect(item.excerpt).toStartWith('Verify the diff.');
      expect(Array.from(item.excerpt)).toHaveLength(600);
      expect(JSON.stringify(item)).not.toMatch(/hidden|My Drive|%2Fhome|\/Users|\/etc/i);
    }
    expect((await listSkillCatalog({ ...options, source: 'repo' })).map((s) => s.skill_id)).toEqual(['review']);
    expect(await listSkillCatalog({ ...options, owner: 'other-tenant', source: 'user' })).toEqual([]);
    expect(await listSkillCatalog({ repoRoot: join(dir, 'absent'), source: 'repo' })).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('HTTP template CRUD is owner-scoped, protects builtins, and survives PGlite reopening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lares-w7-templates-'));
  const templates = '/v1/prompts/templates';
  const openServer = async () => {
    const db = await createPgliteAssistantDb(dir);
    const store = await PostgresStore.open(db.db, owner);
    const http = api(new ControlPlane(store, new FakeHermesAdapter(), undefined, store.runtimeRepository));
    return { call: http.call, close: async () => { http.close(); await store.flushPersistence(); await db.close(); } };
  };
  let session = await openServer();
  try {
    const { data: { items } } = await session.call('GET', templates);
    expect(items.map((t: PromptTemplateRecord) => t.name)).toEqual(['全栈开发工程师', '代码审查与门禁官', '产品与 PRD 架构师', '主机与运维排障专家', '多模态内容与脚本策划', '深度情报与调研分析', '收件箱与日常事务助理', '空白自定义']);
    expect(items.every((t: PromptTemplateRecord) => t.builtin)).toBe(true);
    expect((await session.call('DELETE', templates + '/' + items[0].id)).status).toBe(403);
    expect((await session.call('PATCH', templates + '/' + items[0].id, { name: 'replace' })).status).toBe(403);
    const created = await session.call('POST', templates, { name: 'Custom', system_prompt: 'Hello {{who}}', variables: ['who'] });
    expect(created.status).toBe(201);
    expect(created.data.template.builtin).toBe(false);
    const ref = created.data.template.id;
    const path = templates + '/' + ref;
    expect((await session.call('GET', path, undefined, 'other')).status).toBe(404);
    expect((await session.call('GET', templates, undefined, 'other')).data.items).toHaveLength(8);
    expect((await session.call('PATCH', path, { name: 'edited' })).status).toBe(200);
    expect((await session.call('PATCH', path, { variables: [1] })).status).toBe(400);
    const prompt_config = { ...config, template_id: ref };
    const bot = await session.call('POST', '/v1/bots', { display_name: 'Builder', prompt_config }, owner, 'new-bot');
    expect(bot.status).toBe(201);
    await session.close();
    session = await openServer();
    expect((await session.call('GET', path)).data.template).toMatchObject({ name: 'edited', variables: ['who'] });
    const snapshot = normalizeUiSnapshot((await session.call('GET', '/v1/ui/snapshot')).data);
    expect(snapshot.bots.find((b) => b.bot_ref === bot.data.bot.bot_ref)?.prompt_config).toEqual(prompt_config);
    expect((await session.call('DELETE', path)).status).toBe(409);
    expect((await session.call('PATCH', '/v1/bots/' + bot.data.bot.bot_ref, { prompt_config: null })).status).toBe(200);
    expect((await session.call('DELETE', path)).status).toBe(200);
    expect((await session.call('GET', path)).status).toBe(404);
    await session.close();
    session = await openServer();
    expect((await session.call('GET', templates)).data.items).toHaveLength(8);
  } finally { await session.close(); await rm(dir, { recursive: true, force: true }); }
}, 30_000);

test('compile HTTP preview interpolates once, injects selected skills and visible pocket summaries without writes', async () => {
  const control = new ControlPlane();
  const http = api(control);
  const compile = '/v1/bots/compile-prompt';
  try {
    const item = { kind: 'document' as const, sensitivity: 'private' as const, title: '设计说明', collection: '工程/规范', preview: { excerpt: '验收依据' } };
    control.artifacts.createArtifact(owner, item);
    control.artifacts.createArtifact('other', { ...item, title: 'foreign' });
    control.artifacts.createArtifact(owner, { ...item, title: 'trash' }).trashed_at = new Date().toISOString();
    const before = JSON.stringify(serializeStore(control.store));
    const skills = await http.call('GET', '/v1/skills/catalog?source=builtin&q=pinax');
    expect(skills.data.items.map((s: { skill_id: string }) => s.skill_id)).toEqual(['sk_pinax_notes']);
    expect((await http.call('GET', '/v1/skills/catalog?source=invalid')).status).toBe(400);
    const request = { ...config, template_id: 'bp_fullstack_engineer', injected_skill_ids: ['sk_pinax_notes', 'sk_pinax_notes'], knowledge_pocket_ids: ['工程'] };
    const response = await http.call('POST', compile, request);
    expect(response.status).toBe(200);
    const preview = response.data;
    expect(preview).toMatchObject({ applied_template: request.template_id, applied_skills: ['sk_pinax_notes'], applied_pockets: ['工程'] });
    expect(preview.compiled_prompt).toStartWith('Review Lares for {{repo}}');
    expect(preview.compiled_prompt).toContain(skills.data.items[0].excerpt);
    expect(preview.compiled_prompt).toContain('设计说明 — 验收依据');
    expect(preview.compiled_prompt).not.toMatch(/foreign|trash/);
    expect(preview.compiled_prompt.indexOf('[Skill')).toBeLessThan(preview.compiled_prompt.indexOf('[资料口袋'));
    expect(preview.estimated_tokens).toBeGreaterThan(0);
    expect((await http.call('POST', compile, { prompt_config: request })).data).toEqual(preview);
    const template = await http.call('POST', compile, { ...config, system_prompt: '', template_id: 'bp_fullstack_engineer' });
    expect(template.data.compiled_prompt).toContain('在 Lares 中实现');
    expect((await http.call('POST', compile, { ...request, injected_skill_ids: ['absent'] })).status).toBe(404);
    expect((await http.call('POST', compile, { ...request, knowledge_pocket_ids: ['absent'] })).status).toBe(404);
    expect((await http.call('POST', compile, { ...request, variables: { who: 1 } })).status).toBe(400);
    expect(JSON.stringify(serializeStore(control.store))).toBe(before);
    control.store.deviceLocked.set(owner, true);
    expect((await http.call('POST', compile, request)).status).toBe(404);
  } finally { http.close(); }
});

test('old snapshots, legacy create receipts and revision-checked prompt edits remain compatible', () => {
  const first = new ControlPlane();
  const input = { display_name: 'Legacy' };
  const old = first.createBot(owner, input, 'legacy-key').bot;
  const snapshot = serializeStore(first.store);
  delete snapshot.promptTemplates;
  const control = new ControlPlane();
  restoreStore(control.store, snapshot);
  const replay = control.createBot(owner, input, 'legacy-key');
  expect(replay.replayed).toBe(true);
  expect(replay.bot.bot_ref).toBe(old.bot_ref);
  expect(replay.bot).not.toHaveProperty('prompt_config');
  expect(() => control.createBot(owner, { ...input, prompt_config: config }, 'legacy-key')).toThrow('different bot payload');
  expect(control.updateBot(owner, old.bot_ref, { prompt_config: config }, '1').bot.prompt_config).toEqual(config);
  expect(() => control.updateBot(owner, old.bot_ref, { prompt_config: null }, '1')).toThrow('revision');
  expect(() => control.updateBot(owner, old.bot_ref, { display_name: 'Bad', prompt_config: {} }, '2')).toThrow();
  const updated = control.updateBot(owner, old.bot_ref, { role_summary: 'editor' }, '2');
  expect(updated.bot).toMatchObject({ display_name: 'Legacy', prompt_config: config, revision: 3 });
  control.store.deviceLocked.set(owner, true);
  expect(control.snapshot(owner).bots[0]).not.toHaveProperty('prompt_config');
});


test('native model request includes the saved builder instructions in its system message', async () => {
  const control = new ControlPlane();
  const { bot } = control.createBot(owner, { display_name: 'Reviewer', prompt_config: config }, 'native-bot');
  const service = new StewardService(control, { store: new StewardStore() });
  let messages: { role: string; content: string }[] = [];
  service.fetchImpl = (async (_url, init) => {
    messages = JSON.parse(String(init?.body)).messages;
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] });
  }) as typeof fetch;
  service.updateSettings(owner, { enabled: true, api_key: 'fixture', base_url: 'http://127.0.0.1:1/v1', model: 'test-model' }, service.settings(owner).revision);
  try {
    expect((await service.reply(owner, bot.bot_ref, 'hello'))?.kind).toBe('done');
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain('Review Lares for {{repo}}');
    expect(messages[0]?.content).toContain('[Skill sk_pinax_notes');
    expect(messages.at(-1)).toMatchObject({ role: 'user', content: 'hello' });
  } finally { control.dispose(); }
});
