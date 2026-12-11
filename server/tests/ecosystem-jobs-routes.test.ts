import { describe, expect, test } from 'bun:test';
import { ControlPlane } from '../src/core.js';
import { EcosystemDelegatorHub } from '../src/ecosystem/index.js';
import { dispatchEcosystemJobRoutes } from '../src/ecosystem-jobs/index.js';

const request = (method: string, path: string, owner: string, body?: unknown, accept = 'application/json', idempotencyKey = 'route-key') => new Request(`http://localhost${path}`, {
  method,
  headers: { Accept: accept, 'X-User-Ref': owner, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method === 'POST' ? { 'Idempotency-Key': idempotencyKey } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

describe('ecosystem job HTTP routes', () => {
  test('event cursor validation fails closed consistently for JSON and SSE requests', async () => {
    const control = new ControlPlane();
    for (const accept of ['application/json', 'text/event-stream']) {
      const invalid = await dispatchEcosystemJobRoutes(
        request('GET', '/v1/ecosystem/jobs/events?cursor=1.5', 'alice', undefined, accept),
        new URL('http://localhost/v1/ecosystem/jobs/events?cursor=1.5'),
        'alice',
        control,
      );
      expect(invalid?.status).toBe(400);
      expect(await invalid!.json()).toMatchObject({ error: 'invalid_cursor', code: 'invalid_cursor' });

      const tooLarge = await dispatchEcosystemJobRoutes(
        request('GET', '/v1/ecosystem/jobs/events?cursor=1', 'alice', undefined, accept),
        new URL('http://localhost/v1/ecosystem/jobs/events?cursor=1'),
        'alice',
        control,
      );
      expect(tooLarge?.status).toBe(410);
      expect(await tooLarge!.json()).toMatchObject({ error: 'cursor_expired', code: 'cursor_expired' });
    }
  });

  test('history SSE preserves each projected status/revision snapshot', async () => {
    const control = new ControlPlane();
    const hub = new EcosystemDelegatorHub({ hasCli: () => true, runCommand: async () => ({ code: 0, stdout: '{}' }) });
    (control.office as { ecosystem: EcosystemDelegatorHub }).ecosystem = hub;
    const created = await dispatchEcosystemJobRoutes(request('POST', '/v1/ecosystem/jobs', 'alice', { delegator: 'sonora', kind: 'read', params: { query: 'history' } }), new URL('http://localhost/v1/ecosystem/jobs'), 'alice', control);
    expect(created?.status).toBe(201);
    const response = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs/events?cursor=0', 'alice'), new URL('http://localhost/v1/ecosystem/jobs/events?cursor=0'), 'alice', control);
    const body = await response!.json() as { events: Array<{ aggregate_revision: number; correlation: Record<string, string>; data: { status: string; revision: number } }> };
    expect(body.events.map((event) => event.data.status)).toEqual(['queued', 'running', 'succeeded']);
    expect(body.events.every((event) => !('owner_ref' in event.correlation))).toBe(true);
    for (const event of body.events) expect(event.aggregate_revision).toBe(event.data.revision);
  });

  test('SSE replay and registration gap emit each revision once in cursor order', async () => {
    const control = new ControlPlane();
    const hub = new EcosystemDelegatorHub({ hasCli: () => true, runCommand: async () => ({ code: 0, stdout: '{}' }) });
    (control.office as { ecosystem: EcosystemDelegatorHub }).ecosystem = hub;
    const path = '/v1/ecosystem/jobs';
    await dispatchEcosystemJobRoutes(request('POST', path, 'alice', { delegator: 'sonora', kind: 'read', params: { query: 'sse-gap' } }), new URL(`http://localhost${path}`), 'alice', control);
    const originalEventsSince = control.eventsSince.bind(control);
    let reads = 0;
    control.eventsSince = ((owner: string, cursor: number) => {
      const events = originalEventsSince(owner, cursor);
      reads += 1;
      if (reads === 1) {
        control.store.emit('ecosystem.job.updated', 'gap', { owner_ref: owner, job_ref: 'gap' }, { schema: 'assistant.ecosystem_job.v1', job_ref: 'gap', status: 'queued', revision: 1 }, 1);
      }
      return events;
    }) as typeof control.eventsSince;
    const response = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs/events?cursor=0', 'alice', undefined, 'text/event-stream'), new URL('http://localhost/v1/ecosystem/jobs/events?cursor=0'), 'alice', control);
    const reader = response!.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (let i = 0; i < 10; i += 1) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value!, { stream: true });
      if (reads > 1 && text.includes('"job_ref":"gap"')) break;
    }
    await reader.cancel();
    text += decoder.decode();
    const frames = text.split('\n\n').filter((frame) => frame.includes('data: ')).map((frame) => JSON.parse(frame.split('data: ')[1]!.split('\n')[0]!) as { cursor: string; aggregate_revision: number; data: { revision: number } });
    const keys = frames.map((event) => `${event.cursor}:${event.aggregate_revision}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(frames.map((event) => event.aggregate_revision)).toEqual([...frames].sort((a, b) => Number(a.cursor) - Number(b.cursor)).map((event) => event.aggregate_revision));
    expect(frames.every((event) => event.aggregate_revision === event.data.revision)).toBe(true);
  });

  test('routes replay reordered params and reconcile unknown without another runner call', async () => {
    const control = new ControlPlane();
    let calls = 0;
    const hub = new EcosystemDelegatorHub({ hasCli: () => true, runCommand: async () => { calls += 1; return { code: 0, stdout: '', timed_out: true }; } });
    (control.office as { ecosystem: EcosystemDelegatorHub }).ecosystem = hub;
    const path = '/v1/ecosystem/jobs';
    const body = { delegator: 'sonora', kind: 'read', params: { title: 'same', query: 'same' } };
    const first = await dispatchEcosystemJobRoutes(request('POST', path, 'alice', body, 'application/json', 'replay-key'), new URL(`http://localhost${path}`), 'alice', control);
    const firstBody = await first!.json() as { job: { job_ref: string; status: string } };
    expect(firstBody.job.status).toBe('unknown');
    const replay = await dispatchEcosystemJobRoutes(request('POST', path, 'alice', { ...body, params: { query: 'same', title: 'same' } }, 'application/json', 'replay-key'), new URL(`http://localhost${path}`), 'alice', control);
    const replayBody = await replay!.json() as { replayed: boolean; job: { status: string; job_ref: string } };
    expect(replayBody.replayed).toBe(true);
    expect(replayBody.job.status).toBe('unknown');
    expect(replayBody.job.job_ref).toBe(firstBody.job.job_ref);
    expect(calls).toBe(1);
    await expect(dispatchEcosystemJobRoutes(request('POST', path, 'alice', { ...body, params: { query: 'different', title: 'same' } }, 'application/json', 'replay-key'), new URL(`http://localhost${path}`), 'alice', control)).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
    const reconciled = await dispatchEcosystemJobRoutes(request('POST', `${path}/${firstBody.job.job_ref}/reconcile`, 'alice', { resolution: 'denied' }, 'application/json', 'reconcile-key'), new URL(`http://localhost${path}/${firstBody.job.job_ref}/reconcile`), 'alice', control);
    expect((await reconciled!.json() as { job: { status: string } }).job.status).toBe('failed');
    expect(calls).toBe(1);
  });

  test('same-key concurrent POST requests execute the downstream runner once', async () => {
    const control = new ControlPlane();
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const calls: string[][] = [];
    const hub = new EcosystemDelegatorHub({ hasCli: () => true, runCommand: async (argv) => { calls.push(argv); started(); await gate; return { code: 0, stdout: '{}' }; } });
    (control.office as { ecosystem: EcosystemDelegatorHub }).ecosystem = hub;
    const path = '/v1/ecosystem/jobs';
    const first = dispatchEcosystemJobRoutes(request('POST', path, 'alice', { delegator: 'sonora', kind: 'read', params: { query: 'concurrent' } }), new URL(`http://localhost${path}`), 'alice', control);
    await entered;
    const second = dispatchEcosystemJobRoutes(request('POST', path, 'alice', { delegator: 'sonora', kind: 'read', params: { query: 'concurrent' } }), new URL(`http://localhost${path}`), 'alice', control);
    release();
    const responses = await Promise.all([first, second]);
    expect(responses.map((response) => response?.status).sort()).toEqual([200, 201]);
    expect(calls).toHaveLength(1);
  });

  test('rejects action, isolates owners, and redacts list/detail/SSE while locked', async () => {
    const control = new ControlPlane();
    const calls: string[][] = [];
    const hub = new EcosystemDelegatorHub({ hasCli: () => true, runCommand: async (argv) => { calls.push(argv); return { code: 0, stdout: JSON.stringify({ facts: { artifact_ref: 'uri-token', receipt_ref: 'receipt-token' } }) }; } });
    (control.office as { ecosystem: EcosystemDelegatorHub }).ecosystem = hub;
    const created = await dispatchEcosystemJobRoutes(request('POST', '/v1/ecosystem/jobs', 'alice', { delegator: 'sonora', kind: 'read', params: { query: 'private title', title: 'private title' } }), new URL('http://localhost/v1/ecosystem/jobs'), 'alice', control);
    expect(created?.status).toBe(201);
    const createdBody = await created!.json() as { job: { job_ref: string } };
    expect(calls).toHaveLength(1);
    const ref = createdBody.job.job_ref;
    await expect(dispatchEcosystemJobRoutes(request('GET', `/v1/ecosystem/jobs/${ref}`, 'bob'), new URL(`http://localhost/v1/ecosystem/jobs/${ref}`), 'bob', control)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    const foreignList = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs', 'bob'), new URL('http://localhost/v1/ecosystem/jobs'), 'bob', control);
    expect(await foreignList!.json()).toEqual({ schema: 'assistant.ecosystem_job_list.v1', jobs: [] });
    const foreignEvents = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs/events?cursor=0', 'bob'), new URL('http://localhost/v1/ecosystem/jobs/events?cursor=0'), 'bob', control);
    expect(await foreignEvents!.json()).toEqual({ events: [] });
    await expect(dispatchEcosystemJobRoutes(request('POST', `/v1/ecosystem/jobs/${ref}/reconcile`, 'bob', { resolution: 'succeeded' }), new URL(`http://localhost/v1/ecosystem/jobs/${ref}/reconcile`), 'bob', control)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    await expect(dispatchEcosystemJobRoutes(request('POST', '/v1/ecosystem/jobs', 'alice', { delegator: 'sonora', kind: 'action', params: { plan: 'write' } }), new URL('http://localhost/v1/ecosystem/jobs'), 'alice', control)).rejects.toMatchObject({ status: 400, code: 'invalid_argument' });
    expect(calls).toHaveLength(1);
    control.store.deviceLocked.set('alice', true);
    const list = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs', 'alice'), new URL('http://localhost/v1/ecosystem/jobs'), 'alice', control);
    const listBody = await list!.json() as { jobs: unknown[] };
    expect(JSON.stringify(listBody)).not.toContain('private title');
    expect(JSON.stringify(listBody)).not.toContain('uri-token');
    const lockedHistory = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs/events?cursor=0', 'alice'), new URL('http://localhost/v1/ecosystem/jobs/events?cursor=0'), 'alice', control);
    const lockedEvents = await lockedHistory!.json() as { events: Array<{ data: Record<string, unknown> }> };
    expect(lockedEvents.events).toHaveLength(3);
    for (const event of lockedEvents.events) {
      expect(event.data).not.toHaveProperty('query');
      expect(event.data).not.toHaveProperty('title');
      expect(event.data).not.toHaveProperty('artifact_ref');
      expect(event.data).not.toHaveProperty('receipt_ref');
      expect(event.data).not.toHaveProperty('call_ref');
      expect(event.data).not.toHaveProperty('data');
    }
    const stream = await dispatchEcosystemJobRoutes(request('GET', '/v1/ecosystem/jobs/events?cursor=0', 'alice', undefined, 'text/event-stream'), new URL('http://localhost/v1/ecosystem/jobs/events?cursor=0'), 'alice', control);
    const chunk = await stream!.body!.getReader().read();
    expect(new TextDecoder().decode(chunk.value)).toContain('ecosystem.job.updated');
    expect(new TextDecoder().decode(chunk.value)).not.toContain('private title');
  });
});
