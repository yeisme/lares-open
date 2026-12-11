import { createHash, randomBytes } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { connect, isIP } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { HOST_DIRECT_AUTH_TYPES, HOST_DIRECT_PROTOCOLS, type HostProbeRequest, type HostProbeResponse, type HostServiceKind } from '../../../packages/contracts/src/fleet-direct.js';
import { ControlPlaneApiError } from '../errors.js';

const invalid = (field: string) => new ControlPlaneApiError(400, 'invalid_argument', 'Invalid direct endpoint ' + field + '.');
const probeFields = ['address', 'port', 'protocol', 'base_path', 'auth_type', 'tls_verify', 'timeout_ms', 'host_ref'];

export function endpointInput(fields: Record<string, unknown>, previous?: HostProbeRequest, allowLabel = false): HostProbeRequest & { label?: string } {
  for (const key of Object.keys(fields)) {
    if (!probeFields.includes(key) && !(allowLabel && key === 'label')) throw invalid('field');
  }
  const { address, port, protocol, base_path, auth_type = 'none', tls_verify = true, timeout_ms = 3000, host_ref, label }: Record<string, unknown> = { ...previous, ...fields };
  if (typeof address !== 'string' || address.length > 253 || !address) throw invalid('address');
  const host = address.startsWith('[') && address.endsWith(']') && isIP(address.slice(1, -1)) === 6 ? address.slice(1, -1) : address;
  if (!isIP(host) && !host.replace(/\.$/, '').split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) throw invalid('address');
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw invalid('port');
  if (!HOST_DIRECT_PROTOCOLS.some(p => p === protocol)) throw invalid('protocol');
  if (!HOST_DIRECT_AUTH_TYPES.some(t => t === auth_type)) throw invalid('auth_type');
  if (typeof tls_verify !== 'boolean') throw invalid('tls_verify');
  if (typeof timeout_ms !== 'number' || !Number.isInteger(timeout_ms) || timeout_ms < 1 || timeout_ms > 30000) throw invalid('timeout_ms');
  if (base_path !== undefined && (typeof base_path !== 'string' || !base_path.startsWith('/') || base_path.startsWith('//') || /[\\?#\s\p{Cc}]/u.test(base_path) || base_path.length > 2048)) throw invalid('base_path');
  if (host_ref !== undefined && (typeof host_ref !== 'string' || !/^[\w.-]{1,100}$/.test(host_ref))) throw invalid('host_ref');
  if (label !== undefined && (typeof label !== 'string' || !label.trim() || label.length > 80)) throw invalid('label');
  return { address: host.toLowerCase(), port, protocol: protocol as HostProbeRequest['protocol'], auth_type: auth_type as HostProbeRequest['auth_type'], tls_verify, timeout_ms, base_path, host_ref, ...(label !== undefined ? { label: label.trim() } : {}) };
}

class ProbeError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
type Observation = { kind: HostServiceKind; path?: string; tls_valid?: boolean };

function tcpProbe(input: HostProbeRequest, signal: AbortSignal): Promise<Observation> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: input.address, port: input.port, signal });
    socket.once('error', reject);
    socket.once('close', () => reject(new ProbeError('protocol_mismatch', 'The TCP peer closed before a valid handshake.')));
    if (input.protocol !== 'ssh') {
      socket.once('connect', () => { resolve({ kind: 'custom' }); socket.destroy(); });
      return;
    }
    let banner = '';
    socket.on('data', chunk => {
      banner += chunk.toString('ascii', 0, 8192);
      if (/(?:^|\n)SSH-(?:2\.0|1\.99)-[^\r\n ]+[^\r\n]*\r?\n/.test(banner)) {
        resolve({ kind: 'ssh' });
        socket.destroy();
      } else if (banner.length >= 8192) socket.destroy();
    });
  });
}

function identify(service: unknown): HostServiceKind | undefined {
  if (typeof service !== 'string') return;
  if (/^(?:personal-assistant|lares|lares-api|lares-hub)(?:\/[^ ]+)?$/i.test(service)) return 'lares-api';
  if (/^herdr(?:-core)?(?:\/[^ ]+)?$/i.test(service)) return 'herdr';
}

function httpProbe(input: HostProbeRequest, path: string, signal: AbortSignal): Promise<Observation> {
  const secure = input.protocol === 'https' || input.protocol === 'wss';
  const ws = input.protocol === 'ws' || input.protocol === 'wss';
  const key = ws ? randomBytes(16).toString('base64') : '';
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request({
      hostname: input.address, port: input.port, path, signal, agent: false, rejectUnauthorized: input.tls_verify !== false,
      headers: ws ? { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key } : {},
    });
    const tls = () => secure ? { tls_valid: (req.socket as TLSSocket).authorized === true } : {};
    req.once('error', reject);
    req.once('upgrade', (res, socket) => {
      const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      if (ws && res.statusCode === 101 && res.headers.upgrade?.toLowerCase() === 'websocket' && res.headers['sec-websocket-accept'] === accept) resolve({ kind: identify(res.headers.server) ?? 'custom', path, ...tls() });
      else reject(new ProbeError('protocol_mismatch', 'The peer returned an invalid protocol upgrade.'));
      socket.destroy();
    });
    req.once('response', res => {
      const status = res.statusCode ?? 0;
      if (ws || status < 200 || status >= 300) {
        reject(new ProbeError('http_' + status, 'The endpoint returned HTTP ' + status + (ws ? ' instead of a WebSocket upgrade.' : '.')));
        res.destroy();
        return;
      }
      const type = String(res.headers['content-type'] ?? '').toLowerCase();
      const observed: Observation = { kind: identify(res.headers.server) ?? (type.includes('text/html') ? 'web-preview' : 'custom'), path, ...tls() };
      if (!type.includes('json')) { resolve(observed); res.destroy(); return; }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 16384) { resolve(observed); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.once('end', () => {
        try { observed.kind = identify(JSON.parse(Buffer.concat(chunks).toString())?.service) ?? observed.kind; } catch { /* No service identity in this response. */ }
        resolve(observed);
      });
    });
    req.end();
  });
}

export async function probeEndpoint(input: HostProbeRequest): Promise<HostProbeResponse> {
  const start = performance.now();
  const signal = AbortSignal.timeout(input.timeout_ms ?? 3000);
  let attempt = start;
  const rtt = () => Math.round((performance.now() - attempt) * 100) / 100;
  try {
    let found: Observation;
    if (input.protocol === 'ssh' || input.protocol === 'lares-node') found = await tcpProbe(input, signal);
    else if (!input.base_path && (input.protocol === 'http' || input.protocol === 'https')) {
      // Recognize the Hub's public identity even when its root is a SPA or 404.
      const health = await httpProbe(input, '/healthz', signal).catch(err => {
        if (!(err instanceof ProbeError) || !['http_404', 'http_405', 'http_401', 'http_403'].includes(err.code)) throw err;
      });
      if (health?.kind === 'lares-api' || health?.kind === 'herdr') found = health;
      else { attempt = performance.now(); found = await httpProbe(input, '/', signal); }
    } else found = await httpProbe(input, input.base_path ?? '/', signal);
    const { kind, path, tls_valid } = found;
    return { reachable: true, rtt_ms: rtt(), ...(tls_valid !== undefined ? { tls_valid } : {}), discovered_services: [{ name: kind, protocol: input.protocol, port: input.port, ...(path ? { path } : {}), kind, healthy: true }] };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? '';
    const tlsFailed = /CERT|TLS|SSL|SELF_SIGNED|ISSUER|VERIFY_LEAF/i.test(code);
    let failure = new ProbeError('connection_failed', 'The endpoint could not be reached.');
    if (signal.aborted) failure = new ProbeError('timeout', 'The probe exceeded its deadline.');
    else if (err instanceof ProbeError) failure = err;
    else if (tlsFailed) failure = new ProbeError('tls_error', 'TLS negotiation or certificate validation failed.');
    else if (code === 'ECONNREFUSED') failure = new ProbeError('connection_refused', 'The endpoint refused the connection.');
    else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') failure = new ProbeError('dns_error', 'The host name could not be resolved.');
    return { reachable: false, rtt_ms: failure.code.startsWith('http_') ? rtt() : -1, ...(tlsFailed ? { tls_valid: false } : {}), discovered_services: [], error_code: failure.code, error_message: failure.message };
  }
}
