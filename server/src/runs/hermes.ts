import { id } from '../shared/primitives.js';
import type { RunStatus } from './types.js';

export interface HermesAdapter {
  createRun(input: { sessionRef: string; inputRef: string; idempotencyKey: string; role: string }): Promise<
    { kind: 'accepted'; hermesRunId: string } | { kind: 'unknown'; hermesRunId: string } | { kind: 'permission_denied' }
  >;
  reconcile(id: string): Promise<RunStatus>;
  stop(id: string): Promise<RunStatus>;
}

export class FakeHermesAdapter implements HermesAdapter {
  mode: 'accepted'|'unknown'|'permission_denied' = 'accepted';
  private statuses = new Map<string, RunStatus>();
  async createRun(_input: { sessionRef: string; inputRef: string; idempotencyKey: string; role: string }) {
    if (this.mode === 'unknown') {
      const runId = id('hermes');
      this.statuses.set(runId, 'unknown');
      return { kind: 'unknown', hermesRunId: runId } as const;
    }
    if (this.mode === 'permission_denied') return { kind: 'permission_denied' } as const;
    const runId = id('hermes');
    this.statuses.set(runId, 'running');
    return { kind: 'accepted', hermesRunId: runId } as const;
  }
  async reconcile(runId: string): Promise<RunStatus> {
    const current = this.statuses.get(runId);
    if (current === 'running' || current === 'unknown' || current === undefined) {
      this.statuses.set(runId, 'completed');
      return 'completed';
    }
    return current ?? 'unknown';
  }
  async stop(runId: string): Promise<RunStatus> {
    this.statuses.set(runId, 'cancelled');
    return 'cancelled';
  }
}

export class HermesRunsHttpAdapter implements HermesAdapter {
  constructor(
    private readonly baseUrl = process.env.HERMES_URL ?? 'http://127.0.0.1:8642',
    private readonly apiKey = process.env.HERMES_API_KEY,
  ) {}
  private headers(idempotencyKey?: string) {
    return {
      'content-type': 'application/json',
      ...(this.apiKey ? { authorization: 'Bearer ' + this.apiKey } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    };
  }
  async createRun(input: { sessionRef: string; inputRef: string; idempotencyKey: string; role: string }) {
    if (!this.apiKey) return { kind: 'unknown', hermesRunId: 'unconfigured' } as const;
    try {
      const response = await fetch(this.baseUrl.replace(/\/$/, '') + '/v1/runs', {
        method: 'POST',
        headers: this.headers(input.idempotencyKey),
        body: JSON.stringify({
          input: 'sealed:' + input.inputRef,
          session_id: input.sessionRef,
          instructions: 'role:' + input.role,
        }),
      });
      if (response.status === 409) return { kind: 'permission_denied' } as const;
      if (!response.ok) return { kind: 'unknown', hermesRunId: 'http-' + response.status } as const;
      const body = (await response.json()) as { run_id?: string };
      return body.run_id
        ? ({ kind: 'accepted', hermesRunId: body.run_id } as const)
        : ({ kind: 'unknown', hermesRunId: 'missing-run-id' } as const);
    } catch {
      return { kind: 'unknown', hermesRunId: 'transport-unknown' } as const;
    }
  }
  async reconcile(runId: string): Promise<RunStatus> {
    if (!this.apiKey) return 'reconcile_required';
    try {
      const response = await fetch(this.baseUrl.replace(/\/$/, '') + '/v1/runs/' + encodeURIComponent(runId), {
        headers: this.headers(),
      });
      if (!response.ok) return 'reconcile_required';
      const body = (await response.json()) as { status?: string };
      return ['completed', 'failed', 'cancelled', 'running', 'waiting_approval'].includes(body.status ?? '')
        ? (body.status as RunStatus)
        : 'reconcile_required';
    } catch {
      return 'reconcile_required';
    }
  }
  async stop(runId: string): Promise<RunStatus> {
    if (!this.apiKey) return 'reconcile_required';
    try {
      const response = await fetch(
        this.baseUrl.replace(/\/$/, '') + '/v1/runs/' + encodeURIComponent(runId) + '/stop',
        { method: 'POST', headers: this.headers() },
      );
      if (!response.ok) return 'reconcile_required';
      const body = (await response.json()) as { status?: string };
      return body.status === 'cancelled' ? 'cancelled' : 'reconcile_required';
    } catch {
      return 'reconcile_required';
    }
  }
}
