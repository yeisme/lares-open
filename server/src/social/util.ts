import { createHash } from 'node:crypto';
import { ControlPlaneApiError } from '../errors.js';

export const SOCIAL_SCHEMA = 'assistant.social_workos.v2';

export function invalid(message: string, details?: Record<string, unknown>): ControlPlaneApiError {
  return new ControlPlaneApiError(400, 'invalid_argument', message, false, 'fix_request', undefined, details);
}
export function notFound(what: string, ref: string): ControlPlaneApiError {
  return new ControlPlaneApiError(404, 'not_found', `${what} not found: ${ref}`, false, 'inspect_status');
}
export function conflict(code: string, message: string, details?: Record<string, unknown>): ControlPlaneApiError {
  return new ControlPlaneApiError(409, code, message, false, 'inspect_status', undefined, details);
}
export function locked423(message: string): ControlPlaneApiError {
  return new ControlPlaneApiError(423, 'device_locked', message, false, 'unlock_device');
}

export const SECRET_RE = /sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{12,}|\bBearer\s+[A-Za-z0-9._-]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;

export function hasSecret(value: unknown): boolean {
  if (typeof value === 'string') return SECRET_RE.test(value);
  if (Array.isArray(value)) return value.some(hasSecret);
  if (value && typeof value === 'object') return Object.values(value as object).some(hasSecret);
  return false;
}
export function stripSecrets(text: string): string {
  return text.replace(new RegExp(SECRET_RE.source, 'g'), '[redacted]');
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
export function sha256(value: unknown): string {
  return `sha256:${createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex')}`;
}

export function clamp(n: unknown, lo: number, hi: number, dflt: number): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : dflt;
  return Math.min(hi, Math.max(lo, v));
}
export function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
  throw invalid(`Unknown value for ${field}`, { field, allowed });
}
export function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
export function str(v: unknown, field: string, max: number, required = true): string {
  if (v === undefined || v === null || v === '') {
    if (required) throw invalid(`${field} is required`, { field });
    return '';
  }
  if (typeof v !== 'string' || v.length > max) throw invalid(`${field} must be a string of at most ${max} chars`, { field });
  return v;
}
export function rid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
}
export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';
}
export function etagOf(revision: number): string {
  return `"r${revision}"`;
}
export function checkIfMatch(ifMatch: string | undefined, revision: number): void {
  if (!ifMatch) throw new ControlPlaneApiError(428, 'precondition_required', 'If-Match header is required.', false, 'fetch_then_retry');
  if (ifMatch !== etagOf(revision) && ifMatch !== '*') {
    throw new ControlPlaneApiError(412, 'precondition_failed', 'Resource changed; refetch and retry.', false, 'fetch_then_retry', undefined, { current_etag: etagOf(revision) });
  }
}
export const REDACTED = '已保护（锁屏）';
