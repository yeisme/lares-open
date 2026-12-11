import type { CanonicalResult, CanonicalStatus } from './contracts.js';
import { projectCanonicalResult } from './result.js';

export type HttpRender = {
  status: number;
  headers: Record<string, string>;
  body: CanonicalResult & { result?: CanonicalResult; legacy?: { status: string; outcome: string | null } };
};

/** Transport status is deliberately independent from the canonical payload. */
export function httpStatusForResult(result: CanonicalResult): number {
  if (result.error?.code === 'idempotency_conflict') return 409;
  if ((result.error as { code?: string } | null)?.code === 'revision_conflict') return 409;
  if (result.status === 'accepted' || result.status === 'queued' || result.status === 'running') return 202;
  if (result.status === 'failed' && result.error?.code === 'permission_denied') return 404;
  if (result.status === 'failed' && result.error?.code === 'invalid_params') return 400;
  return 200;
}

/** Map a canonical result to an HTTP response. Legacy fields are additive only. */
export function renderHttpResult(result: CanonicalResult, options: { status?: number; legacy?: boolean; headers?: Record<string, string> } = {}): HttpRender {
  const canonical = projectCanonicalResult(result);
  const body = {
    ...canonical,
    ...(options.legacy === false ? {} : {
      // Compatibility window: old clients can continue reading these fields,
      // while canonical_result remains the single business result.
      result: canonical,
      legacy: { status: canonical.status, outcome: canonical.outcome },
    }),
  } as HttpRender['body'];
  return {
    status: options.status ?? httpStatusForResult(canonical),
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(options.headers ?? {}) },
    body,
  };
}

export type CliRenderMode = 'summary' | 'agent' | 'json' | 'events' | 'explain';

export function cliExitCode(result: CanonicalResult): number {
  if (['accepted', 'queued', 'running', 'succeeded', 'replayed'].includes(result.status)) return 0;
  // Unknown/reconcile is never an execution failure. Keep this check before
  // error-code mapping so an uncertain result can never be hidden as failed.
  if (result.status === 'unknown' || result.status === 'reconcile_required') return 4;
  const code = (result.error as { code?: string } | null)?.code;
  if (code === 'action_not_found' || code === 'unknown') return 4;
  if (code === 'invalid_params') return 2;
  if (code === 'permission_denied' || code === 'approval_denied' || code === 'idempotency_conflict' || code === 'revision_conflict') return 3;
  return 1;
}

function summary(result: CanonicalResult): string {
  const recovery = result.recovery.action ? `; recover with ${result.recovery.action}` : '';
  return `Status: ${result.status}${result.error ? ` (${result.error.code})` : ''}${recovery}`;
}

/** Render all CLI modes from exactly one canonical value; no status query occurs here. */
export function renderCliResult(result: CanonicalResult, mode: CliRenderMode = 'summary'): string {
  const canonical = projectCanonicalResult(result);
  if (mode === 'json') return JSON.stringify(canonical, null, 2);
  if (mode === 'agent') {
    return [
      'schema=assistant.canonical_result.v1',
      `command_ref=${canonical.command_ref}`,
      `action=${canonical.action}`,
      `status=${canonical.status}`,
      `outcome=${canonical.outcome ?? 'null'}`,
      `recovery.kind=${canonical.recovery.kind}`,
      ...(canonical.recovery.action ? [`recovery.action=${canonical.recovery.action}`] : []),
      ...(canonical.error ? [`error.code=${canonical.error.code}`] : []),
    ].join('\n');
  }
  if (mode === 'events') {
    const events: Array<Record<string, unknown>> = [
      { type: 'result', seq: 1, result: canonical },
      { type: 'recovery', seq: 2, recovery: canonical.recovery },
    ];
    return events.map((event) => JSON.stringify(event)).join('\n');
  }
  if (mode === 'explain') {
    return [
      `Conclusion: ${summary(canonical)}`,
      `Evidence: canonical result ${canonical.command_ref}`,
      `Confidence: ${canonical.status === 'unknown' || canonical.status === 'reconcile_required' ? 'low' : 'high'}`,
      'Recommended next step:',
      canonical.recovery.action ?? 'none',
    ].join('\n');
  }
  return summary(canonical);
}

export type McpRender = {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: CanonicalResult;
  isError: boolean;
};

/** MCP business outcomes are structured results, never JSON-RPC errors. */
export function renderMcpResult(result: CanonicalResult): McpRender {
  const canonical = projectCanonicalResult(result);
  return {
    content: [{ type: 'text', text: JSON.stringify(canonical) }],
    structuredContent: canonical,
    // A business failure is still a successful MCP tool invocation.  Only
    // JSON-RPC protocol faults should use an MCP error envelope.
    isError: false,
  };
}

export function recoveryHintForResult(result: CanonicalResult): string | undefined {
  const canonical = projectCanonicalResult(result);
  return canonical.recovery.action ?? (canonical.recovery.kind === 'poll' ? 'application.poll' : undefined);
}

export const canonicalStatusToHttp = (status: CanonicalStatus): number => httpStatusForResult({ ...projectCanonicalResult({
  schema: 'assistant.canonical_result.v1', command_ref: 'cmd', action: 'action', status,
  outcome: status === 'succeeded' ? 'completed' : status === 'failed' ? 'invalid' : status === 'unknown' || status === 'reconcile_required' ? 'uncertain' : 'accepted',
  resource: null, receipt_ref: null, events: null, error: null, recovery: { kind: 'none' }, replayed: status === 'replayed', accepted_at: new Date(0).toISOString(),
}) });
