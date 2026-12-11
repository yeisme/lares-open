import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { ControlPlaneApiError } from '../errors.js';
export { ControlPlaneApiError };
export interface ProxyRequest { url: string; method?: string; headers?: Record<string, string>; body?: string | ArrayBuffer | Uint8Array; credentialRef?: string; credentialHeader?: 'authorization' | 'x-api-key' }
export interface SecurityAuditEntry { event: string; pluginId: string; url?: string; reason?: string; at: string }
export interface CredentialProxyOptions { pluginId?: string; permissions: string[]; networkAllowlist: string[]; audit?: (entry: SecurityAuditEntry) => void; fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>; allowPrivateTestHosts?: boolean; resolver?: HostResolver }
export type ResolvedAddress = { address: string; family: number };
export type HostResolver = (hostname: string) => Promise<ResolvedAddress[]>;
const defaultResolver: HostResolver = (hostname) => lookup(hostname, { all: true, verbatim: true });
const MAX_REDIRECTS = 5;
const SAFE_CROSS_HOST_HEADERS = ['accept', 'accept-language', 'content-type', 'user-agent'];

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['64:ff9b:1::', 48],
] as const) blocked.addSubnet(net, bits, 'ipv6');

/** Extract the IPv4 embedded in mapped (::ffff:), compatible (::a.b.c.d), NAT64 (64:ff9b::/96) and 6to4 (2002::/16) addresses. */
const embeddedV4 = (v6: string): string | undefined => {
  const groups = expandV6(v6);
  if (!groups) return undefined;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [number, number, number, number, number, number, number, number];
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return v4(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return v4(g6, g7);
  if (g0 === 0x2002) return v4(g1, g2);
  return undefined;
};
const expandV6 = (addr: string): number[] | undefined => {
  let a = addr;
  const dotted = a.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[2]!.split('.').map(Number);
    if (o.some((n) => n > 255)) return undefined;
    a = `${dotted[1]}${((o[0]! << 8) | o[1]!).toString(16)}:${((o[2]! << 8) | o[3]!).toString(16)}`;
  }
  const [head, tail, extra] = a.split('::');
  if (extra !== undefined) return undefined;
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - h.length - t.length;
  if (fill < 0 || (tail === undefined && h.length !== 8)) return undefined;
  const out = [...h, ...Array(fill).fill('0'), ...t].map((x) => parseInt(x, 16));
  return out.length === 8 && out.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? out : undefined;
};

export const privateHost = (hostname: string): boolean => {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/%.*$/, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  const family = isIP(h);
  if (family === 0) return false; // a non-literal hostname is judged by what it resolves to
  if (family === 4) return blocked.check(h, 'ipv4') || h === '255.255.255.255';
  if (blocked.check(h, 'ipv6')) return true;
  const v4 = embeddedV4(h);
  return v4 !== undefined && (blocked.check(v4, 'ipv4') || v4 === '255.255.255.255');
};

export class CredentialRefProxy {
  private vault = new Map<string, string>();
  constructor(private readonly audit: (entry: SecurityAuditEntry) => void = () => {}) {}
  put(value: string, id = crypto.randomUUID().replaceAll('-', '')) { const ref = `cred_${id}`; this.vault.set(ref, value); return ref; }
  storeCredential(value: string, id?: string) { return this.put(value, id); }
  revoke(ref: string) { this.vault.delete(ref); }
  has(ref: string) { return this.vault.has(ref); }
  create(plugin: CredentialProxyOptions) {
    const fetchImpl = plugin.fetchImpl ?? fetch;
    return { fetch: async (request: ProxyRequest): Promise<Response> => {
      let url: URL;
      try { url = new URL(request.url); } catch { return this.deny(plugin, request.url, 'invalid_url'); }
      const permitted = plugin.permissions.includes('secrets.ref') && plugin.permissions.includes('network.allowlist');
      if (!permitted || url.protocol !== 'https:') return this.deny(plugin, request.url, 'network_or_secret_permission_denied');
      if (request.credentialRef && !this.vault.has(request.credentialRef)) return this.deny(plugin, request.url, 'unknown_credential_ref');
      const resolver = plugin.resolver ?? defaultResolver;
      let method = request.method ?? 'GET';
      let body: BodyInit | null | undefined = request.body as BodyInit | null;
      let headers = new Headers(request.headers); headers.delete('authorization'); headers.delete('proxy-authorization'); headers.delete('x-api-key');
      const credentialHost = url.hostname.toLowerCase();
      let response!: Response;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const hostname = url.hostname.toLowerCase();
        const domainOk = plugin.networkAllowlist.some((domain) => domain !== '*' && hostname === domain.toLowerCase());
        if (url.protocol !== 'https:' || !domainOk || (!plugin.allowPrivateTestHosts && privateHost(hostname))) return this.deny(plugin, url.href, 'network_or_secret_permission_denied');
        // DNS rebinding defence: resolve once, reject if ANY address is blocked, then connect to the pinned address.
        let addresses: ResolvedAddress[];
        try { addresses = await resolver(hostname.replace(/^\[|\]$/g, '')); } catch { return this.deny(plugin, url.href, 'dns_resolution_failed'); }
        if (!addresses.length) return this.deny(plugin, url.href, 'dns_resolution_failed');
        if (!plugin.allowPrivateTestHosts && addresses.some((a) => privateHost(a.address))) return this.deny(plugin, url.href, 'network_or_secret_permission_denied');
        const pinned = addresses[0]!.address;
        const pinnedUrl = new URL(url.href);
        pinnedUrl.hostname = pinned.includes(':') && !pinned.startsWith('[') ? `[${pinned}]` : pinned;
        const hopHeaders = new Headers(headers);
        hopHeaders.set('Host', url.host);
        if (request.credentialRef && hostname === credentialHost) {
          if (request.credentialHeader === 'x-api-key') hopHeaders.set('x-api-key', this.vault.get(request.credentialRef)!);
          else hopHeaders.set('Authorization', `Bearer ${this.vault.get(request.credentialRef)}`);
        }
        // `tls.serverName` keeps SNI/cert verification on the original hostname (Bun); redirects are followed manually.
        response = await fetchImpl(pinnedUrl.href, { method, headers: hopHeaders, body: body ?? null, redirect: 'manual', tls: { serverName: hostname } } as RequestInit);
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) break;
        if (hop === MAX_REDIRECTS) return this.deny(plugin, url.href, 'too_many_redirects');
        const previousHost = url.hostname.toLowerCase();
        try { url = new URL(location, url); } catch { return this.deny(plugin, url.href, 'invalid_url'); }
        if (url.hostname.toLowerCase() !== previousHost) {
          // Cross-host hop: forward only a small safe header set (no cookies, auth or custom headers) and never a body on 307/308.
          if ((response.status === 307 || response.status === 308) && body != null) return this.deny(plugin, url.href, 'cross_host_redirect_with_body');
          const safe = new Headers();
          for (const name of SAFE_CROSS_HOST_HEADERS) { const v = headers.get(name); if (v !== null) safe.set(name, v); }
          headers = safe;
        }
        if (response.status !== 307 && response.status !== 308) { if (method !== 'GET' && method !== 'HEAD') method = 'GET'; body = undefined; headers.delete('content-type'); headers.delete('content-length'); }
      }
      const safeHeaders = new Headers(response.headers); safeHeaders.delete('authorization'); safeHeaders.delete('proxy-authorization'); safeHeaders.delete('x-api-key');
      return new Response(await response.arrayBuffer(), { status: response.status, statusText: response.statusText, headers: safeHeaders });
    }};
  }
  proxyFor(plugin: CredentialProxyOptions) { return this.create(plugin); }
  private deny(plugin: CredentialProxyOptions, url: string, reason: string): never { this.audit({ event: 'plugin.security_denied', pluginId: plugin.pluginId ?? 'unknown', url, reason, at: new Date().toISOString() }); throw new ControlPlaneApiError(403, 'plugin_permission_denied', reason); }
}
export default CredentialRefProxy;
