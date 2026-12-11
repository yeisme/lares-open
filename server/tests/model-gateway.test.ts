import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { createPgliteAssistantDb } from '../src/db/client.js';
import { ModelGateway, type GatewayHost } from '../src/gateway/model-gateway.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, FAKE_UPSTREAM_KEY, gatewayControlPlane } from './gateway-fixture.js';

const launch = (cp: ReturnType<typeof gatewayControlPlane>['cp'], extra: Record<string, unknown> = {}) =>
  cp.gateway.launch('yeisme', { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'codex', route_ref: 'route_default', wire: 'openai-chat', ...extra });

const host = (over: Partial<GatewayHost> = {}): GatewayHost => ({
  runActive: () => true, killSwitchEngaged: () => false, budgetLimit: () => ({ limit_minor: 1000, currency: 'CNY' }),
  recordUsage: () => {}, recordRunEvent: () => {}, audit: () => {}, ...over,
});

describe('ModelGateway (lares.gateway_token.v1)', () => {
  test('binds 127.0.0.1 only; gateway.json is 0600 with only {port,pid,started_at} and never a token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-gw-'));
    const gw = new ModelGateway({ host: host() });
    try {
      const port = gw.start(join(dir, 'state'));
      const file = join(dir, 'state', 'gateway.json');
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const state = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(Object.keys(state).sort()).toEqual(['pid', 'port', 'started_at']);
      expect(state.port).toBe(port);
      gw.configureRoute({ route_ref: 'r', upstream_base_url: 'https://x.test', wires: ['openai-chat'], models: [] });
      const issued = gw.launch('o', { run_ref: 'run_1', bot_ref: 'bot_1', runtime_kind: 'codex', route_ref: 'r', wire: 'openai-chat' });
      expect(readFileSync(file, 'utf8')).not.toContain(issued.token);
      expect(readFileSync(file, 'utf8')).not.toContain('lgw_');
      expect(issued.base_url).toBe(`http://127.0.0.1:${port}/v1/gateway/openai-chat`);
      // Not reachable on any non-loopback interface.
      const external = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
      if (external) {
        let reached = true;
        try { await fetch(`http://${external.address}:${port}/v1/gateway/openai-chat/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(1500) }); } catch { reached = false; }
        expect(reached).toBe(false);
      }
      gw.stop();
      expect(() => statSync(file)).toThrow();
    } finally {
      gw.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('token is lgw_ + 32B base64url, TTL defaults to 900s and clamps to 3600s; the runtime key is swapped for the vault key', async () => {
    const g = gatewayControlPlane();
    try {
      const issued = launch(g.cp);
      expect(issued.schema).toBe('lares.gateway_token.v1');
      expect(issued.token).toMatch(/^lgw_[A-Za-z0-9_-]{43}$/);
      expect(issued.token_ref).toMatch(/^gwt_/);
      expect(Date.parse(issued.expires_at) - Date.now()).toBeGreaterThan(890_000);
      expect(Date.parse(issued.expires_at) - Date.now()).toBeLessThanOrEqual(900_000);
      expect(Date.parse(launch(g.cp, { ttl_s: 99_999 }).expires_at) - Date.now()).toBeLessThanOrEqual(3_600_000);
      expect(issued.scope.models).toEqual(['deepseek-chat', 'claude-x']);
      expect(issued.budget.reserved_minor).toBe(200);

      const res = await chat(issued.base_url, issued.token);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { id: string }).id).toBe('cmpl_1');
      const seen = g.upstream.seen.at(-1)!;
      expect(seen.path).toBe('/v1/chat/completions');
      expect(seen.headers.authorization).toBe(`Bearer ${FAKE_UPSTREAM_KEY}`);
      expect(JSON.stringify(seen)).not.toContain('lgw_');
      // Listing never exposes the raw token.
      expect(JSON.stringify(g.cp.gateway.listTokens('yeisme'))).not.toContain(issued.token);

      // anthropic wire: key goes in x-api-key; lgw_ accepted from x-api-key too
      g.upstream.setMode('anthropic');
      const a = launch(g.cp, { wire: 'anthropic-messages' });
      const ar = await fetch(`${a.base_url}/v1/messages`, { method: 'POST', headers: { 'x-api-key': a.token, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'claude-x', messages: [] }) });
      expect(ar.status).toBe(200);
      expect(g.upstream.seen.at(-1)!.headers['x-api-key']).toBe(FAKE_UPSTREAM_KEY);
      expect(g.upstream.seen.at(-1)!.headers.authorization).toBeUndefined();
      // wire mismatch with the token scope
      expect((await chat(a.base_url.replace('anthropic-messages', 'openai-chat'), a.token)).status).toBe(404);
    } finally {
      g.dispose();
    }
  });

  test('revoke and Run terminal invalidate the token (401 token_expired)', async () => {
    const g = gatewayControlPlane();
    try {
      const t1 = launch(g.cp);
      g.cp.gateway.revoke('yeisme', t1.token_ref);
      const r1 = await chat(t1.base_url, t1.token);
      expect(r1.status).toBe(401);
      expect(((await r1.json()) as { error: { code: string } }).error.code).toBe('token_expired');

      const t2 = launch(g.cp);
      const run = g.cp.store.runs.get(ACTIVE_RUN)!;
      run.status = 'completed';
      g.cp.store.emit('run.updated', run.ref, { run_ref: run.ref, owner_ref: 'yeisme' }, { status: 'completed' }, run.revision + 1);
      expect(g.cp.gateway.listTokens('yeisme').find((t) => t.token_ref === t2.token_ref)!.state).toBe('revoked');
      expect((await chat(t2.base_url, t2.token)).status).toBe(401);
      expect(() => launch(g.cp)).toThrow(/active Runs/);
    } finally {
      g.dispose();
    }
  });

  test('TTL expiry → 401 token_expired', async () => {
    let nowMs = Date.now();
    const gw = new ModelGateway({ host: host(), now: () => nowMs });
    try {
      gw.start();
      gw.configureRoute({ route_ref: 'r', upstream_base_url: 'https://x.test', wires: ['openai-chat'], models: [] });
      const t = gw.launch('o', { run_ref: 'run_1', bot_ref: 'bot_1', runtime_kind: 'codex', route_ref: 'r', wire: 'openai-chat', ttl_s: 60 });
      nowMs += 61_000;
      const res = await chat(t.base_url, t.token);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('token_expired');
    } finally {
      gw.stop();
    }
  });

  test('control-plane restart: old tokens return 401 gateway_token_invalid and persisted rows are revoked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-gw-pg-'));
    try {
      const pg = await createPgliteAssistantDb(join(dir, 'pg'));
      const first = new ModelGateway({ host: host() });
      await first.attach(pg.db, 'o');
      first.start();
      first.configureRoute({ route_ref: 'r', upstream_base_url: 'https://x.test', wires: ['openai-chat'], models: [] });
      const t = first.launch('o', { run_ref: 'run_1', bot_ref: 'bot_1', runtime_kind: 'codex', route_ref: 'r', wire: 'openai-chat' });
      await first.settle();
      const rows = (await pg.db.execute(sql`SELECT * FROM assistant_gateway_tokens`)) as unknown as Array<Record<string, unknown>>;
      expect(JSON.stringify(rows)).not.toContain('lgw_');
      // simulate a crash: no stop(), the process image just goes away
      const second = new ModelGateway({ host: host() });
      await second.attach(pg.db, 'o');
      second.start();
      const res = await chat(`http://127.0.0.1:${second.port}/v1/gateway/openai-chat`, t.token);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('gateway_token_invalid');
      expect(second.listTokens('o').find((x) => x.token_ref === t.token_ref)!.state).toBe('revoked');
      first.stop();
      second.stop();
      await first.settle();
      await second.settle();
      await pg.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('gateway.tokens CLI / MCP (read-only, same source)', () => {
  test('pa gateway tokens --json and MCP gateway.tokens list the same rows and never the raw token', async () => {
    const { executeCliArgs } = await import('../src/cli.js');
    const { PersonalAssistantMcpServer } = await import('../src/mcp.js');
    const g = gatewayControlPlane();
    try {
      const issued = launch(g.cp);
      const cli = await executeCliArgs(['gateway', 'tokens', '--json'], g.cp, 'yeisme');
      expect(cli.exitCode).toBe(0);
      expect(cli.stdout).not.toContain(issued.token);
      const cliBody = JSON.parse(cli.stdout) as { command: string; data: { tokens: Array<{ token_ref: string }> } };
      expect(cliBody.command).toBe('gateway.tokens');
      const mcp = await new PersonalAssistantMcpServer(g.cp, 'yeisme').execute('yeisme', { action: 'gateway.tokens', params: {} });
      expect(mcp.status).toBe('success');
      expect(JSON.stringify(mcp)).not.toContain(issued.token);
      expect((mcp.data as { tokens: unknown[] }).tokens).toEqual(cliBody.data.tokens as unknown[]);
      expect(cliBody.data.tokens.map((t) => t.token_ref)).toContain(issued.token_ref);
    } finally {
      g.dispose();
    }
  });
});
