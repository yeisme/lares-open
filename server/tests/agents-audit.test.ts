import { describe, expect, test } from 'bun:test';
import { createSeededControlPlane, createServer, FakeHermesAdapter, Store } from '../src/core.js';
import { appendAuditEntry, dispatchAuditExportRoutes } from '../src/audit/index.js';
import { executeCliArgs } from '../src/cli.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { restoreStore, serializeStore } from '../src/persistence.js';

const owner = 'yeisme';

function fresh() {
  const cp = createSeededControlPlane(new FakeHermesAdapter(), owner);
  cp.fakeReplyDelayMs = null;
  cp.artifacts.stepDelayMs = null;
  return cp;
}

describe('assistant.agents_audit.v1', () => {
  test('capabilities declare run_attribution, proposals, audit_log and todo_tags', () => {
    const cp = fresh();
    const caps = cp.capabilities(owner);
    expect(caps.features.run_attribution).toBe(true);
    expect(caps.features.proposals).toBe(true);
    expect(caps.features.audit_log).toBe(true);
    expect(caps.features.todo_tags).toBe(true);
  });

  test('run attribution records dispatched_by, runtime_kind, and Herdr pane terminal/run links', async () => {
    const cp = fresh();
    cp.store.agentTeams.get('team_research_cell')!.policy.max_concurrent_runs = 9;

    const todoRes = await cp.todos.dispatch(owner, 'todo_review_notes', 'attr_todo_1');
    const todoRun = cp.projectRun(cp.store.runs.get(todoRes.run_ref)!);
    expect(todoRun.dispatched_by).toEqual({ kind: 'team', ref: 'team_research_cell' });

    const { todo } = cp.todos.create(owner, { title: '单 Bot 任务', assignee: { kind: 'bot', ref: 'bot_pinax_archivist' } }, 'attr_todo_2');
    const botDispatch = await cp.todos.dispatch(owner, todo.todo_ref, 'attr_todo_3');
    const botRun = cp.projectRun(cp.store.runs.get(botDispatch.run_ref)!);
    expect(botRun.bot_ref).toBe('bot_pinax_archivist');
    expect(botRun.dispatched_by).toEqual({ kind: 'todo', ref: todo.todo_ref });
    expect(botRun.runtime_kind).toBeDefined();

    const sub = await cp.spawnSubagent(owner, 'run_team_lead_04', { brief: '核对来源', role: 'researcher', runtime_ref: 'rt_codex' }, 'attr_sub_1');
    const subRun = cp.projectRun(cp.store.runs.get(sub.run.ref)!);
    expect(subRun.dispatched_by).toEqual({ kind: 'bot', ref: 'bot_research_lead' });
    expect(subRun.runtime_kind).toBe('codex');

    // Herdr pane projection includes terminal_id & matching run_ref
    const pane = cp.store.herdrPanes.get('pane_pa_lead_01')!;
    pane.terminal_id = 'term_lead_01';
    cp.store.runs.get('run_team_lead_04')!.herdr_terminal_id = 'term_lead_01';
    const projectedPane = cp.projectPane(pane);
    expect(projectedPane.terminal_id).toBe('term_lead_01');
    expect(projectedPane.run_ref).toBe('run_team_lead_04');
  });

  test('proposal lifecycle, error precedence, steer injection, expiry and snapshot projection', async () => {
    const cp = fresh();
    const server = createServer(cp, 0);
    const base = `http://127.0.0.1:${server.port}`;
    const headers = { 'content-type': 'application/json', 'x-user-ref': owner };

    try {
      const snap = cp.snapshot(owner);
      expect(snap.proposals.length).toBeGreaterThanOrEqual(4);
      expect(snap.approvals.every((a) => a.status === 'pending' && 'approval_ref' in a)).toBe(true);

      // List pending proposals
      const listRes = await fetch(`${base}/v1/proposals?status=pending`, { headers });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { proposals: Array<{ proposal_ref: string; status: string }> };
      expect(listBody.proposals.every((p) => p.status === 'pending')).toBe(true);

      // Unknown reconcile_required -> 409 reconcile_required
      const unkRes = await fetch(`${base}/v1/proposals/prop_cache_unknown_03/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_unk', 'if-match': '2' },
        body: JSON.stringify({ kind: 'accept', option_id: 'clean' }),
      });
      expect(unkRes.status).toBe(409);
      expect(((await unkRes.json()) as { error: { code: string } }).error.code).toBe('reconcile_required');

      // Already accepted -> 409 invalid_transition
      const doneRes = await fetch(`${base}/v1/proposals/prop_branch_name_04/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_done', 'if-match': '2' },
        body: JSON.stringify({ kind: 'accept', option_id: 'ok' }),
      });
      expect(doneRes.status).toBe(409);
      expect(((await doneRes.json()) as { error: { code: string } }).error.code).toBe('invalid_transition');

      // Cross-owner -> 404
      const otherRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-user-ref': 'mallory', 'idempotency-key': 'k_other', 'if-match': '1' },
        body: JSON.stringify({ kind: 'accept', option_id: 'incremental' }),
      });
      expect(otherRes.status).toBe(404);

      // Stale revision -> 409 revision_conflict
      const revRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_rev', 'if-match': '99' },
        body: JSON.stringify({ kind: 'accept', option_id: 'incremental' }),
      });
      expect(revRes.status).toBe(409);
      expect(((await revRes.json()) as { error: { code: string } }).error.code).toBe('revision_conflict');

      // Reject without reason -> 400 invalid_argument
      const noReasonRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_noreason', 'if-match': '1' },
        body: JSON.stringify({ kind: 'reject' }),
      });
      expect(noReasonRes.status).toBe(400);

      // Accept -> 200, steers target run, does NOT complete run/goal, idempotent replay + conflict
      const goalStatusBefore = cp.store.goals.get('goal_pinax_review_02')!.status;
      const acceptRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_accept_1', 'if-match': '1' },
        body: JSON.stringify({ kind: 'accept', option_id: 'incremental' }),
      });
      expect(acceptRes.status).toBe(200);
      const accepted = (await acceptRes.json()) as { proposal: { status: string; revision: number }; replayed: boolean };
      expect(accepted.replayed).toBe(false);
      expect(accepted.proposal.status).toBe('accepted');
      expect(accepted.proposal.revision).toBe(2);
      expect(cp.store.runs.get('run_team_lead_04')!.summary).toContain('增量同步');
      expect(cp.store.goals.get('goal_pinax_review_02')!.status).toBe(goalStatusBefore);

      const replayRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_accept_1', 'if-match': '1' },
        body: JSON.stringify({ kind: 'accept', option_id: 'incremental' }),
      });
      expect(replayRes.status).toBe(200);
      expect(((await replayRes.json()) as { replayed: boolean }).replayed).toBe(true);

      const conflictRes = await fetch(`${base}/v1/proposals/prop_sync_strategy_01/decision`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'k_accept_1', 'if-match': '1' },
        body: JSON.stringify({ kind: 'accept', option_id: 'rebuild' }),
      });
      expect(conflictRes.status).toBe(409);
      expect(((await conflictRes.json()) as { error: { code: string } }).error.code).toBe('idempotency_conflict');

      // Approval replay via HTTP
      cp.requestApproval(owner, 'run_sub_research_06', '研究员 · 资料核对');
      const pendingAppr = cp.snapshot(owner).approvals[0]!;
      const ap1 = await fetch(`${base}/v1/approvals/${pendingAppr.ref}`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'apr_k1' },
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(ap1.status).toBe(200);
      const ap2 = await fetch(`${base}/v1/approvals/${pendingAppr.ref}`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'apr_k1' },
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(ap2.status).toBe(200);

      // Expired proposal sweeps automatically on read
      cp.createProposal(owner, {
        proposal_ref: 'prop_expired_01',
        title: '超时方案',
        summary: '已过期的方案',
        proposer: { kind: 'system' },
        options: [{ option_id: 'a', label: 'A', impact: { files: [], external_writes: [] } }],
        expires_at: '2020-01-01T00:00:00Z',
      }, 'k_exp_create');
      const expired = cp.listProposals(owner, 'expired').find((p) => p.proposal_ref === 'prop_expired_01');
      expect(expired).toBeDefined();
    } finally {
      server.stop(true);
    }
  });

  test('audit endpoint filters, paginates, redacts secrets and lock-screen reasons', async () => {
    const cp = fresh();
    cp.store.emit('connector.send_denied', 'cn_feishu_native', { owner_ref: owner }, {
      detail: { token: 'sk-secret-value-123456', reason: '需要用户批准外发', chat: '周会' },
    });
    cp.createProposal(owner, {
      proposal_ref: 'prop_aud_extra',
      title: '审计翻页方案',
      summary: '生成两条 proposal 事件用于分页',
      proposer: { kind: 'bot', ref: 'bot_research_lead' },
      options: [{ option_id: 'a', label: 'A', risk_tier: 'low' }],
    }, 'k_aud_create');
    await cp.decideProposal(owner, 'prop_notify_team_02', { kind: 'reject', reason: '不要群发' }, 'k_aud_1', '1');

    const server = createServer(cp, 0);
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const res1 = await fetch(`${base}/v1/audit?type=proposal&limit=1`, { headers: { 'x-user-ref': owner } });
      expect(res1.status).toBe(200);
      const page1 = (await res1.json()) as { entries: Array<{ seq: number; event_type: string; detail: Record<string, unknown> }>; next_cursor?: string };
      expect(page1.entries).toHaveLength(1);
      expect(page1.entries[0]!.event_type).toBe('proposal.decided');
      expect(page1.next_cursor).toBeDefined();
      const res2 = await fetch(`${base}/v1/audit?type=proposal&limit=1&cursor=${page1.next_cursor}`, { headers: { 'x-user-ref': owner } });
      expect(res2.status).toBe(200);
      const page2 = (await res2.json()) as { entries: Array<{ seq: number; event_type: string }> };
      expect(page2.entries).toHaveLength(1);
      expect(page2.entries[0]!.event_type).toBe('proposal.created');

      // Token key is redacted; reason visible while unlocked
      const resDenied = await fetch(`${base}/v1/audit?type=connector`, { headers: { 'x-user-ref': owner } });
      const deniedBody = (await resDenied.json()) as { entries: Array<{ event_type: string; outcome: string; detail: Record<string, unknown> }> };
      const deniedEntry = deniedBody.entries.find((e) => e.event_type === 'connector.send_denied')!;
      expect(deniedEntry.outcome).toBe('denied');
      expect(deniedEntry.detail.token).toBe('[redacted]');
      expect(deniedEntry.detail.reason).toBe('需要用户批准外发');

      // Lock screen redacts reason
      cp.store.deviceLocked.set(owner, true);
      const lockedBody = (await (await fetch(`${base}/v1/audit?type=connector`, { headers: { 'x-user-ref': owner } })).json()) as { entries: Array<{ event_type: string; detail: Record<string, unknown> }> };
      expect(lockedBody.entries.find((e) => e.event_type === 'connector.send_denied')!.detail.reason).toBe('[redacted]');

      // Bad query returns 400
      const badRes = await fetch(`${base}/v1/audit?limit=999`, { headers: { 'x-user-ref': owner } });
      expect(badRes.status).toBe(400);
    } finally {
      server.stop(true);
    }
  });

  test('CLI, MCP and serialize/restore cover proposals', async () => {
    const cp = fresh();
    const mcp = new PersonalAssistantMcpServer(cp, owner);
    const createdRpc = await mcp.handleRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'pa.execute',
        arguments: {
          action: 'proposal.create',
          idempotency_key: 'mcp_prop_1',
          params: {
            proposal_ref: 'prop_mcp_01',
            title: 'MCP 方案',
            summary: '测试从 MCP 创建',
            proposer: { kind: 'bot', ref: 'bot_research_lead' },
            options: [{ option_id: 'go', label: '继续', risk_tier: 'low' }],
          },
        },
      },
    }, owner);
    expect(createdRpc?.error).toBeUndefined();

    const cliOut = await executeCliArgs(['proposal', 'list', '--status', 'pending', '--json'], cp, owner);
    expect(cliOut.exitCode).toBe(0);
    expect(cliOut.stdout).toContain('prop_mcp_01');

    const copy = new Store();
    restoreStore(copy, JSON.parse(JSON.stringify(serializeStore(cp.store))));
    expect(copy.proposals.has('prop_mcp_01')).toBe(true);
  });
});

describe('audit export route helper', () => {
  const scope = { owner_ref: owner, workspace_ref: 'ws_personal' };
  const first = appendAuditEntry({
    ...scope, audit_id: 'aud_1', event_type: 'approval.created', aggregate_kind: 'approval', aggregate_ref: 'apr_1',
    actor_json: { kind: 'user' }, summary: 'Approval queued', outcome: 'ok', detail_json: {},
    created_at_iso: '2026-12-05T00:00:00Z',
  });
  const second = appendAuditEntry({
    ...first, audit_id: 'aud_2', event_type: 'approval.denied', outcome: 'denied', detail_json: { cookie: 'private-cookie' },
    created_at_iso: '2026-12-06T01:00:00Z',
  }, first);

  test.each(['jsonl', 'csv'])('exports %s within inclusive dates and reports an earlier break in the complete chain', async (format) => {
    const url = new URL('http://localhost/v1/audit/export');
    url.search = new URLSearchParams({ since: second.created_at_iso, until: second.created_at_iso, format, owner_ref: 'other' }).toString();
    const response = await dispatchAuditExportRoutes(new Request(url), url, scope, async (requestedScope) => {
      expect(requestedScope).toEqual(scope);
      return [{ ...first, summary: 'tampered' }, second];
    });
    expect(response?.status).toBe(200);
    expect(response?.headers.get('content-disposition')).toContain('audit.' + format);
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(response?.headers.get('x-audit-chain-verified')).toBe('false');
    expect(response?.headers.get('x-audit-chain-broken-at-seq')).toBe('1');
    const body = await response!.text();
    expect(body).toContain('aud_2');
    expect(body).not.toContain('aud_1');
    expect(body).not.toContain('private-cookie');
  });

  test('default download verifies persisted rows, rejects bad filters, and fails closed on a tenant mismatch', async () => {
    const url = new URL('http://localhost/v1/audit/export');
    const res = await dispatchAuditExportRoutes(new Request(url), url, scope, () => [first, second]);
    expect(res?.headers.get('content-type')).toContain('ndjson');
    expect(res?.headers.get('x-audit-chain-verified')).toBe('true');
    expect(res?.headers.get('x-audit-chain-checked')).toBe('2');
    for (const query of ['format=xml', 'since=bad-date', 'until=', 'since=2026-12-06&until=2026-12-05']) {
      url.search = query;
      expect((await dispatchAuditExportRoutes(new Request(url), url, scope, () => { throw new Error('unexpected read'); }))?.status).toBe(400);
    }
    url.search = '';
    for (const other of [{ owner_ref: 'other' }, { workspace_ref: 'other' }]) {
      const denied = await dispatchAuditExportRoutes(new Request(url), url, scope, () => [{ ...first, ...other }]);
      expect(denied?.status).toBe(500);
      expect(await denied!.text()).not.toContain(first.aggregate_ref);
    }
    expect(await dispatchAuditExportRoutes(new Request(url, { method: 'POST' }), url, scope, () => [])).toBeUndefined();
    url.pathname = '/v1/audit';
    expect(await dispatchAuditExportRoutes(new Request(url), url, scope, () => [])).toBeUndefined();
  });
});
