import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { BudgetAuditApi } from '../../packages/api-client/src/budget-audit-api.js';
import { auditJournal } from '../src/audit/journal.js';
import { insertAudit, readAuditChain } from '../src/audit/storage.js';
import { verifyChain } from '../src/audit/chain.js';
import { createAssistantDb, createPgliteAssistantDb, type AssistantDb } from '../src/db/client.js';
import { migrateAssistantDb } from '../src/db/migrate.js';
import { GatewayBudgetLedger, type BudgetScopeKind } from '../src/gateway/budget.js';
import { attachAssetBoardsDb, createServer } from '../src/http/server.js';
import { ReservationStore } from '../src/usage/reservations.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, gatewayControlPlane } from './gateway-fixture.js';

describe('W17 budget, audit and quota HTTP wiring', () => {
  const owner = 'yeisme';
  const workspace = 'ws_personal';
  const scope = { owner_ref: owner, workspace_ref: workspace };
  let opened: { db: AssistantDb; close(): Promise<void> };
  let host: ReturnType<typeof gatewayControlPlane>;
  let server: ReturnType<typeof createServer>;
  let api: BudgetAuditApi;
  const savedAuth = process.env.PA_AUTH_MODE;
  const savedOwner = process.env.PA_OWNER_REF;
  const request = (path: string, options: RequestInit = {}) => fetch(new URL(path, server.url),
    { ...options, headers: { 'x-user-ref': owner, 'content-type': 'application/json', ...options.headers } });
  const launch = () => request('/v1/gateway/launch', { method: 'POST', body: JSON.stringify({ run_ref: ACTIVE_RUN,
    bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat', reserve_minor: 30 }) });

  beforeAll(async () => {
    process.env.PA_AUTH_MODE = 'dev_owner';
    process.env.PA_OWNER_REF = owner;
    const pgUrl = process.env.LARES_W17_EMPTY_TEST_DATABASE_URL;
    if (pgUrl) {
      const { db, client } = createAssistantDb(pgUrl);
      opened = { db, close: () => client.end() };
    } else opened = await createPgliteAssistantDb('memory://');
    // Old schemas have neither the scope columns nor a chain.
    await opened.db.execute(sql`CREATE TABLE assistant_audit_entries (audit_id text PRIMARY KEY, owner_ref text NOT NULL,
      event_type text NOT NULL, aggregate_kind text NOT NULL, aggregate_ref text NOT NULL, actor_json jsonb NOT NULL DEFAULT '{}',
      summary text NOT NULL, outcome text NOT NULL DEFAULT 'ok', detail_json jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now())`);
    await opened.db.execute(sql`INSERT INTO assistant_audit_entries (audit_id, owner_ref, event_type, aggregate_kind, aggregate_ref, summary)
      VALUES ('legacy', ${owner}, 'migration.test', 'run', 'old-run', 'Legacy receipt')`);
    await opened.db.execute(sql`CREATE TABLE assistant_budget_reservations (reservation_ref text PRIMARY KEY, owner_ref text NOT NULL,
      run_ref text NOT NULL, bot_ref text NOT NULL, day text NOT NULL, currency text NOT NULL, reserved_minor integer NOT NULL,
      spent_minor integer NOT NULL DEFAULT 0, state text NOT NULL, data_json jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now())`);
    await opened.db.execute(sql`INSERT INTO assistant_budget_reservations
      (reservation_ref, owner_ref, run_ref, bot_ref, day, currency, reserved_minor, state)
      VALUES ('old-budget', 'legacy-owner', 'r', 'b', '2026-12-06', 'CNY', 20, 'unknown')`);
    await migrateAssistantDb(opened.db);
    await migrateAssistantDb(opened.db);
    expect((await opened.db.execute(sql`SELECT reserved_minor, held_unknown_minor, reconcile_required FROM assistant_budget_reservations
      WHERE reservation_ref = 'old-budget'`))[0]).toMatchObject({ reserved_minor: 20, held_unknown_minor: 20, reconcile_required: 1 });
    host = gatewayControlPlane(owner);
    await attachAssetBoardsDb(host.cp, opened.db);
    await host.cp.usage.attach(opened.db, owner);
    await host.cp.gateway.attach(opened.db, owner);
    server = createServer(host.cp);
    api = new BudgetAuditApi(server.url.origin);
  }, 30000);

  afterAll(async () => {
    server?.stop(true);
    host?.dispose();
    if (host) { await host.cp.gateway.settle(); await auditJournal(host.cp).flush(); }
    await opened?.close();
    if (savedAuth === undefined) delete process.env.PA_AUTH_MODE; else process.env.PA_AUTH_MODE = savedAuth;
    if (savedOwner === undefined) delete process.env.PA_OWNER_REF; else process.env.PA_OWNER_REF = savedOwner;
  });

  for (const kind of ['workspace', 'team', 'bot', 'run'] as BudgetScopeKind[]) {
    test('concurrent reservations enforce the ' + kind + ' cap across independent ledgers', async () => {
      const stores = [0, 1].map(() => new ReservationStore(new GatewayBudgetLedger(), Date.now, opened.db));
      const limit = { limit_minor: 1000, currency: 'CNY', caps: { [kind]: 100 } };
      const result = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => stores[i % 2]!.reserve(
        kind + '-owner', kind === 'run' ? 'same-run' : 'run' + i, kind === 'bot' ? 'same-bot' : 'bot' + i, 30,
        limit, kind === 'team' ? 'same-team' : 'team' + i)));
      expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(3);
      for (const denied of result) if (denied.status === 'rejected') {
        expect(denied.reason).toMatchObject({ status: 402, code: 'budget_exceeded', details: { scope_kind: kind, committed_minor: 90 } });
      }
    });
  }

  test('per-call growth rechecks parent capacity and releases the known difference', async () => {
    const store = new ReservationStore(new GatewayBudgetLedger(), Date.now, opened.db);
    const limit = { limit_minor: 500, currency: 'CNY', caps: { team: 100 } };
    const user = 'growth-owner';
    const a = await store.reserve(user, 'a', 'bot-a', 10, limit, 'shared');
    const b = await store.reserve(user, 'b', 'bot-b', 10, limit, 'shared');
    const attempts = await Promise.allSettled([a, b].map(r => store.draw(user, r.reservation_ref, limit, r.run_ref, 60)));
    const winner = attempts[0]?.status === 'fulfilled' ? a : b;
    const loser = winner === a ? b : a;
    expect(attempts.filter(r => r.status === 'rejected')).toHaveLength(1);
    await store.update(user, winner.reservation_ref, ledger => {
      ledger.settleCall(winner.reservation_ref, 60, 7, winner.run_ref);
      ledger.release(winner.reservation_ref);
    });
    expect(await store.draw(user, loser.reservation_ref, limit, loser.run_ref, 93)).toMatchObject({ reserved_minor: 93 });
    await expect(store.draw(user, loser.reservation_ref, limit, 'one-more', 1)).rejects.toMatchObject({ status: 402 });
  });

  test('gateway returns 402 before forwarding and explicitly reconciles a timeout using matched actual usage once', async () => {
    const previous = process.env.LARES_GATEWAY_RUN_DAILY_MINOR;
    process.env.LARES_GATEWAY_RUN_DAILY_MINOR = '40';
    try {
      const res = await launch();
      expect(res.status).toBe(201);
      const token = await res.json();
      const ref = token.budget.reservation_ref;
      const denied = await launch();
      expect(denied.status).toBe(402);
      expect(await denied.json()).toMatchObject({ error: { code: 'budget_exceeded' } });
      let forwards = 0;
      host.cp.gateway.useTransport({ ...host.upstream.transport, fetchImpl: async () => {
        forwards++;
        return new Response(null, { status: 504, headers: { 'x-ratelimit-remaining-tokens': '0' } });
      } });
      const timeout = await chat(token.base_url, token.token);
      expect(timeout.status).toBe(502);
      expect(await timeout.json()).toMatchObject({ error: { retryable: false } });
      expect((await request('/v1/gateway/tokens/' + token.token_ref, { method: 'DELETE' })).status).toBe(200);
      expect(await api.listBudgetReservations()).toMatchObject({ ok: true, data: { reservations: [
        { reservation_ref: ref, spent_minor: 0, held_unknown_minor: 20, reconcile_required: 1, state: 'released' },
      ] } });
      const [persisted] = await opened.db.execute(sql`SELECT held_unknown_minor, reconcile_required FROM assistant_budget_reservations WHERE reservation_ref = ${ref}`);
      expect(persisted).toMatchObject({ held_unknown_minor: 20, reconcile_required: 1 });
      // Supplying an amount to the HTTP endpoint cannot release the hold.
      const attempt = await request('/v1/budgets/reservations/' + ref + '/reconcile', { method: 'POST', body: '{"cost_minor":0}' });
      expect(await attempt.json()).toMatchObject({ reservation: { held_unknown_minor: 20, reconcile_required: 1 } });
      const entry = host.cp.usage.listUsage(owner).entries.find(e => e.reservation_ref === ref)!;
      host.cp.usage.recordUsage(owner, { ...entry, cost_state: 'actual', currency: 'CNY', cost_minor: 7 });
      for (let i = 0; i < 2; i++) expect(await api.reconcileReservation(ref)).toMatchObject({ ok: true,
        data: { reservation: { spent_minor: 7, reserved_minor: 7, held_unknown_minor: 0, reconcile_required: 0 } } });
      expect(forwards).toBe(1);
      expect(await api.getProviderQuotas()).toMatchObject({ ok: true, data: { quota_windows: expect.any(Array),
        header_quotas: [{ route_ref: 'route_default', windows: [{ source: 'header', provider: 'byok', kind: 'tokens', remaining: 0 }] }] } });
    } finally {
      if (previous === undefined) delete process.env.LARES_GATEWAY_RUN_DAILY_MINOR; else process.env.LARES_GATEWAY_RUN_DAILY_MINOR = previous;
    }
  });

  test('DAG run admission refuses sibling work before dispatch and preserves unknown usage for the admitted branch', async () => {
    const priorCap = process.env.LARES_GATEWAY_TEAM_DAILY_MINOR;
    process.env.LARES_GATEWAY_TEAM_DAILY_MINOR = '300';
    try {
      const goal = host.cp.createGoal(owner, { title: 'Scoped fan-out', success_criteria: 'Both children report.' });
      const siblings = await Promise.allSettled(['a', 'b'].map(bot => host.cp.startRun(owner, goal, 'lead', 'subagent',
        'w17-fanout-' + bot, { team_ref: 'budget-test-team', bot_ref: bot })));
      expect(siblings.filter(r => r.status === 'fulfilled')).toHaveLength(1);
      expect(siblings.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 402, code: 'budget_exceeded' } });
      expect(host.cp.listRuns(owner, goal.ref)).toHaveLength(1);
      const listed = await api.listBudgetReservations();
      expect(listed.ok && listed.data.reservations.find(r => r.team_ref === 'budget-test-team')).toMatchObject({
        reserved_minor: 200, held_unknown_minor: 200, reconcile_required: 1 });
    } finally {
      if (priorCap === undefined) delete process.env.LARES_GATEWAY_TEAM_DAILY_MINOR; else process.env.LARES_GATEWAY_TEAM_DAILY_MINOR = priorCap;
    }
  });

  test('concurrent workspace chain appends remain contiguous and only members can export them', async () => {
    const created = await request('/v1/workspaces', { method: 'POST', body: '{"name":"Audit scope"}' });
    expect(created.status).toBe(201);
    const { workspace_ref } = await created.json();
    const owner_ref = '/workspace/' + workspace_ref;
    await Promise.all(Array.from({ length: 8 }, (_, i) => opened.db.transaction(tx => insertAudit(tx, {
      owner_ref, audit_id: 'audit-parallel-' + i, aggregate_kind: 'test', aggregate_ref: 'parallel',
      actor_json: {}, event_type: 'audit.parallel', summary: 'parallel receipt', outcome: 'ok',
      detail_json: {}, created_at_iso: new Date().toISOString(),
    }))));
    expect(verifyChain(await readAuditChain(opened.db, { owner_ref, workspace_ref }))).toEqual({ valid: true, checked: 8 });
    const download = await api.exportAudit('jsonl', { workspace_ref });
    expect(download.ok && download.data.trimEnd().split('\n')).toHaveLength(8);
    expect((await request('/v1/audit/export?workspace_ref=' + workspace_ref, { headers: { 'x-user-ref': 'foreign-user' } })).status).toBe(403);
    expect(await api.listBudgetReservations(workspace_ref)).toMatchObject({ ok: true, data: { reservations: [] } });
  });

  test('persisted scoped chain from legacy genesis, redacted downloads and tamper detection', async () => {
    const marker = 'opaque-fixture-value';
    host.cp.store.emit('budget.review', 'run-review', { owner_ref: owner }, { summary: 'Checked ' + marker,
      detail: { reason: 'permission reviewed', password: marker } });
    host.cp.store.emit('budget.review', 'run-foreign', { owner_ref: '/workspace/elsewhere' }, { summary: 'foreign-audit-entry' });
    const page = await api.getAuditChain({ limit: 1 });
    expect(page).toMatchObject({ ok: true, data: { verification: { valid: true }, entries: expect.any(Array) } });
    const rows = await readAuditChain(opened.db, scope);
    expect(rows[0]?.audit_id).toBe('legacy');
    expect(rows.length).toBeGreaterThan(2);
    expect(verifyChain(rows)).toEqual({ valid: true, checked: rows.length });
    for (const format of ['csv', 'jsonl'] as const) {
      const downloaded = await api.exportAudit(format);
      expect(downloaded.ok).toBe(true);
      if (!downloaded.ok) throw Error(downloaded.code);
      expect(downloaded.data).toContain('permission reviewed');
      expect(downloaded.data).toContain('[redacted]');
      expect(downloaded.data).not.toContain(marker);
      expect(downloaded.data).not.toContain('foreign-audit-entry');
      expect((await request('/v1/audit/export?workspace_ref=elsewhere&format=' + format)).status).toBe(403);
    }
    await opened.db.execute(sql`UPDATE assistant_audit_entries SET summary = 'edited' WHERE audit_id = 'legacy'`);
    expect(verifyChain(await readAuditChain(opened.db, scope))).toMatchObject({ valid: false, broken_at_seq: 1 });
    expect(await api.getAuditChain()).toMatchObject({ ok: true, data: { verification: { valid: false, broken_at_seq: 1 } } });
    const exportResponse = await request('/v1/audit/export?format=csv');
    expect(exportResponse.headers.get('x-audit-chain-verified')).toBe('false');
    expect(await api.exportAudit('jsonl')).toMatchObject({ ok: false, code: 'invalid_response' });
  });
});
