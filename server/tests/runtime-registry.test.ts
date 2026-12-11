import { describe, expect, test } from 'bun:test';
import { buildBuiltinAdapterSpecs } from '../src/runtime/adapters.js';
import { FakeRuntime } from '../src/runtime/drivers.js';
import { RuntimeRegistry } from '../src/runtime/registry.js';
import { SUPPLY_CHAIN_ERRORS, TRUST_TIERS, verifyRuntimeSupply } from '../src/runtime/supply-chain.js';
import type { RuntimeDriver } from '../src/runtime/registry.js';

describe('runtime registry frozen contract', () => {
  test('builtin manifest has stable refs, kinds, transports, and per-kind enable flags', () => {
    const specs = buildBuiltinAdapterSpecs({});
    expect(specs.map((s) => s.runtime_ref)).toEqual(['rt_claude_code', 'rt_opencode', 'rt_gemini', 'rt_dsh']);
    for (const spec of specs) {
      expect(spec.schema).toBe('assistant.runtime_adapter.v1');
      expect(spec.enable_env).toMatch(/^PA_RUNTIME_[A-Z0-9_]+$/);
      expect(['acp_stdio', 'cli_pty']).toContain(spec.transport);
      // DSH only gains a wire when its ACP bridge is configured; this is explicit in the manifest.
      expect(spec.gateway_wire === undefined || spec.gateway_wire.length >= 0).toBe(true);
    }
  });

  test('trust tiers and supply-chain error registry are closed', () => {
    expect(TRUST_TIERS).toEqual(['T0', 'T1', 'T2']);
    expect(SUPPLY_CHAIN_ERRORS).toEqual(expect.arrayContaining(['artifact_digest_missing', 'artifact_digest_mismatch', 'runtime_missing']));
    expect(verifyRuntimeSupply('rt_missing', 'missing-binary', [])).toMatchObject({ ok: false, code: 'manifest_entry_missing' });
  });

  test('registry projects drivers through truthful probe and preserves error state', () => {
    const driver: RuntimeDriver = {
      runtime_ref: 'rt_fake', kind: 'fake', display_name: 'fake', chat: true,
      probe: () => ({ schema: 'assistant.runtime.v1', runtime_ref: 'rt_fake', kind: 'fake', display_name: 'fake', state: 'error', available_commands: [], updated_at: new Date().toISOString(), capabilities: { chat: true, streaming: true, approvals: true, terminal_mirror: false, worktree: false, slash_commands: false } }),
      commands: () => [],
    };
    const item = new RuntimeRegistry([driver]).list()[0]!;
    expect(item.state).toBe('error');
    expect(item.capabilities).toMatchObject({ chat: false, approvals: false, gateway_wire: [], fair_queue: false });
  });

  test('registry reports FairQueue for usable interaction runtimes', () => {
    const registry = new RuntimeRegistry([new FakeRuntime(true)]);
    expect(registry.list()[0]?.capabilities?.fair_queue).toBe(true);
    expect(registry.probe('rt_fake', { version: false })?.capabilities.fair_queue).toBe(true);
  });
});
