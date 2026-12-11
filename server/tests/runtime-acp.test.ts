import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RuntimeRegistry } from '../src/runtime/registry.js';
import { AcpRuntime } from '../src/runtime/acp.js';
import type { AgentAdapterSpec } from '../src/runtime/adapters.js';

const spec = (command: string): AgentAdapterSpec => ({
  schema: 'assistant.runtime_adapter.v1', adapter_ref: 'adp_test_acp', runtime_ref: 'rt_test_acp',
  kind: 'acp_custom', display_name: 'Fake ACP', transport: 'acp_stdio', command, args: [],
  env_allowlist: ['PATH', 'HOME'], herdr_compatible: true, prompt_delivery: 'rpc', enable_env: 'PA_TEST_ACP',
  capabilities: { chat: true, streaming: true, approvals: true, terminal_mirror: false, worktree: false, slash_commands: true },
});

describe('ACP runtime stdio replay', () => {
  test('gates capabilities on handshake, streams updates, and returns approval and cancel', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-acp-runtime-'));
    const bin = join(dir, 'fake-acp.mjs');
    const fixture = [
      '#!/usr/bin/env bun',
      "import { createInterface } from 'node:readline';",
      'const rl = createInterface({ input: process.stdin });',
      "const send = (v) => process.stdout.write(JSON.stringify(v) + '\\n');",
      'let pending;',
      'for await (const line of rl) { const m = JSON.parse(line);',
      "  if (m.method === 'initialize') send({ jsonrpc:'2.0', id:m.id, result:{ protocolVersion:Number(process.argv[2] ?? 1) } });",
      "  else if (m.method === 'session/new') send({ jsonrpc:'2.0', id:m.id, result:{ sessionId:'s1' } });",
      "  else if (m.method === 'session/prompt') {",
      "    pending = m.id;",
      "    if (m.params.prompt[0].text === 'cancel') { send({ jsonrpc:'2.0', method:'session/update', params:{ sessionId:'s1', update:{ sessionUpdate:'agent_thought_chunk', text:'waiting' } } }); continue; }",
      "    send({ jsonrpc:'2.0', method:'session/update', params:{ sessionId:'other', update:{ sessionUpdate:'agent_message_chunk', text:'ignore' } } });",
      "    send({ jsonrpc:'2.0', method:'session/update', params:{ sessionId:'s1', update:{ sessionUpdate:'agent_thought_chunk', text:'thinking' } } });",
      "    send({ jsonrpc:'2.0', id:100, method:'session/request_permission', params:{ sessionId:'s1', toolCall:{ title:'Confirm' }, options:[{ optionId:'yes', name:'Allow once', kind:'allow_once' }] } });",
      "  } else if (m.method === 'session/cancel') {",
      "    send({ jsonrpc:'2.0', id:pending, result:{ stopReason:'cancelled' } });",
      "  } else if (m.id === 100) {",
      "    const text = m.result.outcome.outcome === 'selected' ? m.result.outcome.optionId : 'denied';",
      "    send({ jsonrpc:'2.0', method:'session/update', params:{ sessionId:'s1', update:{ sessionUpdate:'agent_message_chunk', content:{ type:'text', text } } } });",
      "    send({ jsonrpc:'2.0', id:pending, result:{ stopReason:'end_turn' } });",
      '  }',
      '}',
      '',
    ].join('\n');
    writeFileSync(bin, fixture, 'utf8');
    chmodSync(bin, 0o755);
    let sawWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => { sawWaiting = resolve; });
    const deltas: string[] = [];
    const permissions: string[] = [];
    const runtime = new AcpRuntime(spec(bin), { enabled: true, turnTimeoutMs: 1_000, callbacks: {
      onDelta: (_thread, chunk) => deltas.push(chunk),
      onStep: (_thread, step) => { if (step.type === 'thought' && step.text === 'waiting') sawWaiting(); },
      onPermissionRequest: async (request) => {
        permissions.push(request.toolName);
        return { decision: 'approved', optionId: 'yes' };
      },
    } });
    const incompatible = new AcpRuntime(spec(bin), { enabled: true, args: ['2'] });
    const registry = new RuntimeRegistry([runtime]);
    const probe = () => registry.probe(runtime.runtime_ref, { version: false })!;
    try {
      expect(probe()).toMatchObject({ state: 'unknown', capabilities: { chat: false, streaming: false, approvals: false, native_events: false, cancel: 'none' } });
      expect(await runtime.sendTurn('bot:b1', 'hello')).toEqual({ status: 'done', reply: 'yes' });
      expect(deltas).toEqual(['yes']);
      expect(permissions).toEqual(['Confirm']);
      expect(probe()).toMatchObject({ state: 'ready', capabilities: { chat: true, streaming: true, approvals: true, native_events: true, cancel: 'graceful', session_resume: false } });
      const turn = runtime.sendTurn('bot:b1', 'cancel');
      await waiting;
      expect(await runtime.cancel('bot:b1', 'user')).toBe('cancelled');
      expect(await turn).toMatchObject({ status: 'rejected' });
      expect(await incompatible.sendTurn('bot:b1', 'unsupported protocol')).toMatchObject({ status: 'unknown' });
      expect(incompatible.probe()).toMatchObject({ state: 'error', capabilities: { chat: false, streaming: false } });
    } finally {
      registry.dispose();
      incompatible.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
