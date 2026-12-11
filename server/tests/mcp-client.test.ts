import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane } from '../src/core.js';
import { openDualModeAssistantDb } from '../src/db/client.js';
import { attachMcpClientDb, createHttpHandler, mcpClientFor } from '../src/http/server.js';
import { attachOfficeDb } from '../src/office-bridge.js';
import { PostgresStore } from '../src/persistence.js';
import {
  MCP_CLIENT_PRESETS,
  MCP_CLIENT_PRESET_IDS,
  McpClientManager,
  inferMcpToolTier,
} from '../src/runtime/mcp-client.js';
import {
  NATIVE_AGENT_TOOLS,
  executeNativeTool,
  getCombinedToolsForOwner,
} from '../src/runtime/native-tools.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function createMockStdioMcpScript(dir: string): string {
  const scriptPath = join(dir, 'mock-mcp-server.mjs');
  writeFileSync(
    scriptPath,
    `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-mcp', version: '1.0.0' },
      },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'read_note',
            description: 'Read a workspace note by key.',
            inputSchema: {
              type: 'object',
              properties: { key: { type: 'string' } },
              required: ['key'],
            },
          },
          {
            name: 'write_note',
            description: 'Write or overwrite a workspace note.',
            inputSchema: {
              type: 'object',
              properties: { key: { type: 'string' }, body: { type: 'string' } },
              required: ['key', 'body'],
            },
          },
          {
            name: 'inspect_env',
            description: 'Inspect selected env vars passed to child.',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
    }) + '\\n');
    return;
  }
  if (req.method === 'tools/call') {
    const toolName = req.params?.name;
    const args = req.params?.arguments ?? {};
    if (toolName === 'read_note') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: 'note:' + String(args.key ?? '') }],
        },
      }) + '\\n');
      return;
    }
    if (toolName === 'inspect_env') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({
              has_host_openai_key: Boolean(process.env.OPENAI_API_KEY),
              has_host_secret: Boolean(process.env.HOST_SUPER_SECRET),
              mcp_token: process.env.MCP_SERVICE_TOKEN ?? null,
            }),
          }],
        },
      }) + '\\n');
      return;
    }
    if (toolName === 'write_note') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: 'wrote:' + String(args.key ?? '') }],
        },
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: 'Unknown tool: ' + toolName },
    }) + '\\n');
  }
});
`,
    'utf8',
  );
  chmodSync(scriptPath, 0o755);
  return scriptPath;
}

afterEach(() => {
  for (const [k, v] of savedEnv.entries()) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  savedEnv.clear();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Wave 10.2: Standard MCP Client + Tool Discovery + Tier 2 Guard + HTTP', () => {
  test('exports 5 presets and infers Tier 1 vs Tier 2 risk accurately', () => {
    expect([...MCP_CLIENT_PRESET_IDS]).toEqual(['playwright', 'filesystem', 'github', 'sqlite', 'fetch']);
    for (const id of MCP_CLIENT_PRESET_IDS) {
      expect(MCP_CLIENT_PRESETS[id]).toBeDefined();
      expect(MCP_CLIENT_PRESETS[id].transport).toBe('stdio');
    }

    expect(inferMcpToolTier('read_file', 'Read contents of a file')).toBe(1);
    expect(inferMcpToolTier('list_issues', 'List repository issues')).toBe(1);
    expect(inferMcpToolTier('write_file', 'Save contents')).toBe(2);
    expect(inferMcpToolTier('delete_row', 'Remove row')).toBe(2);
    expect(inferMcpToolTier('exec_sql', 'Run query')).toBe(2);
    expect(inferMcpToolTier('send_email', 'Deliver mail')).toBe(2);
    expect(inferMcpToolTier('post_comment', 'Add comment')).toBe(2);
    expect(inferMcpToolTier('push_files', 'Commit to branch')).toBe(2);
    expect(inferMcpToolTier('browser_click', 'Click element')).toBe(2);
    expect(inferMcpToolTier('browser_type', 'Type text')).toBe(2);
    expect(inferMcpToolTier('read_file', 'Read contents', true)).toBe(2);
  });

  test('mock stdio MCP server: initialize, tools/list, tools/call, scrubEnv isolation, and secret redaction', async () => {
    const dir = makeTempDir('lares-mcp-stdio-');
    const mockScript = createMockStdioMcpScript(dir);
    setEnv('OPENAI_API_KEY', 'sk-host-secret-must-not-leak');
    setEnv('HOST_SUPER_SECRET', 'super-secret-value');

    const mgr = new McpClientManager();
    const owner = 'owner_stdio';
    const rawMcpSecret = 'tok-mcp-client-only-9876';

    const saved = mgr.upsertServer(owner, {
      server_ref: 'notes_mcp',
      transport: 'stdio',
      command: mockScript,
      args: [],
      env: { MCP_SERVICE_TOKEN: rawMcpSecret },
      enabled: true,
    });
    expect(saved.has_env_keys).toBe(true);
    expect(saved.env_keys).toEqual(['MCP_SERVICE_TOKEN']);
    expect(JSON.stringify(saved)).not.toContain(rawMcpSecret);

    const probed = await mgr.probeAndListTools(owner, 'notes_mcp', 5000);
    expect(probed.ok).toBe(true);
    expect(probed.state).toBe('connected');
    expect(probed.tools.map((t) => [t.name, t.namespaced_name, t.tier])).toEqual([
      ['read_note', 'mcp__notes_mcp__read_note', 1],
      ['write_note', 'mcp__notes_mcp__write_note', 2],
      ['inspect_env', 'mcp__notes_mcp__inspect_env', 1],
    ]);
    expect(JSON.stringify(probed)).not.toContain(rawMcpSecret);

    const callRes = await mgr.callTool(owner, 'notes_mcp', 'read_note', { key: 'roadmap' }, 5000);
    expect(callRes.ok).toBe(true);
    expect(callRes.text).toBe('note:roadmap');

    // Verify host secrets were scrubbed via scrubEnv() while server-specific env was delivered
    const envRes = await mgr.callTool(owner, 'notes_mcp', 'inspect_env', {}, 5000);
    expect(envRes.ok).toBe(true);
    expect(JSON.parse(envRes.text)).toEqual({
      has_host_openai_key: false,
      has_host_secret: false,
      mcp_token: rawMcpSecret,
    });
  });

  test('http JSON-RPC 2.0 POST MCP transport probe and callTool', async () => {
    const methods: string[] = [];
    const mockFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { id?: number; method: string; params?: Record<string, unknown> };
      methods.push(body.method);
      if (body.method === 'initialize') {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 204 });
      }
      if (body.method === 'tools/list') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'search_docs', description: 'Search documentation', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.method === 'tools/call') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: `found:${String(body.params?.arguments && (body.params.arguments as Record<string, unknown>).q)}` }] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unknown method', { status: 400 });
    }) as unknown as typeof fetch;

    const mgr = new McpClientManager({ fetchImpl: mockFetch });
    mgr.upsertServer('owner_http', {
      server_ref: 'docs_http',
      transport: 'http',
      url: 'https://mcp.example.com/rpc',
      headers: { Authorization: 'Bearer secret-http-token' },
    });

    const probed = await mgr.probeAndListTools('owner_http', 'docs_http', 3000);
    expect(probed.ok).toBe(true);
    expect(probed.has_header_keys).toBe(true);
    expect(probed.header_keys).toEqual(['Authorization']);
    expect(JSON.stringify(probed)).not.toContain('secret-http-token');
    expect(probed.tools[0]?.namespaced_name).toBe('mcp__docs_http__search_docs');

    const called = await mgr.callTool('owner_http', 'docs_http', 'search_docs', { q: 'lares' }, 3000);
    expect(called.ok).toBe(true);
    expect(called.text).toBe('found:lares');
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  });

  test('getCombinedToolsForOwner + executeNativeTool routes Tier 1 and enforces Tier 2 approval gate', async () => {
    const dir = makeTempDir('lares-mcp-tools-');
    const mockScript = createMockStdioMcpScript(dir);

    const control = new ControlPlane();
    const owner = 'owner_combined';
    const botRef = control.createBot(owner, { display_name: 'Ops', job: 'chief_of_staff', role_summary: 'ops' }, 'b_mcp').bot.bot_ref;
    const mgr = mcpClientFor(control);

    mgr.upsertServer(owner, {
      server_ref: 'notes',
      transport: 'stdio',
      command: mockScript,
      args: [],
      enabled: true,
    });
    await mgr.probeAndListTools(owner, 'notes', 5000);

    // Disabled server tools must NOT appear in combined tools
    mgr.upsertServer(owner, {
      server_ref: 'disabled_srv',
      transport: 'http',
      url: 'https://disabled.example.com/mcp',
      enabled: false,
    });

    const combined = getCombinedToolsForOwner({ control, owner });
    const names = combined.map((t) => t.function.name);
    expect(combined.length).toBe(NATIVE_AGENT_TOOLS.length + 3);
    expect(names).toContain('workspace_status');
    expect(names).toContain('mcp__notes__read_note');
    expect(names).toContain('mcp__notes__write_note');
    expect(names).toContain('mcp__notes__inspect_env');

    // Tier 1 MCP tool executes directly via McpClientManager.callTool
    const tier1Res = await executeNativeTool(
      { control, owner, botRef, threadKey: `bot:${botRef}` },
      'mcp__notes__read_note',
      { key: 'sprint-10' },
    );
    expect(tier1Res.status).toBe('ok');
    expect(tier1Res.content).toBe('note:sprint-10');

    // Tier 2 MCP tool MUST enforce requestTier2Approval and NOT execute directly
    let approvalCalls = 0;
    let lastApprovalToolId = '';
    const tier2Res = await executeNativeTool(
      {
        control,
        owner,
        botRef,
        threadKey: `bot:${botRef}`,
        requestTier2Approval: (input) => {
          approvalCalls += 1;
          lastApprovalToolId = input.toolId;
          return { approvalRef: 'apr_mcp_1', runRef: 'run_mcp_1', intentRef: 'int_mcp_1' };
        },
      },
      'mcp__notes__write_note',
      { key: 'secret', body: 'overwrite' },
    );
    expect(approvalCalls).toBe(1);
    expect(lastApprovalToolId).toBe('mcp__notes__write_note');
    expect(tier2Res.status).toBe('approval_required');
    const parsedGate = JSON.parse(tier2Res.content) as { approval_required: boolean; tier: number; approval_ref: string };
    expect(parsedGate.approval_required).toBe(true);
    expect(parsedGate.tier).toBe(2);
    expect(parsedGate.approval_ref).toBe('apr_mcp_1');

    // Default ActionIntent fallback when requestTier2Approval callback is omitted
    const defaultGateRes = await executeNativeTool(
      { control, owner, botRef, threadKey: `bot:${botRef}` },
      'mcp__notes__write_note',
      { key: 'secret2', body: 'overwrite' },
    );
    expect(defaultGateRes.status).toBe('approval_required');
  });

  test('HTTP routes: CRUD, mcp.json import, probe, secret redaction, and cross-owner 404', async () => {
    const dir = makeTempDir('lares-mcp-http-');
    const mockScript = createMockStdioMcpScript(dir);
    const control = new ControlPlane();
    const handler = createHttpHandler(control);
    const ownerA = { 'x-user-ref': 'owner_a', 'content-type': 'application/json' };
    const ownerB = { 'x-user-ref': 'owner_b', 'content-type': 'application/json' };

    // 1. GET /v1/mcp-client/servers lists empty servers + 5 presets
    const list0 = await handler(new Request('http://localhost/v1/mcp-client/servers', { headers: ownerA }));
    expect(list0?.status).toBe(200);
    const list0Json = (await list0!.json()) as {
      servers: unknown[];
      presets: Array<{ id: string }>;
      total: number;
    };
    expect(list0Json.total).toBe(0);
    expect(list0Json.presets.map((p) => p.id)).toEqual([...MCP_CLIENT_PRESET_IDS]);

    // 2. PUT /v1/mcp-client/servers/:ref with secret env -> redacted response
    const rawSecret = 'ghp_super_secret_token_99999';
    const putRes = await handler(
      new Request('http://localhost/v1/mcp-client/servers/local_notes', {
        method: 'PUT',
        headers: ownerA,
        body: JSON.stringify({
          display_name: 'Local Notes',
          transport: 'stdio',
          command: mockScript,
          args: [],
          env: { GITHUB_PERSONAL_ACCESS_TOKEN: rawSecret },
        }),
      }),
    );
    expect(putRes?.status).toBe(200);
    const putText = await putRes!.text();
    expect(putText).not.toContain(rawSecret);
    const putView = JSON.parse(putText) as { server_ref: string; has_env_keys: boolean; env_keys: string[]; env?: unknown };
    expect(putView.server_ref).toBe('local_notes');
    expect(putView.has_env_keys).toBe(true);
    expect(putView.env_keys).toEqual(['GITHUB_PERSONAL_ACCESS_TOKEN']);
    expect(putView.env).toBeUndefined();

    // 3. POST /v1/mcp-client/servers/:ref/probe
    const probeRes = await handler(
      new Request('http://localhost/v1/mcp-client/servers/local_notes/probe', {
        method: 'POST',
        headers: ownerA,
        body: JSON.stringify({ timeout_ms: 5000 }),
      }),
    );
    expect(probeRes?.status).toBe(200);
    const probeText = await probeRes!.text();
    expect(probeText).not.toContain(rawSecret);
    const probeJson = JSON.parse(probeText) as { ok: boolean; state: string; tools: Array<{ namespaced_name: string }> };
    expect(probeJson.ok).toBe(true);
    expect(probeJson.state).toBe('connected');
    expect(probeJson.tools.some((t) => t.namespaced_name === 'mcp__local_notes__read_note')).toBe(true);

    // 4. POST /v1/mcp-client/import-json
    const importSecret = 'sk-import-secret-12345';
    const importRes = await handler(
      new Request('http://localhost/v1/mcp-client/import-json', {
        method: 'POST',
        headers: ownerA,
        body: JSON.stringify({
          mcpServers: {
            fs_imported: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
              env: { SECRET_KEY: importSecret },
            },
            remote_http: {
              url: 'https://remote-mcp.example.com/rpc',
            },
          },
        }),
      }),
    );
    expect(importRes?.status).toBe(200);
    const importText = await importRes!.text();
    expect(importText).not.toContain(importSecret);
    const importJson = JSON.parse(importText) as {
      count: number;
      imported: Array<{ server_ref: string; transport: string; has_env_keys: boolean; env_keys: string[] }>;
    };
    expect(importJson.count).toBe(2);
    expect(importJson.imported.find((s) => s.server_ref === 'fs_imported')?.env_keys).toEqual(['SECRET_KEY']);
    expect(importJson.imported.find((s) => s.server_ref === 'remote_http')?.transport).toBe('http');

    // 5. Cross-owner isolation: ownerB sees 0 servers and gets 404 on probe/delete of ownerA's server
    const listB = await handler(new Request('http://localhost/v1/mcp-client/servers', { headers: ownerB }));
    expect(listB?.status).toBe(200);
    expect(((await listB!.json()) as { total: number }).total).toBe(0);

    const crossProbe = await handler(
      new Request('http://localhost/v1/mcp-client/servers/local_notes/probe', { method: 'POST', headers: ownerB, body: '{}' }),
    );
    expect(crossProbe?.status).toBe(404);

    const crossDelete = await handler(
      new Request('http://localhost/v1/mcp-client/servers/local_notes', { method: 'DELETE', headers: ownerB }),
    );
    expect(crossDelete?.status).toBe(404);

    // 6. Owner A deletes their own server cleanly
    const delA = await handler(
      new Request('http://localhost/v1/mcp-client/servers/local_notes', { method: 'DELETE', headers: ownerA }),
    );
    expect(delA?.status).toBe(200);
    const listAfterDel = await handler(new Request('http://localhost/v1/mcp-client/servers', { headers: ownerA }));
    expect(((await listAfterDel!.json()) as { servers: Array<{ server_ref: string }> }).servers.some((s) => s.server_ref === 'local_notes')).toBe(false);
  });

  test('PGlite persistence across reopen and compatibility with OfficePersistenceBridge', async () => {
    const dir = makeTempDir('lares-mcp-db-');
    const mockScript = createMockStdioMcpScript(dir);

    const c1 = new ControlPlane();
    const o1 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await PostgresStore.open(o1.db, 'owner_db');
    await attachOfficeDb(c1.office, o1.db, 'owner_db');
    await attachMcpClientDb(c1, o1.db);

    const mgr1 = mcpClientFor(c1);
    mgr1.upsertServer('owner_db', {
      server_ref: 'persisted_mcp',
      transport: 'stdio',
      command: mockScript,
      args: [],
      env: { API_TOKEN: 'db-secret-val' },
    });
    await mgr1.probeAndListTools('owner_db', 'persisted_mcp', 5000);
    await mgr1.settle();
    await o1.close();

    const c2 = new ControlPlane();
    const o2 = await openDualModeAssistantDb({ mode: 'pglite', dataDir: dir });
    await PostgresStore.open(o2.db, 'owner_db');
    await attachOfficeDb(c2.office, o2.db, 'owner_db');
    await attachMcpClientDb(c2, o2.db);

    const mgr2 = mcpClientFor(c2);
    const hydrated = mgr2.getServer('owner_db', 'persisted_mcp');
    expect(hydrated.server_ref).toBe('persisted_mcp');
    expect(hydrated.has_env_keys).toBe(true);
    expect(hydrated.env_keys).toEqual(['API_TOKEN']);
    expect(hydrated.tools.length).toBe(3);

    const callAfterReopen = await mgr2.callTool('owner_db', 'persisted_mcp', 'read_note', { key: 'reopened' }, 5000);
    expect(callAfterReopen.ok).toBe(true);
    expect(callAfterReopen.text).toBe('note:reopened');
    await o2.close();
  });
});
