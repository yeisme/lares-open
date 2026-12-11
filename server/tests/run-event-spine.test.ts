import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION, migrateAssistantDb } from '../src/db/migrate.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { BACKFILL_WINDOW_MS, RunEventSpine } from '../src/spine/run-events.js';

const owner = 'yeisme';

describe('run_event.v1 Event Spine', () => {
  test('migration records the spine version and (owner_ref, dedupe_key) is unique; events survive a restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-spine-'));
    try {
      const pg1 = await createPgliteAssistantDb(join(dir, 'pg'));
      await migrateAssistantDb(pg1.db);
      const versions = (await pg1.db.execute(sql`SELECT version FROM assistant_schema_migrations`)) as unknown as Array<{ version: string }>;
      expect(versions.map((v) => v.version)).toContain(ASSISTANT_EXECUTION_SPINE_SCHEMA_VERSION);
      // idempotent re-run
      await migrateAssistantDb(pg1.db);

      const s1 = new RunEventSpine();
      await s1.attach(pg1.db, owner);
      const first = s1.record(owner, { run_id: 'run_p', kind: 'tool.started', source: 'native', tool: 'Edit', source_call_id: 'c1', body: { content: 'x' } });
      s1.record(owner, { run_id: 'run_p', kind: 'tool.started', source: 'native', tool: 'Edit', source_call_id: 'c1' });
      s1.record(owner, { run_id: 'run_p', kind: 'usage.reported', source: 'native', turn_id: 't1', tokens: { state: 'unknown' } });
      s1.record(owner, { run_id: 'run_p', kind: 'usage.reported', source: 'transcript', turn_id: 't1', tokens: { input: 7, state: 'actual' } });
      await s1.settle();
      const rows = (await pg1.db.execute(sql`SELECT dedupe_key FROM assistant_run_events WHERE owner_ref = ${owner}`)) as unknown as Array<{ dedupe_key: string }>;
      expect(rows).toHaveLength(2);
      let dup = false;
      try {
        await pg1.db.execute(sql`INSERT INTO assistant_run_events (owner_ref, dedupe_key, event_ref, run_ref, kind, seq, source) VALUES (${owner}, ${rows[0]!.dedupe_key}, 'evt_x', 'run_p', 'tool.started', 99, 'hook')`);
      } catch {
        dup = true;
      }
      expect(dup).toBe(true);
      await pg1.close();

      const pg2 = await createPgliteAssistantDb(join(dir, 'pg'));
      const s2 = new RunEventSpine();
      await s2.attach(pg2.db, owner);
      const restored = s2.list(owner, new Set(['run_p']));
      expect(restored).toHaveLength(2);
      expect(restored.find((e) => e.kind === 'usage.reported')!.tokens).toEqual({ input: 7, state: 'actual' });
      if ('rejected' in first) throw new Error('unexpected');
      expect(s2.blob(owner, first.event.evidence_ref!)!.body.content).toBe('x');
      // seq 继续单调递增
      const next = s2.record(owner, { run_id: 'run_p', kind: 'turn.finished', source: 'native', source_call_id: 'tf' });
      if ('rejected' in next) throw new Error('unexpected');
      expect(next.event.seq).toBe(3);
      await s2.settle();
      await pg2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Herdr disconnect writes observability.gap, Run status unchanged; reconnect closes it; transcript backfills within 15 minutes', () => {
    const cp = createSeededControlPlane(undefined, owner);
    try {
      const run = cp.store.runs.get('run_team_lead_04')!;
      const before = run.status;
      cp.store.emit('herdr.observability_disconnected', run.ref, { run_ref: run.ref, owner_ref: owner }, { reason: 'observability_disconnected', detail: 'socket closed' }, run.revision, 'herdr');
      // 再断一次不重复开缺口
      cp.store.emit('herdr.observability_disconnected', run.ref, { run_ref: run.ref, owner_ref: owner }, { reason: 'observability_disconnected' }, run.revision, 'herdr');
      expect(run.status).toBe(before);
      const gaps = cp.runEvents.openGaps(owner, run.ref);
      expect(gaps).toHaveLength(1);
      expect(gaps[0]!.status).toBe('unknown');
      // 事件进 owner 事件序列（/v1/ui/events 投影）
      expect(cp.store.events.some((e) => e.event_type === 'run.event_recorded' && e.data.kind === 'observability.gap')).toBe(true);

      cp.store.emit('herdr.state_changed', run.ref, { run_ref: run.ref, owner_ref: owner }, { state: 'working' }, run.revision, 'herdr');
      expect(cp.runEvents.openGaps(owner, run.ref)).toHaveLength(0);
      const filled = cp.runEvents.backfill(owner, run.ref, [
        { kind: 'tool.started', tool: 'Bash', target: 'bun test', started_at: '2026-11-17T10:00:00.100Z' },
        { kind: 'tool.started', tool: 'Bash', target: 'bun test', started_at: '2026-11-17T10:00:00.200Z' },
      ]);
      expect(filled).toEqual({ recorded: 2, replayed: 0 });
      // 同一份 transcript 再刷一次：全部去重
      expect(cp.runEvents.backfill(owner, run.ref, [
        { kind: 'tool.started', tool: 'Bash', target: 'bun test', started_at: '2026-11-17T10:00:00.100Z' },
        { kind: 'tool.started', tool: 'Bash', target: 'bun test', started_at: '2026-11-17T10:00:00.200Z' },
      ])).toEqual({ recorded: 0, replayed: 2 });
      const views = cp.listRunEventViews(owner, run.ref)!;
      expect(views.run_events.filter((e) => e.backfill && e.source === 'transcript')).toHaveLength(2);
      expect(run.status).toBe(before);
    } finally {
      cp.dispose();
    }
  });

  test('backfill window closes 15 minutes after the Run reaches a terminal state', () => {
    let nowMs = Date.parse('2026-11-17T10:00:00Z');
    const spine = new RunEventSpine({ now: () => nowMs, runEndedAt: () => '2026-11-17T10:00:00Z' });
    expect(spine.backfill(owner, 'run_t', [{ kind: 'usage.reported', turn_id: 't', tokens: { input: 1, state: 'actual' } }]).recorded).toBe(1);
    nowMs += BACKFILL_WINDOW_MS + 1;
    expect(spine.backfill(owner, 'run_t', [{ kind: 'tool.started', tool: 'x' }])).toEqual({ recorded: 0, replayed: 0, rejected: 'backfill_window_closed' });
    expect(spine.record(owner, { run_id: 'run_t', kind: 'usage.reported', source: 'transcript', turn_id: 't2' })).toEqual({ rejected: 'backfill_window_closed' });
    // native 不受回填窗口约束
    expect('event' in spine.record(owner, { run_id: 'run_t', kind: 'session.ended', source: 'native', source_call_id: 'end' })).toBe(true);
  });

  test('/v1/runs/{ref}/events, CLI run events and MCP run.events share one projection including child Runs', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const srv = createServer(cp, 0, '127.0.0.1');
    try {
      cp.runEvents.record(owner, { run_id: 'run_team_lead_04', kind: 'turn.started', source: 'native', source_call_id: 'turn_a' });
      cp.runEvents.record(owner, { run_id: 'run_sub_research_05', parent_run_id: 'run_team_lead_04', kind: 'tool.started', source: 'native', tool: 'Read', source_call_id: 'c_child' });
      cp.runEvents.record(owner, { run_id: 'run_lead_01', kind: 'tool.started', source: 'native', tool: 'Other', source_call_id: 'c_other' });

      const res = await fetch(`http://127.0.0.1:${srv.port}/v1/runs/run_team_lead_04/events`, { headers: { 'x-user-ref': owner } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { events: unknown[]; schema: string; family: string[]; run_events: Array<{ run_id: string; kind: string; tool?: string; schema: string }> };
      expect(Array.isArray(body.events)).toBe(true);
      expect(body.schema).toBe('assistant.run_event.v1');
      expect(body.family).toEqual(expect.arrayContaining(['run_team_lead_04', 'run_sub_research_05', 'run_sub_research_06']));
      const spineOnly = body.run_events.filter((e) => e.kind === 'turn.started' || e.tool === 'Read' || e.tool === 'Other');
      expect(spineOnly.map((e) => e.run_id).sort()).toEqual(['run_sub_research_05', 'run_team_lead_04']);
      expect(body.run_events.every((e) => e.schema === 'assistant.run_event.v1')).toBe(true);

      const cli = await executeCliArgs(['run', 'events', 'run_team_lead_04', '--json'], cp, owner);
      expect(cli.exitCode).toBe(0);
      const cliBody = JSON.parse(cli.stdout) as { command: string; data: { run_events: unknown[] } };
      expect(cliBody.command).toBe('run.events');
      expect(cliBody.data.run_events).toEqual(body.run_events as unknown[]);

      const ev = await executeCliArgs(['run', 'events', 'run_team_lead_04', '--events'], cp, owner);
      const lines = ev.stdout.split('\n').map((l) => JSON.parse(l) as { type: string; kind?: string });
      expect(lines.filter((l) => l.type === 'run_event').length).toBe(body.run_events.length);

      const mcp = new PersonalAssistantMcpServer(cp, owner);
      const out = await mcp.execute(owner, { action: 'run.events', params: { run_ref: 'run_team_lead_04' } });
      expect(out.status).toBe('success');
      expect((out.data as { run_events: unknown[] }).run_events).toEqual(body.run_events as unknown[]);

      expect((await fetch(`http://127.0.0.1:${srv.port}/v1/runs/run_missing/events`, { headers: { 'x-user-ref': owner } })).status).toBe(404);
    } finally {
      srv.stop(true);
      cp.dispose();
    }
  });
});
