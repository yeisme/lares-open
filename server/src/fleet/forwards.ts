import { createHash, randomBytes } from 'node:crypto';
import { authMode, SESSION_COOKIE } from '../http/auth.js';
import { ControlPlaneApiError } from '../errors.js';
import { PREVIEW_COOKIE_NAME, redeemForwardTicketForRef, signPreviewCookieValue, verifyPreviewCookie } from './ticket.js';
import type { FleetForwardDoc } from './types.js';

const TUNNEL_CHUNK = 32 * 1024;
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailers', 'transfer-encoding', 'upgrade']);

export interface TunnelChannel {
  channelId: string;
  write(data: Uint8Array): Promise<void>;
  ack(bytes: number): void;
  close(reason?: string): void;
  onData(cb: (chunk: Uint8Array) => void): void;
  onClose(cb: (reason: string) => void): void;
}

export interface ForwardRuntimeHost {
  openTunnel(owner: string, forwardRef: string): Promise<{ channel: TunnelChannel; fwd: FleetForwardDoc }>;
  forwardForPreview(forwardRef: string): { owner: string; fwd: FleetForwardDoc } | undefined;
  assertAccess(owner: string, forwardRef: string): void;
  recordTraffic(forwardRef: string, txDelta: number, rxDelta: number, connDelta: number): void;
}

export function previewCookieHeader(request: Request, token: string): string {
  let secure = false;
  try {
    secure = new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  } catch { /* ignore */ }
  return `${PREVIEW_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=14400${secure ? '; Secure' : ''}`;
}

export function stripCookieNames(rawCookie: string | null, dropNames: ReadonlySet<string>): string | undefined {
  if (!rawCookie) return undefined;
  const kept: string[] = [];
  for (const part of rawCookie.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const name = (eq > 0 ? trimmed.slice(0, eq) : trimmed).trim();
    if (!dropNames.has(name)) kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join('; ') : undefined;
}

export function chunkBytes(buf: Uint8Array, size = TUNNEL_CHUNK): Uint8Array[] {
  if (buf.length === 0) return [];
  const out: Uint8Array[] = [];
  for (let i = 0; i < buf.length; i += size) out.push(buf.subarray(i, Math.min(buf.length, i + size)));
  return out;
}

/** Parses one HTTP/1.1 response from raw TCP chunks (Content-Length, chunked, or EOF-delimited). */
export async function readHttpResponse(
  channel: TunnelChannel,
  method: string,
  timeoutMs = 30_000,
): Promise<{ status: number; statusText: string; headers: Headers; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    let raw = Buffer.alloc(0);
    let headerEnd = -1;
    let status = 200;
    let statusText = 'OK';
    const headers = new Headers();
    let contentLen: number | null = null;
    let chunked = false;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      channel.close('timeout');
      reject(new ControlPlaneApiError(504, 'upstream_timeout', 'Forwarded service timed out.'));
    }, timeoutMs);

    const finish = (body: Uint8Array) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.close('done');
      resolve({ status, statusText, headers, body });
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      channel.close('error');
      reject(err);
    };

    const tryComplete = (eof: boolean) => {
      if (headerEnd < 0) {
        const idx = raw.indexOf('\r\n\r\n');
        if (idx < 0) {
          if (eof) fail(new ControlPlaneApiError(502, 'bad_gateway', 'Upstream closed before sending HTTP headers.'));
          return;
        }
        headerEnd = idx + 4;
        const headText = raw.subarray(0, idx).toString('latin1');
        const lines = headText.split('\r\n');
        const m = /^HTTP\/\d\.\d\s+(\d{3})(?:\s+(.*))?$/.exec(lines[0] ?? '');
        if (!m) {
          fail(new ControlPlaneApiError(502, 'bad_gateway', 'Invalid HTTP status line from forwarded service.'));
          return;
        }
        status = Number(m[1]);
        statusText = m[2] ?? '';
        for (let i = 1; i < lines.length; i++) {
          const line = lines[i]!;
          const colon = line.indexOf(':');
          if (colon <= 0) continue;
          const k = line.slice(0, colon).trim();
          const v = line.slice(colon + 1).trim();
          if (k.toLowerCase() === 'transfer-encoding' && v.toLowerCase().includes('chunked')) chunked = true;
          else if (k.toLowerCase() === 'content-length') {
            const n = Number(v);
            if (Number.isFinite(n) && n >= 0) contentLen = n;
          }
          if (!HOP_BY_HOP.has(k.toLowerCase())) headers.append(k, v);
        }
        raw = raw.subarray(headerEnd);
      }
      if (method.toUpperCase() === 'HEAD' || status === 204 || status === 304) {
        finish(new Uint8Array(0));
        return;
      }
      if (chunked) {
        const decoded = decodeChunked(raw);
        if (decoded.complete) {
          finish(decoded.body);
          return;
        }
        if (eof) finish(decoded.body);
        return;
      }
      if (contentLen !== null) {
        if (raw.length >= contentLen) finish(raw.subarray(0, contentLen));
        else if (eof) finish(raw);
        return;
      }
      if (eof) finish(raw);
    };

    channel.onData((chunk) => {
      raw = Buffer.concat([raw, chunk]);
      channel.ack(chunk.length);
      tryComplete(false);
    });
    channel.onClose(() => tryComplete(true));
  });
}

function decodeChunked(buf: Buffer): { complete: boolean; body: Uint8Array } {
  const parts: Buffer[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const crlf = buf.indexOf('\r\n', pos);
    if (crlf < 0) return { complete: false, body: Buffer.concat(parts) };
    const sizeHex = buf.subarray(pos, crlf).toString('latin1').split(';')[0]!.trim();
    const size = Number.parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size < 0) return { complete: true, body: Buffer.concat(parts) };
    pos = crlf + 2;
    if (size === 0) return { complete: true, body: Buffer.concat(parts) };
    if (pos + size + 2 > buf.length) return { complete: false, body: Buffer.concat(parts) };
    parts.push(buf.subarray(pos, pos + size));
    pos += size + 2;
  }
  return { complete: false, body: Buffer.concat(parts) };
}

/** Encodes a masked client-side RFC 6455 WebSocket frame. */
export function encodeWsFrame(opcode: number, payload: Uint8Array, mask = true): Uint8Array {
  const len = payload.length;
  let headLen = 2;
  if (len >= 126 && len < 65536) headLen += 2;
  else if (len >= 65536) headLen += 8;
  if (mask) headLen += 4;
  const out = Buffer.allocUnsafe(headLen + len);
  out[0] = 0x80 | (opcode & 0x0f);
  let off = 2;
  if (len < 126) {
    out[1] = (mask ? 0x80 : 0) | len;
  } else if (len < 65536) {
    out[1] = (mask ? 0x80 : 0) | 126;
    out.writeUInt16BE(len, 2);
    off = 4;
  } else {
    out[1] = (mask ? 0x80 : 0) | 127;
    out.writeBigUInt64BE(BigInt(len), 2);
    off = 10;
  }
  if (mask) {
    const m = randomBytes(4);
    m.copy(out, off);
    off += 4;
    for (let i = 0; i < len; i++) out[off + i] = payload[i]! ^ m[i % 4]!;
  } else {
    Buffer.from(payload).copy(out, off);
  }
  return out;
}

export function decodeWsFrames(buf: Buffer): { frames: { fin: boolean; opcode: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { fin: boolean; opcode: number; payload: Buffer }[] = [];
  let pos = 0;
  while (pos + 2 <= buf.length) {
    const b0 = buf[pos]!;
    const b1 = buf[pos + 1]!;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let off = pos + 2;
    if (len === 126) {
      if (off + 2 > buf.length) break;
      len = buf.readUInt16BE(off);
      off += 2;
    } else if (len === 127) {
      if (off + 8 > buf.length) break;
      len = Number(buf.readBigUInt64BE(off));
      off += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (off + maskLen + len > buf.length) break;
    const payload = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
    if (masked) {
      const m = buf.subarray(off, off + 4);
      for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ m[i % 4]!;
    }
    frames.push({ fin, opcode, payload });
    pos = off + maskLen + len;
  }
  return { frames, rest: buf.subarray(pos) };
}

export async function proxyHttpForward(
  host: ForwardRuntimeHost,
  owner: string,
  forwardRef: string,
  request: Request,
  upstreamPathAndQuery: string,
  opts: { mode: 'preview_origin' | 'path_proxy'; pathPrefix?: string },
): Promise<Response> {
  const { channel, fwd } = await host.openTunnel(owner, forwardRef);
  host.recordTraffic(forwardRef, 0, 0, 1);
  let closedCounted = false;
  const releaseConn = () => {
    if (closedCounted) return;
    closedCounted = true;
    host.recordTraffic(forwardRef, 0, 0, -1);
  };
  try {
    const reqUrl = new URL(request.url);
    const hdrs = new Headers();
    const dropCookies = new Set<string>(opts.mode === 'preview_origin' ? [PREVIEW_COOKIE_NAME] : [SESSION_COOKIE, PREVIEW_COOKIE_NAME]);
    for (const [k, v] of request.headers.entries()) {
      const low = k.toLowerCase();
      if (HOP_BY_HOP.has(low) || low === 'host' || low === 'content-length') continue;
      if (opts.mode === 'path_proxy' && (low === 'authorization' || low === 'x-user-ref')) continue;
      if (low === 'cookie') {
        const cleaned = stripCookieNames(v, dropCookies);
        if (cleaned) hdrs.set('cookie', cleaned);
        continue;
      }
      hdrs.set(k, v);
    }
    hdrs.set('host', `${fwd.remote_host === '::1' ? '[::1]' : fwd.remote_host}:${fwd.remote_port}`);
    hdrs.set('connection', 'close');
    hdrs.set('x-forwarded-host', reqUrl.host);
    hdrs.set('x-forwarded-proto', reqUrl.protocol.replace(':', ''));
    if (opts.pathPrefix) hdrs.set('x-forwarded-prefix', opts.pathPrefix);

    const reqBody = request.method === 'GET' || request.method === 'HEAD' ? new Uint8Array(0) : new Uint8Array(await request.arrayBuffer());
    if (reqBody.length > 0) hdrs.set('content-length', String(reqBody.length));

    let head = `${request.method} ${upstreamPathAndQuery || '/'} HTTP/1.1\r\n`;
    hdrs.forEach((v, k) => { head += `${k}: ${v}\r\n`; });
    head += '\r\n';

    const headBytes = Buffer.from(head, 'latin1');
    await channel.write(headBytes);
    let tx = headBytes.length;
    if (reqBody.length > 0) {
      await channel.write(reqBody);
      tx += reqBody.length;
    }

    const res = await readHttpResponse(channel, request.method);
    host.recordTraffic(forwardRef, tx, res.body.length, 0);
    if (opts.mode === 'path_proxy' && opts.pathPrefix) {
      const loc = res.headers.get('location');
      if (loc && loc.startsWith('/')) res.headers.set('location', `${opts.pathPrefix}${loc}`);
    }
    res.headers.set('x-content-type-options', 'nosniff');
    return new Response(Buffer.from(res.body), { status: res.status, statusText: res.statusText, headers: res.headers });
  } finally {
    releaseConn();
  }
}

export type ForwardWsData =
  | { kind: 'forward_tcp'; host: ForwardRuntimeHost; owner: string; forward_ref: string; channel?: TunnelChannel; pending: Uint8Array[]; closed?: boolean }
  | {
      kind: 'forward_proxy_ws';
      host: ForwardRuntimeHost;
      owner: string;
      forward_ref: string;
      path_and_query: string;
      protocol?: string;
      channel?: TunnelChannel;
      ready?: boolean;
      pending: { text?: string; bin?: Uint8Array }[];
      closed?: boolean;
    };

export const forwardWsHandler = {
  open(ws: Bun.ServerWebSocket<ForwardWsData>) {
    const d = ws.data;
    if (d.kind === 'forward_tcp') {
      void d.host.openTunnel(d.owner, d.forward_ref).then(async ({ channel }) => {
        if (d.closed) { channel.close('closed'); return; }
        d.channel = channel;
        d.host.recordTraffic(d.forward_ref, 0, 0, 1);
        channel.onData((chunk) => {
          d.host.recordTraffic(d.forward_ref, 0, chunk.length, 0);
          try { ws.sendBinary(chunk); } catch { /* closing */ }
          channel.ack(chunk.length);
        });
        channel.onClose(() => {
          d.host.recordTraffic(d.forward_ref, 0, 0, -1);
          try { ws.close(1000, 'tunnel_closed'); } catch { /* ignore */ }
        });
        for (const chunk of d.pending.splice(0)) {
          d.host.recordTraffic(d.forward_ref, chunk.length, 0, 0);
          await channel.write(chunk);
        }
      }, (err: any) => {
        try { ws.close(1011, String(err?.code ?? 'tunnel_open_failed').slice(0, 100)); } catch { /* ignore */ }
      });
      return;
    }

    // forward_proxy_ws: perform RFC 6455 handshake over tunnel
    void d.host.openTunnel(d.owner, d.forward_ref).then(async ({ channel, fwd }) => {
      if (d.closed) { channel.close('closed'); return; }
      d.channel = channel;
      d.host.recordTraffic(d.forward_ref, 0, 0, 1);
      const wsKey = randomBytes(16).toString('base64');
      const expectedAccept = createHash('sha1').update(`${wsKey}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      let handshakeDone = false;
      let buf: Buffer = Buffer.alloc(0);
      let fragOpcode = 0;
      let fragParts: Buffer[] = [];

      channel.onData((chunk) => {
        d.host.recordTraffic(d.forward_ref, 0, chunk.length, 0);
        channel.ack(chunk.length);
        buf = Buffer.concat([buf, chunk]);
        if (!handshakeDone) {
          const end = buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          const head = buf.subarray(0, end).toString('latin1');
          buf = buf.subarray(end + 4);
          const ok101 = /^HTTP\/1\.1\s+101\b/i.test(head) && head.toLowerCase().includes(expectedAccept.toLowerCase());
          if (!ok101) {
            channel.close('ws_handshake_failed');
            try { ws.close(1011, 'upstream_ws_rejected'); } catch { /* ignore */ }
            return;
          }
          handshakeDone = true;
          d.ready = true;
          for (const q of d.pending.splice(0)) {
            const frame = q.text !== undefined ? encodeWsFrame(0x1, Buffer.from(q.text, 'utf8')) : encodeWsFrame(0x2, q.bin ?? new Uint8Array(0));
            void channel.write(frame);
          }
        }
        const parsed = decodeWsFrames(buf);
        buf = parsed.rest;
        for (const f of parsed.frames) {
          if (f.opcode === 0x9) { void channel.write(encodeWsFrame(0xA, f.payload)); continue; }
          if (f.opcode === 0xA) continue;
          if (f.opcode === 0x8) { try { ws.close(1000); } catch { /* ignore */ } channel.close('ws_close'); return; }
          if (f.opcode === 0x1 || f.opcode === 0x2) {
            if (f.fin) {
              try { if (f.opcode === 0x1) ws.sendText(f.payload.toString('utf8')); else ws.sendBinary(f.payload); } catch { /* ignore */ }
            } else {
              fragOpcode = f.opcode;
              fragParts = [f.payload];
            }
          } else if (f.opcode === 0x0 && fragOpcode) {
            fragParts.push(f.payload);
            if (f.fin) {
              const full = Buffer.concat(fragParts);
              const op = fragOpcode;
              fragOpcode = 0;
              fragParts = [];
              try { if (op === 0x1) ws.sendText(full.toString('utf8')); else ws.sendBinary(full); } catch { /* ignore */ }
            }
          }
        }
      });
      channel.onClose(() => {
        d.host.recordTraffic(d.forward_ref, 0, 0, -1);
        try { ws.close(1000, 'tunnel_closed'); } catch { /* ignore */ }
      });

      const hostHdr = `${fwd.remote_host === '::1' ? '[::1]' : fwd.remote_host}:${fwd.remote_port}`;
      let req = `GET ${d.path_and_query || '/'} HTTP/1.1\r\nHost: ${hostHdr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${wsKey}\r\nSec-WebSocket-Version: 13\r\n`;
      if (d.protocol) req += `Sec-WebSocket-Protocol: ${d.protocol}\r\n`;
      req += '\r\n';
      const reqBytes = Buffer.from(req, 'latin1');
      d.host.recordTraffic(d.forward_ref, reqBytes.length, 0, 0);
      await channel.write(reqBytes);
    }, (err: any) => {
      try { ws.close(1011, String(err?.code ?? 'tunnel_open_failed').slice(0, 100)); } catch { /* ignore */ }
    });
  },
  message(ws: Bun.ServerWebSocket<ForwardWsData>, raw: string | Buffer) {
    const d = ws.data;
    if (d.kind === 'forward_tcp') {
      const bytes = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
      if (!d.channel) {
        d.pending.push(bytes);
        return;
      }
      d.host.recordTraffic(d.forward_ref, bytes.length, 0, 0);
      void d.channel.write(bytes);
      return;
    }
    if (!d.channel || !d.ready) {
      if (typeof raw === 'string') d.pending.push({ text: raw });
      else d.pending.push({ bin: raw });
      return;
    }
    const frame = typeof raw === 'string' ? encodeWsFrame(0x1, Buffer.from(raw, 'utf8')) : encodeWsFrame(0x2, raw);
    d.host.recordTraffic(d.forward_ref, frame.length, 0, 0);
    void d.channel.write(frame);
  },
  close(ws: Bun.ServerWebSocket<ForwardWsData>) {
    const d = ws.data;
    d.closed = true;
    d.channel?.close('ws_closed');
  },
};

/** Handles a request directed at an origin-isolated preview port or <fwd_ref>.LARES_PREVIEW_DOMAIN. */
export async function handlePreviewOriginRequest(
  host: ForwardRuntimeHost,
  forwardRef: string,
  request: Request,
  server: { upgrade?: (req: Request, opts?: { data?: unknown }) => boolean },
): Promise<Response | undefined> {
  const rec = host.forwardForPreview(forwardRef);
  if (!rec || rec.fwd.state !== 'active') return new Response('Forward is not active.', { status: 404 });

  const url = new URL(request.url);
  const ticket = url.searchParams.get('__lares_preview_ticket');
  if (ticket) {
    const redeemedOwner = redeemForwardTicketForRef(ticket, forwardRef);
    if (!redeemedOwner || redeemedOwner !== rec.owner) return new Response('Invalid or expired preview ticket.', { status: 401 });
    url.searchParams.delete('__lares_preview_ticket');
    const cookieVal = signPreviewCookieValue(rec.owner, forwardRef);
    return new Response(null, {
      status: 302,
      headers: {
        location: url.pathname + url.search,
        'set-cookie': previewCookieHeader(request, cookieVal),
        'cache-control': 'no-store',
      },
    });
  }

  const cookieOwner = verifyPreviewCookie(request, forwardRef);
  if (!cookieOwner || cookieOwner !== rec.owner) {
    return new Response('Preview authentication required; reopen via Lares.', { status: 401 });
  }
  host.assertAccess(rec.owner, forwardRef);

  const pathAndQuery = url.pathname + url.search;
  if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
    const data: ForwardWsData = {
      kind: 'forward_proxy_ws',
      host,
      owner: rec.owner,
      forward_ref: forwardRef,
      path_and_query: pathAndQuery,
      ...(request.headers.get('sec-websocket-protocol') ? { protocol: request.headers.get('sec-websocket-protocol')! } : {}),
      pending: [],
    };
    if (!server.upgrade?.(request, { data })) return new Response('WebSocket upgrade failed.', { status: 400 });
    return undefined;
  }

  return proxyHttpForward(host, rec.owner, forwardRef, request, pathAndQuery, { mode: 'preview_origin' });
}

export class PreviewOriginManager {
  private servers = new Map<string, ReturnType<typeof Bun.serve>>();

  constructor(private readonly host: ForwardRuntimeHost) {}

  bindHost(): string {
    if (authMode() === 'dev_owner') return '127.0.0.1';
    return process.env.LARES_FLEET_PREVIEW_HOST?.trim() || process.env.HOST?.trim() || '127.0.0.1';
  }

  ensureStarted(fwd: FleetForwardDoc): number {
    const existing = this.servers.get(fwd.forward_ref);
    if (existing) return existing.port!;
    const srv = Bun.serve({
      port: fwd.preview_port ?? 0,
      hostname: this.bindHost(),
      websocket: forwardWsHandler as never,
      fetch: async (request, server) => {
        try {
          const res = await handlePreviewOriginRequest(this.host, fwd.forward_ref, request, server as never);
          // SAFETY: Bun.serve expects undefined when server.upgrade() handled the response.
          return res ?? (undefined as unknown as Response);
        } catch (err) {
          if (err instanceof ControlPlaneApiError) return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status });
          return new Response(err instanceof Error ? err.message : 'Preview proxy error', { status: 502 });
        }
      },
    });
    this.servers.set(fwd.forward_ref, srv);
    return srv.port!;
  }

  stop(forwardRef: string): void {
    const srv = this.servers.get(forwardRef);
    if (!srv) return;
    this.servers.delete(forwardRef);
    try { srv.stop(true); } catch { /* ignore */ }
  }

  stopAll(): void {
    for (const ref of [...this.servers.keys()]) this.stop(ref);
  }

  portOf(forwardRef: string): number | undefined {
    return this.servers.get(forwardRef)?.port;
  }
}
