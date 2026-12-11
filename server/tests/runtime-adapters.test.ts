import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ControlPlane, createServer } from '../src/core.js';
import { AcpRuntime } from '../src/runtime/acp.js';
import { CodexRuntime } from '../src/runtime/codex.js';
import { probeExecutor } from '../src/runtime/probe.js';
import { pickAllowedEnv } from '../src/runtime/stdio-rpc.js';
import {
  buildBuiltinAdapterSpecs,
  redactAdapterSpec,
  resolveAdapterCommand,
  type AgentAdapterSpec,
} from '../src/runtime/adapters.js';
import { CliPtyRuntime } from '../src/runtime/cli-pty.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function writeExec(dir: string, name: string, script: string): string {
  const p = join(dir, name);
  writeFileSync(p, script, 'utf8');
  chmodSync(p, 0o755);
  return p;
}

function makeAcpSpec(bin: string, runtimeRef = 'rt_test_acp'): AgentAdapterSpec {
  return {
    schema: 'assistant.runtime_adapter.v1',
    adapter_ref: `adp_${runtimeRef}`,
    runtime_ref: runtimeRef,
    kind: 'acp_custom',
    display_name: 'Test ACP',
    transport: 'acp_stdio',
    command: bin,
    args: [],
    env_allowlist: ['PATH', 'HOME'],
    herdr_compatible: true,
    prompt_delivery: 'rpc',
    enable_env: 'PA_RUNTIME_TEST_ACP',
    capabilities: {
      chat: true,
      streaming: true,
      approvals: true,
      terminal_mirror: true,
      worktree: true,
      slash_commands: true,
    },
  };
}

describe('AgentAdapterSpec & redaction', () => {
  test('builtin specs include claude_code, opencode, gemini, and dsh (non-herdr)', () => {
    const specs = buildBuiltinAdapterSpecs({});
    const byRef = new Map(specs.map((s) => [s.runtime_ref, s]));
    expect(byRef.get('rt_claude_code')?.transport).toBe('acp_stdio');
    expect(byRef.get('rt_opencode')?.transport).toBe('acp_stdio');
    expect(byRef.get('rt_gemini')?.transport).toBe('acp_stdio');
    const dsh = byRef.get('rt_dsh');
    expect(dsh?.transport).toBe('cli_pty');
    expect(dsh?.herdr_compatible).toBe(false);
    for (const spec of specs) expect(spec.session_resume).toBe(false);
    for (const spec of specs) expect(spec.prompt_delivery === 'rpc' || spec.prompt_delivery === 'stdin_line').toBe(true);
  });

  test('redactAdapterSpec never leaks env values', () => {
    const specs = buildBuiltinAdapterSpecs({ ANTHROPIC_API_KEY: 'sk-ant-secret-xyz' });
    const claude = specs.find((s) => s.runtime_ref === 'rt_claude_code')!;
    const view = redactAdapterSpec(claude, { PA_RUNTIME_CLAUDE: '1', ANTHROPIC_API_KEY: 'sk-ant-secret-xyz' });
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain('sk-ant-secret-xyz');
    expect(view.enabled).toBe(true);
    expect(view.env_allowlist_count).toBeGreaterThan(0);
    expect(view.session_resume).toBe(false);
  });

  test('PA_DSH_ACP_BRIDGE upgrades dsh transport to acp_stdio', () => {
    const prev = process.env.PA_DSH_ACP_BRIDGE;
    process.env.PA_DSH_ACP_BRIDGE = 'dsh-acp-wrapper --stdio';
    try {
      const dsh = buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!;
      const resolved = resolveAdapterCommand(dsh);
      expect(resolved.transport).toBe('acp_stdio');
      expect(resolved.command).toBe('dsh-acp-wrapper');
      expect(resolved.args).toEqual(['--stdio']);
      expect(resolved.capabilities).toMatchObject({ approvals: true, slash_commands: true });
    } finally {
      if (prev === undefined) delete process.env.PA_DSH_ACP_BRIDGE;
      else process.env.PA_DSH_ACP_BRIDGE = prev;
    }
  });
  test('custom adapters require explicit opt-in', () => {
    const configured = JSON.stringify([{ runtime_ref: 'rt_custom', command: 'custom-agent' }]);
    expect(buildBuiltinAdapterSpecs({ PA_CUSTOM_ADAPTERS_JSON: configured })).not.toContainEqual(expect.objectContaining({ runtime_ref: 'rt_custom' }));
    expect(buildBuiltinAdapterSpecs({ PA_CUSTOM_ADAPTERS_JSON: configured, PA_CUSTOM_ADAPTERS_ALLOW: '1' })).toContainEqual(
      expect.objectContaining({ runtime_ref: 'rt_custom', command: 'custom-agent', session_resume: false }),
    );
    const declared = JSON.stringify([{ runtime_ref: 'rt_resume', command: 'resume-agent', session_resume: true }]);
    const opted = buildBuiltinAdapterSpecs({ PA_CUSTOM_ADAPTERS_JSON: declared, PA_CUSTOM_ADAPTERS_ALLOW: '1' });
    expect(opted.find((s) => s.runtime_ref === 'rt_resume')?.session_resume).toBe(true);
  });
});

describe('AcpRuntime', () => {
  test('supports initialize, session/new, streaming chunks, dynamic commands, and permission approval', async () => {
    const dir = makeTempDir('pa-acp-');
    const bin = writeExec(
      dir,
      'mock-acp.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let nextReq = 100;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_1' } });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'plan', description: 'Create plan', input: { hint: 'topic' } }],
        },
      },
    });
  } else if (msg.method === 'session/prompt') {
    const text = msg.params?.prompt?.[0]?.text ?? '';
    if (text.includes('need-perm')) {
      const permId = nextReq++;
      send({
        jsonrpc: '2.0',
        id: permId,
        method: 'session/request_permission',
        params: {
          sessionId: 'sess_1',
          toolCall: { title: 'Write file' },
          options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
        },
      });
      // Wait for response on next line
      const iter = rl[Symbol.asyncIterator]();
      const resp = await iter.next();
      const parsed = JSON.parse(resp.value);
      const outcome = parsed.result?.outcome?.outcome;
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess_1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm=' + outcome } },
        },
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    } else {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess_1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello ' } },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess_1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text } },
        },
      });
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
}
`,
    );

    const deltas: string[] = [];
    const perms: string[] = [];
    const rt = new AcpRuntime(makeAcpSpec(bin), {
      enabled: true,
      bin,
      callbacks: {
        onDelta: (_k, chunk) => deltas.push(chunk),
        onPermissionRequest: async (req) => {
          perms.push(req.toolName);
          return { decision: 'approved', optionId: 'allow_once' };
        },
      },
    });

    try {
      const turn1 = await rt.sendTurn('bot:b1', 'world');
      expect(turn1).toEqual({ status: 'done', reply: 'hello world' });
      expect(deltas.join('')).toBe('hello world');
      expect(rt.commands().some((c) => c.name === 'plan')).toBe(true);

      const turn2 = await rt.sendTurn('bot:b1', 'need-perm');
      expect(perms).toEqual(['Write file']);
      expect(turn2).toEqual({ status: 'done', reply: 'perm=selected' });
    } finally {
      rt.dispose();
    }
  });

  test('cancels permission request when denied, callback missing, or callback throws', async () => {
    const dir = makeTempDir('pa-acp-perm-cancel-');
    const bin = writeExec(
      dir,
      'perm-acp.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let nextReq = 200;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const iter = rl[Symbol.asyncIterator]();
while (true) {
  const step = await iter.next();
  if (step.done) break;
  const line = step.value;
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_perm' } });
  } else if (msg.method === 'session/prompt') {
    const permId = nextReq++;
    send({
      jsonrpc: '2.0',
      id: permId,
      method: 'session/request_permission',
      params: {
        sessionId: 'sess_perm',
        toolCall: { title: 'Delete temp' },
        options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
      },
    });
    const resp = await iter.next();
    const parsed = JSON.parse(resp.value);
    const outcome = parsed.result?.outcome?.outcome;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_perm',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm=' + outcome } },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
}
`,
    );

    const deniedRt = new AcpRuntime(makeAcpSpec(bin), {
      enabled: true,
      bin,
      callbacks: {
        onPermissionRequest: async (req) => {
          expect(req.owner).toBe('alice');
          expect(req.botRef).toBe('bot_1');
          return { decision: 'denied' };
        },
      },
    });
    try {
      const res = await deniedRt.sendTurn('bot:bot_1', 'run', { owner: 'alice', botRef: 'bot_1' });
      expect(res).toEqual({ status: 'done', reply: 'perm=cancelled' });
    } finally {
      deniedRt.dispose();
    }

    const noCbRt = new AcpRuntime(makeAcpSpec(bin), { enabled: true, bin });
    try {
      const res = await noCbRt.sendTurn('bot:bot_1', 'run');
      expect(res).toEqual({ status: 'done', reply: 'perm=cancelled' });
    } finally {
      noCbRt.dispose();
    }

    const errRt = new AcpRuntime(makeAcpSpec(bin), {
      enabled: true,
      bin,
      callbacks: {
        onPermissionRequest: async () => {
          throw new Error('approval UI unavailable');
        },
      },
    });
    try {
      const res = await errRt.sendTurn('bot:bot_1', 'run');
      expect(res).toEqual({ status: 'done', reply: 'perm=cancelled' });
    } finally {
      errRt.dispose();
    }
  });

  test('returns unknown when ACP process exits mid-turn', async () => {
    const dir = makeTempDir('pa-acp-crash-');
    const bin = writeExec(
      dir,
      'crash-acp.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
for await (const line of rl) {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } }) + '\\n');
  else if (msg.method === 'session/new') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }) + '\\n');
  else if (msg.method === 'session/prompt') process.exit(1);
}
`,
    );
    const rt = new AcpRuntime(makeAcpSpec(bin), { enabled: true, bin });
    try {
      const res = await rt.sendTurn('bot:b1', 'boom');
      expect(res.status).toBe('unknown');
    } finally {
      rt.dispose();
    }
  });

  test('session contract: no resume, /new starts a new session, probe reports session_resume false', async () => {
    const dir = makeTempDir('pa-acp-resume-');
    const bin = writeExec(
      dir,
      'resume-acp.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let n = 0;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_' + (++n) } });
  else if (msg.method === 'session/load') process.exit(2);
  else if (msg.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: msg.params.sessionId } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
}
`,
    );
    const spec = makeAcpSpec(bin);
    spec.session_resume = true;
    const rt = new AcpRuntime(spec, { enabled: true, bin });
    try {
      expect(rt.executionProfile()).toMatchObject({ resume: false, session_resume: false });
      const probed = probeExecutor(rt, { manifest: [] });
      expect(probed.capabilities.session_resume).toBe(false);
      expect(probed.capabilities.resume).toBe(false);
      const first = await rt.sendTurn('bot:b1', 'a');
      expect(first).toEqual({ status: 'done', reply: 'sess_1' });
      const again = await rt.sendTurn('bot:b1', 'b');
      expect(again).toEqual({ status: 'done', reply: 'sess_1' });
      const reset = await rt.runCommand('bot:b1', 'new', '');
      expect(reset.status).toBe('done');
      const after = await rt.sendTurn('bot:b1', 'c');
      expect(after).toEqual({ status: 'done', reply: 'sess_2' });
    } finally {
      rt.dispose();
    }
  });
});

describe('CliPtyRuntime (dsh)', () => {
  test('strips ANSI output, streams deltas, and settles after idle window', async () => {
    const dir = makeTempDir('pa-dsh-');
    const bin = writeExec(
      dir,
      'mock-dsh.sh',
      `#!/bin/sh
while IFS= read -r line; do
  printf '\\033[32mdsh> %s\\033[0m\\n' "$line"
done
`,
    );
    const spec = buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!;
    const deltas: string[] = [];
    const rt = new CliPtyRuntime(spec, {
      enabled: true,
      bin,
      idleAfterMs: 120,
      callbacks: { onDelta: (_k, chunk) => deltas.push(chunk) },
    });
    try {
      const p = rt.probe();
      expect(p.transport).toBe('cli_pty');
      expect(p.herdr_supported).toBe(false);

      const res = await rt.sendTurn('bot:dsh_1', 'status');
      expect(res).toEqual({ status: 'done', reply: 'dsh> status' });
      expect(deltas.join('')).toContain('dsh> status');

      const reset = await rt.runCommand('bot:dsh_1', 'new');
      expect(reset.status).toBe('done');
    } finally {
      rt.dispose();
    }
  });
});

describe('ControlPlane runtime & adapter routes', () => {
  test('GET /v1/runtimes, GET /v1/runtimes/adapters, and POST /v1/runtimes/:ref/probe', async () => {
    const control = new ControlPlane();
    const server = createServer(control, 0, '127.0.0.1');
    const headers = { 'x-user-ref': 'yeisme' };
    try {
      const r1 = await server.fetch(new Request(`http://127.0.0.1:${server.port}/v1/runtimes`, { headers }));
      expect(r1.status).toBe(200);
      const b1 = (await r1.json()) as { runtimes: { runtime_ref: string; transport?: string }[] };
      expect(b1.runtimes.some((r) => r.runtime_ref === 'rt_dsh' && r.transport === 'cli_pty')).toBe(true);
      expect(b1.runtimes.some((r) => r.runtime_ref === 'rt_claude_code' && r.transport === 'acp_stdio')).toBe(true);

      const r2 = await server.fetch(new Request(`http://127.0.0.1:${server.port}/v1/runtimes/adapters`, { headers }));
      expect(r2.status).toBe(200);
      const b2 = (await r2.json()) as { adapters: { runtime_ref: string }[] };
      expect(b2.adapters.some((a) => a.runtime_ref === 'rt_dsh')).toBe(true);

      const r3 = await server.fetch(
        new Request(`http://127.0.0.1:${server.port}/v1/runtimes/rt_dsh/probe`, { method: 'POST', headers }),
      );
      expect(r3.status).toBe(200);
      const b3 = (await r3.json()) as { runtime: { runtime_ref: string } };
      expect(b3.runtime.runtime_ref).toBe('rt_dsh');
    } finally {
      server.stop(true);
      control.dispose();
    }
  });

  test('ControlPlane closes the loop for ACP session/request_permission via /v1/approvals/:ref (approve & deny)', async () => {
    const dir = makeTempDir('pa-acp-e2e-');
    const bin = writeExec(
      dir,
      'mock-claude-acp.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const iter = rl[Symbol.asyncIterator]();
let nextReq = 300;
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
while (true) {
  const step = await iter.next();
  if (step.done) break;
  const line = step.value;
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess_e2e' } });
  } else if (msg.method === 'session/prompt') {
    const permId = nextReq++;
    send({
      jsonrpc: '2.0',
      id: permId,
      method: 'session/request_permission',
      params: {
        sessionId: 'sess_e2e',
        toolCall: { title: 'Write file' },
        options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }],
      },
    });
    const resp = await iter.next();
    const parsed = JSON.parse(resp.value);
    const outcome = parsed.result?.outcome?.outcome;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_e2e',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm=' + outcome } },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
}
`,
    );

    const prevEnabled = process.env.PA_RUNTIME_CLAUDE;
    const prevBin = process.env.PA_CLAUDE_ACP_BIN;
    process.env.PA_RUNTIME_CLAUDE = '1';
    process.env.PA_CLAUDE_ACP_BIN = bin;
    const control = new ControlPlane();
    const server = createServer(control, 0, '127.0.0.1');
    const headers = { 'x-user-ref': 'yeisme', 'content-type': 'application/json' };
    const waitUntil = async <T>(fn: () => Promise<T | undefined | false>, timeoutMs = 4000): Promise<T> => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const out = await fn();
        if (out) return out;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error('timed out waiting for condition');
    };

    try {
      const botRes = await fetch(`http://127.0.0.1:${server.port}/v1/bots`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-bot-1' },
        body: JSON.stringify({ display_name: 'ACP Bot', job: 'custom' }),
      });
      expect(botRes.status).toBe(201);
      const { bot } = (await botRes.json()) as { bot: { bot_ref: string; revision: number } };

      const patchRes = await fetch(`http://127.0.0.1:${server.port}/v1/bots/${bot.bot_ref}`, {
        method: 'PATCH',
        headers: { ...headers, 'if-match': String(bot.revision ?? 1) },
        body: JSON.stringify({ runtime_ref: 'rt_claude_code' }),
      });
      expect(patchRes.status).toBe(200);

      const goalRes = await fetch(`http://127.0.0.1:${server.port}/v1/goals`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-goal-1' },
        body: JSON.stringify({ title: 'ACP 闭环测试', success_criteria: '人工提交完成证据' }),
      });
      expect(goalRes.status).toBe(201);
      const goal = (await goalRes.json()) as { ref: string };

      // 1. Send message triggering session/request_permission -> approve
      const msg1Res = await fetch(`http://127.0.0.1:${server.port}/v1/bot-chats/${bot.bot_ref}/messages`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-msg-1' },
        body: JSON.stringify({ body: '请写入文件' }),
      });
      expect(msg1Res.status).toBe(200);

      const pending1 = await waitUntil(async () => {
        const snapRes = await fetch(`http://127.0.0.1:${server.port}/v1/ui/snapshot`, { headers });
        const snap = (await snapRes.json()) as {
          approvals: { ref: string; status: string; subagent_label?: string; run_ref: string }[];
        };
        return snap.approvals.find((a) => a.status === 'pending' && a.subagent_label === 'Write file');
      });
      expect(control.store.runs.get(pending1.run_ref)?.status).toBe('waiting_approval');

      const approveRes = await fetch(`http://127.0.0.1:${server.port}/v1/approvals/${pending1.ref}`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-approve-1' },
        body: JSON.stringify({ decision: 'approved' }),
      });
      expect(approveRes.status).toBe(200);
      expect(((await approveRes.json()) as { status: string }).status).toBe('approved');

      const reply1 = await waitUntil(async () => {
        const listRes = await fetch(`http://127.0.0.1:${server.port}/v1/bot-chats/${bot.bot_ref}/messages`, { headers });
        const list = (await listRes.json()) as { messages: { author: { kind: string }; body: string }[] };
        return list.messages.find((m) => m.author.kind === 'bot' && m.body.includes('perm=selected'));
      });
      expect(reply1.body).toContain('perm=selected');
      await waitUntil(async () => control.store.runs.get(pending1.run_ref)?.status === 'completed');
      // Goal completion gate: Run completion never auto-completes Goal.
      expect(control.store.goals.get(goal.ref)?.status).toBe('active');

      // 2. Send second message triggering session/request_permission -> deny
      const msg2Res = await fetch(`http://127.0.0.1:${server.port}/v1/bot-chats/${bot.bot_ref}/messages`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-msg-2' },
        body: JSON.stringify({ body: '再次写入' }),
      });
      expect(msg2Res.status).toBe(200);

      const pending2 = await waitUntil(async () => {
        const snapRes = await fetch(`http://127.0.0.1:${server.port}/v1/ui/snapshot`, { headers });
        const snap = (await snapRes.json()) as {
          approvals: { ref: string; status: string; subagent_label?: string; run_ref: string }[];
        };
        return snap.approvals.find((a) => a.status === 'pending' && a.ref !== pending1.ref);
      });

      const denyRes = await fetch(`http://127.0.0.1:${server.port}/v1/approvals/${pending2.ref}`, {
        method: 'POST',
        headers: { ...headers, 'idempotency-key': 'acp-deny-2' },
        body: JSON.stringify({ decision: 'denied' }),
      });
      expect(denyRes.status).toBe(200);
      expect(((await denyRes.json()) as { status: string }).status).toBe('denied');

      const reply2 = await waitUntil(async () => {
        const listRes = await fetch(`http://127.0.0.1:${server.port}/v1/bot-chats/${bot.bot_ref}/messages`, { headers });
        const list = (await listRes.json()) as { messages: { author: { kind: string }; body: string }[] };
        return list.messages.find((m) => m.author.kind === 'bot' && m.body.includes('perm=cancelled'));
      });
      expect(reply2.body).toContain('perm=cancelled');
      expect(control.store.runs.get(pending2.run_ref)?.status).toBe('failed');
    } finally {
      server.stop(true);
      control.dispose();
      if (prevEnabled === undefined) delete process.env.PA_RUNTIME_CLAUDE;
      else process.env.PA_RUNTIME_CLAUDE = prevEnabled;
      if (prevBin === undefined) delete process.env.PA_CLAUDE_ACP_BIN;
      else process.env.PA_CLAUDE_ACP_BIN = prevBin;
    }
  });
});

describe('Shared stdio JSON-RPC transport (StdioJsonRpcClient & pickAllowedEnv)', () => {
  test('pickAllowedEnv filters non-allowlisted vars, drops secret-shaped keys even if allowlisted, keeps PATH and HOME', () => {
    const filtered = pickAllowedEnv(['OPENAI_API_KEY', 'CODEX_HOME'], {
      OPENAI_API_KEY: 'test-key',
      CODEX_HOME: '/home/test/.codex',
      SECRET_OTHER: 'should-not-leak',
      PATH: '/usr/bin',
      HOME: '/home/test',
    });
    expect(filtered).toEqual({
      CODEX_HOME: '/home/test/.codex',
      PATH: '/usr/bin',
      HOME: '/home/test',
    });
    expect(filtered.SECRET_OTHER).toBeUndefined();
  });

  test('CodexRuntime reuses StdioJsonRpcClient for initialize, model/list, turn/start, and commands', async () => {
    const dir = makeTempDir('pa-codex-rpc-');
    const bin = writeExec(
      dir,
      'mock-codex.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { ok: true } });
  } else if (msg.method === 'model/list') {
    send({ id: msg.id, result: { data: [{ id: 'gpt-5-codex' }] } });
  } else if (msg.method === 'thread/start') {
    send({ id: msg.id, result: { thread: { id: 'th_1' } } });
  } else if (msg.method === 'turn/start') {
    send({ id: msg.id, result: {} });
    send({ method: 'item/agentMessage/delta', params: { threadId: 'th_1', delta: 'codex-ok' } });
    send({ method: 'turn/completed', params: { threadId: 'th_1', turn: { status: 'completed' } } });
  }
}
`,
    );
    const rt = new CodexRuntime(true, bin);
    try {
      const turn = await rt.sendTurn('bot:c1', 'ping');
      expect(turn).toEqual({ status: 'done', reply: 'codex-ok' });
      const models = await rt.runCommand('bot:c1', 'model');
      expect(models).toEqual({ status: 'done', message: '可用模型：gpt-5-codex' });
    } finally {
      rt.dispose();
    }
  });

  test('CodexRuntime filters env via allowlist and aborts sendTurn immediately on child exit', async () => {
    const prevSecret = process.env.PA_SECRET_SHOULD_NOT_LEAK;
    process.env.PA_SECRET_SHOULD_NOT_LEAK = 'top-secret-token';
    const dir = makeTempDir('pa-codex-env-');
    const bin = writeExec(
      dir,
      'mock-codex-exit.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (process.env.PA_SECRET_SHOULD_NOT_LEAK) process.exit(2);
    send({ id: msg.id, result: { ok: true } });
  } else if (msg.method === 'model/list') {
    send({ id: msg.id, result: { data: [] } });
  } else if (msg.method === 'thread/start') {
    send({ id: msg.id, result: { thread: { id: 'th_2' } } });
  } else if (msg.method === 'turn/start') {
    send({ id: msg.id, result: {} });
    setTimeout(() => process.exit(1), 25);
  }
}
`,
    );
    const rt = new CodexRuntime(true, bin);
    try {
      const started = Date.now();
      const turn = await rt.sendTurn('bot:c2', 'crash-now');
      expect(turn.status).toBe('unknown');
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      rt.dispose();
      if (prevSecret === undefined) delete process.env.PA_SECRET_SHOULD_NOT_LEAK;
      else process.env.PA_SECRET_SHOULD_NOT_LEAK = prevSecret;
    }
  });

  test('stopRun cancels pending ACP runtime approvals and team permission binds team_ref without bot_ref', async () => {
    const dir = makeTempDir('pa-acp-stop-');
    const bin = writeExec(
      dir,
      'mock-acp-perm.mjs',
      `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
for await (const line of rl) {
  if (!line.trim()) continue;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === 'session/new') send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's_team' } });
  else if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      id: 99,
      method: 'session/request_permission',
      params: { sessionId: 's_team', toolCall: { title: 'Run tool' }, options: [{ optionId: 'allow', kind: 'allow_once' }] },
    });
    const iter = rl[Symbol.asyncIterator]();
    const resp = await iter.next();
    const outcome = JSON.parse(resp.value).result?.outcome?.outcome;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's_team', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'out=' + outcome } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
}
`,
    );
    // Test directly against ControlPlane's registered ACP driver callbacks via a real team thread
    const prevClaude = process.env.PA_RUNTIME_CLAUDE;
    const prevBin = process.env.PA_CLAUDE_ACP_BIN;
    process.env.PA_RUNTIME_CLAUDE = '1';
    process.env.PA_CLAUDE_ACP_BIN = bin;
    const cp = new ControlPlane();
    try {
      const driver = cp.runtimes.get('rt_claude_code')!;
      const turnPromise = driver.sendTurn!('team:team_ops', 'run team tool', { owner: 'yeisme' });
      let approval: { ref: string; run_ref: string } | undefined;
      for (let i = 0; i < 40; i++) {
        approval = [...cp.store.approvals.values()].find((a) => a.status === 'pending');
        if (approval) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(approval).toBeDefined();
      const run = cp.store.runs.get(approval!.run_ref)!;
      expect(run.team_ref).toBe('team_ops');
      expect(run.bot_ref).toBeUndefined();

      const stopped = await cp.stopRun('yeisme', run.ref);
      expect(cp.store.approvals.get(approval!.ref)?.status).toBe('denied');
      // execution-spine §4.4：stop 同时取消执行器回合；挂起的权限先回 cancelled，执行器在 grace 内收敛 → cancelled
      expect(stopped!.status).toBe('cancelled');
      const outcome = await turnPromise;
      expect(outcome).toEqual({ status: 'rejected', message: 'Claude Code (ACP) 本轮已取消。' });
    } finally {
      cp.dispose();
      if (prevClaude === undefined) delete process.env.PA_RUNTIME_CLAUDE;
      else process.env.PA_RUNTIME_CLAUDE = prevClaude;
      if (prevBin === undefined) delete process.env.PA_CLAUDE_ACP_BIN;
      else process.env.PA_CLAUDE_ACP_BIN = prevBin;
    }
  });
});
