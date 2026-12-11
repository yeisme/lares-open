import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpRuntime } from '../src/runtime/acp.js';
import { buildBuiltinAdapterSpecs } from '../src/runtime/adapters.js';
import { CodexRuntime } from '../src/runtime/codex.js';
import { ClaudeCodeRuntime, probeLocalOllama } from '../src/runtime/drivers.js';

const tempDirs: string[] = [];
function makeExecBin(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'lares-rt-auto-'));
  tempDirs.push(dir);
  const bin = join(dir, name);
  writeFileSync(bin, '#!/bin/sh\necho "ok"\n', 'utf8');
  chmodSync(bin, 0o755);
  return bin;
}

const savedEnv = new Map<string, string | undefined>();
function setEnv(key: string, value: string | undefined) {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

afterEach(() => {
  for (const [key, val] of savedEnv.entries()) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  savedEnv.clear();
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('runtime-auto-activation: 本机已安装 CLI 与本地 Ollama 自动发现即启用', () => {
  test('CodexRuntime auto-activates to ready when codex binary exists without PA_RUNTIME_CODEX=1', () => {
    setEnv('PA_RUNTIME_CODEX', undefined);
    const bin = makeExecBin('codex');
    const rt = new CodexRuntime(undefined, bin);
    try {
      const probed = rt.probe();
      expect(probed.state).toBe('ready');
      expect(probed.available_commands.length).toBeGreaterThan(0);
    } finally {
      rt.dispose();
    }
  });

  test('CodexRuntime stays fail-closed (not_installed) when binary is missing, and respects explicit disable', () => {
    setEnv('PA_RUNTIME_CODEX', undefined);
    const missing = new CodexRuntime(undefined, '/nonexistent/path/to/codex-missing-bin');
    expect(missing.probe().state).toBe('not_installed');
    expect(missing.probe().available_commands).toEqual([]);

    const bin = makeExecBin('codex');
    const disabled = new CodexRuntime(false, bin);
    expect(disabled.probe().state).toBe('disabled');
    expect(disabled.probe().available_commands).toEqual([]);

    setEnv('PA_RUNTIME_CODEX', '0');
    const envDisabled = new CodexRuntime(undefined, bin);
    expect(envDisabled.probe().state).toBe('disabled');
  });

  test('ClaudeCodeRuntime auto-activates to ready when claude is found, and not_installed when absent', () => {
    setEnv('PA_RUNTIME_CLAUDE', undefined);
    const found = new ClaudeCodeRuntime('claude', () => '/usr/local/bin/claude');
    expect(found.probe().state).toBe('ready');

    const missing = new ClaudeCodeRuntime('claude', () => null);
    expect(missing.probe().state).toBe('not_installed');
  });

  test('AcpRuntime auto-activates claude_code / gemini / opencode when installed without manual enable env', () => {
    const specs = buildBuiltinAdapterSpecs({});
    for (const ref of ['rt_claude_code', 'rt_gemini', 'rt_opencode'] as const) {
      const spec = specs.find((s) => s.runtime_ref === ref)!;
      setEnv(spec.enable_env, undefined);

      const bin = makeExecBin(ref);
      const installedRt = new AcpRuntime(spec, { bin });
      expect(installedRt.probe().state).toBe('ready');
      installedRt.dispose();

      const missingRt = new AcpRuntime(spec, { bin: `/nonexistent/${ref}-bin` });
      expect(missingRt.probe().state).toBe('not_installed');
      missingRt.dispose();

      setEnv(spec.enable_env, '0');
      const disabledRt = new AcpRuntime(spec, { bin });
      expect(disabledRt.probe().state).toBe('disabled');
      disabledRt.dispose();
    }
  });

  test('probeLocalOllama reports ready when reachable and strictly unreachable when down', async () => {
    const okFetch = (async () =>
      new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:3b' }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;

    const ready = await probeLocalOllama('http://127.0.0.1:11434', okFetch);
    expect(ready.state).toBe('ready');
    expect(ready.models_count).toBe(2);

    const failFetch = (async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    }) as unknown as typeof fetch;

    const down = await probeLocalOllama('http://127.0.0.1:11434', failFetch);
    expect(down.state).toBe('unreachable');

    const errStatusFetch = (async () => new Response('down', { status: 503 })) as unknown as typeof fetch;
    const badStatus = await probeLocalOllama('http://127.0.0.1:11434', errStatusFetch);
    expect(badStatus.state).toBe('unreachable');
  });
});
