import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {ControlPlaneApiError, createSeededControlPlane, createServer, FakeHermesAdapter} from '../src/core.js';

const owner = 'yeisme';
const fresh = (stepDelayMs: number | null = null) => {
  const control = createSeededControlPlane(new FakeHermesAdapter(), owner);
  control.fakeReplyDelayMs = null;
  control.artifacts.stepDelayMs = stepDelayMs;
  return control;
};
const errCode = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    return `${(err as ControlPlaneApiError).status}:${(err as ControlPlaneApiError).code}`;
  }
  return 'no_error';
};

describe('run artifacts', () => {
  test('capabilities declare run steps, artifacts and byte limit', () => {
    const caps = fresh().capabilities(owner);
    expect(caps.features.run_steps).toBe(true);
    expect(caps.features.artifacts).toBe(true);
    expect(caps.limits.max_artifact_bytes).toBe(8388608);
  });

  test('seeded steps are ordered, safe-length and linked to artifacts', () => {
    const c = fresh();
    const {steps, step_summary} = c.listRunSteps(owner, 'run_lead_01');
    expect(steps.map((s) => s.seq)).toEqual(steps.map((_, i) => i + 1));
    expect(steps.every((s) => s.title.length <= 120 && s.source === 'hermes')).toBe(true);
    const write = steps.find((s) => s.kind === 'write')!;
    expect(write.artifact_refs).toEqual(['art_seed_weekly_brief']);
    expect(c.artifacts.require(owner, 'art_seed_weekly_brief').step_ref).toBe(write.step_ref);
    expect(step_summary).toMatchObject({done: steps.length, source: 'hermes'});
    const unknown = c.listRunSteps(owner, 'run_unknown_02').steps.at(-1)!;
    expect(unknown.status).toBe('unknown');
    const snap = c.snapshot(owner);
    expect(snap.artifacts_recent.length).toBeGreaterThan(5);
    expect(snap.artifacts_recent.length).toBeLessThanOrEqual(50);
    const lead = snap.runs.find((r: {ref: string}) => r.ref === 'run_team_lead_04') as {step_summary?: {current_kind?: string}};
    expect(lead.step_summary?.current_kind).toBe('think');
  });

  test('steps of another owner run are 404', async () => {
    const c = fresh();
    expect(await errCode(() => c.listRunSteps('mallory', 'run_lead_01'))).toBe('404:not_found');
    expect(await errCode(() => c.artifacts.require('mallory', 'art_seed_weekly_brief'))).toBe('404:not_found');
  });

  test('fake script advances in order, posts artifacts, ends the run without completing the goal', async () => {
    const c = fresh(1);
    const goalBefore = c.getGoal(owner, 'goal_weekly_ops_01')!.status;
    const seqStart = c.store.events.length;
    const {run} = await c.dispatchToTeam(owner, 'team_daily_steward', {brief: '整理本周待办'}, 'art-d1');
    await c.flushReplies();
    const steps = c.listRunSteps(owner, run.ref).steps;
    expect(steps.map((s) => s.kind)).toEqual(['plan', 'search', 'read', 'tool_call', 'write', 'output']);
    expect(steps.every((s) => s.status === 'done' && s.source === 'hermes')).toBe(true);
    const events = c.store.events.slice(seqStart);
    const stepEvents = events.filter((e) => e.event_type.startsWith('run.step_') && e.aggregate_ref === run.ref);
    expect(stepEvents.length).toBe(12);
    expect(stepEvents.map((e) => `${e.event_type.slice(9)}:${e.data.seq}`)).toEqual(steps.flatMap((s) => [`started:${s.seq}`, `finished:${s.seq}`]));
    const created = events.filter((e) => e.event_type === 'artifact.created');
    expect(created.length).toBe(3);
    expect(c.store.runs.get(run.ref)!.status).toBe('completed');
    expect(c.store.runs.get(run.ref)!.summary).toContain('本次结束');
    expect(c.getGoal(owner, 'goal_weekly_ops_01')!.status).toBe(goalBefore);
    const produced = steps.flatMap((s) => s.artifact_refs);
    const teamMsgs = c.listTeamMessages(owner, 'team_daily_steward').messages;
    expect(teamMsgs.some((m) => (m.attachments ?? []).join() === produced.join())).toBe(true);
    const listed = c.artifacts.list(owner, false, {run_ref: run.ref});
    expect(listed.artifacts.map((a) => a.artifact_ref).sort()).toEqual([...produced].sort());
    expect(listed.artifacts.every((a) => a.team_ref === 'team_daily_steward')).toBe(true);
  });

  test('stopping a scripted run skips its running step', async () => {
    const c = fresh(5);
    const {run} = await c.dispatchToTeam(owner, 'team_daily_steward', {}, 'art-stop');
    await c.stopRun(owner, run.ref);
    await c.flushReplies();
    const steps = c.listRunSteps(owner, run.ref).steps;
    expect(steps.length).toBe(1);
    expect(steps[0].status).toBe('skipped');
    expect(c.store.runs.get(run.ref)!.status).toBe('cancelled');
  });

  test('real mode synthesizes accepted / running / end segments only', async () => {
    const c = fresh(null);
    const {run} = await c.dispatchToTeam(owner, 'team_daily_steward', {}, 'art-real');
    let steps = c.listRunSteps(owner, run.ref).steps;
    expect(steps.map((s) => [s.kind, s.status, s.source])).toEqual([
      ['plan', 'done', 'control_plane_synth'],
      ['tool_call', 'running', 'control_plane_synth'],
    ]);
    await c.stopRun(owner, run.ref);
    steps = c.listRunSteps(owner, run.ref).steps;
    expect(steps.map((s) => [s.kind, s.status])).toEqual([
      ['plan', 'done'],
      ['tool_call', 'skipped'],
      ['output', 'skipped'],
    ]);
    expect(steps.at(-1)!.title).toBe('本次结束');
  });

  test('artifact list paginates newest first and rejects unknown kind', async () => {
    const c = fresh();
    const first = c.artifacts.list(owner, false, {limit: '5'});
    expect(first.artifacts.length).toBe(5);
    expect(first.next_cursor).toBe('5');
    const dates = first.artifacts.map((a) => a.created_at);
    expect(dates).toEqual([...dates].sort().reverse());
    const second = c.artifacts.list(owner, false, {limit: '5', cursor: first.next_cursor!});
    expect(second.artifacts[0].artifact_ref).not.toBe(first.artifacts[0].artifact_ref);
    expect(c.artifacts.list(owner, false, {kind: 'audio'}).artifacts.every((a) => a.kind === 'audio')).toBe(true);
    expect(await errCode(() => c.artifacts.list(owner, false, {kind: 'hologram'}))).toBe('400:invalid_argument');
    expect(c.artifacts.list('mallory', false, {}).artifacts).toEqual([]);
  });

  test('locked device hides private excerpt and peaks', () => {
    const c = fresh();
    const csvOpen = c.artifacts.project(c.artifacts.require(owner, 'art_seed_expense'), false);
    expect(csvOpen.preview.excerpt).toBeTruthy();
    const csvLocked = c.artifacts.project(c.artifacts.require(owner, 'art_seed_expense'), true);
    expect(csvLocked.preview.excerpt).toBeUndefined();
    const pub = c.artifacts.project(c.artifacts.require(owner, 'art_seed_weekly_brief'), true);
    expect(pub.preview.excerpt).toBeTruthy();
    expect('owner_ref' in csvLocked).toBe(false);
    expect('content' in csvLocked).toBe(false);
  });

  test('fake bot reply attaches a matching artifact', async () => {
    const c = fresh();
    c.fakeReplyDelayMs = 0;
    c.sendBotMessage(owner, 'bot_hermes_steward', {body: '帮我做个晨会视频'}, 'art-msg');
    await c.flushReplies();
    const last = c.listBotMessages(owner, 'bot_hermes_steward').messages.at(-1)!;
    expect(last.author.kind).toBe('bot');
    expect(last.attachments?.length).toBe(1);
    expect(c.artifacts.require(owner, last.attachments![0]).kind).toBe('video');
  });
});

describe('artifact http', () => {
  let server: ReturnType<typeof createServer>;
  const control = fresh();
  beforeAll(() => {
    server = createServer(control, 0);
  });
  afterAll(() => server.stop());
  const call = (path: string, init: RequestInit = {}, user = owner) =>
    fetch('http://localhost:' + server.port + path, {...init, headers: {'x-user-ref': user, ...(init.headers ?? {})}});

  test('steps and list routes', async () => {
    const steps = (await (await call('/v1/runs/run_lead_01/steps')).json()) as {steps: unknown[]};
    expect(steps.steps.length).toBe(5);
    expect((await call('/v1/runs/run_lead_01/steps', {}, 'mallory')).status).toBe(404);
    const list = (await (await call('/v1/artifacts?kind=image&limit=2')).json()) as {artifacts: {kind: string}[]; next_cursor: string | null};
    expect(list.artifacts.length).toBe(2);
    expect(list.next_cursor).toBe('2');
    expect((await call('/v1/artifacts?kind=hologram')).status).toBe(400);
    expect((await call('/v1/artifacts/art_seed_weekly_brief', {}, 'mallory')).status).toBe(404);
    const detail = (await (await call('/v1/artifacts/art_seed_weekly_brief')).json()) as {content_path: string};
    expect(detail.content_path).toBe('/v1/artifacts/art_seed_weekly_brief/content');
  });

  test('content honours range, nosniff and svg sandbox', async () => {
    const full = await call('/v1/artifacts/art_seed_standup/content');
    expect(full.status).toBe(200);
    expect(full.headers.get('x-content-type-options')).toBe('nosniff');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    const size = (await full.arrayBuffer()).byteLength;
    const part = await call('/v1/artifacts/art_seed_standup/content', {headers: {range: 'bytes=0-99'}});
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-99/${size}`);
    expect((await part.arrayBuffer()).byteLength).toBe(100);
    const tail = await call('/v1/artifacts/art_seed_standup/content', {headers: {range: 'bytes=-10'}});
    expect(tail.status).toBe(206);
    const bad = await call('/v1/artifacts/art_seed_standup/content', {headers: {range: `bytes=${size}-`}});
    expect(bad.status).toBe(416);
    expect(bad.headers.get('content-range')).toBe(`bytes */${size}`);
    const svg = await call('/v1/artifacts/art_seed_layout/content');
    expect(svg.headers.get('content-security-policy')).toBe('sandbox');
    const viaQuery = await fetch('http://localhost:' + server.port + '/v1/artifacts/art_seed_cells/content?user_ref=' + owner);
    expect(viaQuery.status).toBe(200);
    expect(viaQuery.headers.get('content-type')).toBe('image/png');
  });

  test('locked device returns 423 for private content only', async () => {
    control.store.deviceLocked.set(owner, true);
    try {
      const priv = await call('/v1/artifacts/art_seed_layout/content');
      expect(priv.status).toBe(423);
      expect(((await priv.json()) as {error: {code: string; recovery: string}}).error).toMatchObject({code: 'device_locked', recovery: 'unlock_device'});
      expect((await call('/v1/artifacts/art_seed_cells/content')).status).toBe(200);
    } finally {
      control.store.deviceLocked.set(owner, false);
    }
  });
});
