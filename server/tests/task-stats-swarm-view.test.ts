import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { ControlPlane, createServer } from '../src/core.js';
import { createPgliteAssistantDb } from '../src/db/client.js';
import {
  ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_CHECKSUM,
  ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION,
  ensureAssistantSchema,
} from '../src/db/migrate.js';
import { TaskStatsService, attachTaskStatsDb, taskStatsFor } from '../src/stats/task-stats.js';

const openedDbs: Array<{ close: () => Promise<void> }> = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const db of openedDbs.splice(0)) {
    await db.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('TaskStatsService & Task Completion Stats HTTP API', () => {
  test('aggregates timing, per-model tokens, nullable cost, tools, code diff, artifacts, governance, evidence and markdown', async () => {
    const control = new ControlPlane();
    const owner = 'owner-stats';
    const server = createServer(control, 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    try {
      const goal = control.createGoal(owner, { title: 'Ship M3 stats', success_criteria: 'All checks pass' });
      const startedAt = '2026-11-30T10:00:00.000Z';
      const claimedAt = '2026-11-30T10:00:02.000Z';
      const endedAt = '2026-11-30T10:01:02.000Z';
      const runRef = 'run_stats_demo_1';

      control.store.runs.set(runRef, {
        ref: runRef,
        owner_ref: owner,
        goal_ref: goal.ref,
        role: 'implementer',
        status: 'completed',
        trigger: 'manual',
        idempotency_key: 'idem_stats_1',
        summary: 'Implement M3 stats engine',
        bot_ref: 'bot_lead',
        queue_enqueued_at: startedAt,
        queue_claimed_at: claimedAt,
        reconcile_outcome: 'confirmed_succeeded',
        revision: 2,
        created_at: startedAt,
        updated_at: endedAt,
      });

      control.store.runSteps.set(runRef, [
        {
          schema: 'assistant.run_step.v1',
          step_ref: 'step_1',
          run_ref: runRef,
          seq: 1,
          kind: 'think',
          title: 'Design schema',
          status: 'done',
          started_at: '2026-11-30T10:00:02.000Z',
          ended_at: '2026-11-30T10:00:12.000Z',
          artifact_refs: [],
          source: 'pa_native',
        },
        {
          schema: 'assistant.run_step.v1',
          step_ref: 'step_2',
          run_ref: runRef,
          seq: 2,
          kind: 'write',
          title: 'Edit task-stats.ts',
          status: 'done',
          started_at: '2026-11-30T10:00:12.000Z',
          ended_at: '2026-11-30T10:00:32.000Z',
          tool_name: 'edit_file',
          artifact_refs: [],
          source: 'pa_native',
          diff: [
            {
              path: 'server/src/stats/task-stats.ts',
              old_text: 'const a = 1;\nconst b = 2;',
              new_text: 'const a = 1;\nconst b = 3;\nconst c = 4;',
            },
          ],
        },
        {
          schema: 'assistant.run_step.v1',
          step_ref: 'step_3',
          run_ref: runRef,
          seq: 3,
          kind: 'tool_call',
          title: 'Run lint',
          status: 'failed',
          started_at: '2026-11-30T10:00:32.000Z',
          ended_at: '2026-11-30T10:00:37.000Z',
          tool_name: 'run_command',
          artifact_refs: [],
          source: 'pa_native',
        },
        {
          schema: 'assistant.run_step.v1',
          step_ref: 'step_4',
          run_ref: runRef,
          seq: 4,
          kind: 'approval_wait',
          title: 'Wait for owner approval',
          status: 'done',
          started_at: '2026-11-30T10:00:37.000Z',
          ended_at: '2026-11-30T10:00:52.000Z',
          artifact_refs: [],
          source: 'pa_native',
        },
      ]);

      // Record usage with one priced model and one unknown-cost model -> total cost MUST be null (never 0)
      control.usage.recordUsage(owner, {
        run_ref: runRef,
        bot_ref: 'bot_lead',
        runtime_kind: 'pa_native',
        provider_ref: 'anthropic',
        model_ref: 'claude-sonnet-4',
        input_tokens: 1200,
        output_tokens: 400,
        cache_read_tokens: 300,
        cost_minor: 45,
        currency: 'USD',
        cost_state: 'actual',
      });
      control.usage.recordUsage(owner, {
        run_ref: runRef,
        bot_ref: 'bot_lead',
        runtime_kind: 'pa_native',
        provider_ref: 'local',
        model_ref: 'local-embed',
        input_tokens: 500,
        output_tokens: 0,
        cost_state: 'unknown',
      });

      control.store.approvals.set('appr_stats_1', {
        ref: 'appr_stats_1',
        owner_ref: owner,
        run_ref: runRef,
        status: 'approved',
        revision: 1,
        created_at: '2026-11-30T10:00:37.000Z',
        updated_at: '2026-11-30T10:00:52.000Z',
      });

      control.store.evidence.set('ev_stats_1', {
        ref: 'ev_stats_1',
        owner_ref: owner,
        goal_ref: goal.ref,
        source_ref: runRef,
        summary: 'All unit tests passed',
        created_at: endedAt,
      });

      const art = control.artifacts.webLink(owner, 'Verification Report', 'https://example.com/report', {
        run_ref: runRef,
        goal_ref: goal.ref,
      });
      expect(art.artifact_ref).toBeTruthy();

      // Record via POST /v1/stats/tasks/:ref/record with extra media_units
      const recRes = await call(`/v1/stats/tasks/${runRef}/record`, {
        method: 'POST',
        body: JSON.stringify({
          media_units: { screenshots: 2 },
        }),
      });
      expect(recRes.status).toBe(201);
      const recBody = (await recRes.json()) as { stats: Record<string, any>; markdown: string };
      const s = recBody.stats;
      expect(s.task_ref).toBe(runRef);
      expect(s.subject_kind).toBe('run');
      expect(s.timing.total_ms).toBe(60_000);
      expect(s.timing.thinking_ms).toBe(10_000);
      expect(s.timing.tool_ms).toBe(25_000);
      expect(s.timing.approval_wait_ms).toBe(15_000);
      expect(s.timing.queue_ms).toBe(2_000);
      expect(s.tokens.input).toBe(1700);
      expect(s.tokens.output).toBe(400);
      expect(s.tokens.cached).toBe(300);
      expect(s.tokens.total).toBe(2400);
      expect(s.media_units.screenshots).toBe(2);
      // Unknown cost in one model => overall cost_minor must remain null, never 0!
      expect(s.cost_minor).toBeNull();
      expect(s.cost_state).toBe('unknown');
      expect(s.tools.total_calls).toBe(2);
      expect(s.tools.succeeded_calls).toBe(1);
      expect(s.tools.failed_calls).toBe(1);
      expect(s.tools.success_rate).toBe(0.5);
      expect(s.code_changes.files_modified).toBe(1);
      expect(s.code_changes.lines_added).toBe(2);
      expect(s.code_changes.lines_deleted).toBe(1);
      expect(s.artifacts.total).toBe(1);
      expect(s.governance.approvals_approved).toBe(1);
      expect(s.governance.human_interventions).toBeGreaterThanOrEqual(1);
      expect(s.governance.reconciles).toBeGreaterThanOrEqual(1);
      expect(s.has_completion_evidence).toBe(true);
      expect(s.completion_evidence_refs).toContain('ev_stats_1');
      expect(recBody.markdown).toContain('N/A (unknown)');
      expect(recBody.markdown).toContain('Task Completion Retrospective');

      // GET /v1/stats/tasks/:ref?format=markdown
      const mdRes = await call(`/v1/stats/tasks/${runRef}?format=markdown`);
      expect(mdRes.status).toBe(200);
      expect(mdRes.headers.get('content-type')).toContain('text/markdown');
      const mdText = await mdRes.text();
      expect(mdText).toContain('edit_file');
      expect(mdText).toContain('+2 / -1');

      // GET /v1/stats/tasks summary & trends
      const listRes = await call('/v1/stats/tasks?days=30');
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as Record<string, any>;
      expect(listBody.schema).toBe('assistant.task_stats_list.v1');
      expect(listBody.summary.total_tasks).toBeGreaterThanOrEqual(1);
      expect(listBody.summary.with_evidence_count).toBeGreaterThanOrEqual(1);
      expect(listBody.summary.cost_minor).toBeNull();
      expect(listBody.trends.length).toBeGreaterThanOrEqual(1);

      // Lock-screen 423 fail-closed on POST /v1/stats/tasks/:ref/record
      control.store.deviceLocked.set(owner, true);
      const lockedRes = await call(`/v1/stats/tasks/${runRef}/record`, {
        method: 'POST',
        body: JSON.stringify({ status: 'completed' }),
      });
      expect(lockedRes.status).toBe(423);
    } finally {
      server.stop();
    }
  });

  test('PGlite migration task_completion_stats_v1 is idempotent and persists across DB restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-task-stats-pglite-'));
    tempDirs.push(dir);
    const owner = 'owner-pglite';

    // Boot #1: migrate twice (idempotent), record one priced task and one unknown-cost task, close DB
    const first = await createPgliteAssistantDb(dir);
    openedDbs.push(first);
    await ensureAssistantSchema(first.db);
    await ensureAssistantSchema(first.db);

    const migRows = (await first.db.execute(
      sql`SELECT checksum FROM assistant_schema_migrations WHERE version = ${ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_VERSION}`,
    )) as unknown as Array<{ checksum: string }>;
    expect(migRows[0]?.checksum).toBe(ASSISTANT_TASK_COMPLETION_STATS_SCHEMA_CHECKSUM);

    const cp1 = new ControlPlane();
    await attachTaskStatsDb(cp1, first.db);

    const recUnknown = await taskStatsFor(cp1).record(owner, 'task_unknown_cost', {
      subject_kind: 'plan',
      title: 'Plan without pricing',
      status: 'completed',
      timing: { total_ms: 4200, thinking_ms: 1200, tool_ms: 2000, approval_wait_ms: 500 },
      models: [{ model_ref: 'custom-local', input_tokens: 900, output_tokens: 300, cost_minor: null, cost_state: 'unknown' }],
      has_completion_evidence: true,
      completion_evidence_refs: ['ev_p1'],
    });
    expect(recUnknown.created).toBe(true);
    expect(recUnknown.record.cost_minor).toBeNull();

    const recPriced = await taskStatsFor(cp1).record(owner, 'task_priced', {
      subject_kind: 'swarm',
      title: 'Priced swarm task',
      status: 'completed',
      timing: { total_ms: 8800, thinking_ms: 2000, tool_ms: 6000 },
      models: [{ model_ref: 'gpt-5', input_tokens: 1000, output_tokens: 500, cost_minor: 125, currency: 'USD', cost_state: 'actual' }],
      code_changes: { files_modified: 3, lines_added: 120, lines_deleted: 15, paths: ['a.ts', 'b.ts', 'c.ts'] },
      has_completion_evidence: false,
    });
    expect(recPriced.record.cost_minor).toBe(125);

    await first.close();
    openedDbs.pop();

    // Boot #2: reopen same PGlite directory with a brand-new ControlPlane & TaskStatsService
    const second = await createPgliteAssistantDb(dir);
    openedDbs.push(second);
    const cp2 = new ControlPlane();
    const recoveredSvc = new TaskStatsService(cp2);
    await recoveredSvc.attach(second.db);

    const loadedUnknown = await recoveredSvc.get(owner, 'task_unknown_cost');
    expect(loadedUnknown.title).toBe('Plan without pricing');
    expect(loadedUnknown.cost_minor).toBeNull();
    expect(loadedUnknown.cost_state).toBe('unknown');
    expect(loadedUnknown.has_completion_evidence).toBe(true);
    expect(loadedUnknown.tokens.total).toBe(1200);

    const loadedPriced = await recoveredSvc.get(owner, 'task_priced');
    expect(loadedPriced.cost_minor).toBe(125);
    expect(loadedPriced.currency).toBe('USD');
    expect(loadedPriced.code_changes.files_modified).toBe(3);
    expect(loadedPriced.code_changes.lines_added).toBe(120);
  });
});

describe('AGY Swarm Team View & Board HTTP API', () => {
  test('GET /v1/teams/:ref/swarm-view projects goal, workers, work_groups, board_messages, artifact_timeline and POST /v1/teams/:ref/swarm-board/post enforces #seq & 423 lockscreen', async () => {
    const control = new ControlPlane();
    const owner = 'owner-swarm';
    const server = createServer(control, 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });

    try {
      const lead = control.createBot(owner, { display_name: 'Architect', role_summary: 'Lead coordinator' }, 'idem_bot_lead').bot;
      const worker = control.createBot(owner, { display_name: 'Verifier', role_summary: 'QA verifier' }, 'idem_bot_verifier').bot;
      const goal = control.createGoal(owner, { title: 'Deliver M3 Swarm View', success_criteria: 'Swarm board + stats live' });
      const team = control.createTeam(owner, {
        display_name: 'M3 Swarm Squad',
        purpose: 'Build backend projections',
        lead_bot_ref: lead.bot_ref,
        goal_ref: goal.ref,
        members: [{ member_ref: worker.bot_ref, kind: 'bot', role: 'reviewer' }],
      });

      // Seed a worktree (with sensitive local_dir that MUST NOT leak) and an active run
      control.store.worktrees.set('wt_swarm_1', {
        schema: 'assistant.worktree_lease.v1',
        worktree_ref: 'wt_swarm_1',
        owner_ref: owner,
        workspace_ref: 'ws_lares',
        repo_name: 'lares',
        branch: 'feature/lares-m3-swarm-stats-be',
        base_branch: 'develop',
        worktree_path_label: 'worktrees/swarm-m3-be',
        local_dir: '/Users/secret/private/path',
        lease_status: 'active',
        active_writer_run_ref: 'run_swarm_w1',
        readonly_run_refs: [],
        team_ref: team.team_ref,
        ahead_count: 2,
        behind_count: 0,
        dirty_file_count: 1,
        revision: 1,
        created_at: '2026-11-30T10:00:00.000Z',
        updated_at: '2026-11-30T10:05:00.000Z',
      });

      control.store.runs.set('run_swarm_w1', {
        ref: 'run_swarm_w1',
        owner_ref: owner,
        goal_ref: goal.ref,
        role: 'implementer',
        status: 'running',
        trigger: 'team_dispatch',
        idempotency_key: 'idem_swarm_1',
        team_ref: team.team_ref,
        bot_ref: lead.bot_ref,
        worktree_ref: 'wt_swarm_1',
        revision: 1,
        created_at: '2026-11-30T10:00:00.000Z',
        updated_at: '2026-11-30T10:05:00.000Z',
      });

      control.usage.recordUsage(owner, {
        run_ref: 'run_swarm_w1',
        bot_ref: lead.bot_ref,
        team_ref: team.team_ref,
        runtime_kind: 'pa_native',
        model_ref: 'gemini-2.5-pro',
        input_tokens: 2000,
        output_tokens: 800,
        cost_state: 'unknown',
      });

      // Seed an artifact in team timeline
      const shot = control.artifacts.webLink(owner, 'Swarm UI Preview', 'https://example.com/preview.png', {
        team_ref: team.team_ref,
        run_ref: 'run_swarm_w1',
        bot_ref: lead.bot_ref,
        goal_ref: goal.ref,
      });

      // Post two messages to swarm board with @mentions
      const post1 = await call(`/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        body: JSON.stringify({
          body: '@verifier 请复核 #1 的实现进展',
          author_kind: 'bot',
          author_ref: lead.bot_ref,
          attachments: [shot.artifact_ref],
        }),
      });
      expect(post1.status).toBe(201);
      const p1 = (await post1.json()) as Record<string, any>;
      expect(p1.schema).toBe('assistant.swarm_board_post.v1');
      expect(p1.seq).toBe(1);
      expect(p1.seq_label).toBe('#1');
      expect(p1.message.mentions).toEqual(['verifier']);
      expect(p1.resolved_mentions[0]).toMatchObject({ handle: 'verifier', worker_ref: worker.bot_ref, matched: true });

      const post2 = await call(`/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        body: JSON.stringify({
          body: '@all [done] 全部检查通过',
          author_kind: 'bot',
          author_ref: worker.bot_ref,
        }),
      });
      expect(post2.status).toBe(201);
      const p2 = (await post2.json()) as Record<string, any>;
      expect(p2.seq).toBe(2);
      expect(p2.seq_label).toBe('#2');
      expect(p2.message.is_broadcast).toBe(true);
      expect(p2.message.is_done).toBe(true);

      // Fetch GET /v1/teams/:ref/swarm-view
      const viewRes = await call(`/v1/teams/${team.team_ref}/swarm-view`);
      expect(viewRes.status).toBe(200);
      const view = (await viewRes.json()) as Record<string, any>;
      expect(view.schema).toBe('assistant.swarm_view.v1');
      expect(view.goal).toMatchObject({ goal_ref: goal.ref, title: 'Deliver M3 Swarm View' });
      expect(view.workers).toHaveLength(2);

      const leadWorker = view.workers.find((w: any) => w.worker_ref === lead.bot_ref);
      expect(leadWorker.status_light).toBe('working');
      expect(leadWorker.model_ref).toBe('gemini-2.5-pro');
      expect(leadWorker.tokens.total).toBe(2800);
      expect(leadWorker.cost_minor).toBeNull();
      expect(leadWorker.worktree).toMatchObject({
        worktree_ref: 'wt_swarm_1',
        branch: 'feature/lares-m3-swarm-stats-be',
        path_label: 'worktrees/swarm-m3-be',
      });
      // Ensure host local_dir is never leaked
      expect(JSON.stringify(view)).not.toContain('/Users/secret/private/path');

      expect(view.work_groups.length).toBeGreaterThanOrEqual(1);
      expect(view.board_messages).toHaveLength(2);
      expect(view.board_messages[0].seq_label).toBe('#1');
      expect(view.board_messages[1].seq_label).toBe('#2');
      expect(view.artifact_timeline).toHaveLength(1);
      expect(view.artifact_timeline[0].artifact_ref).toBe(shot.artifact_ref);

      // Lock-screen 423 fail-closed on POST /v1/teams/:ref/swarm-board/post
      control.store.deviceLocked.set(owner, true);
      const lockedPost = await call(`/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        body: JSON.stringify({ body: '@verifier should be blocked' }),
      });
      expect(lockedPost.status).toBe(423);
    } finally {
      server.stop();
    }
  });
});
