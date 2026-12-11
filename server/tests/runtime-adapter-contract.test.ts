import { describe, expect, test } from 'bun:test';
import { executeCliArgs } from '../src/cli.js';
import { createSeededControlPlane, createServer } from '../src/core.js';
import { PersonalAssistantMcpServer } from '../src/mcp.js';
import { probeExecutor } from '../src/runtime/probe.js';
import type { RuntimeDriver, RuntimeExecutionProfile, RuntimeItem } from '../src/runtime/registry.js';

const owner = 'yeisme';
const ALL_ON = { chat: true, streaming: true, approvals: true, terminal_mirror: true, worktree: true, slash_commands: true };
const PROFILE: RuntimeExecutionProfile = { native_events: true, hook_events: true, transcript: true, gateway_wire: ['openai-chat'], protocol_cancel: true, resume: true };

function driver(state: RuntimeItem['state'], over: Partial<RuntimeDriver> = {}, profile: RuntimeExecutionProfile | null = PROFILE): RuntimeDriver {
  return {
    runtime_ref: 'rt_fake', kind: 'acp_custom', display_name: 'Fake', chat: true,
    probe: (): RuntimeItem => ({ schema: 'assistant.runtime.v1', runtime_ref: 'rt_fake', kind: 'acp_custom', display_name: 'Fake', state, detail: '', transport: 'acp_stdio', herdr_supported: false, available_commands: [{ name: 'new', description: '', scope: 'runtime', runtime_ref: 'rt_fake' }], updated_at: new Date().toISOString(), capabilities: ALL_ON }),
    ...(profile ? { executionProfile: () => profile } : {}),
    cancel: async () => 'cancelled',
    approvalBridge: true,
    ...over,
  } as unknown as RuntimeDriver;
}

describe('probeExecutor: capabilities are evidence-gated', () => {
  test.each(['not_installed', 'disabled', 'error'] as const)('%s → every capability false / [] / none', (state) => {
    const p = probeExecutor(driver(state));
    for (const [k, v] of Object.entries(p.capabilities)) {
      if (k === 'trust_tier') continue;
      expect([false, 0, 'none'] as unknown[]).toContainEqual(Array.isArray(v) ? (v.length ? v : false) : v);
    }
    expect(p.capabilities.gateway_wire).toEqual([]);
    expect(p.model_runs).toEqual({ available: false, detail: `runtime_${state}` });
  });

  test('ready + full profile → declared capabilities pass; cancel graceful; model_runs available for first-party', () => {
    const p = probeExecutor(driver('ready'), { manifest: [] });
    expect(p.capabilities).toMatchObject({ chat: true, approvals: true, native_events: true, cancel: 'graceful', gateway_wire: ['openai-chat'], trust_tier: 'T0', slash_commands: true });
    expect(p.capabilities.max_line_bytes).toBeGreaterThan(0);
    expect(p.model_runs.available).toBe(true);
  });

  test('declared approvals without a bridge, cancel without protocol, and an empty gateway wire are all downgraded', () => {
    const p = probeExecutor(driver('ready', { approvalBridge: false }, { ...PROFILE, protocol_cancel: false, gateway_wire: [] }), { manifest: [] });
    expect(p.capabilities.approvals).toBe(false);
    expect(p.capabilities.cancel).toBe('kill_only');
    expect(p.model_runs).toEqual({ available: false, detail: 'gateway_unsupported' });
    const noCancel = probeExecutor(driver('ready', { cancel: undefined }), { manifest: [] });
    expect(noCancel.capabilities.cancel).toBe('none');
    const noProfile = probeExecutor(driver('ready', {}, null), { manifest: [] });
    expect(noProfile.capabilities).toMatchObject({ native_events: false, hook_events: false, transcript: false, resume: false, gateway_wire: [], max_line_bytes: 0 });
  });

  test('registry list(): no runtime that is not usable claims any capability', () => {
    const cp = createSeededControlPlane(undefined, owner);
    try {
      for (const r of cp.listRuntimes()) {
        if (r.state === 'ready' || r.state === 'unknown') continue;
        const caps = r.capabilities as Record<string, unknown>;
        for (const k of ['chat', 'streaming', 'approvals', 'terminal_mirror', 'worktree', 'slash_commands', 'native_events', 'transcript']) expect(caps[k]).toBe(false);
        expect(caps.cancel).toBe('none');
        expect(r.model_runs?.available ?? false).toBe(false);
      }
    } finally {
      cp.dispose();
    }
  });
});

describe('runtime probe surfaces share one source', () => {
  test('HTTP POST /v1/runtimes/{ref}/probe, CLI `runtime probe` and MCP runtime.probe agree', async () => {
    const cp = createSeededControlPlane(undefined, owner);
    const srv = createServer(cp, 0, '127.0.0.1');
    try {
      const strip = (p: Record<string, unknown>) => {
        const { updated_at: _u, ...rest } = p;
        return rest;
      };
      const res = await fetch(`http://127.0.0.1:${srv.port}/v1/runtimes/rt_pa_native/probe`, { method: 'POST', headers: { 'x-user-ref': owner } });
      expect(res.status).toBe(200);
      const http = ((await res.json()) as { runtime: Record<string, unknown> }).runtime;
      const cli = await executeCliArgs(['runtime', 'probe', 'rt_pa_native', '--json'], cp, owner);
      expect(cli.exitCode).toBe(0);
      const cliBody = JSON.parse(cli.stdout) as { data: Record<string, unknown> };
      const mcp = await new PersonalAssistantMcpServer(cp, owner).execute(owner, { action: 'runtime.probe', params: { runtime_ref: 'rt_pa_native' } });
      expect(mcp.status).toBe('success');
      const mcpRuntime = (mcp.data as { runtime: Record<string, unknown> }).runtime;
      expect(strip(cliBody.data)).toEqual(strip(http));
      expect(strip(mcpRuntime)).toEqual(strip(http));
      expect(http.model_runs).toEqual({ available: false, detail: 'gateway_unsupported' });

      const missing = await executeCliArgs(['runtime', 'probe', 'rt_nope', '--json'], cp, owner);
      expect(missing.exitCode).not.toBe(0);
    } finally {
      srv.stop(true);
      cp.dispose();
    }
  });
});
