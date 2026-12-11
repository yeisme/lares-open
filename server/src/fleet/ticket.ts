/**
 * Short-lived, single-use tickets for fleet terminal WebSockets, TCP forward WebSockets,
 * and origin-isolated preview cookie exchange.
 *
 * Browsers cannot put an Authorization header on a WebSocket or iframe/tab navigation, and
 * a long-lived device token in a URL ends up in proxy and history logs.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const TERMINAL_TICKET_SCHEMA = 'lares.fleet.terminal_ticket.v1';
export const FORWARD_TICKET_SCHEMA = 'lares.fleet.forward_ticket.v1';
export const PREVIEW_COOKIE_NAME = 'lares_preview_auth';

const STREAM_PATH = /^\/v1\/fleet\/terminals\/([^/]+)\/stream$/;
const FORWARD_TCP_PATH = /^\/v1\/fleet\/forwards\/([^/]+)\/tcp$/;
const FORWARD_PROXY_PATH = /^\/v1\/fleet\/forwards\/([^/]+)\/proxy(?:\/|$)/;
const MAX_TICKETS = 1_000;

type TerminalTicket = { kind: 'terminal'; owner: string; thread_ref: string; expires: number };
type ForwardTicket = { kind: 'forward'; owner: string; forward_ref: string; expires: number };
const tickets = new Map<string, TerminalTicket | ForwardTicket>();
const previewSecret = randomBytes(32);

export const terminalTicketTtlMs = (): number => {
  const v = Number(process.env.LARES_FLEET_TICKET_TTL_MS);
  return Number.isFinite(v) && v > 0 ? Math.min(v, 300_000) : 30_000;
};

function prune(now: number): void {
  for (const [k, t] of tickets) if (t.expires <= now) tickets.delete(k);
  while (tickets.size >= MAX_TICKETS) tickets.delete(tickets.keys().next().value!);
}

export function issueTerminalTicket(owner: string, threadRef: string, now = Date.now()): { schema: string; ticket: string; expires_at: string } {
  prune(now);
  const ticket = `ftk_${randomBytes(24).toString('base64url')}`;
  const expires = now + terminalTicketTtlMs();
  tickets.set(ticket, { kind: 'terminal', owner, thread_ref: threadRef, expires });
  return { schema: TERMINAL_TICKET_SCHEMA, ticket, expires_at: new Date(expires).toISOString() };
}

export function redeemTerminalTicket(url: URL, now = Date.now()): string | undefined {
  const m = STREAM_PATH.exec(url.pathname);
  const raw = url.searchParams.get('ticket');
  if (!m || !raw) return undefined;
  const t = tickets.get(raw);
  tickets.delete(raw);
  if (!t || t.kind !== 'terminal' || t.expires <= now) return undefined;
  let ref: string;
  try { ref = decodeURIComponent(m[1]!); } catch { return undefined; }
  return t.thread_ref === ref ? t.owner : undefined;
}

export function issueForwardTicket(owner: string, forwardRef: string, now = Date.now()): { ticket: string; expires_at: string } {
  prune(now);
  const ticket = `fftk_${randomBytes(24).toString('base64url')}`;
  const expires = now + terminalTicketTtlMs();
  tickets.set(ticket, { kind: 'forward', owner, forward_ref: forwardRef, expires });
  return { ticket, expires_at: new Date(expires).toISOString() };
}

/** Consumes a single-use forward ticket matching forwardRef (for /tcp WS or preview origin exchange). */
export function redeemForwardTicketForRef(raw: string | null | undefined, forwardRef: string, now = Date.now()): string | undefined {
  if (!raw) return undefined;
  const t = tickets.get(raw);
  tickets.delete(raw);
  if (!t || t.kind !== 'forward' || t.expires <= now) return undefined;
  return t.forward_ref === forwardRef ? t.owner : undefined;
}

export function redeemForwardTicket(url: URL, now = Date.now()): string | undefined {
  const m = FORWARD_TCP_PATH.exec(url.pathname) ?? FORWARD_PROXY_PATH.exec(url.pathname);
  const raw = url.searchParams.get('ticket') ?? url.searchParams.get('__lares_preview_ticket');
  if (!m || !raw) return undefined;
  let ref: string;
  try { ref = decodeURIComponent(m[1]!); } catch { return undefined; }
  return redeemForwardTicketForRef(raw, ref, now);
}

export function signPreviewCookieValue(owner: string, forwardRef: string, ttlMs = 4 * 3_600_000, now = Date.now()): string {
  const exp = now + ttlMs;
  const payload = Buffer.from(JSON.stringify({ o: owner, f: forwardRef, e: exp })).toString('base64url');
  const sig = createHmac('sha256', previewSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyPreviewCookie(request: Request, forwardRef: string, now = Date.now()): string | undefined {
  const rawCookie = request.headers.get('cookie');
  if (!rawCookie) return undefined;
  let val: string | undefined;
  for (const part of rawCookie.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === PREVIEW_COOKIE_NAME) { val = v.join('='); break; }
  }
  if (!val) return undefined;
  const dot = val.indexOf('.');
  if (dot <= 0) return undefined;
  const payload = val.slice(0, dot);
  const sig = val.slice(dot + 1);
  const expected = createHmac('sha256', previewSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { o?: string; f?: string; e?: number };
    if (!parsed.o || parsed.f !== forwardRef || typeof parsed.e !== 'number' || parsed.e <= now) return undefined;
    return parsed.o;
  } catch {
    return undefined;
  }
}

export const isTerminalStreamPath = (pathname: string): boolean => STREAM_PATH.test(pathname);
export const isForwardTicketPath = (pathname: string): boolean => FORWARD_TCP_PATH.test(pathname) || FORWARD_PROXY_PATH.test(pathname);
