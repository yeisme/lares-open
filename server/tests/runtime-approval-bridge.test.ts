import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';

const prevDevHost = process.env.LARES_ENABLE_DEV_HOST;
beforeAll(() => { process.env.LARES_ENABLE_DEV_HOST = '1'; });
afterAll(() => {
  if (prevDevHost === undefined) delete process.env.LARES_ENABLE_DEV_HOST;
  else process.env.LARES_ENABLE_DEV_HOST = prevDevHost;
});

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexRuntime, CODEX_APPROVAL_POLICY } from '../src/runtime/codex.js';
import { codexApprovalResponse, codexApprovalToPermission, runtimeToolRiskTier } from '../src/runtime/approval-bridge.js';
import { assertSafeLaunchArgs, forbiddenLaunchFlags } from '../src/runtime/launch-guard.js';
import type { RuntimePermissionRequest } from '../src/runtime/registry.js';
import { briefControlPlane, OWNER, runningBrief } from './brief-fixture.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** 假 codex app-server：turn/start 时发一个命令审批请求，记录应答，再结束回合 */
function mockCodex(): { bin: string; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'lares-codex-'));
  dirs.push(dir);
  const log = join(dir, 'log.jsonl');
  const bin = join(dir, 'codex');
  writeFileSync(bin, `#!/usr/bin/env bun
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const log = (o) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + '\\n');
log({ argv: process.argv.slice(2) });
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'model/list') send({ id: m.id, result: { data: [{ id: 'fake' }] } });
  else if (m.method === 'thread/start') { log({ thread_start: m.params }); send({ id: m.id, result: { thread: { id: 'th_1' } } }); }
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'tu_1', status: 'inProgress', items: [] } } });
    send({ id: 'srv_1', method: 'item/commandExecution/requestApproval', params: { threadId: 'th_1', turnId: 'tu_1', itemId: 'ce_1', command: 'bun test', reason: 'run tests' } });
    send({ id: 'srv_2', method: 'item/tool/requestUserInput', params: { threadId: 'th_1' } });
  } else if (m.id === 'srv_1' && !m.method) {
    log({ approval_response: m.result });
    send({ method: 'item/agentMessage/delta', params: { threadId: 'th_1', delta: 'ok' } });
    send({ method: 'turn/completed', params: { threadId: 'th_1', turn: { id: 'tu_1', status: 'completed' } } });
  } else if (m.id === 'srv_2' && !m.method) log({ unsupported_response: m.error });
}
`);
  chmodSync(bin, 0o755);
  return { bin, log };
}
const readLog = (p: string) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

describe('launch guard', () => {
  test('rejects every approval/sandbox bypass flag, including split pairs', () => {
    for (const argv of [
      ['claude', '--dangerously-skip-permissions'],
      ['codex', '--dangerously-bypass-approvals-and-sandbox'],
      ['gemini', '--yolo'],
      ['codex', 'exec', '--full-auto'],
      ['claude', '--permission-mode', 'bypassPermissions'],
      ['codex', '-c', 'approval_policy=never'],
      ['codex', '-c', 'sandbox_mode=danger-full-access'],
    ]) {
      expect(forbiddenLaunchFlags(argv).length).toBeGreaterThan(0);
      expect(() => assertSafeLaunchArgs(argv)).toThrow(expect.objectContaining({ status: 400, code: 'launch_flag_forbidden' }));
    }
    expect(forbiddenLaunchFlags(['codex', 'app-server', `approvalPolicy=${CODEX_APPROVAL_POLICY}`])).toEqual([]);
    expect(forbiddenLaunchFlags(['dsh', '--profile', 'acp'])).toEqual([]);
  });

  test('risk tiers: read-only 0, local write/command 1, external or unknown 2', () => {
    expect(runtimeToolRiskTier('read_file')).toBe(0);
    expect(runtimeToolRiskTier('shell: bun test')).toBe(1);
    expect(runtimeToolRiskTier('apply_patch')).toBe(1);
    expect(runtimeToolRiskTier('shell: git push origin main')).toBe(2);
    expect(runtimeToolRiskTier('shell: rm -rf /')).toBe(2);
    expect(runtimeToolRiskTier('mystery_tool')).toBe(2);
    expect(runtimeToolRiskTier('')).toBe(2);
  });

  test('Codex approval request/response mapping follows the 0.169 schema', () => {
    const req = codexApprovalToPermission('item/commandExecution/requestApproval', { command: 'bun test' }, 'bot:b');
    expect(req).toMatchObject({ threadKey: 'bot:b', toolName: 'shell: bun test' });
    expect(codexApprovalResponse('item/commandExecution/requestApproval', 'approved', {})).toEqual({ decision: 'accept' });
    expect(codexApprovalResponse('item/fileChange/requestApproval', 'denied', {})).toEqual({ decision: 'decline' });
    expect(codexApprovalResponse('execCommandApproval', 'approved', {})).toEqual({ decision: 'approved' });
    expect(codexApprovalResponse('item/permissions/requestApproval', 'approved', { permissions: { network: true } })).toEqual({ permissions: { network: true }, scope: 'turn' });
    expect(codexApprovalResponse('item/permissions/requestApproval', 'denied', { permissions: { network: true } })).toEqual({ permissions: {} });
  });
});

describe('Codex app-server approval round-trip', () => {
  test('approvalPolicy=on-request; requestApproval goes through the bridge; unsupported server requests error', async () => {
    const { bin, log } = mockCodex();
    const seen: RuntimePermissionRequest[] = [];
    const rt = new CodexRuntime(true, bin, () => {}, async (req) => {
      seen.push(req);
      return { decision: 'denied' };
    });
    try {
      expect(rt.approvalBridge).toBe(true);
      const out = await rt.sendTurn('bot:bot_x', 'go');
      expect(out).toEqual({ status: 'done', reply: 'ok' });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ threadKey: 'bot:bot_x', toolName: 'shell: bun test' });
      await Bun.sleep(50);
      const entries = readLog(log);
      expect(forbiddenLaunchFlags(entries[0]!.argv as string[])).toEqual([]);
      expect(entries.find((e) => e.thread_start)!.thread_start).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'read-only' });
      expect(entries.find((e) => e.approval_response)!.approval_response).toEqual({ decision: 'decline' });
      expect((entries.find((e) => e.unsupported_response)!.unsupported_response as { code: number }).code).toBe(-32601);
    } finally {
      rt.dispose();
    }
  });

  test('no bridge → fail closed (decline)', async () => {
    const { bin, log } = mockCodex();
    const rt = new CodexRuntime(true, bin);
    try {
      expect(rt.approvalBridge).toBe(false);
      await rt.sendTurn('bot:bot_y', 'go');
      await Bun.sleep(50);
      expect(readLog(log).find((e) => e.approval_response)!.approval_response).toEqual({ decision: 'decline' });
    } finally {
      rt.dispose();
    }
  });
});

describe('ControlPlane runtime permission bridge', () => {
  const req = (toolName: string, botRef = 'bot_research_lead'): RuntimePermissionRequest => ({
    threadKey: `bot:${botRef}`, owner: OWNER, botRef, toolName, summary: toolName,
    options: [{ optionId: 'accept', name: 'allow', kind: 'allow_once' }, { optionId: 'decline', name: 'deny', kind: 'reject_once' }],
  });
  type Bridge = { bridgeRuntimePermission: (s: { runtime_ref: string; display_name: string }, r: RuntimePermissionRequest) => Promise<{ decision: string; optionId?: string; feedback?: string }> };
  const spec = { runtime_ref: 'rt_codex', display_name: 'Codex' };

  test('creates an Approval; decline-with-feedback resolves the executor and steers the Run', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const pending = (cp as unknown as Bridge).bridgeRuntimePermission(spec, req('shell: bun test', 'bot_free'));
      const approval = [...cp.store.approvals.values()].find((a) => a.status === 'pending' && cp.store.runs.get(a.run_ref)?.runtime_ref === 'rt_codex')!;
      expect(approval).toBeTruthy();
      expect(cp.store.runs.get(approval.run_ref)!.status).toBe('waiting_approval');
      const steered: unknown[] = [];
      cp.store.subscribers.add((e) => { if (e.event_type === 'run.steered') steered.push(e.data); });
      cp.decideApproval(OWNER, approval.ref, 'denied', '请改用 bun test --bail');
      expect(await pending).toEqual({ decision: 'denied', feedback: '请改用 bun test --bail' });
      expect(cp.store.runs.get(approval.run_ref)!.status).toBe('running');
      expect(steered).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  test('approved brief bypass auto-answers Tier 1 only; Tier 2 still bubbles up', async () => {
    const { cp, dispose } = briefControlPlane();
    try {
      const { brief } = await runningBrief(cp);
      const grant = cp.requestBriefBypass(OWNER, brief.brief_ref, 600);
      cp.decideApproval(OWNER, grant.bypass!.approval_ref, 'approved', undefined, { expected_digest: grant.bypass!.payload_digest, expected_revision: grant.bypass!.intent_revision });
      const before = cp.store.approvals.size;
      expect(await (cp as unknown as Bridge).bridgeRuntimePermission(spec, req('shell: bun test'))).toEqual({ decision: 'approved', optionId: 'accept' });
      expect(cp.store.approvals.size).toBe(before);
      void (cp as unknown as Bridge).bridgeRuntimePermission(spec, req('shell: git push origin main'));
      expect(cp.store.approvals.size).toBe(before + 1);
    } finally {
      dispose();
    }
  });
});
