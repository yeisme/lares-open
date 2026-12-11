import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapterSpec } from '../src/runtime/adapters.js';

export function executorProcess(script: string) {
  const dir = mkdtempSync(join(tmpdir(), 'lares-executor-test-'));
  const bin = join(dir, 'executor');
  writeFileSync(bin, '#!/usr/bin/env bun\n' + script, { mode: 0o700 });
  return { dir, bin, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

export function acpFixtureSpec(bin: string): AgentAdapterSpec {
  return {
    schema: 'assistant.runtime_adapter.v1', adapter_ref: 'adp_test_executor', runtime_ref: 'rt_test_executor',
    kind: 'acp_custom', display_name: 'Test ACP', transport: 'acp_stdio', command: bin, args: [],
    env_allowlist: ['PATH'], herdr_compatible: false, prompt_delivery: 'rpc', enable_env: 'PA_RUNTIME_TEST_EXECUTOR',
    gateway_wire: ['openai-chat'],
    capabilities: { chat: true, streaming: true, approvals: true, terminal_mirror: false, worktree: false, slash_commands: true },
  };
}

export function acpFixtureScript(handler: string): string {
  return [
    "import { createInterface } from 'node:readline';",
"const send = (message) => console.log(JSON.stringify({ jsonrpc: 2.0, ...message }));",
    'const reply = (id, result) => send({ id, result });',
    'for await (const line of createInterface({ input: process.stdin })) {',
    '  const msg = JSON.parse(line);',
    "  if (msg.method === 'initialize') reply(msg.id, { protocolVersion: 1 });",
    "  else if (msg.method === 'session/new') reply(msg.id, { sessionId: 'sess_test' });",
    handler,
    '}',
  ].join('\n');
}
