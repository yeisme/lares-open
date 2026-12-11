import { describe, expect, test } from 'bun:test';
import { AcpRuntime } from '../src/runtime/acp.js';
import { chat, ACTIVE_BOT, ACTIVE_RUN, gatewayControlPlane } from './gateway-fixture.js';
import { acpFixtureScript, acpFixtureSpec, executorProcess } from './executor-process-fixture.js';

describe('runtime adapter scoped gateway tokens', () => {
  test('each adapter Run gets an isolated token and revoked Runs fail closed', async () => {
    const fixture = gatewayControlPlane();
    const child = executorProcess(acpFixtureScript([
      "  else if (msg.method === 'session/prompt') {",
      "    send({ method: 'session/update', params: { sessionId: 'sess_test', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ key: process.env.OPENAI_API_KEY ?? null, base: process.env.OPENAI_BASE_URL ?? null, parent: process.env.PARENT_OPENAI_API_KEY ?? null }) } } } });",
      "    reply(msg.id, { stopReason: 'end_turn' });",
      '  }',
    ].join('\n')));
    const runtime = new AcpRuntime({ ...acpFixtureSpec(child.bin), env_allowlist: ['PATH', 'OPENAI_API_KEY', 'PARENT_OPENAI_API_KEY'] }, { enabled: true, turnTimeoutMs: 1_000 });
    const previous = process.env.PARENT_OPENAI_API_KEY;
    process.env.PARENT_OPENAI_API_KEY = 'parent-secret';
    try {
      const first = fixture.cp.gateway.launch(fixture.owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'acp_custom', route_ref: 'route_default', wire: 'openai-chat' });
      const second = fixture.cp.gateway.launch(fixture.owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'acp_custom', route_ref: 'route_default', wire: 'openai-chat' });
      expect(first.token).not.toBe(second.token);
      const firstResult = await runtime.sendTurn('bot:token-run-1', 'inspect', { owner: fixture.owner, botRef: ACTIVE_BOT, runRef: ACTIVE_RUN, gatewayLaunch: { token: first.token, token_ref: first.token_ref, base_url: first.base_url, wire: 'openai-chat' } });
      expect(firstResult.status).toBe('done');
      if (firstResult.status === 'done') {
        expect(firstResult.reply).toContain(first.token);
        expect(firstResult.reply).not.toContain('parent-secret');
      }
      expect((await chat(first.base_url, first.token, { model: 'outside-scope' })).status).toBe(403);
      expect((await chat(first.base_url.replace('/openai-chat', '/anthropic-messages'), first.token)).status).toBe(404);
      fixture.cp.gateway.revokeRun(fixture.owner, ACTIVE_RUN, 'run_settled');
      expect((await chat(first.base_url, first.token)).status).toBe(401);
      expect((await chat(second.base_url, second.token)).status).toBe(401);
    } finally {
      runtime.dispose();
      child.dispose();
      if (previous === undefined) delete process.env.PARENT_OPENAI_API_KEY; else process.env.PARENT_OPENAI_API_KEY = previous;
      fixture.dispose();
    }
  });
});
