import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_RUNNER,
  ECOSYSTEM_TARGETS,
  EcosystemDelegatorHub,
  delegationDigest,
  normalizeImageModel,
  normalizeImageQuality,
  resolveImageSize,
} from '../src/ecosystem/index.js';
import {
  DELEGATOR_BY_READINESS_KEY,
  ECOSYSTEM_DELEGATORS,
  ECOSYSTEM_GENUI_OWNERS,
  ECOSYSTEM_READINESS_KEYS,
  READINESS_KEY_BY_DELEGATOR,
  normalizeEcosystemDelegator,
  normalizeEcosystemReadinessKey,
} from '../../packages/contracts/src/ecosystem.js';
import { ControlPlaneApiError } from '../src/errors.js';

const owner = 'alice';

const errOf = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (error) {
    const e = error as ControlPlaneApiError;
    return `${e.status}:${e.code}`;
  }
  return 'no_error';
};

const recorder = (responses: Record<string, string | { code: number; stdout?: string; timed_out?: boolean }> = {}) => {
  const calls: string[][] = [];
  const runCommand = async (argv: string[]) => {
    calls.push(argv);
    const key = argv.slice(0, 3).join(' ');
    const response = responses[key] ?? responses[argv[0]!] ?? { code: 0, stdout: '{}' };
    if (typeof response === 'string') return { code: 0, stdout: response };
    return { code: response.code, stdout: response.stdout ?? '', ...(response.timed_out ? { timed_out: true } : {}) };
  };
  return { calls, runCommand };
};

describe('image model and canvas normalization', () => {
  test('defaults to the canonical 2.5 sunburst model and normalizes bare refs', () => {
    expect(normalizeImageModel()).toBe(DEFAULT_IMAGE_MODEL);
    expect(normalizeImageModel('gpt-image-2.5')).toBe('openai/gpt-image-2.5-sunburst');
    expect(normalizeImageModel('openai/gpt-image-2.5')).toBe(DEFAULT_IMAGE_MODEL);
    expect(normalizeImageModel('openai/gpt-image-2.5-sunburst')).toBe('openai/gpt-image-2.5-sunburst');
  });

  test('provider:model colon forms and junk refs are rejected', async () => {
    expect(await errOf(() => normalizeImageModel('openai:gpt-image-2.5-sunburst'))).toBe('400:invalid_model_ref');
    expect(await errOf(() => normalizeImageModel('ark:doubao-seedream-5-0-pro'))).toBe('400:invalid_model_ref');
    expect(await errOf(() => normalizeImageModel('just-a-name'))).toBe('400:invalid_model_ref');
  });

  test('aspect ratios map to explicit pixel canvases and size tiers are rejected', async () => {
    expect(resolveImageSize({ aspect_ratio: '9:16' })).toBe('1152x2048');
    expect(resolveImageSize({ aspect_ratio: '16:9' })).toBe('1536x864');
    expect(resolveImageSize({ size: '1536x864' })).toBe('1536x864');
    expect(resolveImageSize({})).toBe('1024x1024');
    // 2.5 绝不接受档位 token
    expect(await errOf(() => resolveImageSize({ size: '2k' }))).toBe('400:invalid_size');
    expect(await errOf(() => resolveImageSize({ size: '1k' }))).toBe('400:invalid_size');
    expect(await errOf(() => resolveImageSize({ size: 'huge' }))).toBe('400:invalid_size');
    expect(await errOf(() => resolveImageSize({ size: '8x8' }))).toBe('400:invalid_size');
    expect(await errOf(() => resolveImageSize({ aspect_ratio: '5:7' }))).toBe('400:invalid_size');
    expect(normalizeImageQuality(undefined)).toBe('high');
    expect(normalizeImageQuality('medium')).toBe('medium');
    expect(normalizeImageQuality('ultra')).toBe('high');
  });
});

describe('eikona image delegation', () => {
  test('forces the 2.5 model, high quality and an explicit pixel size', async () => {
    const { calls, runCommand } = recorder({
      'eikona generate --model': JSON.stringify({ facts: { run_id: 'run_9a8b7c', receipt_ref: 'rcpt_1' } }),
    });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });
    const receipt = await hub.delegateImageGeneration({ prompt: '办公桌上一杯咖啡', aspect_ratio: '9:16', model_ref: 'gpt-image-2.5' });

    expect(receipt.source).toBe('eikona');
    expect(receipt).toMatchObject({ model_ref: 'openai/gpt-image-2.5-sunburst', size: '1152x2048', quality: 'high' });
    expect(receipt.artifact_ref).toBe('eikona:run_9a8b7c');

    const argv = calls[0]!;
    expect(argv.slice(0, 3)).toEqual(['eikona', 'generate', '--model']);
    expect(argv).toContain('openai/gpt-image-2.5-sunburst');
    expect(argv[argv.indexOf('--quality') + 1]).toBe('high');
    expect(argv[argv.indexOf('--size') + 1]).toBe('1152x2048');
    expect(argv[argv.indexOf('--aspect') + 1]).toBe('9:16');
    // 2.5 的档位写法绝不能出现在命令行
    expect(argv).not.toContain('2k');
  });

  test('falls back to the configured cloud endpoint when eikona is absent', async () => {
    const httpCalls: Array<{ url: string; body: unknown }> = [];
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => ({ code: 0, stdout: '{}' }),
      hasCli: () => false,
      cloudImageEndpoint: 'https://images.example.com/v1/generate',
      http: async (request) => {
        httpCalls.push({ url: request.url, body: request.body });
        return { status: 200, body: { run_id: 'cloud_run_1', receipt_ref: 'cloud_rcpt_1' } };
      },
    });
    const receipt = await hub.delegateImageGeneration({ prompt: '宣传图', aspect_ratio: '1:1' });
    expect(receipt).toMatchObject({ source: 'cloud_fallback', fallback_reason: 'eikona_not_installed', size: '1024x1024' });
    expect(receipt.artifact_ref).toBe('cloud_image:cloud_run_1');
    expect(httpCalls[0]!.body).toMatchObject({ model_ref: 'openai/gpt-image-2.5-sunburst', size: '1024x1024', quality: 'high' });
  });

  test('without eikona and without a cloud endpoint the delegation fails closed', async () => {
    const hub = new EcosystemDelegatorHub({ runCommand: async () => ({ code: 0, stdout: '{}' }), hasCli: () => false });
    expect(await errOf(() => hub.delegateImageGeneration({ prompt: 'x' }))).toBe('503:connector_unavailable');
  });

  test('a failing eikona CLI falls back once and never silently succeeds', async () => {
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => ({ code: 1, stdout: '' }),
      hasCli: () => true,
      cloudImageEndpoint: 'https://images.example.com/v1/generate',
      http: async () => ({ status: 200, body: { run_id: 'cloud_run_2' } }),
    });
    const receipt = await hub.delegateImageGeneration({ prompt: 'x' });
    expect(receipt).toMatchObject({ source: 'cloud_fallback', fallback_reason: 'eikona_failed' });
  });

  test('cloud endpoints must be https (loopback http only) and cloud errors surface as 502', async () => {
    expect(() => new EcosystemDelegatorHub({ cloudImageEndpoint: 'http://images.example.com/generate' })).toThrow();
    expect(() => new EcosystemDelegatorHub({ cloudImageEndpoint: 'https://user:pw@images.example.com/generate' })).toThrow();
    const loopback = new EcosystemDelegatorHub({ cloudImageEndpoint: 'http://127.0.0.1:8080/generate' });
    expect(loopback).toBeInstanceOf(EcosystemDelegatorHub);

    const failing = new EcosystemDelegatorHub({
      runCommand: async () => ({ code: 0, stdout: '{}' }),
      hasCli: () => false,
      cloudImageEndpoint: 'https://images.example.com/v1/generate',
      http: async () => ({ status: 500, body: { error: 'boom' } }),
    });
    expect(await errOf(() => failing.delegateImageGeneration({ prompt: 'x' }))).toBe('502:ecosystem_unavailable');
  });
});

describe('typed ecosystem delegators', () => {
  test('pinax proposals run through the CLI and report unavailable when absent', async () => {
    const { calls, runCommand } = recorder({ pinax: JSON.stringify({ facts: { ref: 'prop_42' } }) });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });
    const result = await hub.delegatePinax(owner, { params: { title: '周会纪要' } });
    expect(result).toMatchObject({ delegator: 'pinax', kind: 'proposal', status: 'succeeded', reconcile_required: false });
    expect(result.artifact_ref).toBe('pinax:prop_42');
    expect(calls[0]!.slice(0, 2)).toEqual(['pinax', 'proposal']);

    const missing = new EcosystemDelegatorHub({ runCommand, hasCli: () => false });
    expect(await missing.delegatePinax(owner, {})).toMatchObject({ status: 'unavailable', reason: 'cli_not_installed' });
  });

  test('action delegations are Tier 2 gated by the payload digest', async () => {
    const { calls, runCommand } = recorder({ sonora: JSON.stringify({ run_id: 'render_1' }) });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    const denied = await hub.delegateSonora(owner, { kind: 'action', params: { plan: 'plan_1' } });
    expect(denied).toMatchObject({ status: 'denied', reason: 'tier2_approval_required', reconcile_required: false });
    expect(calls).toHaveLength(0);

    const digest = delegationDigest('sonora', denied.argv!);
    expect(
      await errOf(() =>
        hub.delegateSonora(owner, {
          kind: 'action',
          params: { plan: 'plan_1' },
          confirmation: { expected_revision: 1, payload_digest: 'sha256:wrong', confirmed: true },
        }),
      ),
    ).toBe('409:approval_digest_mismatch');

    const approved = await hub.delegateSonora(owner, {
      kind: 'action',
      params: { plan: 'plan_1' },
      confirmation: { expected_revision: 1, payload_digest: digest, confirmed: true },
    });
    expect(approved).toMatchObject({ status: 'succeeded', artifact_ref: 'sonora:render_1' });
    expect(calls[0]!.slice(0, 3)).toEqual(['sonora', 'render', 'start']);
  });

  test('drivebridge / anatomia / scaena / auctra expose typed read and proposal argv', async () => {
    const { calls, runCommand } = recorder({ drivebridge: '{"ref":"dr_1"}', anatomia: '{}', scaena: '{}', auctra: '{}' });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    expect((await hub.delegateDriveBridge(owner, {})).status).toBe('succeeded');
    expect((await hub.delegateAnatomia(owner, {})).status).toBe('succeeded');
    expect((await hub.delegateScaena(owner, {})).status).toBe('succeeded');
    expect((await hub.delegateAuctra(owner, {})).status).toBe('succeeded');
    expect(calls.map((argv) => argv.slice(0, 2).join(' '))).toEqual([
      'drivebridge files',
      'anatomia sources',
      'scaena projects',
      'auctra draft',
    ]);
  });

  test('CLI timeouts become unknown, never denied or silently retried', async () => {
    const { calls, runCommand } = recorder({ scaena: { code: 0, timed_out: true } });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });
    const result = await hub.delegateScaena(owner, {});
    expect(result).toMatchObject({ status: 'unknown', reconcile_required: true, call_ref: expect.stringMatching(/^call_/) });
    expect(calls).toHaveLength(1);
  });

  test('delegation results only carry public refs, never raw provider payloads', async () => {
    const { runCommand } = recorder({
      pinax: JSON.stringify({ facts: { ref: 'prop_1' }, provider_payload: { api_key: 'sk-abcdef0123456789' }, prompt: 'internal chain' }),
    });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });
    const result = await hub.delegatePinax(owner, {});
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('sk-abcdef');
    expect(serialized).not.toContain('internal chain');
    expect(result.data).toEqual({ ref: 'prop_1' });
  });
});

describe('mcp gateway delegation', () => {
  test('search is read-only and call refs reconcile without blind retry', async () => {
    const { calls, runCommand } = recorder({
      gateway: '{"run_id":"gw_1"}',
    });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    const search = await hub.gatewayToolsSearch(owner, 'drivebridge');
    expect(search).toMatchObject({ delegator: 'gateway', kind: 'read', status: 'succeeded' });
    expect(calls[0]!.slice(0, 3)).toEqual(['gateway', 'tools', 'search']);

    const timeoutHub = new EcosystemDelegatorHub({
      runCommand: async () => ({ code: 0, stdout: '', timed_out: true }),
      hasCli: () => true,
    });
    const first = await timeoutHub.gatewayToolsCall(owner, 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'idem_gw' });
    expect(first).toMatchObject({ status: 'unknown', reconcile_required: true });
    expect(first.call_ref).toMatch(/^call_/);
    expect(timeoutHub.gatewayCallStatus(owner, first.call_ref!)!.status).toBe('unknown');

    const replay = await timeoutHub.gatewayToolsCall(owner, 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'idem_gw' });
    expect(replay).toMatchObject({ status: 'unknown', reason: 'no_blind_retry', reconcile_required: true });
    expect(replay.call_ref).toBe(first.call_ref);

    const reconciled = timeoutHub.reconcileGatewayCall(owner, first.call_ref!, 'succeeded')!;
    expect(reconciled).toMatchObject({ status: 'succeeded', reconcile_required: false });
    expect(timeoutHub.gatewayCallStatus(owner, first.call_ref!)!.status).toBe('succeeded');
    // Replay must read the reconciled call record rather than the stale unknown
    // snapshot kept in the idempotency map.
    expect(await timeoutHub.gatewayToolsCall(owner, 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'idem_gw' })).toMatchObject({
      status: 'succeeded',
      call_ref: first.call_ref,
      reconcile_required: false,
    });

    const deniedFirst = await timeoutHub.gatewayToolsCall(owner, 'drivebridge/files_list', { root: '/denied' }, { idempotency_key: 'idem_gw_denied' });
    timeoutHub.reconcileGatewayCall(owner, deniedFirst.call_ref!, 'denied');
    expect(await timeoutHub.gatewayToolsCall(owner, 'drivebridge/files_list', { root: '/denied' }, { idempotency_key: 'idem_gw_denied' })).toMatchObject({
      status: 'denied',
      call_ref: deniedFirst.call_ref,
      reconcile_required: false,
    });

    expect(await errOf(() => timeoutHub.gatewayToolsCall(owner, 'x', {}, { idempotency_key: 'idem_gw' }))).toBe('409:idempotency_conflict');
    expect(await errOf(() => timeoutHub.gatewayToolsCall(owner, ''))).toBe('400:invalid_argument');
  });

  test('same owner/key gateway calls execute once and share the call result', async () => {
    let executions = 0;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => {
        executions += 1;
        await blocked;
        return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'gw_shared' } }) };
      },
      hasCli: () => true,
    });
    const first = hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'concurrent_gw' });
    const second = hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'concurrent_gw' });
    await Promise.resolve();
    expect(executions).toBe(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(executions).toBe(1);
    expect(a).toEqual(b);
    expect(a.status).toBe('succeeded');
  });

  test('different payload conflicts while a gateway call is still pending', async () => {
    let executions = 0;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => {
        executions += 1;
        await blocked;
        return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'gw_pending' } }) };
      },
      hasCli: () => true,
    });
    const first = hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'pending_conflict' });
    for (let i = 0; i < 100 && executions === 0; i += 1) await Bun.sleep(1);
    expect(executions).toBe(1);

    const conflict = await errOf(() => hub.gatewayToolsCall(
      'alice',
      'drivebridge/files_list',
      { root: '/different' },
      { idempotency_key: 'pending_conflict' },
    ));
    expect(conflict).toBe('409:idempotency_conflict');
    expect(executions).toBe(1);
    release();
    await first;
  });

  test('gateway claim is visible to synchronous same-key reentry before downstream execution', async () => {
    let executions = 0;
    let reentrant: Promise<import('../src/ecosystem/index.js').DelegationResult> | undefined;
    let hub!: EcosystemDelegatorHub;
    hub = new EcosystemDelegatorHub({
      runCommand: async () => {
        executions += 1;
        if (executions === 1) {
          reentrant = hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'reentrant' });
        }
        return { code: 0, stdout: JSON.stringify({ facts: { run_id: 'gw_reentrant' } }) };
      },
      hasCli: () => true,
    });
    const first = await hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'reentrant' });
    expect(reentrant).toBeDefined();
    expect(await reentrant!).toEqual(first);
    expect(executions).toBe(1);
  });

  test('gateway CLI absence is reported as unavailable instead of a fake success', async () => {
    const hub = new EcosystemDelegatorHub({ runCommand: async () => ({ code: 0, stdout: '{}' }), hasCli: () => false });
    expect(await hub.gatewayToolsSearch(owner, 'x')).toMatchObject({ status: 'unavailable', reason: 'cli_not_installed' });
  });
});

// ---------------------------------------------------------------------------
// S0.1 owner isolation: call records and idempotency entries must never leak
// across owners, and a foreign call_ref is treated as nonexistent.
// ---------------------------------------------------------------------------

describe('per-owner isolation of gateway call state', () => {
  test("owner B cannot read or mutate owner A's call via the same callRef", async () => {
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => ({ code: 0, stdout: '', timed_out: true }),
      hasCli: () => true,
    });
    const first = await hub.gatewayToolsCall('alice', 'drivebridge/files_list', { root: '/' }, { idempotency_key: 'iso_1' });
    expect(first.status).toBe('unknown');
    const ref = first.call_ref!;

    // A can always see her own unknown call...
    expect(hub.gatewayCallStatus('alice', ref)?.status).toBe('unknown');
    // ...B sees nothing at all (no existence leak, no status detail).
    expect(hub.gatewayCallStatus('bob', ref)).toBeUndefined();
    // B cannot reconcile it either, and the failed attempt must not change state.
    expect(hub.reconcileGatewayCall('bob', ref, 'succeeded')).toBeUndefined();
    expect(hub.gatewayCallStatus('alice', ref)?.status).toBe('unknown');
    expect(hub.gatewayCallStatus('bob', ref)).toBeUndefined();

    // Only the owning owner reconciles.
    const settled = hub.reconcileGatewayCall('alice', ref, 'succeeded')!;
    expect(settled.status).toBe('succeeded');
    expect(hub.gatewayCallStatus('alice', ref)?.status).toBe('succeeded');
    expect(hub.gatewayCallStatus('bob', ref)).toBeUndefined();
  });

  test('gateway idempotency keys are scoped per owner: same key, independent executions', async () => {
    let executions = 0;
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => {
        executions += 1;
        return { code: 0, stdout: '', timed_out: true };
      },
      hasCli: () => true,
    });
    const args = { root: '/' };
    const a = await hub.gatewayToolsCall('alice', 'drivebridge/files_list', args, { idempotency_key: 'shared_key' });
    const b = await hub.gatewayToolsCall('bob', 'drivebridge/files_list', args, { idempotency_key: 'shared_key' });

    // Different call refs => Bob did not replay Alice's record.
    expect(a.call_ref).toMatch(/^call_/);
    expect(b.call_ref).toMatch(/^call_/);
    expect(a.call_ref).not.toBe(b.call_ref);
    expect(executions).toBe(2);

    // Alice's replay still lands on her own call; Bob's status is invisible to Alice.
    const aReplay = await hub.gatewayToolsCall('alice', 'drivebridge/files_list', args, { idempotency_key: 'shared_key' });
    expect(aReplay.call_ref).toBe(a.call_ref);
    expect(aReplay).toMatchObject({ status: 'unknown', reason: 'no_blind_retry' });
    expect(hub.gatewayCallStatus('alice', b.call_ref!)).toBeUndefined();
    expect(hub.gatewayCallStatus('bob', a.call_ref!)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// S0.2 transport timeouts: the real Bun.spawn runner must mark timeouts as
// timed_out so safeRun classifies them unknown (reconcile), never failed.
// ---------------------------------------------------------------------------

describe('default runner timeout marking', () => {
  test('a killed-on-timeout process is marked timed_out, not a determinate failure', async () => {
    const result = await DEFAULT_RUNNER(['sleep', '5'], { timeout_ms: 120 });
    expect(result.timed_out).toBe(true);

    // And the hub maps exactly this shape to unknown + reconcile_required + call_ref.
    const hub = new EcosystemDelegatorHub({
      runCommand: async () => result,
      hasCli: () => true,
    });
    const delegated = await hub.gatewayToolsSearch('alice', 'drivebridge');
    expect(delegated.status).toBe('unknown');
    expect(delegated.status).not.toBe('denied');
    expect((delegated as { failed?: boolean }).failed).toBeUndefined();
    expect(delegated.reconcile_required).toBe(true);
    expect(delegated.call_ref).toMatch(/^call_/);
  });

  test('a clean exit is never marked timed_out', async () => {
    const result = await DEFAULT_RUNNER(['true'], { timeout_ms: 5_000 });
    expect(result.timed_out).toBeUndefined();
    expect(result.code).toBe(0);
  });

  test('a clean exit remains determinate while inherited output pipes drain', async () => {
    // The background process keeps stdout open after the shell exits. The short
    // timer must observe the shell's exit status, not mistake pipe draining for
    // a live process and mark the result unknown.
    const result = await DEFAULT_RUNNER(['sh', '-c', 'sleep 0.05 & printf done'], { timeout_ms: 10 });
    expect(result.timed_out).toBeUndefined();
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('done');
  });
});

// ---------------------------------------------------------------------------
// S0.4 argv shape: every option carries a value or is a known boolean flag,
// and read / proposal / action never mix subcommands.
// ---------------------------------------------------------------------------

/** Known boolean flags across the ecosystem CLIs: everything else must have a value. */
const BOOLEAN_FLAGS = new Set(['--json', '--dry-run', '--agent']);

const assertArgvWellFormed = (argv: string[]) => {
  expect(argv.length).toBeGreaterThan(0);
  argv.forEach((token, index) => {
    if (!token.startsWith('--')) return;
    if (BOOLEAN_FLAGS.has(token)) return;
    const next = argv[index + 1];
    expect(next, `${token} in ${JSON.stringify(argv)} must be followed by a value`).toBeDefined();
    expect(next!.startsWith('--'), `${token} in ${JSON.stringify(argv)} must be followed by a value, not another flag`).toBe(false);
  });
};

describe('typed argv shapes', () => {
  test('pinax read uses search only; proposal uses proposal create only', async () => {
    const { calls, runCommand } = recorder({ pinax: '{"ref":"r1"}' });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    const read = await hub.delegatePinax(owner, { kind: 'read', params: { query: '本周纪要' } });
    expect(read.status).toBe('succeeded');
    const readArgv = calls[0]!;
    expect(readArgv.slice(0, 2)).toEqual(['pinax', 'search']);
    expect(readArgv).not.toContain('create');
    expect(readArgv[readArgv.indexOf('--query') + 1]).toBe('本周纪要');
    assertArgvWellFormed(readArgv);

    const proposal = await hub.delegatePinax(owner, { kind: 'proposal', params: { title: '周会纪要' } });
    expect(proposal.status).toBe('succeeded');
    const proposalArgv = calls[1]!;
    expect(proposalArgv.slice(0, 3)).toEqual(['pinax', 'proposal', 'create']);
    expect(proposalArgv).not.toContain('search');
    expect(proposalArgv[proposalArgv.indexOf('--title') + 1]).toBe('周会纪要');
    assertArgvWellFormed(proposalArgv);
  });

  test('drivebridge upload carries path (+optional content_ref); read never touches upload', async () => {
    const { calls, runCommand } = recorder({ drivebridge: '{"ref":"dr_up"}' });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    const read = await hub.delegateDriveBridge(owner, { kind: 'read', params: { scope: 'shared' } });
    expect(read.status).toBe('succeeded');
    expect(calls[0]!.slice(0, 3)).toEqual(['drivebridge', 'files', 'list']);
    expect(calls[0]).not.toContain('upload');
    expect(calls[0][calls[0]!.indexOf('--scope') + 1]).toBe('shared');
    assertArgvWellFormed(calls[0]!);

    // Upload without a path cannot be formed: refuse instead of sending a broken argv.
    expect(await errOf(() => hub.delegateDriveBridge(owner, { kind: 'action' }))).toBe('400:invalid_argument');

    const actionArgv = ['drivebridge', 'files', 'upload', '--path', '/Reports/weekly.md', '--content-ref', 'art_ref_1', '--json'];
    const action = await hub.delegateDriveBridge(owner, {
      kind: 'action',
      params: { path: '/Reports/weekly.md', content_ref: 'art_ref_1' },
      confirmation: { expected_revision: 1, payload_digest: delegationDigest('drivebridge', actionArgv), confirmed: true },
    });
    expect(action.status).toBe('succeeded');
    expect(calls[1]!.slice(0, 3)).toEqual(['drivebridge', 'files', 'upload']);
    expect(calls[1]![calls[1]!.indexOf('--path') + 1]).toBe('/Reports/weekly.md');
    expect(calls[1]![calls[1]!.indexOf('--content-ref') + 1]).toBe('art_ref_1');
    expect(calls[1]).not.toContain('--dry-run');
    assertArgvWellFormed(calls[1]!);

    const proposalArgv = ['drivebridge', 'files', 'upload', '--path', '/Reports/weekly.md', '--dry-run', '--json'];
    const proposal = await hub.delegateDriveBridge(owner, {
      kind: 'proposal',
      params: { path: '/Reports/weekly.md' },
    });
    expect(proposal.status).toBe('succeeded');
    expect(calls[2]!.slice(0, 3)).toEqual(proposalArgv.slice(0, 3));
    expect(calls[2]).toContain('--dry-run');
    assertArgvWellFormed(calls[2]!);
  });

  test('sonora argv carries no dangling --agent and every option has a value', async () => {
    const { calls, runCommand } = recorder({ sonora: '{"run_id":"s1"}' });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });

    await hub.delegateSonora(owner, { kind: 'read', params: { query: 'voices with spaces' } });
    await hub.delegateSonora(owner, { kind: 'read' });
    await hub.delegateSonora(owner, { kind: 'proposal' });
    const sonoraActionArgv = ['sonora', 'render', 'start', '--plan', 'plan_9', '--json'];
    await hub.delegateSonora(owner, {
      kind: 'action',
      params: { plan: 'plan_9' },
      confirmation: { expected_revision: 1, payload_digest: delegationDigest('sonora', sonoraActionArgv), confirmed: true },
    });
    for (const argv of calls) {
      assertArgvWellFormed(argv);
      // If --agent ever comes back it must carry a value; a bare trailing --agent is a lie to the CLI.
      const agentIndex = argv.indexOf('--agent');
      if (agentIndex >= 0) expect(argv[agentIndex + 1]?.startsWith('--')).toBe(false);
    }
    expect(calls[0]).toEqual(['sonora', 'voices', 'list', '--query', 'voices with spaces', '--json']);
    expect(calls[1]).toEqual(['sonora', 'voices', 'list', '--json']);
    expect(calls[3]![calls[3]!.indexOf('--plan') + 1]).toBe('plan_9');

    const longQuery = 'x'.repeat(250);
    await hub.delegateSonora(owner, { kind: 'read', params: { query: longQuery } });
    expect(calls[4]).toEqual(['sonora', 'voices', 'list', '--query', 'x'.repeat(200), '--json']);
    expect(calls[4]).not.toContain('--injected');
  });

  test('every typed delegate argv stays well formed (options carry values or known flags)', async () => {
    const { calls, runCommand } = recorder({
      drivebridge: '{}',
      sonora: '{}',
      anatomia: '{}',
      scaena: '{}',
      auctra: '{}',
      gateway: '{}',
      pinax: '{}',
    });
    const hub = new EcosystemDelegatorHub({ runCommand, hasCli: () => true });
    await hub.delegateDriveBridge(owner, {});
    await hub.delegateSonora(owner, {});
    await hub.delegateAnatomia(owner, { kind: 'proposal', params: { source: 'src_1' } });
    await hub.delegateScaena(owner, { kind: 'action', params: { project: 'p_1' }, confirmation: { expected_revision: 1, payload_digest: delegationDigest('scaena', ['scaena', 'production', 'start', '--project', 'p_1', '--json']), confirmed: true } });
    await hub.delegateAuctra(owner, { kind: 'action', params: { work: 'w_1' }, confirmation: { expected_revision: 1, payload_digest: delegationDigest('auctra', ['auctra', 'export', 'run', '--work', 'w_1', '--json']), confirmed: true } });
    await hub.gatewayToolsSearch(owner, 'q');
    for (const argv of calls) assertArgvWellFormed(argv);
    expect(calls.length).toBeGreaterThanOrEqual(6);
  });
});

// ---------------------------------------------------------------------------
// S0.6 canonical enums: the server target list mirrors @pa/contracts, and the
// readiness keys map mechanically onto delegators (gaps explicit).
// ---------------------------------------------------------------------------

describe('canonical ecosystem enum conformance', () => {
  test("server ECOSYSTEM_TARGETS equals the contract's ECOSYSTEM_DELEGATORS", () => {
    expect([...ECOSYSTEM_TARGETS]).toEqual([...ECOSYSTEM_DELEGATORS]);
  });

  test('every delegator maps to a readiness key or an explicit none (anatomia), and gateway is the video channel', () => {
    for (const delegator of ECOSYSTEM_DELEGATORS) {
      const key = READINESS_KEY_BY_DELEGATOR[delegator];
      expect(key === 'none' || ECOSYSTEM_READINESS_KEYS.includes(key as never)).toBe(true);
      if (key !== 'none') {
        expect(DELEGATOR_BY_READINESS_KEY[key]).toBe(delegator);
      }
    }
    expect(READINESS_KEY_BY_DELEGATOR.anatomia).toBe('none');
    expect(READINESS_KEY_BY_DELEGATOR.gateway).toBe('aigora_video');
    expect(DELEGATOR_BY_READINESS_KEY.eikona).toBe('none');
  });

  test('genui owners are the readiness channels minus the gateway alias plus display-only entries', () => {
    const derived: string[] = [
      ...ECOSYSTEM_READINESS_KEYS.filter((k) => k !== 'aigora_video'),
      'manju',
      'unknown',
    ].sort();
    expect([...ECOSYSTEM_GENUI_OWNERS].sort() as string[]).toEqual(derived);
    // The gateway transport alias is never a display owner; real channels all are.
    expect(derived).not.toContain('aigora_video');
    expect(derived).toContain('eikona');
    expect(derived).toContain('pinax');
    // `ECOSYSTEM_OWNERS` (social-workos) is a re-export of this list; that equality
    // is asserted client-side in apps/web/tests/unit/stats-tools.test.ts where the
    // full contract index is importable.
  });

  test('normalizers accept canonical values and reject everything else', () => {
    expect(normalizeEcosystemDelegator('pinax')).toBe('pinax');
    expect(normalizeEcosystemDelegator('gateway')).toBe('gateway');
    expect(normalizeEcosystemDelegator('manju')).toBeUndefined();
    expect(normalizeEcosystemDelegator('aigora_video')).toBeUndefined();
    expect(normalizeEcosystemReadinessKey('aigora_video')).toBe('aigora_video');
    expect(normalizeEcosystemReadinessKey('anatomia')).toBeUndefined();
  });
});
