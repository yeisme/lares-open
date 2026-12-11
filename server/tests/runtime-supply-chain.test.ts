import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSeededControlPlane } from '../src/core.js';
import { probeExecutor } from '../src/runtime/probe.js';
import type { RuntimeDriver, RuntimeExecutionProfile, RuntimeItem } from '../src/runtime/registry.js';
import { installRuntimeArtifact, loadRuntimeManifest, sha256File, verifyRuntimeSupply, type RuntimeManifestEntry } from '../src/runtime/supply-chain.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'lares-supply-'));
  dirs.push(d);
  return d;
};
function artifact(content = '#!/bin/sh\necho fake 1.0\n') {
  const dir = tmp();
  const bin = join(dir, 'fake-agent');
  writeFileSync(bin, content);
  chmodSync(bin, 0o755);
  return { dir, bin, sha: sha256File(bin) };
}

describe('verifyRuntimeSupply', () => {
  test('first-party runtimes are T0 without a manifest entry', () => {
    for (const ref of ['rt_pa_native', 'rt_fake', 'rt_herdr_core']) {
      expect(verifyRuntimeSupply(ref, undefined, [])).toMatchObject({ ok: true, tier: 'T0', readonly_default: false });
    }
  });

  test('every refusal is a hard failure with a stable code', () => {
    const { bin, sha } = artifact();
    const e = (over: Partial<RuntimeManifestEntry>): RuntimeManifestEntry[] => [{ runtime_ref: 'rt_x', tier: 'T1', bin, sha256: sha, ...over }];
    const code = (m: RuntimeManifestEntry[]) => {
      const v = verifyRuntimeSupply('rt_x', bin, m);
      return v.ok ? 'ok' : v.code;
    };
    expect(code([])).toBe('manifest_entry_missing');
    expect(code(e({ sha256: undefined }))).toBe('artifact_digest_missing');
    expect(code(e({ sha256: '0'.repeat(64) }))).toBe('artifact_digest_mismatch');
    expect(code(e({ bin: join(tmp(), 'nope') }))).toBe('runtime_missing');
    expect(code(e({ bootstrap_runtime: 'node@22' }))).toBe('runtime_bootstrap_refused');
    expect(code(e({ npx: { package: '@x/agent' } }))).toBe('npx_integrity_missing');
    expect(code(e({ npx: { package: '@x/agent', integrity: 'sha512-abc', postinstall: 'unreviewed' } }))).toBe('postinstall_unreviewed');
    expect(code(e({ npx: { package: '@x/agent', integrity: 'sha512-abc', postinstall: 'reviewed' } }))).toBe('ok');
    expect(code(e({ sha256: `sha256:${sha.toUpperCase()}` }))).toBe('ok');
  });

  test('tiers: T1 normal, T2 read-only by default', () => {
    const { bin, sha } = artifact();
    expect(verifyRuntimeSupply('rt_x', bin, [{ runtime_ref: 'rt_x', tier: 'T1', bin, sha256: sha }])).toMatchObject({ ok: true, tier: 'T1', readonly_default: false });
    expect(verifyRuntimeSupply('rt_x', bin, [{ runtime_ref: 'rt_x', tier: 'T2', bin, sha256: sha }])).toMatchObject({ ok: true, tier: 'T2', readonly_default: true });
  });

  test('loadRuntimeManifest reads LARES_RUNTIME_MANIFEST (array or {runtimes}) and drops malformed entries', () => {
    const dir = tmp();
    const p = join(dir, 'm.json');
    writeFileSync(p, JSON.stringify({ runtimes: [{ runtime_ref: 'rt_a', tier: 'T1' }, { runtime_ref: 'rt_b', tier: 'T9' }, { tier: 'T1' }] }));
    expect(loadRuntimeManifest({ LARES_RUNTIME_MANIFEST: p }).map((e) => e.runtime_ref)).toEqual(['rt_a']);
    writeFileSync(p, 'not json');
    expect(loadRuntimeManifest({ LARES_RUNTIME_MANIFEST: p })).toEqual([]);
    expect(loadRuntimeManifest({})).toEqual([]);
  });
});

describe('installRuntimeArtifact', () => {
  test('atomic install into <root>/<id>/<version>/<id>; mismatches leave nothing behind', () => {
    const { bin, sha } = artifact();
    const root = tmp();
    expect(installRuntimeArtifact({ id: 'fake-agent', version: '1.0.0', source: bin, root })).toMatchObject({ ok: false, code: 'artifact_digest_missing' });
    expect(installRuntimeArtifact({ id: 'fake-agent', version: '1.0.0', source: bin, sha256: 'f'.repeat(64), root })).toMatchObject({ ok: false, code: 'artifact_digest_mismatch' });
    expect(installRuntimeArtifact({ id: '../evil', version: '1', source: bin, sha256: sha, root })).toMatchObject({ ok: false });
    expect(readdirSync(root)).toEqual([]);
    const ok = installRuntimeArtifact({ id: 'fake-agent', version: '1.0.0', source: bin, sha256: sha, root });
    expect(ok).toEqual({ ok: true, path: join(root, 'fake-agent', '1.0.0', 'fake-agent') });
    if (!ok.ok) throw new Error('unreachable');
    expect(sha256File(ok.path)).toBe(sha);
    expect(readdirSync(join(root, 'fake-agent', '1.0.0'))).toEqual(['fake-agent']); // no tmp leftovers
    expect(readFileSync(ok.path, 'utf8')).toContain('fake 1.0');
  });
});

describe('probe gating by supply chain', () => {
  const profile: RuntimeExecutionProfile = { native_events: true, hook_events: false, transcript: false, gateway_wire: ['openai-chat'], protocol_cancel: true, resume: false };
  const driver = (bin: string): RuntimeDriver => ({
    runtime_ref: 'rt_x', kind: 'acp_custom', display_name: 'X', chat: true,
    probe: (): RuntimeItem => ({ schema: 'assistant.runtime.v1', runtime_ref: 'rt_x', kind: 'acp_custom', display_name: 'X', state: 'ready', detail: '', transport: 'acp_stdio', herdr_supported: false, available_commands: [], updated_at: new Date().toISOString(), capabilities: { chat: true, streaming: true, approvals: false, terminal_mirror: false, worktree: false, slash_commands: false } }),
    executionProfile: () => profile,
    executable: () => bin,
  } as unknown as RuntimeDriver);

  test('model_runs only when the digest verifies; a tampered binary flips it off', () => {
    const { bin, sha } = artifact();
    const manifest: RuntimeManifestEntry[] = [{ runtime_ref: 'rt_x', tier: 'T1', bin, sha256: sha }];
    expect(probeExecutor(driver(bin), { manifest }).model_runs).toEqual({ available: true, detail: 'gateway:openai-chat' });
    expect(probeExecutor(driver(bin), { manifest: [] }).model_runs).toEqual({ available: false, detail: 'manifest_entry_missing' });
    // 同尺寸原地改写：launch 前的 fresh 校验必须拦住（投影缓存可能落后一个内核时间片）
    writeFileSync(bin, '#!/bin/sh\necho tampered\n');
    expect(verifyRuntimeSupply('rt_x', bin, manifest, { fresh: true })).toMatchObject({ ok: false, code: 'artifact_digest_mismatch' });
    // 尺寸变化的改写连缓存投影也会立刻失效
    writeFileSync(bin, '#!/bin/sh\necho tampered-longer\n');
    expect(probeExecutor(driver(bin), { manifest }).model_runs).toEqual({ available: false, detail: 'artifact_digest_mismatch' });
    // 聊天能力不受供应链门禁影响
    expect(probeExecutor(driver(bin), { manifest }).capabilities.chat).toBe(true);
  });

  test('no runtime is auto-installed by probing', () => {
    const root = tmp();
    const cp = createSeededControlPlane(undefined, 'yeisme');
    const prev = process.env.LARES_RUNTIMES_ROOT;
    process.env.LARES_RUNTIMES_ROOT = root;
    try {
      cp.listRuntimes();
      expect(existsSync(join(root, 'rt_codex'))).toBe(false);
      expect(readdirSync(root)).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env.LARES_RUNTIMES_ROOT;
      else process.env.LARES_RUNTIMES_ROOT = prev;
      cp.dispose();
    }
  });
});
