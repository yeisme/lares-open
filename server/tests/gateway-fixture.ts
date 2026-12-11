import { createSeededControlPlane, type ControlPlane } from '../src/core.js';

/** Local fake model upstream for gateway tests. Never a real paid call. */
export const FAKE_UPSTREAM_KEY = 'sk-fake-upstream-key-1234567890';
export type FakeMode = 'json' | 'sse' | 'no_usage' | 'error' | 'anthropic';
export type SeenRequest = { path: string; headers: Record<string, string>; body: string };

export function startFakeUpstream() {
  const seen: SeenRequest[] = [];
  let mode: FakeMode = 'json';
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      seen.push({ path: url.pathname, headers: Object.fromEntries(req.headers), body: await req.text() });
      if (mode === 'error') return new Response(`upstream boom key=${FAKE_UPSTREAM_KEY} at https://internal.upstream.example/v1`, { status: 500 });
      if (mode === 'no_usage') return Response.json({ id: 'cmpl_x', choices: [{ message: { content: 'hi' } }] });
      if (mode === 'anthropic') return Response.json({ id: 'msg_1', type: 'message', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 11, output_tokens: 4 } });
      if (mode === 'sse') {
        const frames = [
          'data: {"choices":[{"delta":{"content":"h"}}]}',
          'data: {"choices":[{"delta":{"content":"i"}}],"usage":{"prompt_tokens":30,"completion_tokens":2}}',
          'data: [DONE]',
        ];
        return new Response(frames.join('\n\n') + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
      }
      return Response.json({ id: 'cmpl_1', choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 120, completion_tokens: 30 } });
    },
  });
  // The proxy connects to the pinned https address; rewrite it to the local http fake.
  const fetchImpl = (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const { tls: _tls, ...rest } = (init ?? {}) as RequestInit & { tls?: unknown };
    return fetch(`http://127.0.0.1:${server.port}${u.pathname}${u.search}`, rest);
  };
  return {
    seen,
    setMode: (m: FakeMode) => { mode = m; },
    transport: { fetchImpl, resolver: async () => [{ address: '127.0.0.1', family: 4 }], allowPrivateUpstream: true },
    stop: () => server.stop(true),
  };
}

export const UPSTREAM = 'https://fake-upstream.test/v1';

/** Seeded control plane with a running gateway and a configured route bound to the fake key. */
export function gatewayControlPlane(owner = 'yeisme', routeOverrides: Record<string, unknown> = {}) {
  const cp: ControlPlane = createSeededControlPlane(undefined, owner);
  const upstream = startFakeUpstream();
  cp.gateway.useTransport(upstream.transport);
  cp.gateway.start();
  const credRef = cp.gateway.credentials.put(FAKE_UPSTREAM_KEY);
  cp.gateway.configureRoute({
    route_ref: 'route_default', upstream_base_url: UPSTREAM, wires: ['openai-chat', 'openai-responses', 'anthropic-messages'],
    models: ['deepseek-chat', 'claude-x'], price: { input_per_mtok_minor: 100_000, output_per_mtok_minor: 200_000 }, currency: 'CNY',
    ...routeOverrides,
  });
  cp.gateway.bindCredential('route_default', credRef);
  return { cp, upstream, owner, dispose: () => { upstream.stop(); cp.dispose(); } };
}

export const ACTIVE_RUN = 'run_team_lead_04';
export const ACTIVE_BOT = 'bot_research_lead';

export async function chat(baseUrl: string, token: string, body: Record<string, unknown> = { model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] }, headers: Record<string, string> = {}) {
  return fetch(`${baseUrl}/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}
