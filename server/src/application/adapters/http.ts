import type { CanonicalResult, ApplicationCommand, ApplicationSourceKind } from '../contracts.js';
import type { DispatcherRequest, ApplicationDispatcher } from '../dispatcher.js';
import { normalizeApplicationIdentity, type ApplicationIdentityContext } from '../identity.js';
import { renderHttpResult, type HttpRender } from '../renderers.js';
import { projectCanonicalResult } from '../result.js';

export type HttpApplicationRequest = {
  method?: string;
  headers?: Headers | Record<string, string | undefined>;
  json?: () => Promise<unknown>;
  body?: unknown;
  owner_ref?: string;
  actor_ref?: string;
  request_ref?: string;
};

export type HttpAdapterContext = {
  owner_ref: string;
  actor_ref: string;
  request_ref: string;
  client_ref: string;
  source_kind?: ApplicationSourceKind;
};

export type HttpApplicationAdapterOptions = {
  dispatch: (request: DispatcherRequest) => Promise<CanonicalResult>;
  identity: ApplicationIdentityContext;
  client_ref?: string;
};

function header(headers: HttpApplicationRequest['headers'], name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const wanted = name.toLowerCase();
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === wanted);
  const value = key ? headers[key] : undefined;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

async function requestBody(request: HttpApplicationRequest): Promise<Record<string, unknown>> {
  const value = request.json ? await request.json().catch(() => ({})) : request.body;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Decode protocol metadata only. The dispatcher remains the sole business boundary. */
export async function decodeHttpApplicationCommand(request: HttpApplicationRequest, identity: ApplicationIdentityContext = {}): Promise<DispatcherRequest> {
  const body = await requestBody(request);
  const action = typeof body.action === 'string' ? body.action : typeof body.command === 'string' ? body.command : '';
  const params = body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? body.params as Record<string, unknown> : body;
  const request_ref = header(request.headers, 'x-request-id') ?? header(request.headers, 'x-correlation-id') ?? request.request_ref ?? `http_${Date.now()}`;
  const owner_ref = header(request.headers, 'x-owner-ref') ?? request.owner_ref ?? identity.owner_ref;
  const actor_ref = header(request.headers, 'x-actor-ref') ?? request.actor_ref ?? identity.actor_ref;
  return {
    action,
    params,
    identity: {
      ...identity,
      owner_ref,
      actor_ref,
      source_kind: 'http',
      client_ref: header(request.headers, 'x-client-ref') ?? identity.client_ref ?? 'http',
      request_ref,
      correlation_ref: header(request.headers, 'x-correlation-id') ?? request_ref,
    },
    idempotency_key: header(request.headers, 'idempotency-key'),
    confirm_digest: header(request.headers, 'x-confirm-digest') ?? header(request.headers, 'confirm-digest') ?? null,
    expected_revision: (() => { const value = header(request.headers, 'if-match'); if (!value) return undefined; const match = value.match(/(?:W\/)?"?(\d+)"?/); return match ? Number(match[1]) : undefined; })(),
    payload_digest: typeof body.payload_digest === 'string' ? body.payload_digest : undefined,
  };
}

export function createHttpApplicationAdapter(options: HttpApplicationAdapterOptions) {
  return {
    async handle(request: HttpApplicationRequest, renderOptions: { legacy?: boolean; status?: number } = {}): Promise<HttpRender> {
      const command = await decodeHttpApplicationCommand(request, { ...options.identity, client_ref: options.client_ref ?? options.identity.client_ref });
      const result = await options.dispatch(command);
      return renderHttpResult(projectCanonicalResult(result), renderOptions);
    },
  };
}

/** Convenience overload for a dispatcher instance without coupling this module to its constructor. */
export function httpApplicationAdapter(dispatcher: Pick<ApplicationDispatcher, 'dispatch'>, request: HttpApplicationRequest, identity: ApplicationIdentityContext): Promise<HttpRender> {
  return createHttpApplicationAdapter({ dispatch: (command) => dispatcher.dispatch(command), identity }).handle(request);
}

export function httpResponseFromRender(render: HttpRender): Response {
  return new Response(JSON.stringify(render.body), { status: render.status, headers: render.headers });
}

export function httpCommandIdentity(request: DispatcherRequest): ApplicationCommand['source'] {
  return normalizeApplicationIdentity(request.identity).source;
}
