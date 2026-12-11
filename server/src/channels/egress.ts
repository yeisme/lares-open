import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';

/**
 * 出网（SSRF）防护：统一判断一个 URL hostname 与解析后 IP 是否指向被禁网段。
 *
 * 覆盖（review P1 + P0-2）：
 * - IPv4 loopback 127.0.0.0/8、`0.0.0.0`/8（unspecified）、私网 10/8、172.16/12、192.168/16、
 *   链路本地 169.254/16、CGNAT 100.64/10、云元数据地址（169.254.169.254 / metadata.google.internal）。
 * - IPv6：`[::1]`（URL.hostname 会带方括号，必须先归一化）、unspecified `::`、
 *   IPv4-mapped `::ffff:0:0/96`（含 `[::ffff:127.0.0.1]`）、链路本地 `fe80::/10`、
 *   唯一本地 `fc00::/7`、6to4 `2002::/16`。
 * - 普通域名：出网前通过 `node:dns/promises` `lookup(host, { all: true })` 解析，
 *   任一解析结果命中被禁网段或解析失败一律拒绝（fail-closed）。
 * - `LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1` 仅在非生产环境生效；生产环境强制忽略并记 warn。
 */

export type DnsLookupAddress = { address: string; family: number };
export type DnsLookupFn = (hostname: string, options: { all: true }) => Promise<DnsLookupAddress[]>;

export type ResolvedOutbound = { url: URL; address: string; family: 4 | 6 };
export type PinnedRequestInit = RequestInit & {
  lookupFn?: DnsLookupFn;
  beforeSend?: () => void;
  maxResponseBytes?: number;
  /** Test-only transport seam. Production callers must use the native socket path. */
  testFetch?: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
  /** Reuse the address already validated by the caller; never resolve again at send time. */
  resolved?: ResolvedOutbound;
  allowPrivate?: boolean;
};

/** Resolve once, validate that result, and use that exact address for the socket connect. */
export async function resolveSafeOutboundUrl(
  raw: string,
  opts: { allowPrivate?: boolean; lookupFn?: DnsLookupFn } = {},
): Promise<ResolvedOutbound> {
  const url = assertSafeOutboundUrl(raw, opts);
  const allowPrivate = resolveAllowPrivate(opts.allowPrivate);
  const host = normalizeHost(url.hostname);
  if (isLiteralIpHost(host)) return { url, address: host, family: parseIPv4(host) ? 4 : 6 };
  const lookupFn = opts.lookupFn ?? ((h, o) => dnsLookup(h, o));
  let addrs: DnsLookupAddress[];
  try {
    addrs = await lookupFn(host, { all: true });
  } catch {
    throw new Error('dns_lookup_failed');
  }
  if (!Array.isArray(addrs) || addrs.length === 0) throw new Error('dns_lookup_failed');
  for (const entry of addrs) {
    if (!entry || typeof entry.address !== 'string' || !isLiteralIpHost(entry.address) || (!allowPrivate && isBlockedEgressHost(entry.address))) {
      throw new Error('blocked_target');
    }
  }
  const first = addrs[0]!;
  // Derive the socket family from the validated address, not a caller-provided default.
  const family = parseIPv4(first.address) ? 4 : parseIPv6(first.address) ? 6 : 0;
  if (family !== 4 && family !== 6) throw new Error('dns_lookup_failed');
  return { url, address: first.address, family };
}

/**
 * Safe outbound request. Native requests use a fixed lookup callback, so DNS cannot
 * be re-resolved between policy validation and connect. `testFetch` is intentionally
 * only an injection seam for tests/local adapters.
 */
export async function pinnedOutboundRequest(raw: string, init: PinnedRequestInit = {}): Promise<Response> {
  const { lookupFn, testFetch, allowPrivate, beforeSend, maxResponseBytes = 4 * 1024 * 1024, resolved: supplied, ...requestInit } = init;
  const resolved = supplied ?? await resolveSafeOutboundUrl(raw, { allowPrivate, lookupFn });
  beforeSend?.();
  if (testFetch) return testFetch(resolved.url, requestInit);

  const isHttps = resolved.url.protocol === 'https:';
  const transport = isHttps ? https : http;
  const headers = new Headers(requestInit.headers);
  if (!headers.has('host')) headers.set('host', resolved.url.host);
  const body = requestInit.body == null
    ? undefined
    : typeof requestInit.body === 'string'
      ? requestInit.body
      : requestInit.body instanceof Uint8Array
        ? Buffer.from(requestInit.body)
        : requestInit.body instanceof ArrayBuffer
          ? Buffer.from(new Uint8Array(requestInit.body))
          : undefined;
  return await new Promise<Response>((resolve, reject) => {
    const req = transport.request({
      hostname: resolved.address,
      port: resolved.url.port ? Number(resolved.url.port) : undefined,
      path: `${resolved.url.pathname}${resolved.url.search}`,
      method: requestInit.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      // Keep certificate validation and SNI bound to the original virtual host.
      ...(isHttps ? { servername: resolved.url.hostname } : {}),
      // The address was validated before the request and is pinned for this socket.
      lookup: (_hostname, _options, callback) => callback(null, resolved.address, resolved.family),
    }, (res) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > Math.min(maxResponseBytes, 4 * 1024 * 1024)) { res.destroy(new Error('provider_response_too_large')); return; }
        chunks.push(Buffer.from(chunk));
      });
      res.on('end', () => {
        const responseHeaders = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) responseHeaders.set(key, value.join(', '));
          else if (value !== undefined) responseHeaders.set(key, value);
        }
        const status = res.statusCode ?? 599;
        const empty = status === 204 || status === 205 || status === 304 || requestInit.method === 'HEAD';
        resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers: responseHeaders }));
      });
    });
    const signal = requestInit.signal;
    const abort = () => req.destroy(new Error('aborted'));
    if (signal) {
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', abort));
    }
    req.once('error', reject);
    req.end(body);
  });
}

/** 是否允许私网出网（生产环境强制禁止，即使设置了 env 也忽略并记 warn）。 */
export function isPrivateEgressAllowed(): boolean {
  if (process.env.LARES_CHANNEL_ALLOW_PRIVATE_EGRESS !== '1') return false;
  if (process.env.NODE_ENV === 'production') {
    console.warn('[egress] LARES_CHANNEL_ALLOW_PRIVATE_EGRESS=1 is ignored in production.');
    return false;
  }
  return true;
}

export function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
}

export function parseIPv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    octets.push(n);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

/** 把 `::` 压缩的十六进制组序列展开成 `want` 个 16-bit 组；非法返回 null。 */
function decompressGroups(h: string, want: number): number[] | null {
  if (h === '') h = '::';
  const dc = h.split('::');
  if (dc.length > 2) return null;
  const head = dc[0] !== '' ? dc[0].split(':') : [];
  const tail = dc.length === 2 && dc[1] !== '' ? dc[1].split(':') : [];
  for (const g of [...head, ...tail]) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
  }
  const total = head.length + tail.length;
  if (dc.length === 2) {
    if (total > want) return null;
    const fill = want - total;
    return [...head.map((g) => parseInt(g, 16)), ...new Array(fill).fill(0), ...tail.map((g) => parseInt(g, 16))];
  }
  if (total !== want) return null;
  return head.map((g) => parseInt(g, 16));
}

/** 解析 IPv6（含 `::` 压缩、内嵌 IPv4 尾段、zone index）为 128-bit BigInt；无法解析返回 null。 */
export function parseIPv6(host: string): bigint | null {
  let h = normalizeHost(host);
  if (!h.includes(':')) return null;
  if (h.includes('%')) h = h.slice(0, h.indexOf('%'));
  if (!/^[0-9a-f:.]+$/.test(h)) return null;

  // 内嵌 IPv4 尾段（如 ::ffff:127.0.0.1）→ 转成 2 个 16-bit 组，剩余部分按 6 组展开
  let v4Groups: [number, number] | null = null;
  if (h.includes('.')) {
    const lastColon = h.lastIndexOf(':');
    if (lastColon < 0) return null;
    const v4 = parseIPv4(h.slice(lastColon + 1));
    if (!v4) return null;
    v4Groups = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    h = h.slice(0, lastColon);
    if (h === '' || h === ':') return null; // '1.2.3.4' 或 ':1.2.3.4' 不是合法 IPv6
  }

  const groups = decompressGroups(h, v4Groups ? 6 : 8);
  if (!groups) return null;
  const all = v4Groups ? [...groups, ...v4Groups] : groups;
  let bits = 0n;
  for (const g of all) bits = (bits << 16n) | BigInt(g);
  return bits;
}

export function isLiteralIpHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  return parseIPv4(host) !== null || parseIPv6(host) !== null;
}

const BLOCKED_LITERAL_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata.goog']);

/** 判断归一化后的 hostname / IP 字面量是否命中被禁网段/元数据地址。 */
export function isBlockedEgressHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return true;
  if (BLOCKED_LITERAL_HOSTS.has(host)) return true;
  const v4 = parseIPv4(host);
  if (v4) {
    const [a, b] = v4;
    if (a === 127 || a === 0 || a === 10) return true; // loopback / unspecified / 10/8
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
    if (a === 192 && b === 168) return true; // 192.168/16
    if (a === 169 && b === 254) return true; // 169.254/16（含 169.254.169.254 元数据）
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
    return false;
  }
  if (host.includes(':')) {
    const bits = parseIPv6(host);
    if (bits === null) return true; // 解析不了的 IPv6 字面量一律拒绝
    if (bits === 0n) return true; // :: (unspecified)
    if (bits === 1n) return true; // ::1
    if (bits >> 32n === 0xffffn) return true; // ::ffff:0:0/96（IPv4-mapped）
    if (bits >> 118n === 0x3fan) return true; // fe80::/10 链路本地
    if (bits >> 121n === 0x7en) return true; // fc00::/7 唯一本地
    if (bits >> 112n === 0x2002n) return true; // 2002::/16 6to4（可携带任意 v4）
    return false;
  }
  return false; // 域名由 assertSafeOutboundUrlAsync 负责 DNS 解析校验
}

function resolveAllowPrivate(allowPrivateFlag?: boolean): boolean {
  if (!allowPrivateFlag) return false;
  if (process.env.NODE_ENV === 'production') {
    console.warn('[egress] allowPrivate egress override is ignored in production.');
    return false;
  }
  return true;
}

/** 校验外发 URL（同步快速路径：协议、凭据内嵌、字面量 IP/主机名）；返回归一化 URL 或抛出 Error(reason)。 */
export function assertSafeOutboundUrl(raw: string, opts: { allowPrivate?: boolean } = {}): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('invalid_url');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('unsupported_protocol');
  if (u.username || u.password) throw new Error('embedded_credentials');
  const host = normalizeHost(u.hostname);
  const allowPrivate = resolveAllowPrivate(opts.allowPrivate);
  if (isBlockedEgressHost(host) && !allowPrivate) {
    throw new Error('blocked_target');
  }
  return u;
}

/**
 * 校验外发 URL（含 DNS 解析后 IP 校验）：
 * - 字面量 IP 走同步快速路径；
 * - 普通域名通过 `lookup(host, { all: true })` 解析，任一结果命中被禁网段或解析失败一律拒绝（fail-closed）。
 */
export async function assertSafeOutboundUrlAsync(
  raw: string,
  opts: { allowPrivate?: boolean; lookupFn?: DnsLookupFn } = {},
): Promise<URL> {
  const u = assertSafeOutboundUrl(raw, opts);
  const allowPrivate = resolveAllowPrivate(opts.allowPrivate);
  if (allowPrivate) return u;
  const host = normalizeHost(u.hostname);
  if (isLiteralIpHost(host)) return u;

  const lookupFn = opts.lookupFn ?? ((h, o) => dnsLookup(h, o));
  let addrs: DnsLookupAddress[];
  try {
    addrs = await lookupFn(host, { all: true });
  } catch {
    throw new Error('dns_lookup_failed');
  }
  if (!Array.isArray(addrs) || addrs.length === 0) {
    throw new Error('dns_lookup_failed');
  }
  for (const entry of addrs) {
    if (!entry || typeof entry.address !== 'string' || !isLiteralIpHost(entry.address) || isBlockedEgressHost(entry.address)) {
      throw new Error('blocked_target');
    }
  }
  return u;
}
