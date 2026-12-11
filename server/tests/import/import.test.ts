import { describe, expect, test } from 'bun:test';
import { ControlPlane, createServer, FakeHermesAdapter } from '../../src/core.js';
import { importService } from '../../src/import/service.js';
import { parseAgentesChat, parseHermes, parseOpenClaw } from '../../src/import/parsers.js';
import { stripSecrets } from '../../src/import/secrets.js';
import { nextCron } from '../../src/import/schedule.js';
import hermes from './hermes.fixture.json' with { type: 'json' };
import openclaw from './openclaw.fixture.json' with { type: 'json' };
import agentes from './agentes_chat.fixture.json' with { type: 'json' };

const owner = 'alice';
const NOW = new Date('2026-11-12T10:00:00Z');

function boot() {
  const control = new ControlPlane(undefined, new FakeHermesAdapter());
  const server = createServer(control, 0);
  const call = async (path: string, body: unknown, headers: Record<string, string> = {}, raw?: string) => {
    const res = await fetch(`http://localhost:${server.port}${path}`, {
      method: 'POST',
      headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...headers },
      body: raw ?? JSON.stringify(body),
    });
    return { status: res.status, j: (await res.json().catch(() => null)) as any };
  };
  return { control, server, call, stop: () => server.stop(true) };
}
const snapshotCounts = (c: ControlPlane) => ({ bots: c.store.bots.size, todos: c.store.todos.size, goals: c.store.goals.size, skills: c.office.tooling.listSkills().skills.length });

describe('import parsers (pure)', () => {
  test('hermes fixture', () => {
    const { clean } = stripSecrets(hermes);
    const r = parseHermes(clean, NOW);
    expect(r.items.filter((i) => i.kind === 'bot').map((i) => i.name)).toEqual(['Atlas']);
    expect(r.items.filter((i) => i.kind === 'skill').map((i) => i.name)).toEqual(['web-digest', 'calendar-brief']);
    const routines = r.items.filter((i) => i.kind === 'routine');
    expect(routines).toHaveLength(3);
    expect(routines[0]!.routine!.next_at).toBe('2026-11-13T09:00:00.000Z');
    expect(routines[1]!.routine!.next_at).toBe('2026-11-19T10:00:00.000Z');
    expect(routines[2]!.unsupported).toBe(true);
    expect(r.gaps.join(' ')).toContain('channels');
  });
  test('openclaw fixture', () => {
    const r = parseOpenClaw(openclaw, NOW);
    expect(r.items.filter((i) => i.kind === 'bot').map((i) => i.name)).toEqual(['Claw Main', 'Scout']);
    expect(r.items.filter((i) => i.kind === 'skill').map((i) => i.name).sort()).toEqual(['github', 'weather']);
    const routine = r.items.find((i) => i.kind === 'routine')!;
    expect(routine.routine!.next_at).toBe('2026-11-13T02:30:00.000Z');
    expect(routine.notes.join(' ')).toContain('timezone');
  });
  test('agentes.chat fixture maps fields and flags gaps', () => {
    const r = parseAgentesChat(agentes, NOW);
    expect(r.items.filter((i) => i.kind === 'bot').map((i) => i.name)).toEqual(['Ada', 'Bo']);
    expect(r.items.find((i) => i.kind === 'skill')!.skill!.description).toBe('Draft release notes from merged changes.');
    const routines = r.items.filter((i) => i.kind === 'routine');
    expect(routines[0]!.routine!.next_at).toBe('2026-11-13T16:00:00.000Z');
    expect(routines[1]!.unsupported).toBe(true);
    expect(r.gaps.join(' ')).toMatch(/channels|memory notes/);
  });
  test('tolerates junk without throwing', () => {
    for (const junk of [{}, [], { agents: 5 }, { cron: 'x' }, { skills: [null, 3, {}] }]) {
      expect(() => parseHermes(junk, NOW)).not.toThrow();
      expect(() => parseAgentesChat(junk, NOW)).not.toThrow();
    }
  });
  test('nextCron handles steps and weekdays', () => {
    expect(nextCron('*/15 * * * *', NOW)?.toISOString()).toBe('2026-11-12T10:15:00.000Z');
    expect(nextCron('0 9 * * 1-5', new Date('2026-11-13T12:00:00Z'))?.toISOString()).toBe('2026-11-16T09:00:00.000Z');
    expect(nextCron('bad', NOW)).toBeUndefined();
  });
});

describe('secret stripping', () => {
  test('drops keys and credential-looking values and counts them', () => {
    const { clean, dropped } = stripSecrets({
      name: 'x', apiKey: 'abc', nested: { Authorization: 'Bearer zzzzzzzzzzzz', ok: 'fine' }, empty_token: '',
      note: 'use sk-abcdefghijklmnop and ghp_abcdefghijklmnopqrst here', list: ['pat_abcdefghijk', 'safe'], 'xoxb-1234567890-abcdef': 'v',
    });
    expect(dropped).toBe(1 + 1 + 2 + 1);
    const s = JSON.stringify(clean);
    expect(s).not.toMatch(/sk-abc|ghp_abc|pat_abc|Bearer zz|"apiKey"/);
    expect(s).toContain('fine');
  });
});

describe('POST /v1/import/preview', () => {
  test('writes nothing, strips secrets, counts them and never echoes them', async () => {
    const { control, call, stop } = boot();
    try {
      const before = snapshotCounts(control);
      const r = await call('/v1/import/preview', { source: 'hermes', payload: hermes });
      expect(r.status).toBe(200);
      expect(r.j.preview_id).toMatch(/^imp_/);
      expect(r.j.dropped_secrets).toBe(2);
      expect(JSON.stringify(r.j)).not.toContain('hk-live');
      expect(r.j.items.map((i: any) => i.action)).toContain('unsupported');
      expect(Date.parse(r.j.expires_at) - Date.now()).toBeGreaterThan(14 * 60_000);
      expect(snapshotCounts(control)).toEqual(before);
      for (const src of ['openclaw', 'agentes_chat'] as const) {
        const p = await call('/v1/import/preview', { source: src, payload: src === 'openclaw' ? openclaw : agentes });
        expect(p.status).toBe(200);
        expect(p.j.items.length).toBeGreaterThan(0);
      }
      expect(snapshotCounts(control)).toEqual(before);
    } finally { stop(); }
  });
  test('rejects bad source and oversized payloads', async () => {
    const { call, stop } = boot();
    try {
      expect((await call('/v1/import/preview', { source: 'nope', payload: {} })).status).toBe(400);
      const big = JSON.stringify({ source: 'hermes', payload: { pad: 'a'.repeat(2 * 1024 * 1024 + 10) } });
      const r = await call('/v1/import/preview', undefined, {}, big);
      expect(r.status).toBe(413);
      expect(r.j.error.code).toBe('payload_too_large');
    } finally { stop(); }
  });
});

describe('POST /v1/import/apply', () => {
  test('creates bots, skills and todos; replay is 200 with the same result; second key skips existing', async () => {
    const { control, call, stop } = boot();
    try {
      const pv = await call('/v1/import/preview', { source: 'agentes_chat', payload: agentes });
      const noKey = await call('/v1/import/apply', { preview_id: pv.j.preview_id });
      expect(noKey.status).toBe(400);
      expect(noKey.j.error.code).toBe('idempotency_key_required');

      const a = await call('/v1/import/apply', { preview_id: pv.j.preview_id }, { 'idempotency-key': 'k1' });
      expect(a.status).toBe(201);
      expect(a.j.applied.map((x: any) => x.kind).sort()).toEqual(['bot', 'bot', 'routine', 'skill']);
      expect(a.j.skipped).toEqual([{ item_id: expect.any(String), reason: 'unsupported' }]);
      const counts = snapshotCounts(control);
      expect(counts.bots).toBe(2);
      expect(counts.todos).toBe(1);
      expect(counts.goals).toBe(0);
      const skill = control.office.tooling.listSkills().skills[0]!;
      expect(skill.state).toBe('disabled');
      expect(skill.source).toBe('imported');

      const again = await call('/v1/import/apply', { preview_id: pv.j.preview_id }, { 'idempotency-key': 'k1' });
      expect(again.status).toBe(200);
      expect(again.j).toEqual(a.j);
      expect(snapshotCounts(control)).toEqual(counts);

      const other = await call('/v1/import/apply', { preview_id: pv.j.preview_id }, { 'idempotency-key': 'k2' });
      expect(other.status).toBe(201);
      expect(other.j.applied).toEqual([]);
      expect(snapshotCounts(control)).toEqual(counts);

      const conflict = await call('/v1/import/apply', { preview_id: pv.j.preview_id, item_ids: ['item_1'] }, { 'idempotency-key': 'k1' });
      expect(conflict.status).toBe(409);
    } finally { stop(); }
  });
  test('item_ids limits what is applied; unknown preview is 404; other owner cannot apply', async () => {
    const { control, call, stop } = boot();
    try {
      const pv = await call('/v1/import/preview', { source: 'openclaw', payload: openclaw });
      const one = await call('/v1/import/apply', { preview_id: pv.j.preview_id, item_ids: [pv.j.items[0].item_id] }, { 'idempotency-key': 'a' });
      expect(one.j.applied).toHaveLength(1);
      expect(control.store.bots.size).toBe(1);
      expect((await call('/v1/import/apply', { preview_id: 'imp_missing' }, { 'idempotency-key': 'b' })).j.error.code).toBe('preview_not_found');
      const stolen = await call('/v1/import/apply', { preview_id: pv.j.preview_id }, { 'idempotency-key': 'c', 'x-user-ref': 'mallory' });
      expect(stolen.status).toBe(404);
    } finally { stop(); }
  });
  test('expired preview is 410', async () => {
    const { control, call, stop } = boot();
    try {
      const svc = importService(control);
      let t = Date.now();
      svc.nowFn = () => t;
      const pv = await call('/v1/import/preview', { source: 'hermes', payload: hermes });
      t += 15 * 60_000 + 1;
      const r = await call('/v1/import/apply', { preview_id: pv.j.preview_id }, { 'idempotency-key': 'late' });
      expect(r.status).toBe(410);
      expect(r.j.error.code).toBe('preview_expired');
    } finally { stop(); }
  });
});
