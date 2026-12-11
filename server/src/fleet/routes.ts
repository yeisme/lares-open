import type { ControlPlane } from '../core.js';
import { endpointInput } from './direct.js';
import { fleetStats } from './stats.js';
import { ControlPlaneApiError } from '../errors.js';
import { sseResponse, type TimeoutServer } from './events.js';
import { proxyHttpForward, type ForwardWsData } from './forwards.js';
import { fleetEnabled, FLEET_VERSION, fleetFor, LOCAL_REF, type DispatchInput } from './service.js';
import { type FleetWsData } from './terminal-ws.js';
import { assertFleetAccess, fleetCorsHeaders, fleetOriginAllowed } from './guard.js';
import { issueTerminalTicket, PREVIEW_COOKIE_NAME, signPreviewCookieValue } from './ticket.js';
import { stripSecretText } from '../import/secrets.js';

export const FLEET_UPGRADED = new Response(null, { status: 204 });
// No `access-control-allow-origin: *` here: dispatchFleetRoutes echoes an allowed origin only.
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers });
const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const inflight = new Map<string, { digest: string; result: Promise<{ status: number; body: unknown }> }>();

type Server = TimeoutServer & { upgrade?: (request: Request, opts?: { data?: unknown }) => boolean; requestIP?: (request: Request) => { address: string } | null };

function str(v: unknown, name: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null || v === '') { if (required) throw bad(`${name} is required.`); return undefined; }
  if (typeof v !== 'string') throw bad(`${name} must be a string.`);
  if (v.length > max) throw bad(`${name} is too long (max ${max}).`);
  return v;
}

let fleetWrites = 0;
/** How long a Fleet Idempotency-Key replays its first answer (LARES_FLEET_IDEMPOTENCY_TTL_MS, default 24h). */
export function fleetIdempotencyTtlMs(): number {
  const v = Number(process.env.LARES_FLEET_IDEMPOTENCY_TTL_MS);
  return Number.isFinite(v) && v > 0 ? v : 24 * 3_600_000;
}
/** Drops expired fleet-scoped keys only; other mutation keys are not ours to touch. */
export function pruneFleetIdempotency(store: Map<string, { digest: string; result: unknown }>, now = Date.now()): number {
  const ttl = fleetIdempotencyTtlMs();
  let n = 0;
  for (const [k, v] of store) {
    if (!k.includes(':fleet:')) continue;
    if (now - ((v.result as { at?: number })?.at ?? 0) > ttl) { store.delete(k); n++; }
  }
  return n;
}

/** Runs a write once per (owner, route, Idempotency-Key); same key + same payload replays, different payload is a 409. */
async function idempotent(control: ControlPlane, owner: string, request: Request, name: string, payload: unknown, run: () => Promise<{ status: number; body: unknown }>): Promise<Response> {
  const key = request.headers.get('idempotency-key')?.trim();
  if (!key) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'This write requires an Idempotency-Key header.');
  if (key.length > 200) throw bad('Idempotency-Key is too long.');
  const scope = `${owner}:fleet:${name}:${key}`;
  const digest = JSON.stringify(payload ?? null);
  const store = control.store.mutationIdempotency;
  let prior = store.get(scope);
  // `at` rides inside `result` so the persisted record shape stays `{digest, result}`.
  if (prior && Date.now() - ((prior.result as { at?: number }).at ?? 0) > fleetIdempotencyTtlMs()) { store.delete(scope); prior = undefined; }
  if (prior) {
    if (prior.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Idempotency-Key was already used with a different payload.');
    const r = prior.result as { status: number; body: unknown };
    return json(r.body, r.status, { 'idempotency-replayed': 'true' });
  }
  const running = inflight.get(scope);
  if (running) {
    if (running.digest !== digest) throw new ControlPlaneApiError(409, 'idempotency_conflict', 'Idempotency-Key is in use with a different payload.');
    const r = await running.result;
    return json(r.body, r.status, { 'idempotency-replayed': 'true' });
  }
  const p = run();
  inflight.set(scope, { digest, result: p });
  try {
    const r = await p;
    store.set(scope, { digest, result: { ...r, at: Date.now() } });
    if (++fleetWrites % 100 === 0) pruneFleetIdempotency(store);
    return json(r.body, r.status);
  } finally { inflight.delete(scope); }
}

export function parseWindow(raw: string | null): number {
  const m = /^(\d+)(m|h)$/.exec(raw ?? '1h');
  if (!m) throw bad('window must look like 30m, 1h, 6h.');
  return Math.min(Number(m[1]) * (m[2] === 'h' ? 3_600_000 : 60_000), 24 * 3_600_000);
}

/** Fleet routes (owner already resolved). Returns undefined when the path is not a fleet path. */
export async function dispatchFleetRoutes(request: Request, url: URL, owner: string, control: ControlPlane, server?: Server): Promise<Response | undefined> {
  const p = url.pathname;
  if (p !== '/v1/fleet' && !p.startsWith('/v1/fleet/')) return undefined;
  const m = request.method;
  if (m === 'OPTIONS') return undefined;
  const upgrade = request.headers.get('upgrade')?.toLowerCase() === 'websocket';
  assertFleetAccess(request, server, m !== 'GET' || upgrade);
  const res = await routeFleet(request, url, owner, control, server);
  if (res && res !== FLEET_UPGRADED) for (const [k, v] of Object.entries(fleetCorsHeaders(request))) res.headers.set(k, v);
  return res;
}

async function routeFleet(request: Request, url: URL, owner: string, control: ControlPlane, server?: Server): Promise<Response | undefined> {
  const p = url.pathname;
  const m = request.method;
  const hub = fleetFor(control);
  const body = async (): Promise<Record<string, unknown>> => {
    const v: unknown = await request.json().catch(() => ({}));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  };

  if (!fleetEnabled()) {
    if (m === 'GET' && p === '/v1/fleet') {
      return json({ schema: 'lares.fleet.v1', hub: { machine_ref: LOCAL_REF, label: 'hub', version: FLEET_VERSION }, enabled: false, counts: { running: 0, needs_you: 0, reported: 0, machines: 0, machines_connected: 0 }, machines: [], threads: [], quota_attention: 0, sampled_at: new Date().toISOString(), cursor: 0 });
    }
    if (m === 'GET' && p === '/v1/fleet/machines') return json({ schema: 'lares.fleet.machines.v1', machines: [] });
    if (m === 'GET' && p === '/v1/fleet/threads') return json({ schema: 'lares.fleet.threads.v1', threads: [] });
    if (m === 'GET' && p === '/v1/fleet/quota') return json({ schema: 'lares.fleet.quota.v1', accounts: [], attention: 0, items: [] });
    throw new ControlPlaneApiError(404, 'feature_disabled', 'Lares Fleet is disabled (LARES_FLEET_ENABLED=false).');
  }

  // a ticket mints nothing durable, so it needs no Idempotency-Key; every call returns a fresh one
  const tk = /^\/v1\/fleet\/terminals\/([^/]+)\/ticket$/.exec(p);
  if (m === 'POST' && tk) {
    const ref = decodeURIComponent(tk[1]!);
    hub.thread(owner, ref); // 404 for unknown / foreign threads
    return json(issueTerminalTicket(owner, ref), 201, { 'cache-control': 'no-store' });
  }

  const ftk = /^\/v1\/fleet\/forwards\/([^/]+)\/ticket$/.exec(p);
  if (m === 'POST' && ftk) {
    const ref = decodeURIComponent(ftk[1]!);
    return json(hub.issueForwardAccessTicket(owner, ref, url), 201, { 'cache-control': 'no-store' });
  }

  const fproxy = /^\/v1\/fleet\/forwards\/([^/]+)\/proxy(\/.*)?$/.exec(p);
  if (fproxy) {
    const ref = decodeURIComponent(fproxy[1]!);
    const prefix = `/v1/fleet/forwards/${encodeURIComponent(ref)}/proxy`;
    if (url.searchParams.has('__lares_preview_ticket')) {
      const cleanUrl = new URL(url.toString());
      cleanUrl.searchParams.delete('__lares_preview_ticket');
      const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
      return new Response(null, {
        status: 302,
        headers: {
          location: cleanUrl.pathname + cleanUrl.search,
          'set-cookie': `${PREVIEW_COOKIE_NAME}=${signPreviewCookieValue(owner, ref)}; Path=${prefix}; HttpOnly; SameSite=Lax; Max-Age=14400${secure ? '; Secure' : ''}`,
          'cache-control': 'no-store',
        },
      });
    }
    const subPath = (fproxy[2] || '/') + url.search;
    if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      if (!fleetOriginAllowed(request)) throw new ControlPlaneApiError(403, 'origin_forbidden', 'Cross-origin WebSocket connections are not allowed.');
      hub.forwardGet(owner, ref);
      const data: ForwardWsData = {
        kind: 'forward_proxy_ws',
        host: hub.forwardHost(),
        owner,
        forward_ref: ref,
        path_and_query: subPath,
        ...(request.headers.get('sec-websocket-protocol') ? { protocol: request.headers.get('sec-websocket-protocol')! } : {}),
        pending: [],
      };
      if (!server?.upgrade?.(request, { data })) throw new ControlPlaneApiError(400, 'upgrade_failed', 'WebSocket upgrade failed.');
      return FLEET_UPGRADED;
    }
    return await proxyHttpForward(hub.forwardHost(), owner, ref, request, subPath, { mode: 'path_proxy', pathPrefix: prefix });
  }

  if ((m === 'POST' || m === 'DELETE') && !request.headers.get('idempotency-key')?.trim()) {
    throw new ControlPlaneApiError(400, 'idempotency_key_required', 'This write requires an Idempotency-Key header.');
  }

  const executionMatch = /^\/v1\/fleet\/executions\/([^/]+)(\/reconcile)?$/.exec(p);
  if (m === 'GET' && executionMatch) {
    const ref = executionMatch[1]!;
    return json(executionMatch[2] ? await hub.reconcileFleetExecution(owner, ref) : hub.executions.get(owner, ref));
  }
  if (m === 'GET' && p === '/v1/fleet') return json(hub.overview(owner));
  if (m === 'GET' && p === '/v1/fleet/machines') return json({ schema: 'lares.fleet.machines.v1', machines: hub.machines(owner) });

  if (m === 'GET' && p === '/v1/fleet/stats') {
    const range = url.searchParams.get('range') ?? '24h';
    if (range !== '24h' && range !== '7d') throw bad('range must be 24h or 7d.');
    return json(fleetStats(control, hub, owner, range, url.searchParams.get('host_ref') || undefined));
  }
  if (m === 'GET' && (p === '/v1/fleet/hosts/direct' || p === '/v1/fleet/hosts')) return json({ hosts: hub.directHosts(owner) });
  if (m === 'POST' && p === '/v1/fleet/hosts/probe') {
    const input = endpointInput(await body());
    return idempotent(control, owner, request, 'hosts.probe', input, async () => ({ status: 200, body: await hub.probeDirect(owner, input) }));
  }
  if (m === 'POST' && p === '/v1/fleet/hosts/connect') {
    const { services: _discoveryHint, ...fields } = await body();
    const input = endpointInput(fields, undefined, true);
    return idempotent(control, owner, request, 'hosts.connect', input, async () => ({ status: 201, body: await hub.saveEndpoint(owner, fields) }));
  }
  const endpoint = /^\/v1\/fleet\/hosts\/([\w.-]+)\/endpoint$/.exec(p);
  if (endpoint && m === 'PATCH') {
    const fields = await body();
    if (!Object.keys(fields).length) throw bad('An endpoint patch is required.');
    return idempotent(control, owner, request, 'hosts.update.' + endpoint[1], fields, async () => ({ status: 200, body: await hub.saveEndpoint(owner, fields, endpoint[1]) }));
  }
  if (endpoint && m === 'DELETE') {
    return idempotent(control, owner, request, 'hosts.remove.' + endpoint[1], {}, async () => {
      await hub.removeEndpoint(owner, endpoint[1]!);
      return { status: 200, body: { removed: true } };
    });
  }

  if (m === 'POST' && p === '/v1/fleet/machines/probe') {
    const b = await body();
    const target = str(b.ssh_target, 'ssh_target', 255)!;
    const label = str(b.label, 'label', 80, false);
    return idempotent(control, owner, request, 'probe', { target, label }, async () => {
      const r = await hub.probe(owner, target, label);
      return { status: 200, body: { schema: 'lares.fleet.probe.v1', probe_ref: r.probe_ref, ssh_target: r.ssh_target, host_key_fingerprint: r.host_key_fingerprint, host_key_type: r.host_key_type } };
    });
  }
  if (m === 'POST' && p === '/v1/fleet/machines') {
    const b = await body();
    const probe = str(b.probe_ref, 'probe_ref', 100)!;
    const fp = str(b.confirm_fingerprint, 'confirm_fingerprint', 200)!;
    const label = str(b.label, 'label', 80, false);
    return idempotent(control, owner, request, 'machines.add', { probe, fp, label }, async () => ({ status: 201, body: { schema: 'lares.fleet.machine.v1', machine: hub.addMachine(owner, probe, fp, label) } }));
  }
  const mm = /^\/v1\/fleet\/machines\/([^/]+)(?:\/(update|restart))?$/.exec(p);
  if (mm) {
    const ref = decodeURIComponent(mm[1]!);
    if (m === 'POST' && mm[2] === 'update') {
      const b = await body();
      return idempotent(control, owner, request, `machines.update.${ref}`, { force: b.force === true }, async () => ({ status: 200, body: { schema: 'lares.fleet.machine.v1', machine: await hub.update(owner, ref, b.force === true) } }));
    }
    if (m === 'POST' && mm[2] === 'restart') return idempotent(control, owner, request, `machines.restart.${ref}`, {}, async () => ({ status: 200, body: { schema: 'lares.fleet.machine.v1', machine: await hub.restart(owner, ref) } }));
    if (m === 'DELETE' && !mm[2]) return idempotent(control, owner, request, `machines.delete.${ref}`, {}, async () => { await hub.remove(owner, ref); return { status: 200, body: { schema: 'lares.fleet.removed.v1', removed: true } }; });
  }

  const mws = /^\/v1\/fleet\/machines\/([^/]+)\/(fs\/roots|fs\/list|fs\/search|fs\/read|git\/diff|ports)$/.exec(p);
  if (m === 'GET' && mws) {
    const ref = decodeURIComponent(mws[1]!);
    const kind = mws[2]!;
    if (kind === 'fs/roots') {
      return json({ schema: 'lares.fleet.fs_roots.v1', ...(await hub.fsRoots(owner, ref, url.searchParams.get('thread_cwd') || undefined)) });
    }
    if (kind === 'fs/list') {
      const root = str(url.searchParams.get('root') ?? undefined, 'root', 1024)!;
      const limit = Number(url.searchParams.get('limit') ?? 0) || undefined;
      return json({ schema: 'lares.fleet.fs_list.v1', ...(await hub.fsList(owner, ref, { root, path: url.searchParams.get('path') ?? '', show_hidden: url.searchParams.get('show_hidden') === '1' || url.searchParams.get('show_hidden') === 'true', limit })) });
    }
    if (kind === 'fs/search') {
      const root = str(url.searchParams.get('root') ?? undefined, 'root', 1024)!;
      const q = str(url.searchParams.get('q') ?? '', 'q', 200, false) ?? '';
      const limit = Number(url.searchParams.get('limit') ?? 0) || undefined;
      return json({ schema: 'lares.fleet.fs_search.v1', ...(await hub.fsSearch(owner, ref, { root, query: q, limit })) });
    }
    if (kind === 'fs/read') {
      const root = str(url.searchParams.get('root') ?? undefined, 'root', 1024)!;
      const fpath = str(url.searchParams.get('path') ?? undefined, 'path', 1024)!;
      const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
      return json({ schema: 'lares.fleet.fs_read.v1', file: await hub.fsRead(owner, ref, { root, path: fpath, offset_bytes: offset }) });
    }
    if (kind === 'git/diff') {
      const cwd = str(url.searchParams.get('cwd') ?? undefined, 'cwd', 1024)!;
      const fpath = str(url.searchParams.get('path') ?? undefined, 'path', 1024, false);
      const staged = url.searchParams.get('staged') === '1' || url.searchParams.get('staged') === 'true';
      return json({ schema: 'lares.fleet.git_diff.v1', diff: await hub.gitDiff(owner, ref, { cwd, path: fpath, staged }) });
    }
    if (kind === 'ports') {
      const includeSys = url.searchParams.get('include_system') === '1' || url.searchParams.get('include_system') === 'true';
      return json({ schema: 'lares.fleet.ports.v1', ports: await hub.portsList(owner, ref, includeSys) });
    }
  }

  if (m === 'GET' && p === '/v1/fleet/forwards') {
    return json({ schema: 'lares.fleet.forwards.v1', forwards: hub.forwardsList(owner, { machine: url.searchParams.get('machine') || undefined, thread: url.searchParams.get('thread') || undefined }) });
  }
  if (m === 'POST' && p === '/v1/fleet/forwards') {
    const b = await body();
    const machineRef = str(b.machine_ref, 'machine_ref', 100)!;
    const remotePort = Number(b.remote_port);
    const remoteHost = str(b.remote_host, 'remote_host', 200, false);
    const label = str(b.label, 'label', 80, false);
    const protocol = b.protocol === 'ws' || b.protocol === 'tcp' ? b.protocol : 'http';
    const exposure = b.exposure === 'path_proxy' || b.exposure === 'desktop_local' ? b.exposure : 'preview_origin';
    const threadRef = str(b.thread_ref, 'thread_ref', 100, false);
    const localPortHint = typeof b.local_port_hint === 'number' ? b.local_port_hint : undefined;
    return idempotent(control, owner, request, 'forwards.create', { machineRef, remotePort, remoteHost, label, protocol, exposure, threadRef, localPortHint }, async () => ({
      status: 201,
      body: { schema: 'lares.fleet.forward.v1', forward: hub.createForward(owner, { machine_ref: machineRef, remote_port: remotePort, remote_host: remoteHost, label, protocol, exposure, thread_ref: threadRef, local_port_hint: localPortHint }) },
    }));
  }
  const fm = /^\/v1\/fleet\/forwards\/([^/]+)(?:\/(start|stop|tcp))?$/.exec(p);
  if (fm) {
    const ref = decodeURIComponent(fm[1]!);
    const act = fm[2];
    if (m === 'GET' && !act) return json({ schema: 'lares.fleet.forward.v1', forward: hub.forwardGet(owner, ref) });
    if (m === 'POST' && act === 'start') return idempotent(control, owner, request, `forwards.start.${ref}`, {}, async () => ({ status: 200, body: { schema: 'lares.fleet.forward.v1', forward: hub.startForward(owner, ref) } }));
    if (m === 'POST' && act === 'stop') return idempotent(control, owner, request, `forwards.stop.${ref}`, {}, async () => ({ status: 200, body: { schema: 'lares.fleet.forward.v1', forward: hub.stopForward(owner, ref) } }));
    if (m === 'DELETE' && !act) return idempotent(control, owner, request, `forwards.delete.${ref}`, {}, async () => { hub.removeForward(owner, ref); return { status: 200, body: { schema: 'lares.fleet.removed.v1', removed: true } }; });
    if (m === 'GET' && act === 'tcp') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new ControlPlaneApiError(426, 'upgrade_required', 'This endpoint requires a WebSocket upgrade.');
      if (!fleetOriginAllowed(request)) throw new ControlPlaneApiError(403, 'origin_forbidden', 'Cross-origin WebSocket connections are not allowed.');
      hub.forwardGet(owner, ref);
      const data: ForwardWsData = { kind: 'forward_tcp', host: hub.forwardHost(), owner, forward_ref: ref, pending: [] };
      if (!server?.upgrade?.(request, { data })) throw new ControlPlaneApiError(400, 'upgrade_failed', 'WebSocket upgrade failed.');
      return FLEET_UPGRADED;
    }
  }

  if (m === 'GET' && p === '/v1/fleet/telemetry') return json(hub.telemetry(owner, parseWindow(url.searchParams.get('window'))));
  if (m === 'GET' && p === '/v1/fleet/quota') return json({ schema: 'lares.fleet.quota.v1', ...hub.quotaView(owner) });
  if (m === 'GET' && p === '/v1/fleet/placement') {
    const runtime = str(url.searchParams.get('runtime') ?? undefined, 'runtime', 40)!;
    return json({ schema: 'lares.fleet.placement.v1', candidates: await hub.placements(owner, runtime, url.searchParams.get('cwd') ?? undefined) });
  }

  if (m === 'GET' && p === '/v1/fleet/threads') {
    const botRef = url.searchParams.get('bot_ref') || url.searchParams.get('bot') || undefined;
    const unassignedParam = url.searchParams.get('unassigned');
    const unassigned = unassignedParam === 'true' || unassignedParam === '1';
    return json({
      schema: 'lares.fleet.threads.v1',
      threads: hub.threadList(owner, {
        machine: url.searchParams.get('machine') || undefined,
        bot_ref: botRef,
        ...(unassigned ? { unassigned: true } : {}),
      }),
    });
  }
  const tb = /^\/v1\/fleet\/threads\/([^/]+)\/binding$/.exec(p);
  if (m === 'PATCH' && tb) {
    const ref = decodeURIComponent(tb[1]!);
    const b = await body();
    if (!('bot_ref' in b)) throw bad('bot_ref is required (string or null).');
    const botRef = b.bot_ref === null ? null : str(b.bot_ref, 'bot_ref', 100, true)!;
    const thread = hub.bindThreadToBot(owner, ref, botRef);
    return json({ schema: 'lares.fleet.thread.binding.v1', thread });
  }
  if (m === 'POST' && p === '/v1/fleet/threads') {
    const b = await body();
    const w = b.worktree && typeof b.worktree === 'object' ? (b.worktree as Record<string, unknown>) : undefined;
    const ptyMode = b.pty_mode === 'raw' || b.pty_mode === 'auto' ? b.pty_mode : undefined;
    const input: DispatchInput = {
      machine_ref: str(b.machine_ref, 'machine_ref', 100, false), cwd: str(b.cwd, 'cwd', 1024)!, runtime: str(b.runtime, 'runtime', 40)!, prompt: str(b.prompt, 'prompt', 50_000)!,
      title: str(b.title, 'title', 120, false), bot_ref: str(b.bot_ref, 'bot_ref', 100, false),
      ...(ptyMode ? { pty_mode: ptyMode } : {}),
      ...(w ? { worktree: { branch: str(w.branch, 'worktree.branch', 200, false), base: str(w.base, 'worktree.base', 200, false) } } : {}),
    };
    if (!/^[A-Za-z0-9._-]{1,40}$/.test(input.runtime)) throw bad('runtime is invalid.');
    return idempotent(control, owner, request, 'threads.create', input, async () => {
      const r = await hub.dispatch(owner, input, 'user', request.headers.get('idempotency-key')!);
      return { status: 201, body: { schema: 'lares.fleet.dispatch.v1', thread: r.thread, placement: r.placement } };
    });
  }

  const tm = /^\/v1\/fleet\/threads\/([^/]+)\/(prompt|stop|settle|move|read|transcript|to-todo|capture-artifact)$/.exec(p);
  if (tm) {
    const ref = decodeURIComponent(tm[1]!);
    const act = tm[2]!;
    if (m === 'GET' && act === 'read') {
      const lines = Math.min(Math.max(Number(url.searchParams.get('lines') ?? 200) || 200, 1), 2000);
      return json({ schema: 'lares.fleet.read.v1', text: await hub.read(owner, ref, lines) });
    }
    if (m === 'GET' && act === 'transcript') {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? 120) || 120, 1), 400);
      return json({ schema: 'lares.fleet.transcript.v1', ...(await hub.readTranscript(owner, ref, limit)) });
    }
    if (m === 'POST') {
      const b = await body();
      const wrap = (fn: () => Promise<Record<string, unknown>> | Record<string, unknown>, payload: unknown) =>
        idempotent(control, owner, request, `threads.${act}.${ref}`, payload, async () => ({ status: 200, body: { schema: `lares.fleet.thread.${act}.v1`, ...(await fn()) } }));
      if (act === 'prompt') { const text = str(b.text, 'text', 50_000)!; return wrap(async () => ({ thread: await hub.prompt(owner, ref, text) }), { text }); }
      if (act === 'stop') return wrap(async () => ({ thread: await hub.stopThread(owner, ref) }), {});
      if (act === 'settle') return wrap(() => ({ thread: hub.settle(owner, ref) }), {});
      if (act === 'move') { const target = str(b.target_machine_ref, 'target_machine_ref', 100)!; return wrap(async () => ({ ...(await hub.move(owner, ref, target)) }), { target }); }
      if (act === 'to-todo') {
        const titleOverride = str(b.title, 'title', 200, false);
        const priority = str(b.priority, 'priority', 10, false);
        const projectRefInput = str(b.project_ref, 'project_ref', 100, false);
        return wrap(() => {
          const thr = hub.thread(owner, ref);
          let projectRef = projectRefInput;
          if (!projectRef && thr.project) {
            const existing = control.todos.listProjects(owner).find((pr) => pr.name === thr.project || pr.name === `Herdr · ${thr.project}`);
            if (existing) projectRef = existing.project_ref;
            else {
              const createdProj = control.todos.createProject(owner, {
                name: thr.project,
                color: 'teal',
                icon: '🖥️',
                prop_defs: [
                  { key: 'thread_ref', label: '线程', type: 'text' },
                  { key: 'branch', label: '分支', type: 'text' },
                ],
              }, `${request.headers.get('idempotency-key')}-prj`);
              projectRef = createdProj.project.project_ref;
            }
          }
          const validPrio = priority === 'p0' || priority === 'p1' || priority === 'p2' || priority === 'p3' ? priority : undefined;
          const fallbackPrio = thr.status === 'needs_you' ? 'p0' : 'p1';
          const created = control.todos.create(owner, {
            title: titleOverride ?? `跟进线程：${thr.title}`,
            body: [
              `线程：${thr.thread_ref}`,
              `运行时：${thr.runtime}`,
              thr.cwd ? `目录：${thr.cwd}` : '',
              thr.branch ? `分支：${thr.branch}${thr.dirty ? `（${thr.dirty} 处未提交）` : ''}` : '',
            ].filter(Boolean).join('\n'),
            priority: validPrio ?? fallbackPrio,
            assignee: thr.bot_ref ? { kind: 'bot', ref: thr.bot_ref } : { kind: 'me' },
            tags: ['Herdr', thr.runtime],
            ...(projectRef ? { project_ref: projectRef } : {}),
            ...(projectRef ? {
              props: {
                thread_ref: thr.thread_ref,
                ...(thr.branch ? { branch: thr.branch } : {}),
              },
            } : {}),
          }, `${request.headers.get('idempotency-key')}-todo`);
          return { todo: created.todo, thread: thr };
        }, { titleOverride, priority, projectRefInput });
      }
      if (act === 'capture-artifact') {
        const titleOverride = str(b.title, 'title', 120, false);
        const lines = Math.min(Math.max(Number(b.lines ?? 400) || 400, 10), 1000);
        const fallback = str(b.snapshot_text, 'snapshot_text', 200_000, false);
        const todoRef = str(b.todo_ref, 'todo_ref', 100, false);
        return wrap(async () => {
          const thr = hub.thread(owner, ref);
          let rawText = '';
          try {
            rawText = await hub.read(owner, ref, lines);
          } catch (err) {
            if (fallback) rawText = fallback;
            else throw err;
          }
          const clean = stripSecretText(rawText || `(empty terminal output for ${thr.thread_ref})`).text;
          const art = control.artifacts.createArtifact(owner, {
            kind: 'markdown',
            title: titleOverride ?? `终端快照：${thr.title}`,
            mime: 'text/markdown',
            sensitivity: 'private',
            thread_ref: thr.thread_ref,
            ...(thr.bot_ref ? { bot_ref: thr.bot_ref } : {}),
            ...(todoRef ? { todo_ref: todoRef } : {}),
            tags: ['终端快照', thr.runtime],
            collection: '终端日志',
            preview: { excerpt: clean.slice(-260) },
            content: { text: `# ${thr.title}\n\n- thread_ref: \`${thr.thread_ref}\`\n- runtime: \`${thr.runtime}\`\n${thr.branch ? `- branch: \`${thr.branch}\`\n` : ''}\n\`\`\`text\n${clean}\n\`\`\`\n` },
          });
          return { artifact: control.artifacts.project(art, control.store.deviceLocked.get(owner) ?? false) };
        }, { titleOverride, lines, todoRef });
      }
    }
  }

  if (m === 'GET' && p === '/v1/fleet/events') {
    const raw = request.headers.get('last-event-id') ?? url.searchParams.get('cursor') ?? '0';
    if (request.headers.get('accept')?.includes('text/event-stream')) return sseResponse(request, server, hub.events, owner, raw);
    const cursor = Number(raw);
    const events = Number.isInteger(cursor) && cursor >= 0 ? hub.events.since(owner, cursor) : undefined;
    if (!events) throw new ControlPlaneApiError(410, 'cursor_expired', 'Event cursor has expired; fetch /v1/fleet again.', false, 'fetch_overview');
    return json({ schema: 'lares.fleet.events.v1', cursor: hub.events.latest, events });
  }

  const wm = /^\/v1\/fleet\/terminals\/([^/]+)\/stream$/.exec(p);
  if (m === 'GET' && wm) {
    const ref = decodeURIComponent(wm[1]!);
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') throw new ControlPlaneApiError(426, 'upgrade_required', 'This endpoint requires a WebSocket upgrade.');
    if (!fleetOriginAllowed(request)) throw new ControlPlaneApiError(403, 'origin_forbidden', 'Cross-origin WebSocket connections are not allowed.');
    hub.thread(owner, ref); // 404 for unknown / foreign threads before upgrading
    const rawMode = url.searchParams.get('mode');
    const mode = rawMode === 'raw' || rawMode === 'raster' || rawMode === 'auto' ? rawMode : undefined;
    const colsNum = Number(url.searchParams.get('cols') ?? 0);
    const rowsNum = Number(url.searchParams.get('rows') ?? 0);
    const cols = Number.isInteger(colsNum) && colsNum >= 20 && colsNum <= 300 ? colsNum : undefined;
    const rows = Number.isInteger(rowsNum) && rowsNum >= 8 && rowsNum <= 120 ? rowsNum : undefined;
    const data: FleetWsData = {
      control,
      owner,
      thread_ref: ref,
      ...(mode ? { mode } : {}),
      ...(cols ? { cols } : {}),
      ...(rows ? { rows } : {}),
    };
    if (!server?.upgrade?.(request, { data })) throw new ControlPlaneApiError(400, 'upgrade_failed', 'WebSocket upgrade failed.');
    return FLEET_UPGRADED;
  }

  throw new ControlPlaneApiError(404, 'not_found', 'Unknown fleet route.');
}
