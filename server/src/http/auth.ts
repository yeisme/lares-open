import type { AssistantDb } from '../db/client.js';
import { lookupActor, workspaceSelector } from '../auth/workspace.js';
import { ControlPlaneApiError } from '../errors.js';
import { authStore, type Device } from '../auth/store.js';
import { isForwardTicketPath, isTerminalStreamPath, redeemForwardTicket, redeemTerminalTicket, verifyPreviewCookie } from '../fleet/ticket.js';

export type AuthMode = 'proxy' | 'dev_owner' | 'session';

type AuthResolution = { mode: AuthMode; invalid?: boolean };

function resolveMode(): AuthResolution {
  const raw = process.env.PA_AUTH_MODE ?? (process.env.NODE_ENV === 'production' ? 'proxy' : 'dev_owner');
  return raw === 'proxy' || raw === 'dev_owner' || raw === 'session' ? { mode: raw } : { mode: 'dev_owner', invalid: true };
}

export function authMode(): AuthMode { return resolveMode().mode; }
export function ownerRefConfig(): string { return process.env.PA_OWNER_REF?.trim() || 'owner'; }

export const SESSION_COOKIE = 'pa_session';

function cookieToken(request: Request): string | undefined {
  const raw = request.headers.get('cookie');
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === SESSION_COOKIE) return v.join('=') || undefined;
  }
  return undefined;
}

/** Cookie-authenticated writes must come from our own origin (browsers attach cookies to cross-site form posts). */
function sameOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  // Browsers set Sec-Fetch-Site relative to the page; a same-origin dev/reverse proxy may rewrite Host, so trust it when present.
  if (site) return true;
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Browser sessions use an HttpOnly cookie so nothing secret lives in Web Storage. */
export function sessionCookie(request: Request, token: string | null): string {
  let secure = false;
  try { secure = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https'; } catch { /* keep false */ }
  const value = token ? `${SESSION_COOKIE}=${token}; Max-Age=31536000` : `${SESSION_COOKIE}=; Max-Age=0`;
  return `${value}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;
}

/** Bearer header everywhere; the session cookie for browsers; `access_token` query only where browsers cannot set headers. */
export function requestToken(request: Request): string | undefined {
  const header = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (header) return header;
  const cookie = cookieToken(request);
  if (cookie) return request.method === 'GET' || request.method === 'HEAD' || sameOrigin(request) ? cookie : undefined;
  if (request.method !== 'GET') return undefined;
  try {
    const url = new URL(request.url);
    const scoped = url.pathname === '/v1/ui/events' || /^\/v1\/artifacts\/[^/]+\/content$/.test(url.pathname);
    return scoped ? url.searchParams.get('access_token') || undefined : undefined;
  } catch {
    return undefined;
  }
}

export function sessionFromRequest(request: Request): { owner_ref: string; device: Device } | undefined {
  const token = requestToken(request);
  return token ? authStore.authenticate(token) : undefined;
}

function terminalTicketOwner(request: Request): string | undefined {
  let url: URL;
  try { url = new URL(request.url); } catch { return undefined; }
  if (isTerminalStreamPath(url.pathname) && url.searchParams.has('ticket')) {
    const owner = redeemTerminalTicket(url);
    if (!owner) throw new ControlPlaneApiError(401, 'authentication_required', 'The terminal ticket is invalid or expired.', true, 'request_terminal_ticket');
    return owner;
  }
  if (isForwardTicketPath(url.pathname) && (url.searchParams.has('ticket') || url.searchParams.has('__lares_preview_ticket'))) {
    const owner = redeemForwardTicket(url);
    if (!owner) throw new ControlPlaneApiError(401, 'authentication_required', 'The forward ticket is invalid or expired.', true, 'request_forward_ticket');
    return owner;
  }
  const proxyMatch = /^\/v1\/fleet\/forwards\/([^/]+)\/proxy(?:\/|$)/.exec(url.pathname);
  if (proxyMatch) {
    const cookieOwner = verifyPreviewCookie(request, decodeURIComponent(proxyMatch[1]!));
    if (cookieOwner) return cookieOwner;
  }
  return undefined;
}

function authenticatePrincipal(request: Request, legacyOwner: boolean): string {
  const resolved = resolveMode();
  if (resolved.invalid) throw new ControlPlaneApiError(503, 'policy_unavailable', 'PA_AUTH_MODE is invalid.', false, 'configure_auth_mode');
  const mode = resolved.mode;
  // fleet terminal WebSocket: a short-lived single-use ticket (POST .../ticket) instead of a token in the URL.
  // Honoured in session and dev_owner mode; behind a trusted proxy the proxy identity stays authoritative.
  if (mode === 'session' || (mode === 'dev_owner' && process.env.NODE_ENV !== 'production')) {
    const owner = terminalTicketOwner(request);
    if (owner) return owner;
  }
  if (mode === 'session') {
    const session = sessionFromRequest(request);
    if (!session) throw new ControlPlaneApiError(401, 'authentication_required', 'A device token is required.', false, 'authenticate');
    return session.owner_ref;
  }
  if (mode === 'proxy') {
    if (process.env.NODE_ENV === 'production' && process.env.PA_TRUST_PROXY_AUTH !== 'true') {
      throw new ControlPlaneApiError(503, 'policy_unavailable', 'Production proxy authentication is not explicitly trusted.', false, 'configure_trusted_proxy');
    }
    const owner = request.headers.get('x-authenticated-user')?.trim();
    if (!owner || !/^[a-zA-Z0-9._:@-]{1,128}$/.test(owner)) {
      throw new ControlPlaneApiError(401, 'authentication_required', 'A trusted proxy identity is required.', false, 'authenticate');
    }
    const expected = process.env.PA_OWNER_REF?.trim();
    if (legacyOwner && expected && owner !== expected) throw new ControlPlaneApiError(404, 'not_found', 'Resource not found.');
    return owner;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new ControlPlaneApiError(503, 'policy_unavailable', 'Production cannot use dev_owner authentication.', false, 'configure_proxy_auth');
  }
  let owner: string | null = request.headers.get('x-user-ref');
  try {
    owner ??= new URL(request.url).searchParams.get('user_ref');
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request URL is invalid.', false, 'inspect_request');
  }
  const normalized = owner?.trim();
  if (!normalized) throw new ControlPlaneApiError(401, 'authentication_required', 'A development owner identity is required.', false, 'set_x_user_ref');
  return normalized;
}

export function resolveOwner(request: Request): string {
  return authenticatePrincipal(request, true);
}

export async function resolveActorContext(request: Request, db: AssistantDb, isLocked: (owner: string) => boolean = () => false, bodyWorkspace?: unknown) {
  return lookupActor(db, authenticatePrincipal(request, false), workspaceSelector(request, bodyWorkspace), request, isLocked,
    authMode() === 'dev_owner' && !process.env.PA_OWNER_REF?.trim());
}

export function authReadiness(): { mode: AuthMode; status: 'ready'|'blocked'; reason?: string } {
  const resolved = resolveMode();
  if (resolved.invalid) return { mode: resolved.mode, status: 'blocked', reason: 'invalid_auth_mode' };
  const mode = resolved.mode;
  if (mode === 'session') return { mode, status: 'ready' };
  if (mode === 'proxy') {
    if (process.env.NODE_ENV === 'production' && process.env.PA_TRUST_PROXY_AUTH !== 'true') {
      return { mode, status: 'blocked', reason: 'trusted_proxy_not_configured' };
    }
    return { mode, status: 'ready' };
  }
  if (process.env.NODE_ENV === 'production') return { mode, status: 'blocked', reason: 'dev_owner_forbidden_in_production' };
  return { mode, status: 'ready' };
}
