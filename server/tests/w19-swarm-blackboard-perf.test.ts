import { afterEach, describe, expect, test } from 'bun:test';
import {
  normalizeAgentTeam,
  normalizeUiSnapshotSlice,
  SwarmBoardPostResultSchema,
  SwarmSituationalBriefSchema,
  SwarmViewProjectionSchema,
} from '../../packages/contracts/src/index.js';
import { createSwarmTransport } from '../../packages/api-client/src/swarm-api.js';
import { createMockSwarmTransport } from '../../packages/api-mocks/src/swarm-mock.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { assetAndMemoryFor } from '../src/assets-hub/asset-and-memory-service.js';
import { agentEventsFor } from '../src/events/routes.js';
import { projectionVersion } from '../src/http/responses.js';
import { projectCapabilities } from '../src/mcp.js';
import { executeNativeTool, NATIVE_AGENT_TOOLS } from '../src/runtime/native-tools.js';
import { stewardFor } from '../src/steward/service.js';
import {
  buildBotPromptSituationalBrief,
  estimateJsonTokens,
  projectSwarmSituationalBrief,
} from '../src/teams/situational-brief.js';
import { resolveSwarmBoardRuling } from '../src/teams/swarm-board.js';

const savedEnv: Record<string, string | undefined> = {};

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    delete savedEnv[k];
  }
});

describe('W19 Wave R1: Bee-Swarm Situational Brief, Wake Mentions & Perf Levers', () => {
  test('GET /v1/swarm/situational-brief enforces schema, compact <=400 tokens, default <=2000 tokens, Weak ETag 304, ACL, and device_locked redaction', async () => {
    const owner = 'alice_brief';
    const control = createSeededControlPlane(undefined, owner);
    const server = createServer(control, 0);
    const base = `http://127.0.0.1:${server.port}`;

    try {
      const lead = control.createBot(owner, { display_name: 'Commander', job: 'chief_of_staff' }, 'b_cmd').bot;
      const worker = control.createBot(owner, { display_name: 'Builder', job: 'research' }, 'b_bld').bot;
      const goal = control.createGoal(owner, { title: 'Ship Bee-Swarm R1', success_criteria: 'All gates green' }, 'g_r1');
      const team = control.createTeam(
        owner,
        {
          display_name: 'Alpha Swarm',
          purpose: 'Coordinate R1 deliverables',
          lead_bot_ref: lead.bot_ref,
          goal_ref: goal.ref,
          group_ref: 'grp_alpha_01',
          members: [
            { member_ref: lead.bot_ref, kind: 'bot', role: 'lead' },
            { member_ref: worker.bot_ref, kind: 'bot', role: 'member' },
          ],
        },
        't_alpha',
      );
      expect(team.group_ref).toBe('grp_alpha_01');
      expect(normalizeAgentTeam(team).group_ref).toBe('grp_alpha_01');

      // Seed 7 blackboard posts -> brief must surface ONLY last 5 per active team
      for (let i = 1; i <= 7; i += 1) {
        const postRes = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
          method: 'POST',
          headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
          body: JSON.stringify({
            body: `@builder Step ${i} update for Alpha Swarm with context detail.`,
            author_kind: 'bot',
            author_ref: lead.bot_ref,
          }),
        });
        expect(postRes.status).toBe(201);
      }

      // Seed governed assets: 1 public/team-readable, 1 restricted to human only, 1 sensitive path (.env)
      const gov = assetAndMemoryFor(control.store);
      const workspaceRef = gov.workspace(owner);
      gov.publish(owner, 'art_shared_spec', 'swarm-spec.md', { body: 'shared design' }, false);
      gov.changeAcl(
        { owner_ref: owner, workspace_ref: workspaceRef, user_ref: owner, actor_kind: 'human', caller_depth: 0, caller_source: 'session', device_locked: false, role: 'owner' },
        'lares://asset/art_shared_spec',
        { subject_kind: 'team', subject_ref: team.team_ref, access_level: 'read' },
        false,
      );
      gov.publish(owner, 'art_private_notes', 'owner-only.md', { body: 'private' }, false);
      // Artifact with sensitive path denylist (.env) must be filtered out
      control.artifacts.webLink(owner, '.env.production', 'https://example.com/secret', {
        team_ref: team.team_ref,
      });

      // Seed pending human gates: approval, memory proposal, unknown reservation
      control.store.approvals.set('apr_r1_1', {
        ref: 'apr_r1_1',
        owner_ref: owner,
        run_ref: 'run_gate_1',
        team_ref: team.team_ref,
        subagent_label: 'Confirm external write',
        status: 'pending',
        revision: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      gov.setMode(
        { owner_ref: owner, workspace_ref: workspaceRef, user_ref: owner, actor_kind: 'human', caller_depth: 0, caller_source: 'session', device_locked: false, role: 'owner' },
        true,
      );
      try {
        gov.intercept(owner, 'mem_rule_1', null, 'Remember deploy freeze', worker.bot_ref, { scope: 'user_core' });
      } catch {
        // PendingMemoryWrite expected
      }
      const rsv = control.gateway.reservations.memory.preflight(owner, 'run_unk_1', worker.bot_ref, 50, { limit_minor: 1000, currency: 'CNY' }, workspaceRef, team.team_ref);
      control.gateway.reservations.memory.draw(rsv.reservation_ref, 50, { limit_minor: 1000, currency: 'CNY' }, 'call_1');
      control.gateway.reservations.memory.settleCall(rsv.reservation_ref, 50, undefined, 'call_1');

      // 1. Default situational brief
      const res1 = await fetch(`${base}/v1/swarm/situational-brief`, {
        headers: { 'x-user-ref': owner },
      });
      expect(res1.status).toBe(200);
      const etag1 = res1.headers.get('etag');
      expect(etag1).toMatch(/^W\/"[0-9a-f]{16}"$/);
      const body1 = SwarmSituationalBriefSchema.parse(await res1.json());
      expect(body1.compact).toBe(false);
      expect(body1.estimated_tokens).toBeLessThanOrEqual(2000);
      expect(estimateJsonTokens(body1)).toBeLessThanOrEqual(2000);
      const alpha = body1.active_teams.find((t) => t.team_ref === team.team_ref)!;
      expect(alpha.group_ref).toBe('grp_alpha_01');
      expect(alpha.recent_board_posts).toHaveLength(5);
      expect(alpha.recent_board_posts[0]!.seq).toBe(3);
      expect(alpha.recent_board_posts[4]!.seq).toBe(7);
      expect(body1.pending_human_gates.approvals.some((a) => a.approval_ref === 'apr_r1_1')).toBe(true);
      expect(body1.pending_human_gates.memory_proposals).toHaveLength(1);
      expect(body1.pending_human_gates.unknown_reconcile.some((u) => u.kind === 'reservation')).toBe(true);
      expect(body1.budget_headroom.held_unknown_minor).toBe(50);
      expect(body1.budget_headroom.reconcile_required_count).toBe(1);
      expect(body1.shared_assets.some((a) => a.uri === 'lares://asset/art_shared_spec')).toBe(true);
      expect(body1.shared_assets.some((a) => a.title.includes('.env'))).toBe(false);

      // 2. Weak ETag 304 Not Modified (volatile generated_at normalized out!)
      const res304 = await fetch(`${base}/v1/swarm/situational-brief`, {
        headers: { 'x-user-ref': owner, 'if-none-match': etag1! },
      });
      expect(res304.status).toBe(304);

      // 3. Compact mode (?compact=1) <= 400 tokens even with many teams/posts
      const compactRes = await fetch(`${base}/v1/swarm/situational-brief?compact=1`, {
        headers: { 'x-user-ref': owner },
      });
      expect(compactRes.status).toBe(200);
      const compactBody = SwarmSituationalBriefSchema.parse(await compactRes.json());
      expect(compactBody.compact).toBe(true);
      expect(compactBody.estimated_tokens).toBeLessThanOrEqual(400);
      expect(estimateJsonTokens(compactBody)).toBeLessThanOrEqual(400);

      // 4. Bot viewer ACL filtering: worker sees team-granted art_shared_spec, NOT human-only art_private_notes
      const botBrief = projectSwarmSituationalBrief(control, owner, {
        viewerBotRef: worker.bot_ref,
        canReadMemory: false,
      });
      expect(botBrief.viewer.can_read_memory).toBe(false);
      expect(botBrief.pending_human_gates.memory_proposals).toHaveLength(0);
      expect(botBrief.shared_assets.some((a) => a.uri === 'lares://asset/art_shared_spec')).toBe(true);
      expect(botBrief.shared_assets.some((a) => a.uri === 'lares://asset/art_private_notes')).toBe(false);

      // Workspace actor mismatch fails closed with 403
      expect(() =>
        projectSwarmSituationalBrief(control, owner, {
          actor: {
            owner_ref: 'intruder_owner',
            workspace_ref: 'ws_other',
            user_ref: 'intruder',
            actor_kind: 'human',
            caller_depth: 0,
            caller_source: 'session',
            device_locked: false,
            role: 'owner',
          },
        }),
      ).toThrow();

      // 5. Device locked redaction
      control.store.deviceLocked.set(owner, true);
      const lockedRes = await fetch(`${base}/v1/swarm/situational-brief`, {
        headers: { 'x-user-ref': owner },
      });
      expect(lockedRes.status).toBe(200);
      const lockedBody = SwarmSituationalBriefSchema.parse(await lockedRes.json());
      expect(lockedBody.device_locked).toBe(true);
      expect(lockedBody.redacted).toBe(true);
      const lockedAlpha = lockedBody.active_teams.find((t) => t.team_ref === team.team_ref)!;
      expect(lockedAlpha.recent_board_posts.every((p) => p.body === '[redacted:device_locked]')).toBe(true);
      expect(lockedBody.pending_human_gates.approvals.every((a) => a.summary === '[redacted:device_locked]')).toBe(true);
      // Truthful unknown budget hold is preserved even while locked
      expect(lockedBody.budget_headroom.held_unknown_minor).toBe(50);
    } finally {
      server.stop();
    }
  });

  test('StewardService.executeReply injects SwarmSituationalBrief for active Team bots, blocks incognito & leaf DelegationPacket subagents, and exposes Tier-0 native tool', async () => {
    const owner = 'alice_inject';
    const control = createSeededControlPlane(undefined, owner);
    const steward = stewardFor(control);
    const capturedSystems: string[] = [];

    const mockFetch: typeof fetch = (async (_url, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
      const sys = payload.messages?.find((m) => m.role === 'system')?.content ?? '';
      capturedSystems.push(sys);
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'acknowledged' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
      });
    }) as typeof fetch;

    steward.fetchImpl = mockFetch;
    steward.updateSettings(
      owner,
      {
        enabled: true,
        paid_calls_enabled: true,
        base_url: 'http://127.0.0.1:9999/v1',
        model: 'test-model',
        api_key: 'dummy-test-key-for-unit-test',
      },
      steward.settings(owner).revision,
    );

    const teamBot = control.createBot(owner, { display_name: 'SwarmBee', job: 'research' }, 'b_bee').bot;
    const soloBot = control.createBot(owner, { display_name: 'SoloBot', job: 'inbox' }, 'b_solo').bot;
    const team = control.createTeam(
      owner,
      { display_name: 'Hive', purpose: 'Test injection', lead_bot_ref: teamBot.bot_ref },
      't_hive',
    );
    expect(team.state).toBe('active');

    // 1. Active team non-steward Bot gets SwarmSituationalBrief injected
    const reply1 = await steward.reply(owner, teamBot.bot_ref, 'check status', { threadKey: `bot:${teamBot.bot_ref}` });
    expect(reply1?.kind).toBe('done');
    expect(capturedSystems[0]).toContain('SwarmSituationalBrief');
    expect(capturedSystems[0]).toContain(team.team_ref);

    // 2. Solo Bot (0 active teams) does NOT get SwarmSituationalBrief injected
    const reply2 = await steward.reply(owner, soloBot.bot_ref, 'check status', { threadKey: `bot:${soloBot.bot_ref}` });
    expect(reply2?.kind).toBe('done');
    expect(capturedSystems[1]).not.toContain('SwarmSituationalBrief');

    // 3. Incognito Bot gets ZERO SwarmSituationalBrief injected
    const reply3 = await steward.reply(owner, teamBot.bot_ref, 'incognito question', {
      threadKey: `bot:${teamBot.bot_ref}`,
      incognito: true,
    });
    expect(reply3?.kind).toBe('done');
    expect(capturedSystems[2]).not.toContain('SwarmSituationalBrief');

    // 4. Leaf DelegationPacket subagent run gets ZERO SwarmSituationalBrief injected
    const nowIso = new Date().toISOString();
    control.store.runs.set('run_leaf_child', {
      ref: 'run_leaf_child',
      owner_ref: owner,
      goal_ref: 'goal_1',
      role: 'member',
      status: 'running',
      trigger: 'subagent',
      session_authority: 'personal_assistant_api_session',
      idempotency_key: 'leaf_k1',
      revision: 1,
      parent_run_ref: 'run_parent_root',
      bot_ref: teamBot.bot_ref,
      team_ref: team.team_ref,
      delegation_packet: { objective: 'leaf isolated task', allowed_asset_uris: [], constraints: [], max_depth: 1 },
      created_at: nowIso,
      updated_at: nowIso,
    } as never);
    expect(buildBotPromptSituationalBrief(control, owner, teamBot.bot_ref, { threadKey: 'run:run_leaf_child' })).toBeNull();
    const reply4 = await steward.reply(owner, teamBot.bot_ref, 'leaf task', { threadKey: 'run:run_leaf_child' });
    expect(reply4?.kind).toBe('done');
    expect(capturedSystems[3]).not.toContain('SwarmSituationalBrief');

    // 5. Tier-0 native tool `swarm_situational_brief` works normally and blocks incognito / leaf delegation
    const spec = NATIVE_AGENT_TOOLS.find((t) => t.id === 'swarm_situational_brief');
    expect(spec?.tier).toBe(0);

    const okTool = await executeNativeTool(
      { control, owner, botRef: teamBot.bot_ref, threadKey: `bot:${teamBot.bot_ref}` },
      'swarm_situational_brief',
      { compact: true },
    );
    expect(okTool.status).toBe('ok');
    const parsedToolBrief = SwarmSituationalBriefSchema.parse(JSON.parse(okTool.content));
    expect(parsedToolBrief.compact).toBe(true);
    expect(parsedToolBrief.estimated_tokens).toBeLessThanOrEqual(400);

    const incogTool = await executeNativeTool(
      { control, owner, botRef: teamBot.bot_ref, threadKey: `bot:${teamBot.bot_ref}`, incognito: true },
      'swarm_situational_brief',
      {},
    );
    expect(incogTool.status).toBe('blocked');
    expect(incogTool.content).toContain('incognito_blocked');

    const leafTool = await executeNativeTool(
      { control, owner, botRef: teamBot.bot_ref, threadKey: 'run:run_leaf_child' },
      'swarm_situational_brief',
      {},
    );
    expect(leafTool.status).toBe('blocked');
    expect(leafTool.content).toContain('leaf_delegation_isolated');
  });

  test('POST /v1/teams/:ref/swarm-board/post wake_mentions enforces Idempotency-Key (409), 423 Locked, max_auto_turns circuit breaker (suspended_for_ruling), and 4-level budget preflight', async () => {
    const owner = 'alice_wake';
    const control = createSeededControlPlane(undefined, owner);
    const server = createServer(control, 0);
    const base = `http://127.0.0.1:${server.port}`;

    try {
      const lead = control.createBot(owner, { display_name: 'Lead', job: 'chief_of_staff' }, 'wb_lead').bot;
      const b1 = control.createBot(owner, { display_name: 'WorkerOne', job: 'research' }, 'wb_1').bot;
      const b2 = control.createBot(owner, { display_name: 'WorkerTwo', job: 'archivist' }, 'wb_2').bot;
      const b3 = control.createBot(owner, { display_name: 'WorkerThree', job: 'inbox' }, 'wb_3').bot;
      const team = control.createTeam(
        owner,
        {
          display_name: 'Wake Swarm',
          purpose: 'Test wake_mentions guardrails',
          lead_bot_ref: lead.bot_ref,
          members: [
            { member_ref: lead.bot_ref, kind: 'bot', role: 'lead' },
            { member_ref: b1.bot_ref, kind: 'bot', role: 'member' },
            { member_ref: b2.bot_ref, kind: 'bot', role: 'member' },
            { member_ref: b3.bot_ref, kind: 'bot', role: 'member' },
          ],
        },
        'wt_1',
      );

      // 1. Missing Idempotency-Key with wake_mentions=true -> 400
      const noKey = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json' },
        body: JSON.stringify({ body: '@workerone ping', wake_mentions: true }),
      });
      expect(noKey.status).toBe(400);

      // 2. Valid wake_mentions=true enqueues turn on @workerone + reserves budget
      const wake1 = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_1' },
        body: JSON.stringify({ body: '@workerone investigate latency', wake_mentions: true, max_auto_turns: 2 }),
      });
      expect(wake1.status).toBe(201);
      const w1 = SwarmBoardPostResultSchema.parse(await wake1.json());
      expect(w1.replayed).toBe(false);
      expect(w1.woken_bots).toHaveLength(1);
      expect(w1.woken_bots![0]).toMatchObject({ bot_ref: b1.bot_ref, status: 'enqueued' });
      expect(w1.woken_bots![0]!.reservation_ref).toBeTruthy();

      // 3. Idempotent replay (same key, same body -> 200 replayed: true)
      const replay = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_1' },
        body: JSON.stringify({ body: '@workerone investigate latency', wake_mentions: true, max_auto_turns: 2 }),
      });
      expect(replay.status).toBe(200);
      const r1 = SwarmBoardPostResultSchema.parse(await replay.json());
      expect(r1.replayed).toBe(true);
      expect(r1.seq).toBe(w1.seq);

      // 4. Idempotency conflict (same key, different body -> 409)
      const conflict = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_1' },
        body: JSON.stringify({ body: '@workerone different payload', wake_mentions: true, max_auto_turns: 2 }),
      });
      expect(conflict.status).toBe(409);

      // 5. 4-level budget reservation preflight blocks BEFORE posting/enqueuing turns
      setEnv('LARES_GATEWAY_TEAM_DAILY_MINOR', '15'); // already spent 10 -> next 10 exceeds team cap 15!
      const overBudget = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_budget' },
        body: JSON.stringify({ body: '@workertwo run job', wake_mentions: true }),
      });
      expect(overBudget.status).toBe(402);
      setEnv('LARES_GATEWAY_TEAM_DAILY_MINOR', undefined);

      // 6. Circuit breaker: mentioning 3 bots with max_auto_turns=2 wakes 2, suspends 3rd -> suspended_for_ruling
      const trip = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_trip' },
        body: JSON.stringify({
          body: '@workerone @workertwo @workerthree all hands check',
          wake_mentions: true,
          max_auto_turns: 2,
        }),
      });
      expect(trip.status).toBe(201);
      const tripped = SwarmBoardPostResultSchema.parse(await trip.json());
      expect(tripped.orchestration?.status).toBe('suspended_for_ruling');
      expect(tripped.orchestration?.ruling_ref).toBeTruthy();
      expect(tripped.woken_bots?.filter((w) => w.status === 'enqueued')).toHaveLength(2);
      expect(tripped.woken_bots?.filter((w) => w.status === 'suspended_for_ruling')).toHaveLength(1);

      // Pending ruling appears in GET /v1/swarm/situational-brief
      const briefRes = await fetch(`${base}/v1/swarm/situational-brief`, { headers: { 'x-user-ref': owner } });
      const brief = SwarmSituationalBriefSchema.parse(await briefRes.json());
      expect(brief.pending_human_gates.rulings.some((r) => r.ruling_ref === tripped.orchestration?.ruling_ref)).toBe(true);

      // While suspended_for_ruling, further wake_mentions=true calls are rejected with 409 ruling_pending
      const blocked = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_after_trip' },
        body: JSON.stringify({ body: '@workerone try again', wake_mentions: true }),
      });
      expect(blocked.status).toBe(409);

      // Resolving ruling clears suspension; then 423 Locked still blocks fail-closed
      resolveSwarmBoardRuling(control, owner, team.team_ref, 'continue');
      control.store.deviceLocked.set(owner, true);
      const lockedWake = await fetch(`${base}/v1/teams/${team.team_ref}/swarm-board/post`, {
        method: 'POST',
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', 'idempotency-key': 'wk_locked' },
        body: JSON.stringify({ body: '@workerone while locked', wake_mentions: true }),
      });
      expect(lockedWake.status).toBe(423);
    } finally {
      server.stop();
    }
  });

  test('O(1) ownerEventSeq, /v1/ui/snapshot ?sections= slicing + ?include=capabilities + Weak ETag 304 + gzip, and push SSE wakeups', async () => {
    const owner = 'alice_perf';
    const other = 'bob_perf';
    const control = createSeededControlPlane(undefined, owner);
    const server = createServer(control, 0);
    const base = `http://127.0.0.1:${server.port}`;

    try {
      // 1. O(1) ownerEventSeq matches exact per-owner event counts across owners & hydration
      const beforeCount = control.store.ownerEventCount(owner);
      control.store.emit('test.ping', 'agg_1', { owner_ref: owner }, { n: 1 });
      control.store.emit('test.ping', 'agg_2', { owner_ref: other }, { n: 2 });
      control.store.emit('test.ping', 'agg_3', { owner_ref: owner }, { n: 3 });
      expect(control.store.ownerEventCount(owner)).toBe(beforeCount + 2);
      expect(control.store.ownerEventCount(other)).toBe(1);
      expect(projectionVersion(control, owner, 'queue')).toBe(`queue:v${beforeCount + 2}`);
      expect(projectCapabilities(control, owner).projection_version).toBe(`capabilities:v${beforeCount + 2}`);
      const hydrated = control.store.events.filter((e) => e.correlation.owner_ref === owner).length;
      expect(control.store.ownerEventCount(owner)).toBe(hydrated);

      // 2. Full /v1/ui/snapshot (omitting ?sections=) retains all 19 collections + Weak ETag + 304
      const fullRes = await fetch(`${base}/v1/ui/snapshot`, {
        headers: { 'x-user-ref': owner },
      });
      expect(fullRes.status).toBe(200);
      const fullEtag = fullRes.headers.get('etag');
      expect(fullEtag).toMatch(/^W\/"[0-9a-f]{16}"$/);
      const fullSnap = (await fullRes.json()) as Record<string, unknown>;
      for (const col of [
        'goals', 'observations', 'action_intents', 'commitment_loops', 'runs',
        'artifacts_recent', 'todos', 'bots', 'herdr_panes', 'agent_teams',
        'worktrees', 'checkpoints_recent', 'inbox_triage', 'approvals',
        'proposals', 'notifications', 'transcripts', 'devices', 'wake_records',
      ]) {
        expect(Array.isArray(fullSnap[col])).toBe(true);
      }

      const full304 = await fetch(`${base}/v1/ui/snapshot`, {
        headers: { 'x-user-ref': owner, 'if-none-match': fullEtag! },
      });
      expect(full304.status).toBe(304);

      // 3. Sliced /v1/ui/snapshot?sections=bots,teams,runs&include=capabilities
      const slicedRes = await fetch(`${base}/v1/ui/snapshot?sections=bots,teams,runs&include=capabilities`, {
        headers: { 'x-user-ref': owner },
      });
      expect(slicedRes.status).toBe(200);
      const rawSlice = (await slicedRes.json()) as Record<string, unknown>;
      expect(rawSlice.loaded_sections).toEqual(['bots', 'agent_teams', 'runs']);
      expect(Array.isArray(rawSlice.bots)).toBe(true);
      expect(Array.isArray(rawSlice.agent_teams)).toBe(true);
      expect(Array.isArray(rawSlice.runs)).toBe(true);
      // Unloaded sections MUST be undefined (never [])
      expect(rawSlice.transcripts).toBeUndefined();
      expect(rawSlice.artifacts_recent).toBeUndefined();
      expect(rawSlice.todos).toBeUndefined();
      expect(rawSlice.capabilities).toBeTruthy();

      // normalizeUiSnapshotSlice preserves undefined on unloaded sections
      const normalizedSlice = normalizeUiSnapshotSlice(rawSlice);
      expect(normalizedSlice.bots).toBeDefined();
      expect(normalizedSlice.agent_teams).toBeDefined();
      expect(normalizedSlice.runs).toBeDefined();
      expect(normalizedSlice.todos).toBeUndefined();
      expect(normalizedSlice.transcripts).toBeUndefined();
      expect(normalizedSlice.capabilities).toBeDefined();

      // 4. gzip compression when Accept-Encoding includes gzip (verified directly via Bun raw fetch decompress:false)
      const gzipRes = await fetch(`${base}/v1/ui/snapshot?sections=bots`, {
        headers: { 'x-user-ref': owner, 'accept-encoding': 'gzip' },
        decompress: false,
      } as RequestInit);
      expect(gzipRes.status).toBe(200);
      expect(gzipRes.headers.get('content-encoding')).toBe('gzip');
      const gzBytes = new Uint8Array(await gzipRes.arrayBuffer());
      const gunzipped = new TextDecoder().decode(Bun.gunzipSync(gzBytes));
      const gzJson = JSON.parse(gunzipped) as Record<string, unknown>;
      expect(gzJson.loaded_sections).toEqual(['bots']);
      expect(gzJson.todos).toBeUndefined();

      // 5. Push-driven /api/v1/workbench/stream wakes immediately without 50ms polling
      const wbAbort = new AbortController();
      const wbRes = await fetch(`${base}/api/v1/workbench/stream`, {
        headers: { 'x-user-ref': owner, 'last-event-id': String(control.store.events.length) },
        signal: wbAbort.signal,
      });
      expect(wbRes.status).toBe(200);
      const wbReader = wbRes.body!.getReader();
      // Consume initial `: connected\n\n` comment so headers are flushed before emitting
      await wbReader.read();
      const t0 = performance.now();
      control.store.emit('test.push_wake', 'agg_push', { owner_ref: owner }, { first_line: 'instant' });
      const wbChunk = await wbReader.read();
      const wbElapsed = performance.now() - t0;
      const wbText = new TextDecoder().decode(wbChunk.value);
      expect(wbText).toContain('test.push_wake');
      expect(wbElapsed).toBeLessThan(150);
      wbAbort.abort();
      await wbReader.cancel().catch(() => {});

      // 6. Push-driven /v1/events/stream wakes immediately without 250ms polling
      const { bus } = agentEventsFor(control);
      const head = await bus.head(owner);
      const evAbort = new AbortController();
      const evRes = await fetch(`${base}/v1/events/stream?cursor=${head}`, {
        headers: { 'x-user-ref': owner },
        signal: evAbort.signal,
      });
      expect(evRes.status).toBe(200);
      const evReader = evRes.body!.getReader();
      // Consume initial `: connected\n\n` comment
      await evReader.read();
      const evT0 = performance.now();
      await bus.publish({
        owner_ref: owner,
        topic: 'swarm.perf.push',
        source: 'test',
        correlation_id: 'corr_push',
        idempotency_key: 'idem_push_1',
        payload: { ok: true },
      });
      const evChunk = await evReader.read();
      const evElapsed = performance.now() - evT0;
      const evText = new TextDecoder().decode(evChunk.value);
      expect(evText).toContain('swarm.perf.push');
      expect(evElapsed).toBeLessThan(150);
      evAbort.abort();
      await evReader.cancel().catch(() => {});

      // 7. HttpSwarmTransport + ETag cache + explicit write invalidation + in-flight GET dedupe
      let networkCalls = 0;
      let status304Count = 0;
      const countingFetch: typeof fetch = (async (input, init) => {
        networkCalls += 1;
        const headers = new Headers(init?.headers);
        headers.set('x-user-ref', owner);
        const res = await fetch(input, { ...init, headers });
        if (res.status === 304) status304Count += 1;
        return res;
      }) as typeof fetch;

      const swarmApi = createSwarmTransport({ baseUrl: base, fetch: countingFetch });
      // Concurrent GETs dedupe to 1 underlying fetch call
      const [briefA, briefB] = await Promise.all([
        swarmApi.getSituationalBrief({ compact: true }),
        swarmApi.getSituationalBrief({ compact: true }),
      ]);
      expect(briefA.ok && briefB.ok).toBe(true);
      expect(networkCalls).toBe(1);

      // Second sequential GET hits 304 via ETag cache
      const briefC = await swarmApi.getSituationalBrief({ compact: true });
      expect(briefC.ok).toBe(true);
      expect(status304Count).toBe(1);

      // Writing via postSwarmBoard invalidates ETag cache so subsequent GET returns fresh 200
      const seededTeam = control.listTeams(owner)[0]!;
      const view1 = await swarmApi.getSwarmView(seededTeam.team_ref);
      expect(view1.ok).toBe(true);
      if (view1.ok) SwarmViewProjectionSchema.parse(view1.data);

      const posted = await swarmApi.postSwarmBoard(seededTeam.team_ref, { body: 'cache invalidation post' });
      expect(posted.ok).toBe(true);
      const beforeAfterWrite304 = status304Count;
      const briefAfterWrite = await swarmApi.getSituationalBrief({ compact: true });
      expect(briefAfterWrite.ok).toBe(true);
      expect(status304Count).toBe(beforeAfterWrite304); // invalidated -> 200 fresh, NOT stale 304!

      // MockSwarmTransport parity smoke check
      const mockSwarm = createMockSwarmTransport();
      const mockView = await mockSwarm.getSwarmView('team_daily_steward');
      expect(mockView.ok).toBe(true);
      const mockBrief = await mockSwarm.getSituationalBrief({ compact: true });
      expect(mockBrief.ok).toBe(true);
    } finally {
      server.stop();
    }
  });
});
