import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpRuntime } from '../src/runtime/acp.js';
import { buildBuiltinAdapterSpecs } from '../src/runtime/adapters.js';
import { scrubEnv, isDeniedEnvKey } from '../src/runtime/env.js';
import { pickAllowedEnv } from '../src/runtime/stdio-rpc.js';

const dirs: string[] = [];
const saved: Record<string, string | undefined> = {};
const setEnv = (k: string, v: string) => {
  if (!(k in saved)) saved[k] = process.env[k];
  process.env[k] = v;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
    delete saved[k];
  }
});

const SECRET = 'sentinel-secret-value-0001';

describe('scrubEnv', () => {
  test('deny rules beat the allowlist; only base vars + declared names survive', () => {
    const parent = { PATH: '/bin', HOME: '/h', LANG: 'C', OPENAI_API_KEY: SECRET, ANTHROPIC_AUTH_TOKEN: SECRET, AWS_PROFILE: 'p', GH_TOKEN: SECRET, DB_PASSWORD: SECRET, CODEX_HOME: '/c', RANDOM_VAR: 'x' };
    const out = scrubEnv(parent, { allowlist: ['OPENAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AWS_PROFILE', 'GH_TOKEN', 'DB_PASSWORD', 'CODEX_HOME'] });
    expect(out).toEqual({ PATH: '/bin', HOME: '/h', LANG: 'C', CODEX_HOME: '/c' });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    for (const k of ['X_API_KEY', 'API_KEY', 'FOO_TOKEN', 'X_SECRET', 'X_SECRET_KEY', 'X_PASSWORD', 'AWS_REGION', 'GITHUB_TOKEN', 'NPM_TOKEN']) expect(isDeniedEnvKey(k)).toBe(true);
    for (const k of ['PATH', 'HOME', 'CODEX_HOME', 'DSH_HOME', 'XDG_CONFIG_HOME']) expect(isDeniedEnvKey(k)).toBe(false);
    expect(pickAllowedEnv(['OPENAI_API_KEY'], parent)).toEqual({ PATH: '/bin', HOME: '/h', LANG: 'C' });
  });

  test('model credentials only come in through the gateway injection, per wire; HOME override', () => {
    const parent = { PATH: '/bin', HOME: '/h', OPENAI_API_KEY: SECRET };
    expect(scrubEnv(parent, { home: '/run-home', gateway: { wire: 'openai-chat', base_url: 'http://127.0.0.1:9/v1', token: 'gw_tok' } })).toEqual({
      PATH: '/bin', HOME: '/run-home', OPENAI_BASE_URL: 'http://127.0.0.1:9/v1', OPENAI_API_KEY: 'gw_tok',
    });
    expect(scrubEnv(parent, { gateway: { wire: 'anthropic-messages', base_url: 'http://127.0.0.1:9', token: 'gw_tok' } })).toEqual({
      PATH: '/bin', HOME: '/h', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'gw_tok',
    });
  });

  test('builtin adapter allowlists declare no secret-shaped names', () => {
    for (const spec of buildBuiltinAdapterSpecs({})) {
      expect(spec.env_allowlist.filter(isDeniedEnvKey)).toEqual([]);
    }
  });
});

describe('spawned executor environment', () => {
  test('the child process never sees parent secrets, even ones the spec allowlists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lares-env-'));
    dirs.push(dir);
    const dump = join(dir, 'env.json');
    const bin = join(dir, 'agent.mjs');
    writeFileSync(bin, `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === 'initialize') { writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env)); send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } }); }
  else if (m.method === 'session/new') send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } });
  else if (m.method === 'session/prompt') send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
}
`);
    chmodSync(bin, 0o755);
    setEnv('OPENAI_API_KEY', SECRET);
    setEnv('DEEPSEEK_API_KEY', SECRET);
    setEnv('LEAKY_TOKEN', SECRET);
    setEnv('DSH_HOME', '/tmp/dsh-home');
    const base = buildBuiltinAdapterSpecs({}).find((s) => s.runtime_ref === 'rt_dsh')!;
    const spec = { ...base, transport: 'acp_stdio' as const, command: bin, env_allowlist: [...base.env_allowlist, 'DSH_HOME', 'DEEPSEEK_API_KEY', 'LEAKY_TOKEN'] };
    const rt = new AcpRuntime(spec, { enabled: true, bin });
    try {
      await rt.sendTurn('bot:env', 'hi');
      const env = JSON.parse(readFileSync(dump, 'utf8')) as Record<string, string>;
      expect(env.DSH_HOME).toBe('/tmp/dsh-home');
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(env.DEEPSEEK_API_KEY).toBeUndefined();
      expect(env.LEAKY_TOKEN).toBeUndefined();
      expect(JSON.stringify(env)).not.toContain(SECRET);
    } finally {
      rt.dispose();
    }
  });
});
