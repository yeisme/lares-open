import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, ControlPlaneApiError, FakeHermesAdapter, Store, createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { inboxReadFor } from '../src/routines/inbox-extra.js';
import { stagedFor } from '../src/routines/orchestrator.js';
import { routinesFor } from '../src/routines/service.js';
import { residentFor } from '../src/resident/service.js';
import { stewardFor } from '../src/steward/service.js';
import { computeBotVitals } from '../src/resident/vitals.js';
import { payloadForEvent } from '../src/push/sender.js';
import { serializeStore, restoreStore } from '../src/persistence.js';

const owner = 'yeisme';
const fresh = () => createSeededControlPlane(undefined, owner);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    return (err as ControlPlaneApiError).code;
  }
  return 'no_error';
};
const newBot = (c: ReturnType<typeof fresh>, name: string) => c.createBot(owner, { display_name: name }, `k-${name}`).bot.bot_ref;

describe('steward = any bot', () => {
  test('setStewardBot validates ownership, supports revert', () => {
    const c = fresh();
    const s = stewardFor(c);
    const ref = newBot(c, 'Alpha');
    s.setStewardBot(owner, ref);
    expect(s.stewardBotRef(owner)).toBe(ref);
    expect(code(() => s.setStewardBot(owner, 'bot_missing'))).not.toBe('no_error');
    expect(code(() => s.setStewardBot('other', ref))).not.toBe('no_error');
    s.setStewardBot(owner, null);
    s.ensureStewardBot(owner);
    expect(s.stewardBotRef(owner)).not.toBe(ref);
  });

  test('PUT /v1/steward/bot over HTTP', async () => {
    const c = fresh();
    const ref = newBot(c, 'Beta');
    const srv = createServer(c, 0, '127.0.0.1');
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/v1/steward/bot`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-owner-ref': owner },
        body: JSON.stringify({ bot_ref: ref }),
      });
      expect([200, 401, 403]).toContain(res.status);
      if (res.status === 200) expect(((await res.json()) as { steward_bot_ref: string }).steward_bot_ref).toBe(ref);
    } finally {
      srv.stop(true);
    }
  });
});

describe('resident bots', () => {
  test('validates config and requires a prompt when enabled', () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'Res');
    expect(code(() => r.setResident(owner, ref, { enabled: true, interval_minutes: 60 }))).toBe('invalid_argument');
    expect(code(() => r.setResident(owner, ref, { interval_minutes: 1, prompt: 'x' }))).toBe('invalid_argument');
    const bot = r.setResident(owner, ref, { enabled: true, interval_minutes: 30, prompt: 'check inbox' });
    expect(bot.resident).toMatchObject({ enabled: true, interval_minutes: 30, prompt: 'check inbox' });
    expect(r.setResident(owner, ref, null).resident).toBeUndefined();
  });

  test('tick starts a run for due resident bots once per interval', async () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'Tick');
    r.setResident(owner, ref, { enabled: true, interval_minutes: 30, prompt: 'summarise' });
    const t0 = Date.now();
    const first = await r.tick(owner, t0);
    expect(first.length).toBe(1);
    const run = c.store.runs.get(first[0]!)!;
    expect(run.trigger).toBe('resident');
    expect(run.bot_ref).toBe(ref);
    expect(await r.tick(owner, t0 + 60_000)).toEqual([]);
  });

  test('resident config survives serialize/restore round-trip', () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'Persist');
    r.setResident(owner, ref, { enabled: true, interval_minutes: 45, prompt: 'p' });
    r.archiveBot(owner, newBot(c, 'Gone'));
    const copy = JSON.parse(JSON.stringify(serializeStore(c.store)));
    const restored = fresh();
    restoreStore(restored.store, copy);
    expect(restored.store.bots.get(ref)?.resident?.interval_minutes).toBe(45);
    expect([...restored.store.bots.values()].some((b) => b.archived_at)).toBe(true);
  });
});

describe('inbox & notices', () => {
  test('completed resident run lands in inbox unread and can be marked read', async () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'Inbox');
    r.setResident(owner, ref, { enabled: true, interval_minutes: 30, prompt: 'go' });
    const [runRef] = await r.tick(owner);
    const run = c.store.runs.get(runRef!)!;
    run.status = 'completed';
    c.store.emit('run.status_changed', run.ref, { run_ref: run.ref, owner_ref: owner }, { status: 'completed', trigger: run.trigger }, 1);
    const unread = r.inbox(owner, { state: 'unread' });
    expect(unread.items.some((i) => i.item_id === `run:${run.ref}`)).toBe(true);
    const notices = r.listNotices(owner, { unread_only: true });
    expect(notices.notices.some((n) => n.category === 'resident_result' && n.severity === 'success')).toBe(true);
    const marked = await r.markInbox(owner, { item_ids: [`run:${run.ref}`] });
    expect(marked.marked).toContain(`run:${run.ref}`);
    expect(r.inbox(owner, { state: 'unread' }).items.some((i) => i.item_id === `run:${run.ref}`)).toBe(false);
    const n = notices.notices[0]!;
    expect(r.markNotices(owner, { ids: [n.notification_id] }).marked).toEqual([n.notification_id]);
    expect(r.listNotices(owner, { unread_only: true }).notices.find((x) => x.notification_id === n.notification_id)).toBeUndefined();
  });

  test('push payload for resident.run_completed', () => {
    const p = payloadForEvent({
      event_type: 'resident.run_completed',
      aggregate_ref: 'bot_x',
      correlation: { owner_ref: owner, run_ref: 'run_1' },
      data: { status: 'completed', bot_ref: 'bot_x', run_ref: 'run_1' },
    } as never);
    expect(p?.title).toContain('常驻');
  });
});

describe('lifecycle & teams', () => {
  test('archive/restore guards and idempotency', () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'Old');
    expect(r.archiveBot(owner, ref).replayed).toBe(false);
    expect(r.archiveBot(owner, ref).replayed).toBe(true);
    expect(code(() => r.setResident(owner, ref, { enabled: true, prompt: 'x' }))).toBe('bot_archived');
    expect(r.restoreBot(owner, ref).archived_at).toBeNull();
    const s = stewardFor(c);
    s.setStewardBot(owner, ref);
    expect(code(() => r.archiveBot(owner, ref))).toBe('steward_bot_in_use');
  });

  test('vitals mark idle/stale by inactivity and never delete', () => {
    const c = fresh();
    const ref = newBot(c, 'Quiet');
    const bot = c.store.bots.get(ref)!;
    const now = Date.parse(bot.updated_at) + 5 * 86_400_000;
    expect(computeBotVitals(c.store, bot, now).lifecycle).toBe('idle');
    expect(computeBotVitals(c.store, bot, now + 20 * 86_400_000).lifecycle).toBe('stale');
    expect(computeBotVitals(c.store, bot, Date.parse(bot.updated_at)).lifecycle).toBe('active');
  });

  test('team overview and recommendations are read-only', () => {
    const c = fresh();
    const r = residentFor(c);
    const before = c.store.bots.size;
    const ov = r.teamOverview(owner, { sort: 'success' });
    expect(ov.teams.length).toBeGreaterThan(0);
    expect(r.recommendMembers(owner, { limit: 3 }).candidates.length).toBeLessThanOrEqual(3);
    expect(c.store.bots.size).toBe(before);
  });

  test('runNow succeeds after updating resident prompt and bot display_name without 409 conflict', async () => {
    const c = fresh();
    const r = residentFor(c);
    const ref = newBot(c, 'MutableRes');
    r.setResident(owner, ref, { enabled: true, interval_minutes: 30, prompt: 'first prompt' });
    const t0 = Date.now();
    const run1 = await r.runNow(owner, ref, t0);
    expect(run1).toBeTruthy();

    r.setResident(owner, ref, { enabled: true, interval_minutes: 30, prompt: 'updated prompt' });
    const bot = c.store.bots.get(ref)!;
    bot.display_name = 'RenamedRes';
    const run2 = await r.runNow(owner, ref, t0 + 1000);
    expect(run2).toBeTruthy();
    expect(run2).not.toBe(run1);
  });
});

describe('inbox kinds from routines/orchestration (stage_gate, check_failed, budget)', () => {
  const stagedRec = (team_ref: string, over: Record<string, unknown> = {}) => {
    const now = new Date().toISOString();
    return {
      schema: 'lares.staged_run.v1', staged_run_ref: 'srun_inbox_1', team_ref, root_run_ref: 'run_root', playbook_id: 'pb', state: 'waiting_gate', owner_ref: owner,
      stages: [
        { stage_id: 'plan', title: 'Plan', role: 'lead', order: 1, state: 'ended' },
        { stage_id: 'build', title: 'Build', role: 'implementer', order: 2, state: 'waiting_gate', gate: { reason: 'tier 2 approval needed' } },
        { stage_id: 'check', title: 'Check', role: 'reviewer', order: 3, state: 'failed', reason: 'checks failed', run_ref: 'run_chk', ended_at: now },
      ],
      attempts: { check: 2 }, feedback: {}, retry_keys: [], revision: 1, created_at: now, updated_at: now, ...over,
    };
  };

  test('items carry stable prefixes, decision gates cannot be marked read, read state is stored and survives', async () => {
    const c = fresh();
    const lead = newBot(c, 'Lead');
    const team = c.createTeam(owner, { display_name: '小队', lead_bot_ref: lead }, 'kt-inbox');
    stagedFor(c).store.runs.set('srun_inbox_1', stagedRec(team.team_ref) as never);
    routinesFor(c).store.putFiring({ firing_ref: 'frg_1', owner_ref: owner, routine_ref: 'rtn_x', trigger_kind: 'cron', slot_key: 's', decision: 'start_failed', reason: 'boom', fired_at: new Date().toISOString(), finished_at: new Date().toISOString() });
    const r = residentFor(c);
    const all = r.inbox(owner, { state: 'all' });
    const byId = Object.fromEntries(all.items.map((i) => [i.item_id, i]));
    const gate = byId['stage_gate:srun_inbox_1:build']!;
    expect(gate).toMatchObject({ kind: 'stage_gate', needs_decision: true, severity: 'warning', team_ref: team.team_ref, staged_run_ref: 'srun_inbox_1', summary: 'tier 2 approval needed', read: false });
    expect(gate.target).toEqual({ kind: 'staged_run', ref: 'srun_inbox_1' });
    const stageFail = byId['check_failed:stage:srun_inbox_1:check:a2:failed']!;
    expect(stageFail).toMatchObject({ kind: 'check_failed', needs_decision: false, run_ref: 'run_chk', staged_run_ref: 'srun_inbox_1' });
    const firingFail = byId['check_failed:firing:frg_1']!;
    expect(firingFail).toMatchObject({ kind: 'check_failed', routine_ref: 'rtn_x', url: '#/routines' });
    expect(all.by_kind).toMatchObject({ stage_gate: 1, check_failed: 2, budget: 0, run_result: expect.any(Number), approval: expect.any(Number) });

    // type filter and unread list
    expect(r.inbox(owner, { state: 'all', kind: 'check_failed' }).items).toHaveLength(2);

    const res = await r.markInbox(owner, { item_ids: [gate.item_id, stageFail.item_id, 'stage_gate:srun_inbox_1:ghost'] });
    expect(res.marked).toEqual([stageFail.item_id]);
    expect(res.skipped).toEqual([{ item_id: gate.item_id, reason: 'needs_decision' }, { item_id: 'stage_gate:srun_inbox_1:ghost', reason: 'unknown_item' }]);
    expect(r.inbox(owner, { state: 'all' }).items.find((i) => i.item_id === stageFail.item_id)!.read).toBe(true);

    // mark-all only touches non-decision items and is reversible
    const allRes = await r.markInbox(owner, { all: true });
    expect(allRes.marked).toContain(firingFail.item_id);
    expect(allRes.marked).not.toContain(gate.item_id);
    await r.markInbox(owner, { item_ids: [firingFail.item_id], read: false });
    expect(r.inbox(owner, { state: 'unread' }).items.map((i) => i.item_id)).toContain(firingFail.item_id);

    // a retry bumps the attempt counter -> a new item id, so a fixed-then-failed-again stage is not silently read
    (stagedFor(c).store.runs.get('srun_inbox_1')!.attempts as Record<string, number>).check = 3;
    expect(r.inbox(owner, { state: 'all' }).items.find((i) => i.item_id === 'check_failed:stage:srun_inbox_1:check:a3:failed')!.read).toBe(false);

    // the gate leaves the inbox when it is decided
    stagedFor(c).store.runs.get('srun_inbox_1')!.stages[1]!.state = 'ended';
    expect(r.inbox(owner, { state: 'all' }).items.some((i) => i.item_id.startsWith('stage_gate:'))).toBe(false);
  });

  test('old failures and cancelled staged runs are not inbox material; existing kinds keep their shape', () => {
    const c = fresh();
    const lead = newBot(c, 'Lead2');
    const team = c.createTeam(owner, { display_name: '小队2', lead_bot_ref: lead }, 'kt-inbox2');
    const old = new Date(Date.now() - 8 * 86_400_000).toISOString();
    stagedFor(c).store.runs.set('srun_inbox_1', stagedRec(team.team_ref, { updated_at: old }) as never);
    stagedFor(c).store.runs.set('srun_inbox_2', stagedRec(team.team_ref, { staged_run_ref: 'srun_inbox_2', state: 'cancelled' }) as never);
    routinesFor(c).store.putFiring({ firing_ref: 'frg_old', owner_ref: owner, routine_ref: 'rtn_x', trigger_kind: 'cron', slot_key: 's2', decision: 'start_failed', fired_at: old, finished_at: old });
    const items = residentFor(c).inbox(owner, { state: 'all' }).items;
    expect(items.filter((i) => i.kind === 'check_failed')).toHaveLength(0);
    for (const i of items) expect(i.schema).toBe('lares.inbox_item.v1');
  });

  test('routines disabled: no extra kinds', () => {
    const c = fresh();
    const lead = newBot(c, 'Lead3');
    const team = c.createTeam(owner, { display_name: '小队3', lead_bot_ref: lead }, 'kt-inbox3');
    stagedFor(c).store.runs.set('srun_inbox_1', stagedRec(team.team_ref) as never);
    process.env.LARES_ROUTINES_ENABLED = 'false';
    try {
      expect(residentFor(c).inbox(owner, { state: 'all' }).items.filter((i) => i.kind === 'stage_gate')).toHaveLength(0);
    } finally { delete process.env.LARES_ROUTINES_ENABLED; }
  });

  test('read state persists through assistant_inbox_read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-inbox-'));
    try {
      const db1 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c1 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await inboxReadFor(c1).attach(db1.db);
      inboxReadFor(c1).set(owner, 'check_failed:firing:frg_1', true);
      inboxReadFor(c1).set(owner, 'check_failed:firing:frg_2', true);
      inboxReadFor(c1).set(owner, 'check_failed:firing:frg_2', false);
      await inboxReadFor(c1).settle();
      await db1.close();
      const db2 = await createPgliteAssistantDb(join(dir, 'pg'));
      const c2 = new ControlPlane(new Store(), new FakeHermesAdapter());
      await inboxReadFor(c2).attach(db2.db);
      expect(inboxReadFor(c2).isRead(owner, 'check_failed:firing:frg_1')).toBe(true);
      expect(inboxReadFor(c2).isRead(owner, 'check_failed:firing:frg_2')).toBe(false);
      await db2.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
