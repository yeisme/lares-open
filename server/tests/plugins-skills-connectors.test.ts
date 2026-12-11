import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane } from '../src/core.js';
import { runExtensionAction } from '../src/extensions/routes.js';
import { validateImportLocation } from '../src/skills/import.js';
import { normalizeTags } from '../src/skills/assets.js';
import { serializeStore, restoreStore } from '../src/persistence.js';

const owner = 'yeisme';
const fresh = () => createSeededControlPlane(undefined, owner);
const run = (c: ReturnType<typeof fresh>, a: string, p: Record<string, unknown> = {}) => runExtensionAction(c, owner, a, p) as Promise<any>;
const rejects = async (fn: () => Promise<unknown>) => {
  try { await fn(); } catch (e) { return (e as { code?: string }).code ?? 'error'; }
  return 'no_error';
};

describe('plugins', () => {
  test('install, enable, disable, kill lifecycle without leaking content', async () => {
    const c = fresh();
    const out = await run(c, 'plugin.install', { id: 'demo', tier: 'declarative', content: '{}', ui_slots: [{ slot: 'bots.right' }] });
    expect(out.plugin.id).toBe('demo');
    expect('content' in out.plugin).toBe(false);
    await run(c, 'plugin.enable', { id: 'demo' });
    expect((await run(c, 'plugin.list', { state: 'enabled' })).plugins.length).toBe(1);
    await run(c, 'plugin.disable', { id: 'demo' });
    await run(c, 'plugin.kill', { id: 'demo' });
    expect(await rejects(() => run(c, 'plugin.get', { id: 'nope' }))).toBe('not_found');
    expect(await rejects(() => run(c, 'plugin.install', { id: 'Bad Id', tier: 'declarative' }))).toBe('invalid_argument');
  });

  test('stale or racing expected_revision yields revision_conflict; exactly one concurrent install wins', async () => {
    const c = fresh();
    await run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{}' });
    // stale expected revision (current is 1)
    expect(await rejects(() => run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{}', expected_revision: 0 }))).toBe('revision_conflict');
    expect(await rejects(() => run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{}', expected_revision: 5 }))).toBe('revision_conflict');
    // concurrent installs with the same fresh expected revision: exactly one wins
    const [a, b] = await Promise.allSettled([
      run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{"a":1}', expected_revision: 1 }),
      run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{"b":2}', expected_revision: 1 }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(['fulfilled', 'rejected']);
    const loser = (a.status === 'rejected' ? a : b) as PromiseRejectedResult;
    expect((loser.reason as { code?: string }).code ?? String(loser.reason)).toBe('revision_conflict');
    expect((await run(c, 'plugin.get', { id: 'cas' })).plugin.revision).toBe(2);
    // fresh expected revision still succeeds after the race
    const next = await run(c, 'plugin.install', { id: 'cas', tier: 'declarative', content: '{}', expected_revision: 2 });
    expect(next.plugin.revision).toBe(3);
  });

  test('plugin state survives a restart round-trip', async () => {
    const c = fresh();
    await run(c, 'plugin.install', { id: 'keep', tier: 'declarative', content: '{}' });
    await run(c, 'plugin.enable', { id: 'keep' });
    await run(c, 'plugin.install', { id: 'gone', tier: 'declarative' });
    await run(c, 'plugin.kill', { id: 'gone' });
    const restored = fresh();
    restoreStore(restored.store, JSON.parse(JSON.stringify(serializeStore(c.store))));
    const keep = (await run(restored, 'plugin.get', { id: 'keep' })).plugin;
    expect(keep.state).toBe('enabled');
    expect(keep.revision).toBe(2);
    expect((await run(restored, 'plugin.get', { id: 'gone' })).plugin.state).toBe('killed');
    expect((await run(restored, 'plugin.list')).plugins.length).toBe(2);
  });
});

describe('skill assets', () => {
  test('import validation and tags', async () => {
    expect(() => validateImportLocation('url', 'http://example.com/x')).toThrow();
    expect(() => validateImportLocation('url', 'https://127.0.0.1/x')).toThrow();
    expect(() => validateImportLocation('path', '../x')).toThrow();
    expect(normalizeTags(['#Video', 'video', 'a'])).toEqual(['video', 'a']);
    const c = fresh();
    const out = await run(c, 'skill.asset.import', { source: 'url', location: 'https://example.com/s', name: 'demo', tags: ['x'] });
    expect(out.skill.skill_ref).toBe('imported-demo');
    expect(out.skill.state).toBe('disabled');
    expect(await rejects(() => run(c, 'skill.asset.import', { source: 'url', location: 'https://example.com/s', name: 'demo' }))).toBe('conflict');
    const tagged = await run(c, 'skill.asset.tag', { skill_ref: 'imported-demo', tags: ['a', 'b'] });
    expect(tagged.skill.tags).toEqual(['a', 'b']);
    expect((await run(c, 'skill.asset.list', { tag: 'b' })).skills.length).toBe(1);
  });
});

describe('connector links + persistence', () => {
  test('link requires exactly one target and survives round trip', async () => {
    const c = fresh();
    const bot = c.createBot(owner, { display_name: 'L' }, 'k-l').bot.bot_ref;
    const conn = (c.listConnectors(owner) as Array<{ connector_ref: string }>)[0]?.connector_ref;
    if (!conn) throw new Error('no seeded connector');
    expect(await rejects(() => run(c, 'connector.link.set', { connector_ref: conn }))).toBe('invalid_argument');
    const l = await run(c, 'connector.link.set', { connector_ref: conn, bot_ref: bot });
    expect((await run(c, 'connector.link.list')).links.length).toBe(1);
    const restored = fresh();
    restoreStore(restored.store, JSON.parse(JSON.stringify(serializeStore(c.store))));
    expect((await run(restored, 'connector.link.list')).links.length).toBe(1);
    await run(c, 'connector.link.remove', { link_id: l.link.link_id });
  });
});
