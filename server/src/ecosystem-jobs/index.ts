import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';
import { EcosystemDelegatorHub, type DelegationResult } from '../ecosystem/index.js';
import type { ControlPlane } from '../core.js';

type Params = Record<string, string>;
type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'unknown';
interface JobRecord {
  ref: string;
  owner_ref: string;
  schema: 'assistant.ecosystem_job.v1';
  job_ref: string;
  /** Internal idempotency metadata; never included in HTTP or SSE projections. */
  idempotency_scope: string;
  payload_digest: string;
  delegator: 'sonora';
  kind: 'read';
  params: Params;
  status: JobStatus;
  reconcile_required: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
  artifact_ref?: string;
  receipt_ref?: string;
  call_ref?: string;
  data?: Record<string, unknown>;
  error_code?: string;
  title?: string;
  query?: string;
}

interface Claim { digest: string; promise: Promise<Record<string, unknown>> }
const serviceByControl = new WeakMap<ControlPlane, EcosystemJobService>();
const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const now = () => new Date().toISOString();

/** Canonical representation for the string-map params accepted by ecosystem jobs. */
function canonicalParams(params: Params): string {
  return `{${Object.keys(params).sort().map((key) => `${JSON.stringify(key)}:${JSON.stringify(params[key])}`).join(',')}}`;
}
const ref = () => `ejob_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

function isParams(value: unknown): value is Params {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((v) => typeof v === 'string');
}

export class EcosystemJobService {
  private readonly claims = new Map<string, Claim>();
  private readonly records = new Map<string, JobRecord>();
  private readonly idem = new Map<string, { digest: string; jobRef: string }>();
  private readonly hub: EcosystemDelegatorHub;
  now = now;

  constructor(private readonly control: ControlPlane, hub?: EcosystemDelegatorHub) {
    this.hub = hub ?? control.office.ecosystem;
  }

  private key(owner: string, jobRef: string): string { return `${owner}:${jobRef}`; }
  private scope(owner: string, idem: string): string { return `${owner}:ecosystem_job:${idem}`; }
  private get(owner: string, jobRef: string): JobRecord | undefined {
    const item = this.records.get(this.key(owner, jobRef));
    return item && item.owner_ref === owner ? item : undefined;
  }
  private project(owner: string, item: JobRecord): Record<string, unknown> {
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    if (locked) {
      return {
        schema: item.schema, job_ref: item.job_ref, delegator: item.delegator, kind: item.kind,
        status: item.status, reconcile_required: item.reconcile_required, revision: item.revision,
        created_at: item.created_at, updated_at: item.updated_at, redacted_preview: '已保护（锁屏）',
      };
    }
    const {
      owner_ref: _owner,
      ref: _ref,
      idempotency_scope: _scope,
      payload_digest: _digest,
      params,
      ...safe
    } = item;
    // Public projections must be detached all the way through: downstream
    // results can contain nested objects in `data`, and callers are allowed to
    // mutate the returned snapshot without mutating the internal JobRecord.
    return structuredClone({ ...safe, params: { ...params } });
  }
  projectJob(owner: string, item: JobRecord): Record<string, unknown> { return this.project(owner, item); }
  listJobs(owner: string): Record<string, unknown>[] {
    return [...this.records.values()].filter((item) => item.owner_ref === owner).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((item) => this.project(owner, item));
  }
  getJob(owner: string, jobRef: string): Record<string, unknown> {
    const item = this.get(owner, jobRef);
    if (!item) throw new ControlPlaneApiError(404, 'not_found', 'Ecosystem job not found.');
    return this.project(owner, item);
  }
  emitJobEvent(owner: string, item: JobRecord): void {
    // Store the projected snapshot, rather than the mutable job record. History must
    // retain the status/revision that existed when each event was emitted.
    const projected = structuredClone(this.project(owner, item));
    this.control.store.emit('ecosystem.job.updated', item.job_ref, { owner_ref: owner, job_ref: item.job_ref }, projected, item.revision);
  }

  private applyResult(item: JobRecord, result: DelegationResult): void {
    if (result.status === 'succeeded') {
      item.status = 'succeeded'; item.reconcile_required = false;
      if (result.artifact_ref) item.artifact_ref = result.artifact_ref;
      if (result.receipt_ref) item.receipt_ref = result.receipt_ref;
      if (result.data) item.data = result.data;
      return;
    }
    if (result.status === 'unknown') {
      item.status = 'unknown'; item.reconcile_required = true; item.call_ref = result.call_ref;
      return;
    }
    item.status = 'failed'; item.reconcile_required = false; item.error_code = result.reason === 'cli_not_installed' ? 'cli_unavailable' : result.reason ?? 'cli_failed';
  }

  async submitJob(owner: string, idempotencyKey: string | undefined, raw: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (this.control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before submitting an ecosystem job.', false, 'unlock_device');
    if (!idempotencyKey) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'Ecosystem jobs require an Idempotency-Key.');
    if (raw.delegator !== 'sonora' || raw.kind !== 'read' || raw.confirmation !== undefined) throw new ControlPlaneApiError(400, 'invalid_argument', 'Only Sonora read jobs are enabled.');
    const params = raw.params === undefined ? {} : raw.params;
    if (!isParams(params)) throw new ControlPlaneApiError(400, 'invalid_argument', 'params must be a string map.');
    const digest = sha256(`{"delegator":"sonora","kind":"read","params":${canonicalParams(params)}}`);
    const scope = this.scope(owner, idempotencyKey);
    const prior = this.idem.get(scope);
    if (prior) {
      if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different ecosystem job payload.');
      const existing = this.get(owner, prior.jobRef);
      if (!existing) throw new ControlPlaneApiError(404, 'not_found', 'Ecosystem job not found.');
      return { replayed: true, job: this.project(owner, existing) };
    }
    const pending = this.claims.get(scope);
    if (pending) {
      if (pending.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Same Idempotency-Key used with a different ecosystem job payload.');
      const result = await pending.promise;
      return { replayed: true, ...(result as { job: Record<string, unknown> }) };
    }
    const jobRef = ref();
    const created = this.now();
    const item: JobRecord = { ref: jobRef, owner_ref: owner, schema: 'assistant.ecosystem_job.v1', job_ref: jobRef, idempotency_scope: scope, payload_digest: digest, delegator: 'sonora', kind: 'read', params: { ...params }, status: 'queued', reconcile_required: false, revision: 1, created_at: created, updated_at: created, ...(typeof params.title === 'string' ? { title: params.title } : {}), ...(typeof params.query === 'string' ? { query: params.query } : {}) };
    this.records.set(this.key(owner, jobRef), item);
    let resolve!: (result: Record<string, unknown>) => void;
    let reject!: (error: unknown) => void;
    const execution = new Promise<Record<string, unknown>>((res, rej) => { resolve = res; reject = rej; });
    this.claims.set(scope, { digest, promise: execution });
    execution.then(() => { if (this.claims.get(scope)?.promise === execution) this.claims.delete(scope); }, () => { if (this.claims.get(scope)?.promise === execution) this.claims.delete(scope); });
    // Register the claim before publishing queued: subscribers can synchronously
    // re-enter submitJob and must wait for this execution instead of duplicating it.
    try {
      this.emitJobEvent(owner, item);
    } catch (error) {
      this.records.delete(this.key(owner, jobRef));
      if (this.claims.get(scope)?.promise === execution) this.claims.delete(scope);
      reject(error);
      return await execution;
    }
    void (async () => {
      try {
        item.status = 'running'; item.revision += 1; item.updated_at = this.now(); this.emitJobEvent(owner, item);
        const outcome = await this.hub.delegateSonora(owner, { kind: 'read', params });
        this.applyResult(item, outcome); item.revision += 1; item.updated_at = this.now(); this.emitJobEvent(owner, item);
        const projected = this.project(owner, item);
        // Persist the replay only after the downstream result has settled. This
        // keeps synchronous re-entry on the in-flight claim instead of exposing
        // a mutable running snapshot, while making succeeded/failed/unknown
        // outcomes durable for later replays.
        this.idem.set(scope, { digest, jobRef });
        resolve({ job: projected });
      } catch (error) {
        // Match the office bridge's semantics: thrown execution errors are not
        // durable idempotency results. Drop the transient record so a retry
        // cannot be trapped behind an orphaned job; the claim's rejection
        // handler below still releases the in-flight key.
        this.records.delete(this.key(owner, jobRef));
        reject(error);
      }
    })();
    const result = await execution;
    return { replayed: false, ...result };
  }

  async reconcileJob(owner: string, jobRef: string, resolved?: 'succeeded' | 'denied'): Promise<Record<string, unknown>> {
    if (this.control.store.deviceLocked.get(owner)) throw new ControlPlaneApiError(423, 'device_locked', 'Device is locked; unlock before reconciling an ecosystem job.', false, 'unlock_device');
    const item = this.get(owner, jobRef);
    if (!item) throw new ControlPlaneApiError(404, 'not_found', 'Ecosystem job not found.');
    if (!item.reconcile_required && item.status !== 'unknown') return { reconciled: false, resolution: 'already_settled', job: this.project(owner, item) };
    if (!item.call_ref) return { reconciled: false, resolution: 'still_unknown', job: this.project(owner, item) };
    const status = this.hub.callStatus(owner, item.call_ref);
    if (!status) throw new ControlPlaneApiError(404, 'not_found', 'Ecosystem job call not found.');
    if (status.status === 'unknown' && !resolved) return { reconciled: false, resolution: 'still_unknown', job: this.project(owner, item) };
    const result = this.hub.reconcileCall(owner, item.call_ref, resolved ?? (status.status === 'succeeded' ? 'succeeded' : 'denied'));
    if (result) this.applyResult(item, result);
    item.reconcile_required = item.status === 'unknown'; item.revision += 1; item.updated_at = this.now(); this.emitJobEvent(owner, item);
    return { reconciled: true, resolution: item.status === 'succeeded' ? 'settled_succeeded' : 'settled_failed', job: this.project(owner, item) };
  }
}

export function ecosystemJobServiceFor(control: ControlPlane): EcosystemJobService {
  let service = serviceByControl.get(control);
  if (!service) { service = new EcosystemJobService(control); serviceByControl.set(control, service); }
  return service;
}

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, x-user-ref, idempotency-key' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: CORS });

export async function dispatchEcosystemJobRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  if (!url.pathname.startsWith('/v1/ecosystem/jobs')) return undefined;
  const svc = ecosystemJobServiceFor(control);
  const method = request.method.toUpperCase();
  const ownedEvent = (event: import('../core.js').Event) => {
    if (event.event_type !== 'ecosystem.job.updated' || event.correlation.owner_ref !== owner) return undefined;
    // event.data is an immutable projected snapshot captured by emitJobEvent.
    // Never read the current job here: doing so turns every historical event into
    // the latest state. Re-project only for a currently locked device so an event
    // emitted while unlocked cannot disclose protected fields after lock.
    const { owner_ref: _owner, ...publicCorrelation } = event.correlation;
    if (control.store.deviceLocked.get(owner)) {
      const snapshot = event.data;
      return {
        ...event,
        correlation: publicCorrelation,
        data: {
          schema: snapshot.schema,
          job_ref: snapshot.job_ref,
          delegator: snapshot.delegator,
          kind: snapshot.kind,
          status: snapshot.status,
          reconcile_required: snapshot.reconcile_required,
          revision: snapshot.revision,
          created_at: snapshot.created_at,
          updated_at: snapshot.updated_at,
          redacted_preview: '已保护（锁屏）',
        },
      };
    }
    return { ...event, correlation: publicCorrelation, data: structuredClone(event.data) };
  };
  if (method !== 'GET' && control.store.killSwitches.writer) throw new ControlPlaneApiError(503, 'writer_unavailable', 'Writer kill-switch is active.');
  if (url.pathname === '/v1/ecosystem/jobs' && method === 'GET') return json({ schema: 'assistant.ecosystem_job_list.v1', jobs: svc.listJobs(owner) });
  if (url.pathname === '/v1/ecosystem/jobs/events' && method === 'GET') {
    const rawCursor = url.searchParams.get('cursor') ?? '0';
    const parsedCursor = Number(rawCursor);
    const validCursor = rawCursor.trim() !== ''
      && Number.isFinite(parsedCursor)
      && Number.isInteger(parsedCursor)
      && parsedCursor >= 0;
    if (!validCursor) return json({ error: 'invalid_cursor', code: 'invalid_cursor', message: 'Event cursor must be a non-negative integer.', retryable: false }, 400);
    if (parsedCursor > control.store.events.length) return json({ error: 'cursor_expired', code: 'cursor_expired', message: 'Event cursor has expired; fetch a fresh ecosystem job snapshot.', retryable: false, recovery: 'fetch_snapshot' }, 410);
    if (!request.headers.get('accept')?.includes('text/event-stream')) return json({ events: control.eventsSince(owner, parsedCursor).map(ownedEvent).filter((event): event is import('../core.js').Event => Boolean(event)) });
    const cursor = parsedCursor;
    let listener: ((event: import('../core.js').Event) => void) | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        const seen = new Set<string>();
        const send = (event: import('../core.js').Event) => {
          const key = `${event.cursor}:${event.event_id}:${event.aggregate_revision}`;
          if (seen.has(key)) return;
          seen.add(key);
          controller.enqueue(encoder.encode(`id: ${event.cursor}\ndata: ${JSON.stringify(event)}\n\n`));
        };
        // Replay first, then subscribe, and replay the bounded registration gap.
        // The cursor/event/revision key makes overlap between both passes harmless.
        for (const event of control.eventsSince(owner, cursor).map(ownedEvent).filter((entry): entry is import('../core.js').Event => Boolean(entry))) send(event);
        listener = (event) => {
          const projected = ownedEvent(event);
          if (projected) send(projected);
        };
        control.store.subscribers.add(listener);
        for (const event of control.eventsSince(owner, cursor).map(ownedEvent).filter((entry): entry is import('../core.js').Event => Boolean(entry))) send(event);
        heartbeat = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), 15_000);
      },
      cancel() { if (listener) control.store.subscribers.delete(listener); if (heartbeat) clearInterval(heartbeat); },
    });
    return new Response(stream, { status: 200, headers: { ...CORS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' } });
  }
  if (url.pathname === '/v1/ecosystem/jobs' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    const out = await svc.submitJob(owner, request.headers.get('idempotency-key') ?? undefined, raw);
    return json(out, out.replayed ? 200 : 201);
  }
  const reconcile = url.pathname.match(/^\/v1\/ecosystem\/jobs\/([^/]+)\/reconcile$/);
  if (reconcile && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const requested = body && typeof body === 'object' && (body as Record<string, unknown>).resolution;
    const resolved = requested === 'succeeded' || requested === 'denied' ? requested : undefined;
    return json(await svc.reconcileJob(owner, decodeURIComponent(reconcile[1]!), resolved));
  }
  const detail = url.pathname.match(/^\/v1\/ecosystem\/jobs\/([^/]+)$/);
  if (detail && method === 'GET') return json({ job: svc.getJob(owner, decodeURIComponent(detail[1]!)) });
  return undefined;
}
