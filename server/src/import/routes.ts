import { ControlPlaneApiError } from '../errors.js';
import type { ControlPlane } from '../core.js';
import { importService } from './service.js';
import { MAX_PAYLOAD_BYTES } from './types.js';

const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const tooLarge = () => new ControlPlaneApiError(413, 'payload_too_large', `Import payload is limited to ${MAX_PAYLOAD_BYTES} bytes.`);

/** Reads at most MAX_PAYLOAD_BYTES (+1) so an oversized body is never fully buffered. */
async function readLimited(request: Request): Promise<string> {
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > MAX_PAYLOAD_BYTES) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PAYLOAD_BYTES) { void reader.cancel(); throw tooLarge(); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** `POST /v1/import/preview` and `POST /v1/import/apply`; undefined when the path is not an import route. */
export async function dispatchImportRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  if (request.method !== 'POST' || (url.pathname !== '/v1/import/preview' && url.pathname !== '/v1/import/apply')) return undefined;
  const text = await readLimited(request);
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
    body = parsed as Record<string, unknown>;
  } catch {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Request body must be a JSON object.');
  }
  const svc = importService(control);
  if (url.pathname === '/v1/import/preview') return json(svc.preview(owner, body.source, body.payload), 200);
  const { result, replayed } = svc.apply(owner, body, request.headers.get('idempotency-key') ?? undefined);
  return json(result, replayed ? 200 : 201);
}
