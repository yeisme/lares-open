import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { reloadTeamPlaybooksFromEnv } from '../src/team-playbooks.js';

const owner = 'yeisme';

const previousDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => {
  process.env.LARES_ENABLE_DEV_HOST = '1';
  reloadTeamPlaybooksFromEnv();
});
afterAll(() => {
  if (previousDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = previousDevHost;
  reloadTeamPlaybooksFromEnv();
});

describe('Agent Team Playbooks, Stage Handoffs & Run Delegation Tree', () => {
  test('T4.1 Playbook dispatch, structured stage handoff with auto-spawn, and TeamRunTree synthesis state', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const playbooks = cp.listPlaybooks();
    expect(playbooks.map((p) => p.playbook_id)).toContain('research-implement-review');

    cp.updateTeam(owner, 'team_daily_steward', { policy: { max_concurrent_runs: 6, max_subagent_depth: 2 } });

    // 1. Dispatch Lead Run with playbook_id
    const { run: leadRun } = await cp.dispatchToTeam(
      owner,
      'team_daily_steward',
      {
        brief: 'Deliver CLI and MCP surface',
        runtime_ref: 'rt_herdr_core',
        playbook_id: 'research-implement-review',
        worktree_mode: 'isolated_worktree',
        branch: 'feature/cli-mcp',
      },
      'pb_disp_1',
    );
    expect(leadRun.playbook_id).toBe('research-implement-review');

    // 2. Spawn depth=1 researcher scout
    const { run: scoutRun } = await cp.spawnSubagent(
      owner,
      leadRun.ref,
      {
        brief: 'Scout existing routes',
        role: 'researcher',
        worktree_mode: 'inherit_readonly',
      },
      'pb_scout_1',
    );

    // 3. Handoff from researcher -> implementer with spawn_next: true
    const handoff1 = await cp.handoffSubagent(
      owner,
      scoutRun.ref,
      {
        to_role: 'implementer',
        stage_id: 'isolated-implement',
        summary: 'Identified target routes and schemas in src/core.ts',
        findings: ['src/core.ts owns HTTP dispatcher', 'src/team-playbooks.ts holds ACTION_CATALOG'],
        next_actions: ['Implement src/mcp.ts and src/cli.ts'],
        spawn_next: true,
        next_worktree_mode: 'isolated_worktree',
        next_branch: 'feature/cli-mcp-impl',
      },
      'pb_ho_1',
    );
    expect(handoff1.handoff.schema_version).toBe('assistant.team_handoff.v1');
    expect(handoff1.spawned_run).toBeDefined();
    expect(handoff1.spawned_run!.role).toBe('implementer');
    expect(handoff1.spawned_run!.depth).toBe(1);

    // Inspect Run Tree while children are active
    const treeRunning = cp.getRunTree(owner, handoff1.spawned_run!.ref);
    expect(treeRunning.root_run_ref).toBe(leadRun.ref);
    expect(treeRunning.playbook_id).toBe('research-implement-review');
    expect(treeRunning.synthesis_state).toBe('running_children');
    expect(treeRunning.stats.total_nodes).toBe(3);
    expect(treeRunning.stats.handoff_count).toBe(1);

    // Request approval on implementer -> tree synthesis_state becomes blocked_by_approvals
    const apr = cp.requestApproval(owner, handoff1.spawned_run!.ref, 'impl-worker')!;
    expect(cp.getRunTree(owner, leadRun.ref).synthesis_state).toBe('blocked_by_approvals');

    // Approve and settle children -> synthesis_state becomes ready_for_synthesis
    cp.decideApproval(owner, apr.ref, 'approved');
    await cp.stopRun(owner, scoutRun.ref);
    await cp.stopRun(owner, handoff1.spawned_run!.ref);
    const treeReady = cp.getRunTree(owner, leadRun.ref);
    expect(treeReady.synthesis_state).toBe('ready_for_synthesis');
  });
});

describe('AI-Native CLI (pa) 5-Mode Output Contract', () => {
  test('T4.2 renders summary, --agent, --json, --events, and --explain from shared projection', async () => {
    const cp = createSeededControlPlane(undefined, owner);

    // 1. Default summary mode
    const sumRes = await executeCliArgs(['capabilities'], cp, owner);
    expect(sumRes.exitCode).toBe(0);
    expect(sumRes.stdout).toContain('Status:');
    expect(sumRes.stdout).toContain('Recommended next step:');

    // 2. --agent mode
    const agentRes = await executeCliArgs(['team', 'list', '--agent'], cp, owner);
    expect(agentRes.exitCode).toBe(0);
    expect(agentRes.stdout).toContain('spec_version=1.0');
    expect(agentRes.stdout).toContain('mode=agent');
    expect(agentRes.stdout).toContain('command=team.list');
    expect(agentRes.stdout).toContain('fact.teams_count=');
    expect(agentRes.stdout).toContain('fact.teams.0.id=team_daily_steward');
    expect(agentRes.stdout).toContain('action.next=');

    // 3. --json mode
    const jsonRes = await executeCliArgs(['team', 'playbooks', '--json'], cp, owner);
    expect(jsonRes.exitCode).toBe(0);
    const parsed = JSON.parse(jsonRes.stdout) as {
      spec_version: string;
      mode: string;
      command: string;
      status: string;
      data: { playbooks: { playbook_id: string }[] };
    };
    expect(parsed.spec_version).toBe('1.0');
    expect(parsed.mode).toBe('json');
    expect(parsed.command).toBe('playbook.list');
    expect(parsed.status).toBe('success');
    expect(parsed.data.playbooks.length).toBeGreaterThanOrEqual(4);

    // 4. --events mode (NDJSON)
    const evRes = await executeCliArgs(['capabilities', '--events'], cp, owner);
    expect(evRes.exitCode).toBe(0);
    const lines = evRes.stdout.trim().split('\n').map((l) => JSON.parse(l) as { type: string; seq: number });
    expect(lines[0]!.type).toBe('start');
    expect(lines[lines.length - 1]!.type).toBe('end');

    // 5. --explain mode
    const expRes = await executeCliArgs(['team', 'get', 'team_daily_steward', '--explain'], cp, owner);
    expect(expRes.exitCode).toBe(0);
    expect(expRes.stdout).toContain('Conclusion:');
    expect(expRes.stdout).toContain('Evidence:');
    expect(expRes.stdout).toContain('Confidence: 0.95');
    expect(expRes.stdout).toContain('Recommended next step:');

    // 6. Missing argument returns exitCode 2 and valid machine error envelope
    const errRes = await executeCliArgs(['run', 'get', '--json'], cp, owner);
    expect(errRes.exitCode).toBe(2);
    const errJson = JSON.parse(errRes.stdout) as { status: string; error: { code: string } };
    expect(errJson.status).toBe('failed');
    expect(errJson.error.code).toBe('missing_argument');

    // 7. Fast completion snapshot
    const compRes = await executeCliArgs(['completion', 'team_'], cp, owner);
    expect(compRes.exitCode).toBe(0);
    expect(compRes.stdout).toContain('team_daily_steward');
  });
});

describe('Compact MCP Server (pa.search + pa.execute + Readable Resources)', () => {
  test('T4.3 MCP discovery, resource reading, and action execution without local CLI', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const mcp = new PersonalAssistantMcpServer(cp, owner);

    // 1. Initialize & tools/list
    const initResp = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' }, owner);
    expect((initResp?.result as { serverInfo: { name: string } }).serverInfo.name).toBe('personal-assistant-mcp');

    const toolsResp = await mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, owner);
    const toolNames = ((toolsResp?.result as { tools: { name: string }[] }).tools).map((t) => t.name);
    expect(toolNames.slice(0, 2)).toEqual(['pa.search', 'pa.execute']);
    expect(toolNames.slice(2)).toEqual([
      'lares_fleet_list',
      'lares_fleet_dispatch',
      'lares_fleet_read',
      'lares_fleet_wait',
      'lares_fleet_ports',
      'lares_fleet_forward_open',
      'lares_fleet_forward_close',
      'lares_fleet_fs_list',
      'lares_fleet_fs_read',
      'agent_plan',
    ]);

    // 2. Read pa://guide/mcp-client-without-cli and pa://agent-teams/playbooks
    const guideResp = await mcp.handleRpc(
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'pa://guide/mcp-client-without-cli' } },
      owner,
    );
    expect(JSON.stringify(guideResp?.result)).toContain('Standard 7-Step Interaction Loop');

    // 3. Call pa.search
    const searchResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'pa.search', arguments: { domain: 'team' } },
      },
      owner,
    );
    const searchPayload = (searchResp?.result as { structuredContent: { actions: { action: string; digest_sha256_16: string }[]; live_resources: { teams: unknown[] } } }).structuredContent;
    expect(searchPayload.actions.some((a) => a.action === 'team.dispatch')).toBe(true);
    expect(searchPayload.live_resources.teams.length).toBeGreaterThanOrEqual(1);

    // 4. Call pa.execute for team.dispatch and subagent.handoff
    const execDisp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: {
            action: 'team.dispatch',
            params: {
              team_ref: 'team_daily_steward',
              brief: 'Execute via MCP',
              runtime_ref: 'rt_herdr_core',
              playbook_id: 'parallel-scout-synthesize',
            },
            idempotency_key: 'mcp_disp_01',
          },
        },
      },
      owner,
    );
    expect(execDisp?.error).toBeUndefined();
    const dispData = (execDisp?.result as { structuredContent: { data: { run: { ref: string } } } }).structuredContent.data;
    expect(dispData.run.ref).toBeDefined();

    // 5. Unknown action returns -32602 UNKNOWN_ACTION
    const unknownResp = await mcp.handleRpc(
      {
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: {
          name: 'pa.execute',
          arguments: { action: 'team.non_existent_synonym', params: {} },
        },
      },
      owner,
    );
    expect(unknownResp?.error?.code).toBe(-32602);
    expect(unknownResp?.error?.data?.code).toBe('UNKNOWN_ACTION');
  });

  test('HTTP /v1/mcp, /v1/teams/playbooks, /v1/runs/:ref/tree, and /v1/runs/:ref/handoff routes', async () => {
    const server = createServer(createSeededControlPlane(undefined, owner), 0);
    const call = (path: string, init: RequestInit = {}) =>
      fetch('http://localhost:' + server.port + path, {
        ...init,
        headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...(init.headers ?? {}) },
      });
    try {
      const pbRes = await call('/v1/teams/playbooks');
      expect(pbRes.status).toBe(200);
      const { playbooks } = (await pbRes.json()) as { playbooks: { playbook_id: string }[] };
      expect(playbooks.some((p) => p.playbook_id === 'research-implement-review')).toBe(true);

      const treeRes = await call('/v1/runs/run_team_lead_04/tree');
      expect(treeRes.status).toBe(200);
      const tree = (await treeRes.json()) as { schema_version: string; stats: { total_nodes: number } };
      expect(tree.schema_version).toBe('assistant.team_run_tree.v1');
      expect(tree.stats.total_nodes).toBeGreaterThanOrEqual(2);

      const hoRes = await call('/v1/runs/run_sub_research_05/handoff', {
        method: 'POST',
        headers: { 'idempotency-key': 'http_ho_1' },
        body: JSON.stringify({
          to_role: 'reviewer',
          summary: 'Ready for review',
          findings: ['Clean diff'],
          spawn_next: true,
        }),
      });
      expect(hoRes.status).toBe(201);

      const mcpRes = await call('/v1/mcp', {
        method: 'POST',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 99,
          method: 'tools/call',
          params: { name: 'pa.search', arguments: { query: 'handoff' } },
        }),
      });
      expect(mcpRes.status).toBe(200);
      const mcpJson = (await mcpRes.json()) as { result: { structuredContent: { action_count: number } } };
      expect(mcpJson.result.structuredContent.action_count).toBeGreaterThanOrEqual(1);
    } finally {
      server.stop();
    }
  });
});

describe('CLI parity for catalog actions (queue/inbox/pane/skill/connector)', () => {
  test('every bridged action resolves from its own cli_equivalent', async () => {
    const { ACTION_CATALOG } = await import('../src/team-playbooks.js');
    const { resolveBridgedAction } = await import('../src/cli-actions.js');
    const bridged = ACTION_CATALOG.filter((a) => /^(skill\.asset\.|connector\.link\.|inbox\.|notice\.|queue\.|workspace\.|stats\.|steward\.set_bot$|bot\.(resident\.set|archive|restore)$|todo\.(reassign|bulk_dispatch|suggest_assignees)$|pane\.(set|layout|list)$)/.test(a.action));
    expect(bridged.length).toBeGreaterThan(20);
    for (const a of bridged) {
      const words = a.cli_equivalent.split(/\s+/).slice(1).filter((w, i, all) => !all.slice(0, i + 1).some((x) => /^[-<"]/.test(x)));
      expect(resolveBridgedAction(words)?.descriptor.action).toBe(a.action);
    }
  });

  test('queue pause runs through the CLI, requires an idempotency key, and read-only actions need none', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const bot = [...cp.store.bots.values()].find((b) => b.owner_ref === owner)!.bot_ref;
    const missing = await executeCliArgs(['queue', 'pause', '--bot-ref', bot, '--json'], cp, owner);
    expect(missing.exitCode).toBe(1);
    expect(missing.envelope?.error?.code).toBe('idempotency_key_required');
    const ok = await executeCliArgs(['queue', 'pause', '--bot-ref', bot, '--idempotency-key', 'idem_cli_pause_1', '--json'], cp, owner);
    expect(ok.envelope?.status).toBe('success');
    expect(ok.envelope?.command).toBe('queue.pause');
    const lanes = await executeCliArgs(['queue', 'lanes', '--json'], cp, owner);
    expect(lanes.envelope?.status).toBe('success');
    const inbox = await executeCliArgs(['inbox', 'list', '--state', 'all', '--json'], cp, owner);
    expect(inbox.envelope?.status).toBe('success');
  });

  test('pane set and pane list via flags', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const bot = [...cp.store.bots.values()].find((b) => b.owner_ref === owner)!.bot_ref;
    const set = await executeCliArgs(['pane', 'set', '--thread-kind', 'bot', '--thread-ref', bot, '--kind', 'agent_markdown', '--title', '进度', '--content', '# ok', '--idempotency-key', 'idem_cli_pane_1', '--json'], cp, owner);
    expect(set.envelope?.status).toBe('success');
    const list = await executeCliArgs(['pane', 'list', '--thread-kind', 'bot', '--thread-ref', bot, '--json'], cp, owner);
    expect(JSON.stringify(list.envelope?.data)).toContain('进度');
  });
});
