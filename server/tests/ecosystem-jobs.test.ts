import { describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { EcosystemDelegatorHub } from '../src/ecosystem/index.js';
import { EcosystemJobService } from '../src/ecosystem-jobs/index.js';
import { ecosystemJobAllowedActions, normalizeEcosystemJob } from '../../packages/contracts/src/ecosystem-job.js';

const payload = { delegator: 'sonora', kind: 'read', params: { query: 'private title', title: 'private title' } };
const make = (response: { code: number; stdout?: string; timed_out?: boolean }, onRun?: () => void) => {
  const calls: string[][] = [];
  const hub = new EcosystemDelegatorHub({
    hasCli: () => true,
    runCommand: async (argv) => { calls.push(argv); onRun?.(); return { ...response, stdout: response.stdout ?? '{}' }; },
  });
  return { hub, calls };
};

type JobResponse = { replayed?: boolean; job: Record<string, unknown> };

async function submit(service: EcosystemJobService, owner: string, key = 'key'): Promise<JobResponse> {
  return await service.submitJob(owner, key, payload) as unknown as JobResponse;
}

describe('ecosystem job contract and lifecycle', () => {
  test('normalizes unknown status fail-closed and unknown is reconcile-only', () => {
    const job = normalizeEcosystemJob({ job_ref: 'j', status: 'unknown', reconcile_required: true });
    expect(job.status).toBe('unknown');
    expect(ecosystemJobAllowedActions(job)).toEqual({ canReconcile: true, canResubmit: false });
    expect(ecosystemJobAllowedActions({ status: 'failed', reconcile_required: false })).toEqual({ canReconcile: false, canResubmit: false });
    expect(normalizeEcosystemJob({ status: 'future_status' }).status).toBe('failed');
  });

  test('runs queued -> running -> succeeded and same-key replay executes once', async () => {
    const control = new ControlPlane();
    const { hub, calls } = make({ code: 0, stdout: JSON.stringify({ facts: { artifact_ref: 'audio_1', receipt_ref: 'receipt_1' } }) });
    const service = new EcosystemJobService(control, hub);
    const first = await submit(service, 'alice');
    const second = await submit(service, 'alice');
    expect(first.job).toMatchObject({ status: 'succeeded', artifact_ref: 'sonora:audio_1', receipt_ref: 'receipt_1' });
    expect(second.replayed).toBe(true);
    expect(second.job.job_ref).toBe(first.job.job_ref);
    expect(calls).toHaveLength(1);
  });

  test('retains idempotency metadata on the internal record without projecting it', async () => {
    const control = new ControlPlane();
    const { hub } = make({ code: 0, stdout: '{}' });
    const service = new EcosystemJobService(control, hub);
    const created = await submit(service, 'alice', 'metadata-key');
    const records = (service as unknown as { records: Map<string, Record<string, unknown>> }).records;
    const internal = records.get(`alice:${created.job.job_ref}`)!;
    expect(internal.idempotency_scope).toBe('alice:ecosystem_job:metadata-key');
    expect(typeof internal.payload_digest).toBe('string');
    expect(internal.payload_digest).toMatch(/^sha256:/);
    expect(created.job).not.toHaveProperty('idempotency_scope');
    expect(created.job).not.toHaveProperty('payload_digest');
  });

  test('unlocked projections detach nested data from the internal record across reads, lists, and replays', async () => {
    const control = new ControlPlane();
    const { hub } = make({ code: 0, stdout: '{}' });
    const service = new EcosystemJobService(control, hub);
    const first = await submit(service, 'alice', 'clone-key');
    const records = (service as unknown as { records: Map<string, { data?: Record<string, unknown> }> }).records;
    records.get(`alice:${first.job.job_ref}`)!.data = { foo: { value: 'original' }, nested: [{ value: 'also-original' }] };

    const returned = service.getJob('alice', first.job.job_ref as string);
    ((returned.data as { foo: { value: string } }).foo).value = 'mutated';
    ((returned.data as { nested: [{ value: string }] }).nested[0]).value = 'mutated';

    expect((service.getJob('alice', first.job.job_ref as string).data as { foo: { value: string } }).foo.value).toBe('original');
    expect((service.listJobs('alice')[0]!.data as { nested: [{ value: string }] }).nested[0].value).toBe('also-original');
    const replay = await submit(service, 'alice', 'clone-key');
    expect((replay.job.data as { foo: { value: string } }).foo.value).toBe('original');
    expect((replay.job.data as { nested: [{ value: string }] }).nested[0].value).toBe('also-original');
  });

  test('failed outcome settles the state machine without exposing resubmit', async () => {
    const control = new ControlPlane();
    const { hub } = make({ code: 7, stdout: 'provider failed' });
    const service = new EcosystemJobService(control, hub);
    const result = await submit(service, 'alice', 'failed-key');
    expect(result.job).toMatchObject({ status: 'failed', reconcile_required: false, error_code: 'cli_failed' });
    expect(ecosystemJobAllowedActions(normalizeEcosystemJob(result.job))).toEqual({ canReconcile: false, canResubmit: false });
    const events = control.eventsSince('alice', 0).filter((event) => event.event_type === 'ecosystem.job.updated');
    expect(events.map((event) => event.aggregate_revision)).toEqual([1, 2, 3]);
    expect(events.map((event) => (event.data as { status: string }).status)).toEqual(['queued', 'running', 'failed']);
  });

  test('equivalent string-map params with different key order replay the same job', async () => {
    const control = new ControlPlane();
    const { hub, calls } = make({ code: 0, stdout: '{}' });
    const service = new EcosystemJobService(control, hub);
    const first = await service.submitJob('alice', 'ordered-key', { delegator: 'sonora', kind: 'read', params: { title: 'same', query: 'same' } }) as JobResponse;
    const replay = await service.submitJob('alice', 'ordered-key', { delegator: 'sonora', kind: 'read', params: { query: 'same', title: 'same' } }) as JobResponse;
    expect(replay.replayed).toBe(true);
    expect(replay.job.job_ref).toBe(first.job.job_ref);
    expect(calls).toHaveLength(1);
    await expect(service.submitJob('alice', 'ordered-key', { delegator: 'sonora', kind: 'read', params: { query: 'different', title: 'same' } })).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
  });

  test('different payload conflicts without touching downstream and owners are isolated', async () => {
    const control = new ControlPlane();
    const { hub, calls } = make({ code: 0, stdout: '{}' });
    const service = new EcosystemJobService(control, hub);
    const first = await submit(service, 'alice');
    await expect(service.submitJob('alice', 'key', { ...payload, params: { query: 'other' } })).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
    expect(calls).toHaveLength(1);
    expect(() => service.getJob('bob', first.job.job_ref as string)).toThrow(/not found/i);
    expect(service.listJobs('bob')).toEqual([]);
  });

  test('action kind is rejected before the downstream runner starts', async () => {
    const control = new ControlPlane();
    const { hub, calls } = make({ code: 0, stdout: '{}' });
    const service = new EcosystemJobService(control, hub);
    await expect(service.submitJob('alice', 'action-key', { delegator: 'sonora', kind: 'action', params: { plan: 'write' } })).rejects.toMatchObject({ status: 400, code: 'invalid_argument' });
    expect(calls).toHaveLength(0);
    expect(service.listJobs('alice')).toEqual([]);
  });

  test('unknown is reconciled locally without another CLI execution', async () => {
    const control = new ControlPlane();
    const { hub, calls } = make({ code: 0, timed_out: true });
    const service = new EcosystemJobService(control, hub);
    const first = await submit(service, 'alice');
    expect(first.job).toMatchObject({ status: 'unknown', reconcile_required: true });
    const callRef = first.job.call_ref as string;
    expect(ecosystemJobAllowedActions(normalizeEcosystemJob(first.job))).toEqual({ canReconcile: true, canResubmit: false });
    const stillUnknown = await service.reconcileJob('alice', first.job.job_ref as string);
    expect(stillUnknown.resolution).toBe('still_unknown');
    hub.reconcileCall('alice', callRef, 'succeeded');
    const settled = await service.reconcileJob('alice', first.job.job_ref as string);
    expect(settled.job).toMatchObject({ status: 'succeeded', reconcile_required: false });
    expect(calls).toHaveLength(1);
  });

  test('queued subscriber reentry waits on the pre-registered claim and executes once', async () => {
    const control = new ControlPlane();
    let service!: EcosystemJobService;
    let reentry: Promise<Record<string, unknown>> | undefined;
    let queued = true;
    const calls: string[][] = [];
    control.store.subscribers.add((event) => {
      if (queued && event.event_type === 'ecosystem.job.updated' && event.aggregate_revision === 1) {
        queued = false;
        reentry = service.submitJob('alice', 'queued-reentrant-key', payload);
      }
    });
    const hub = new EcosystemDelegatorHub({
      hasCli: () => true,
      runCommand: async (argv) => { calls.push(argv); return { code: 0, stdout: '{}' }; },
    });
    service = new EcosystemJobService(control, hub);
    const first = await service.submitJob('alice', 'queued-reentrant-key', payload) as JobResponse;
    const replay = await reentry! as JobResponse;
    expect(replay.replayed).toBe(true);
    expect(replay.job.job_ref).toBe(first.job.job_ref);
    expect(replay.job.status).toBe(first.job.status);
    expect(calls).toHaveLength(1);
  });

  test('same-key synchronous reentry waits for the claim to settle and executes once', async () => {
    const control = new ControlPlane();
    let service!: EcosystemJobService;
    let reentry: Promise<Record<string, unknown>> | undefined;
    const calls: string[][] = [];
    const hub = new EcosystemDelegatorHub({
      hasCli: () => true,
      runCommand: async (argv) => {
        calls.push(argv);
        reentry = service.submitJob('alice', 'reentrant-key', payload);
        return { code: 0, stdout: '{}' };
      },
    });
    service = new EcosystemJobService(control, hub);
    const first = await service.submitJob('alice', 'reentrant-key', payload) as { job: Record<string, unknown> };
    const replay = await reentry! as { replayed?: boolean; job: Record<string, unknown> };
    // A prior replay implementation returned the mutable running record here;
    // this assertion is the regression guard that proves the claim was awaited.
    expect(replay.replayed).toBe(true);
    expect(replay.job.status).toBe('succeeded');
    expect(replay.job.job_ref).toBe(first.job.job_ref);
    expect(calls).toHaveLength(1);
  });

  test('locked projection removes params, title, references and upstream data', async () => {
    const control = new ControlPlane();
    const { hub } = make({ code: 0, stdout: JSON.stringify({ facts: { artifact_ref: 'uri-token', receipt_ref: 'receipt' } }) });
    const service = new EcosystemJobService(control, hub);
    const first = await submit(service, 'alice');
    control.store.deviceLocked.set('alice', true);
    const locked = service.getJob('alice', first.job.job_ref as string);
    expect(locked).toMatchObject({ job_ref: first.job.job_ref, redacted_preview: '已保护（锁屏）' });
    expect(JSON.stringify(locked)).not.toContain('private title');
    expect(JSON.stringify(locked)).not.toContain('uri-token');
    expect(JSON.stringify(service.listJobs('alice'))).not.toContain('receipt');
  });
});
