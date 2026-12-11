import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { BOT_JOBS, ControlPlaneApiError, createSeededControlPlane, createServer } from '../src/core.js';
import { listBotTemplates } from '../src/bots/templates.js';
import { derivePlaybookDependencies, playbookSeats } from '../src/teams/from-playbook.js';
import { MAX_TEAM_MEMBERS } from '../src/teams/constants.js';
import { TEAM_PLAYBOOKS } from '../src/team-playbooks.js';
import { residentFor } from '../src/resident/service.js';
import { stagedFor } from '../src/routines/orchestrator.js';

const owner = 'yeisme';
const savedEnv = process.env.LARES_ROUTINES_ENABLED;
afterEach(() => { if (savedEnv === undefined) delete process.env.LARES_ROUTINES_ENABLED; else process.env.LARES_ROUTINES_ENABLED = savedEnv; });

function setup() {
  const c = createSeededControlPlane(undefined, owner);
  const bot = (n: string) => c.createBot(owner, { display_name: `${n}-${crypto.randomUUID().slice(0, 4)}` }, `k-${crypto.randomUUID()}`).bot.bot_ref;
  const srv = createServer(c, 0, '127.0.0.1');
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, user = owner) =>
    fetch(`http://127.0.0.1:${srv.port}${path}`, { method, headers: { 'content-type': 'application/json', 'x-user-ref': user, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { c, bot, srv, call };
}
type Created = { team: { team_ref: string; playbook_id: string; lead_bot_ref: string; members: { member_ref: string; role: string; capabilities?: string[]; max_concurrent_runs?: number }[]; dependencies: { waiting_member_ref: string; blocking_member_ref: string }[]; handoffs: unknown[]; policy: { max_subagent_depth: number } }; team_ref: string; playbook_id: string; replayed: boolean };

describe('GET /v1/bot-templates', () => {
  test('one deterministic template per BOT_JOBS entry with Chinese names', async () => {
    const { srv, call } = setup();
    try {
      const res = await call('GET', '/v1/bot-templates');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: { template_id: string; job: string; display_name: string; role_summary: string }[]; total: number };
      expect(body.total).toBe(BOT_JOBS.length);
      expect(body.items.map((t) => t.job)).toEqual([...BOT_JOBS]);
      expect(body.items.map((t) => t.template_id)).toEqual(BOT_JOBS.map((j) => `tpl_${j}`));
      for (const t of body.items) expect(t.display_name).toMatch(/[一-鿿]/);
      expect(body).toEqual(listBotTemplates());
      expect(JSON.stringify(await (await call('GET', '/v1/bot-templates')).json())).toBe(JSON.stringify(body));
      const cron = body.items.find((t) => t.job === 'chief_of_staff') as { resident_suggestion?: { trigger: { kind: string; timezone: string } } };
      expect(cron.resident_suggestion?.trigger).toMatchObject({ kind: 'cron', timezone: 'Asia/Shanghai' });
      expect((await call('POST', '/v1/bot-templates', {})).status).toBe(405);
    } finally { srv.stop(true); }
  });
});

describe('POST /v1/agent-teams/from-playbook', () => {
  test('maps lead/members to playbook roles with capabilities, depth and stage-order dependencies', async () => {
    const { bot, srv, call } = setup();
    try {
      const [lead, res1, impl, rev] = [bot('lead'), bot('res'), bot('impl'), bot('rev')];
      const r = await call('POST', '/v1/agent-teams/from-playbook', { playbook_id: 'research-implement-review', display_name: '交付小队', lead_bot_ref: lead, member_bot_refs: [res1, impl, rev] }, { 'Idempotency-Key': 'fp-1' });
      expect(r.status).toBe(201);
      const out = (await r.json()) as Created;
      expect(out).toMatchObject({ playbook_id: 'research-implement-review', replayed: false });
      expect(out.team_ref).toBe(out.team.team_ref);
      expect(out.team).toMatchObject({ playbook_id: 'research-implement-review', lead_bot_ref: lead, handoffs: [] });
      expect(out.team.policy.max_subagent_depth).toBe(2);
      const by = Object.fromEntries(out.team.members.map((m) => [m.member_ref, m]));
      expect(by[lead]).toMatchObject({ role: 'lead', capabilities: expect.arrayContaining(['lead']), max_concurrent_runs: 1 });
      expect(by[res1]!.capabilities).toContain('researcher');
      expect(by[impl]!.capabilities).toContain('implementer');
      expect(by[rev]).toMatchObject({ role: 'reviewer' });
      expect(by[rev]!.capabilities).toEqual(expect.arrayContaining(['reviewer', 'verifier']));
      expect(out.team.dependencies).toEqual([
        { waiting_member_ref: res1, blocking_member_ref: lead },
        { waiting_member_ref: impl, blocking_member_ref: res1 },
        { waiting_member_ref: rev, blocking_member_ref: impl },
      ]);
      // it is a normal team afterwards
      expect(((await (await call('GET', `/v1/agent-teams/${out.team_ref}`)).json()) as { playbook_id: string }).playbook_id).toBe('research-implement-review');
      const list = (await (await call('GET', '/v1/agent-teams')).json()) as { teams?: unknown[]; items?: unknown[] };
      expect(JSON.stringify(list)).toContain(out.team_ref);

      // idempotent replay returns the same team; a different payload under the same key conflicts
      const replay = (await (await call('POST', '/v1/agent-teams/from-playbook', { playbook_id: 'research-implement-review', display_name: '交付小队', lead_bot_ref: lead, member_bot_refs: [res1, impl, rev] }, { 'Idempotency-Key': 'fp-1' })).json()) as Created;
      expect(replay).toMatchObject({ team_ref: out.team_ref, replayed: true });
      const conflict = await call('POST', '/v1/agent-teams/from-playbook', { playbook_id: 'research-implement-review', display_name: '另一个', lead_bot_ref: lead, member_bot_refs: [res1, impl, rev] }, { 'Idempotency-Key': 'fp-1' });
      expect(conflict.status).toBe(409);
      expect(((await conflict.json()) as { error: { code: string } | string }).error).toBeTruthy();
    } finally { srv.stop(true); }
  });

  test('the created team is staged-dispatchable: stage roles resolve to the mapped members', async () => {
    const { c, bot, srv, call } = setup();
    try {
      const [lead, res1, impl, rev] = [bot('lead'), bot('res'), bot('impl'), bot('rev')];
      const out = (await (await call('POST', '/v1/agent-teams/from-playbook', { playbook_id: 'research-implement-review', display_name: 'T', lead_bot_ref: lead, member_bot_refs: [res1, impl, rev] })).json()) as Created;
      const team = c.store.agentTeams.get(out.team_ref)!;
      const member = (role: string) => (stagedFor(c) as unknown as { memberFor(t: unknown, r: string): { bot_ref: string } }).memberFor(team, role).bot_ref;
      expect([member('lead'), member('researcher'), member('implementer'), member('reviewer')]).toEqual([lead, res1, impl, rev]);
    } finally { srv.stop(true); }
  });

  test('validation: unknown playbook, name, missing lead, missing roles, duplicates, ownership, archived, member limit', async () => {
    const { c, bot, srv, call } = setup();
    const post = (body: unknown) => call('POST', '/v1/agent-teams/from-playbook', body);
    const err = async (res: Response) => { const j = (await res.json()) as { error: { code: string } | string }; return typeof j.error === 'string' ? j.error : j.error.code; };
    try {
      const [lead, a, b, cc] = [bot('lead'), bot('a'), bot('b'), bot('c')];
      const base = { playbook_id: 'research-implement-review', display_name: 'T', lead_bot_ref: lead, member_bot_refs: [a, b, cc] };
      const before = c.store.agentTeams.size;
      let res = await post({ ...base, playbook_id: 'nope' }); expect([res.status, await err(res)]).toEqual([400, 'invalid_argument']);
      res = await post({ ...base, display_name: '  ' }); expect(res.status).toBe(400);
      res = await post({ ...base, lead_bot_ref: undefined }); expect([res.status, await err(res)]).toEqual([400, 'missing_roles']);
      res = await post({ ...base, member_bot_refs: [a] }); expect([res.status, await err(res)]).toEqual([400, 'missing_roles']);
      res = await post({ ...base, member_bot_refs: [a, a, b] }); expect(res.status).toBe(400);
      res = await post({ ...base, member_bot_refs: [lead, b, cc] }); expect(res.status).toBe(400);
      res = await post({ ...base, member_bot_refs: [a, b, 'bot_missing'] }); expect(res.status).toBe(404);
      res = await post({ ...base, member_bot_refs: 'x' }); expect(res.status).toBe(400);
      res = await call('POST', '/v1/agent-teams/from-playbook', base, {}, 'someone-else'); expect(res.status).toBe(404);
      residentFor(c).archiveBot(owner, cc);
      res = await post(base); expect([res.status, await err(res)]).toEqual([409, 'bot_archived']);
      const extra = Array.from({ length: MAX_TEAM_MEMBERS }, (_, i) => bot(`x${i}`));
      res = await post({ ...base, member_bot_refs: [a, b, extra[0], ...extra.slice(1)] });
      expect([res.status, await err(res)]).toEqual([409, 'team_member_limit']);
      expect(c.store.agentTeams.size).toBe(before); // nothing half-created
    } finally { srv.stop(true); }
  });

  test('one-seat playbooks need only the roles they use; extra members become plain members', async () => {
    const { bot, srv, call } = setup();
    try {
      const tri = TEAM_PLAYBOOKS.find((p) => playbookSeats(p).length === 1)!;
      const [lead, a, extra] = [bot('lead'), bot('a'), bot('x')];
      const out = (await (await call('POST', '/v1/agent-teams/from-playbook', { playbook_id: tri.playbook_id, display_name: 'Small', lead_bot_ref: lead, member_bot_refs: [a, extra] })).json()) as Created;
      expect(out.team.members.find((m) => m.member_ref === extra)).toMatchObject({ role: 'member' });
      expect(out.team.members.find((m) => m.member_ref === extra)?.capabilities).toBeUndefined();
    } finally { srv.stop(true); }
  });

  test('derivePlaybookDependencies is deterministic, deduped and has no self edges', () => {
    for (const p of TEAM_PLAYBOOKS) {
      const seats = playbookSeats(p);
      const seatBot = { lead: 'L', researcher: seats.includes('researcher') ? 'R' : undefined, implementer: seats.includes('implementer') ? 'I' : undefined, reviewer: seats.includes('reviewer') ? 'V' : undefined };
      const deps = derivePlaybookDependencies(p, seatBot);
      expect(deps).toEqual(derivePlaybookDependencies(p, seatBot));
      expect(new Set(deps.map((d) => `${d.waiting_member_ref}>${d.blocking_member_ref}`)).size).toBe(deps.length);
      for (const d of deps) expect(d.waiting_member_ref).not.toBe(d.blocking_member_ref);
    }
  });
});
