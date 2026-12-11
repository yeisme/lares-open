import { isSensitivePathDenied } from '../../../packages/contracts/src/assets-hub.js';
import { stripSecretText } from '../import/secrets.js';
import { ControlPlaneApiError } from '../errors.js';

export type DlpMode = 'count_only' | 'redacted_summary' | 'scoped_full';

export function parseDlpMode(raw: unknown): DlpMode {
  if (raw === 'count_only' || raw === 'redacted_summary' || raw === 'scoped_full') return raw;
  throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid dlp_mode.');
}

// Select only the caller-designated message fields. Scrub before truncating, so
// a truncated token or multiline private key cannot evade the redactor.
export function outboundText(mode: DlpMode, locked: boolean, count: string, summary: unknown, full?: unknown): string {
  if (locked || (mode !== 'scoped_full' && mode !== 'redacted_summary')) return count;
  const candidate = mode === 'scoped_full' && typeof full === 'string' ? full : summary;
  if (typeof candidate !== 'string' || !candidate.trim()) return count;
  const text = stripSecretText(candidate).text
    .replace(/(?:["']?[\w.-]*(?:secret|password|passwd|token|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '[redacted]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
    .replace(/(?:\+?\d[\s().-]*){7,}\d/g, '[redacted]')
    .replace(/[^\s"'<>]+/g, word => {
      let path = word;
      try { path = decodeURIComponent(word); } catch { /* check the literal path */ }
      return isSensitivePathDenied(path.replace(/[),.;:!?\]]+$/, '')) || /(?:^|[\\/=:([{])\.(?:env[^\s/]*|ssh(?:[\\/]|$))|\.(?:pem|key)\b/i.test(path) ? '[redacted]' : word;
    });
  return text.slice(0, mode === 'redacted_summary' ? 240 : 4000);
}

export function retryAfterMs(headers: Headers, now = Date.now()) {
  const raw = headers.get('retry-after')?.trim();
  const ms = raw && /^\d+(?:\.\d+)?$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw || '') - now;
  return Math.max(1000, Number.isFinite(ms) ? Math.min(ms, Number.MAX_SAFE_INTEGER - now) : 60_000);
}

export function rateLimited(ms: number) {
  return new ControlPlaneApiError(429, 'rate_limited', 'Connector rate limit is active.', true, 'wait_retry', undefined, { retry_after_ms: Math.max(1000, ms) });
}

export function checkProviderResponse(res: Response, sideEffect = true) {
  if (res.status === 429) throw rateLimited(retryAfterMs(res.headers));
  if (res.status === 401 || res.status === 403) throw new ControlPlaneApiError(502, 'unauthorized', 'Provider authorization failed.');
  if (res.status >= 500 && sideEffect) throw new ControlPlaneApiError(409, 'reconcile_required', 'Delivery outcome is unknown.');
}

export function transportFailure(error: unknown, sideEffect: boolean) {
  if (error instanceof ControlPlaneApiError) return error;
  if (error instanceof Error && error.message === 'blocked_target') return new ControlPlaneApiError(400, 'blocked_target', 'Egress target is blocked.');
  if (!sideEffect || (error instanceof Error && error.message === 'dns_lookup_failed')) return new ControlPlaneApiError(502, 'network_unreachable', 'Provider is unreachable.');
  return new ControlPlaneApiError(409, 'reconcile_required', 'Delivery outcome is unknown.');
}
