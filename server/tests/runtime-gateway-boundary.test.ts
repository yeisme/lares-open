import { describe, expect, test } from 'bun:test';
import { AcpRuntime } from '../src/runtime/acp.js';
import { pickAllowedEnv } from '../src/runtime/stdio-rpc.js';
import { ACTIVE_BOT, ACTIVE_RUN, chat, FAKE_UPSTREAM_KEY, gatewayControlPlane } from './gateway-fixture.js';
import { acpFixtureScript, acpFixtureSpec, executorProcess } from './executor-process-fixture.js';

describe('runtime gateway boundary', () => {
  test('the spawned ACP executor cannot inherit allowlisted parent API or cloud credentials', async () => {
    const keys = ['OPENAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN'];
    const previous = keys.map((key) => process.env[key]);
    const child = executorProcess(acpFixtureScript([
      "  else if (msg.method === 'session/prompt') {",
      '    const keys = ' + JSON.stringify(keys) + ';',
      "    const text = JSON.stringify(keys.filter((key) => Object.hasOwn(process.env, key)));",
      "    send({ method: 'session/update', params: { sessionId: 'sess_test', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });",
      "    reply(msg.id, { stopReason: 'end_turn' });",
      '  }',
    ].join('\n')));
    const spec = acpFixtureSpec(child.bin);
    const runtime = new AcpRuntime({ ...spec, env_allowlist: [...spec.env_allowlist, ...keys] }, { enabled: true, turnTimeoutMs: 1_000 });
    try {
      for (const key of keys) process.env[key] = 'parent-credential-fixture';
      expect(await runtime.sendTurn('bot:gateway-boundary', 'inspect fixture environment')).toEqual({ status: 'done', reply: '[]' });
    } finally {
      runtime.dispose();
      child.dispose();
      keys.forEach((key, i) => {
        const value = previous[i];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
    }
  });

  test('a child with scoped gateway env reaches only the fake upstream through the allowed wire', async () => {
    const fixture = gatewayControlPlane();
    try {
      const gateway = fixture.cp.gateway;
      const wire = 'openai-chat';
      const token = gateway.launch(fixture.owner, { run_ref: ACTIVE_RUN, bot_ref: ACTIVE_BOT, runtime_kind: 'acp_custom', route_ref: 'route_default', wire });
      const env = pickAllowedEnv(['OPENAI_API_KEY'], { PATH: process.env.PATH, OPENAI_API_KEY: 'parent-credential-fixture' }, { gateway: { ...token, wire } });
      expect(env.OPENAI_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:/);
      const proc = Bun.spawn([process.execPath, '-e', [
        'const { OPENAI_BASE_URL, OPENAI_API_KEY } = process.env;',
        "const res = await fetch(OPENAI_BASE_URL + '/chat/completions', {",
        "  method: 'POST', headers: { authorization: 'Bearer ' + OPENAI_API_KEY, 'content-type': 'application/json' },",
        "  body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'fixture' }] }),",
        '});',
        'console.log(res.status);',
      ].join('\n')], { env, stdout: 'pipe', stderr: 'ignore' });
      expect((await new Response(proc.stdout).text()).trim()).toBe('200');
      expect(await proc.exited).toBe(0);
      expect(fixture.upstream.seen).toEqual([expect.objectContaining({ path: '/v1/chat/completions', headers: expect.objectContaining({ authorization: 'Bearer ' + FAKE_UPSTREAM_KEY }) })]);

      const wrongWire = token.base_url.replace('/openai-chat', '/anthropic-messages');
      expect((await chat(wrongWire, token.token)).status).toBe(404);
      expect((await chat(token.base_url, token.token, { model: 'outside-scope' })).status).toBe(403);
      expect((await chat(token.base_url, 'parent-credential-fixture')).status).toBe(401);
      gateway.revoke(fixture.owner, token.token_ref, 'test');
      expect((await chat(token.base_url, token.token)).status).toBe(401);
      expect(fixture.upstream.seen).toHaveLength(1);
    } finally { fixture.dispose(); }
  });
});
