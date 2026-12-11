import { bindDelegationRuntime } from '../subagents/runtime-turn.js';
import { createHash } from 'node:crypto';
import { FleetExecutions, type FleetExecution } from './executions.js';
import { ACK_SLA_MS, type Clock } from './execution-sla.js';
import { sweepChildExecutions, watchChildExecutions } from '../subagents/execution.js';
import { hostname as osHostname } from 'node:os';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { FleetEventLog } from './events.js';
import { PreviewOriginManager, type ForwardRuntimeHost, type TunnelChannel } from './forwards.js';
import { NodeError, NodeLink, sshTargetProblem, type LinkEvent } from './node-link.js';
import { rankPlacements, scorePlacement } from './placement.js';
import { attentionCount, attentionItems, quotaIntervalMs, runtimeQuota, sanitizeAccounts, type QuotaAttentionItem } from './quota.js';
import { distSidecarDigest, fleetDir, localNodeBinary, nodeVersion, SshManager } from './ssh-manager.js';
import type { HostDirectEndpoint, HostProbeRequest, HostProbeResponse } from '../../../packages/contracts/src/fleet-direct.js';
import { endpointInput, probeEndpoint } from './direct.js';
import { FleetStore } from './store.js';
import { PRIORITY, projectAgent, projectName, sortThreads, threadRef } from './threads.js';
import { issueForwardTicket } from './ticket.js';
import { stripSecretText } from '../import/secrets.js';
import type { FleetForward, FleetForwardDoc, FleetThread, ForwardExposure, ForwardProtocol, Hello, ListeningPort, Machine, MachineDoc, MachineState, NodeAgent, Placement, ProbeDoc, QuotaAccount, Sample, TranscriptItem, TranscriptSnapshot } from './types.js';

export const FLEET_VERSION = '0.1.0';
export const fleetEnabled = (): boolean => process.env.LARES_FLEET_ENABLED?.trim().toLowerCase() !== 'false';
export const LOCAL_REF = 'mach_local';
const PROBE_TTL_MS = 10 * 60_000;
const GIT_TTL_MS = 30_000;

type MachineRt = {
  doc: MachineDoc; owner: string; link?: NodeLink; observability: 'connected' | 'observability_disconnected';
  sample?: Sample; heat: Machine['heat']; git: Map<string, { at: number; branch?: string; dirty?: number; toplevel?: string }>; fixture?: boolean; updatedFor?: string; liveTerminals?: Set<string>;
};
export type DispatchInput = { machine_ref?: string; cwd: string; runtime: string; prompt: string; title?: string; bot_ref?: string; pty_mode?: 'auto' | 'raw'; worktree?: { branch?: string; base?: string } };

const apiErr = (status: number, code: string, message: string, retryable = false) => new ControlPlaneApiError(status, code, message, retryable);
const invalid = (m: string) => apiErr(400, 'invalid_argument', m);
const rid = (p: string) => `${p}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;

export function heatOf(s?: Sample): Machine['heat'] {
  if (!s) return 'cool';
  const load = s.ncpu > 0 ? s.load1 / s.ncpu : 0;
  if (s.cpu_pct >= 85 || load >= 1.5) return 'burning';
  if (s.cpu_pct >= 60 || load >= 0.9) return 'warm';
  return 'cool';
}

function mapNodeError(err: unknown): Error {
  if (!(err instanceof NodeError)) return err instanceof Error ? err : new Error(String(err));
  const status = ({ not_found: 404, invalid_argument: 400, busy: 409, unsupported: 422, sensitive_blocked: 403, forbidden: 403, connection_refused: 502, herdr_unavailable: 503, timeout: 504, disconnected: 503 } as Record<string, number>)[err.code] ?? 502;
  return apiErr(status, `node_${err.code}`, err.message, err.code === 'timeout' || err.code === 'disconnected' || err.code === 'herdr_unavailable');
}

export class FleetHub {
  readonly store = new FleetStore();
  readonly events = new FleetEventLog();
  private rts = new Map<string, MachineRt>();
  private threads = new Map<string, FleetThread>();
  private threadSessions = new Map<string, { path: string; kind?: string; runtime: string }>();
  private quota = new Map<string, QuotaAccount[]>();
  private throughput: { at: number; type: 'started' | 'done'; owner: string }[] = [];
  private locks = new Map<string, Promise<unknown>>();
  private frameSubs = new Map<string, (f: { seq: number; text: string }) => void>();
  private rawSubs = new Map<string, (d: { seq: number; data_b64: string }) => void>();
  private tunnelSubs = new Map<string, { machineRef: string; onData: (b: Uint8Array) => void; onClose: (reason: string) => void }>();
  private forwards = new Map<string, FleetForwardDoc>();
  private forwardTraffic = new Map<string, { active_conns: number; bytes_tx: number; bytes_rx: number }>();
  private previewMgr?: PreviewOriginManager;
  private timers: ReturnType<typeof setInterval>[] = [];
  private auditRefs: string[] = [];
  private _ssh?: SshManager;

  readonly executions: FleetExecutions;
  constructor(readonly control?: ControlPlane, private readonly clock: Clock = Date.now) {
    this.executions = new FleetExecutions(this.store, clock);
  }
  get ssh(): SshManager { return (this._ssh ??= new SshManager(fleetDir())); }
  setSshManager(m: SshManager): void { this._ssh = m; }

  forwardHost(): ForwardRuntimeHost {
    return {
      openTunnel: (owner, forwardRef) => this.openForwardTunnel(owner, forwardRef),
      forwardForPreview: (forwardRef) => {
        const doc = this.forwards.get(forwardRef);
        if (!doc) return undefined;
        const owner = this.store.ownerOf('forward', forwardRef) ?? '*';
        return { owner, fwd: doc };
      },
      assertAccess: (owner, forwardRef) => {
        this.assertForwardVisible(owner, forwardRef);
        if (this.control?.store.deviceLocked.get(owner)) throw apiErr(423, 'device_locked', 'Device is locked.');
      },
      recordTraffic: (forwardRef, txDelta, rxDelta, connDelta) => {
        const cur = this.forwardTraffic.get(forwardRef) ?? { active_conns: 0, bytes_tx: 0, bytes_rx: 0 };
        cur.active_conns = Math.max(0, cur.active_conns + connDelta);
        cur.bytes_tx += txDelta;
        cur.bytes_rx += rxDelta;
        this.forwardTraffic.set(forwardRef, cur);
      },
    };
  }

  private get previews(): PreviewOriginManager {
    return (this.previewMgr ??= new PreviewOriginManager(this.forwardHost()));
  }

  // ---------- lifecycle ----------
  async start(owner: string): Promise<void> {
    if (this.control) {
      for (const run of this.control.store.runs.values()) {
        if (run.parent_run_ref && run.queue_state === 'queued') bindDelegationRuntime(this.control, run.runtime_ref ?? this.control.defaultRuntimeRef);
      }
      watchChildExecutions(this.control.store, this.clock);
      this.timers.push(setInterval(() => sweepChildExecutions(this.control!.store, this.clock), 1000));
      this.timers.at(-1)?.unref();
    }
    if (!fleetEnabled()) return;
    if (process.env.LARES_FLEET_FIXTURE === '1') { this.seedFixture(); return; }
    this.restore();
    this.registerLocal(owner);
    const tick = Number(process.env.LARES_FLEET_POLL_MS) || 30_000;
    // Poll a machine with a watched execution frequently enough to provide a per-agent heartbeat.
    const polling = new Set<string>();
    this.timers.push(setInterval(() => {
      const machines = new Set<string>();
      for (const pending of this.store.list<FleetExecution>('execution')) {
        if (pending.state !== 'running' && pending.state !== 'awaiting_ack') continue;
        const owner = this.store.ownerOf('execution', pending.execution_ref)!;
        if (this.executions.get(owner, pending.execution_ref).state === 'running') machines.add(pending.machine_ref);
      }
      for (const ref of machines) {
        const rt = this.rts.get(ref);
        if (!rt || polling.has(ref) || rt.link?.state !== 'connected') continue;
        polling.add(ref);
        void this.refreshAgents(rt).catch(() => undefined).finally(() => polling.delete(ref));
      }
    }, 5_000));
    this.timers.push(setInterval(() => { for (const rt of this.rts.values()) if (rt.link?.state === 'connected') void this.refreshAgents(rt).catch(() => undefined); }, tick));
    this.timers.push(setInterval(() => { for (const rt of this.rts.values()) if (rt.link?.state === 'connected') void this.pollQuota(rt).catch(() => undefined); }, quotaIntervalMs()));
    for (const t of this.timers) (t as { unref?: () => void }).unref?.();
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.previewMgr?.stopAll();
    for (const [id, sub] of [...this.tunnelSubs]) {
      this.tunnelSubs.delete(id);
      try { sub.onClose('hub_stopped'); } catch { /* ignore */ }
    }
    await Promise.all([...this.rts.values()].map((rt) => rt.link?.stop()));
    await this.store.settle();
  }

  private restore(): void {
    for (const doc of this.store.list<MachineDoc>('machine')) {
      if (doc.is_local) continue;
      const rt = this.makeRt(doc, this.ownerOfDoc(doc));
      rt.doc.state = 'offline'; rt.doc.state_reason = 'hub_restarted';
      this.rts.set(doc.machine_ref, rt);
    }
    for (const t of this.store.list<FleetThread>('thread')) this.threads.set(t.thread_ref, { ...t, observability: 'observability_disconnected' });
    for (const f of this.store.list<FleetForwardDoc>('forward')) {
      this.forwards.set(f.forward_ref, { ...f, state: 'stopped' });
    }
    for (const rt of this.rts.values()) if (rt.doc.ssh_target && rt.doc.remote_bin) this.connect(rt);
  }
  private ownerOfDoc(doc: MachineDoc): string {
    return this.store.ownerOf('machine', doc.machine_ref) ?? '*';
  }

  private makeRt(doc: MachineDoc, owner: string): MachineRt {
    return { doc, owner, observability: 'connected', heat: 'cool', git: new Map() };
  }

  registerLocal(owner: string): MachineRt {
    const doc: MachineDoc = { machine_ref: LOCAL_REF, label: osHostname() || '本机', hostname: osHostname(), kind: 'unknown', is_local: true, is_hub: true, executor: 'native', runtimes: [], state: 'connecting' };
    const rt = this.makeRt(doc, owner);
    this.rts.set(LOCAL_REF, rt);
    const bin = localNodeBinary();
    if (!bin) { this.setState(rt, 'error', 'node_binary_missing'); return rt; }
    rt.link = this.newLink(rt, { transport: 'local', bin });
    this.persistMachine(rt);
    this.emitMachine(rt);
    rt.link.start();
    return rt;
  }

  private newLink(rt: MachineRt, spec: ConstructorParameters<typeof NodeLink>[0]): NodeLink {
    const raw = process.env.LARES_FLEET_BACKOFF_MS?.split(',').map(Number);
    const backoffMs = raw && raw.length === 2 && raw.every(Number.isFinite) ? [raw[0]!, raw[1]!] as [number, number] : undefined;
    const link = new NodeLink(spec, { backoffMs });
    link.on((e) => this.onLinkEvent(rt, e));
    return link;
  }

  private connect(rt: MachineRt): void {
    const { ssh_target: target, remote_bin: remoteBin } = rt.doc;
    if (!target || !remoteBin) return;
    rt.link?.stop();
    rt.link = this.newLink(rt, { transport: 'ssh', target, remoteBin, fleetDir: this.ssh.dir });
    this.setState(rt, 'connecting');
    rt.link.start();
  }

  // ---------- link events ----------
  private onLinkEvent(rt: MachineRt, e: LinkEvent): void {
    switch (e.type) {
      case 'connected': return void this.onConnected(rt, e.hello);
      case 'disconnected':
        this.markObservability(rt, 'observability_disconnected');
        for (const [id, sub] of [...this.tunnelSubs]) {
          if (sub.machineRef === rt.doc.machine_ref) {
            this.tunnelSubs.delete(id);
            try { sub.onClose(e.reason); } catch { /* ignore */ }
          }
        }
        if (rt.doc.state !== 'updating' && rt.doc.state !== 'drain_timeout') this.setState(rt, 'offline', e.reason);
        return;
      case 'incompatible': this.markObservability(rt, 'observability_disconnected'); return this.setState(rt, 'error', `incompatible_node: ${e.reason}`);
      case 'event': return this.onNodeEvent(rt, e.event, e.data);
    }
  }

  private onConnected(rt: MachineRt, h: Hello): void {
    // The same host registered twice (e.g. an SSH alias of the Hub machine) would show every agent twice.
    const twin = h.machine_id ? [...this.rts.values()].find((o) => o !== rt && o.owner === rt.owner && o.doc.machine_id === h.machine_id) : undefined;
    if (twin && process.env.LARES_FLEET_ALLOW_DUPLICATE_MACHINE !== '1') {
      void rt.link?.stop();
      rt.link = undefined;
      return this.setState(rt, 'error', `duplicate_machine: same machine as ${twin.doc.label}`);
    }
    Object.assign(rt.doc, {
      hostname: h.hostname || rt.doc.hostname, kind: h.kind_hint, os: h.os, arch: h.arch, node_version: h.node_version, machine_id: h.machine_id,
      executor: h.executor, herdr: { available: !!h.herdr?.available, ...(h.herdr?.version ? { version: h.herdr.version } : {}) },
      runtimes: h.runtimes.map((r) => r.kind), connected_at: new Date().toISOString(), last_seen_at: new Date().toISOString(),
    });
    if (rt.doc.install) rt.doc.install = { step: 'done' };
    if (!rt.doc.is_local && rt.doc.label === rt.doc.ssh_target && h.hostname) rt.doc.label = h.hostname;
    rt.observability = 'connected';
    this.setState(rt, 'connected');
    const want = nodeVersion();
    if (!rt.doc.is_local && want && h.node_version !== want && rt.doc.state === 'connected') {
      // one automatic update per expected version; a node that still reports the old version afterwards stays degraded instead of looping
      if (rt.updatedFor === want) { this.setState(rt, 'degraded', `version_mismatch: node ${h.node_version}, expected ${want}`); return; }
      // unattended replacement only ships a binary whose digest build.sh recorded; checked before draining anything
      if (!distSidecarDigest(h.os, h.arch)) { this.setState(rt, 'degraded', `digest_unpinned: no .sha256 for lares-node-${h.os}-${h.arch} ${want}`); return; }
      rt.updatedFor = want;
      void this.update(rt.owner, rt.doc.machine_ref, false, true).catch((err) => this.setState(rt, 'error', `update_failed: ${(err as Error).message}`));
      return;
    }
    void this.refreshAgents(rt).catch(() => undefined);
    void this.pollSample(rt).catch(() => undefined);
    void this.pollQuota(rt).catch(() => undefined);
  }

  private onNodeEvent(rt: MachineRt, event: string, data: any): void {
    rt.doc.last_seen_at = new Date().toISOString();
    switch (event) {
      case 'sample': return this.onSample(rt, data as Sample);
      case 'agent.status':
        if (data?.agent?.terminal_id) { rt.liveTerminals?.add(data.agent.terminal_id); this.applyAgent(rt, data.agent as NodeAgent); }
        return;
      case 'agent.removed': return this.onAgentRemoved(rt, String(data?.terminal_id ?? ''));
      case 'observability': {
        const state = data?.state === 'observability_disconnected' ? 'observability_disconnected' : 'connected';
        this.markObservability(rt, state);
        if (rt.doc.state === 'connected' || rt.doc.state === 'degraded') this.setState(rt, state === 'connected' ? 'connected' : 'degraded', state === 'connected' ? undefined : 'observability_disconnected');
        if (state === 'connected') void this.refreshAgents(rt).catch(() => undefined);
        return;
      }
      case 'terminal.frame': this.frameSubs.get(`${rt.doc.machine_ref}|${data?.stream_id}`)?.({ seq: Number(data?.seq ?? 0), text: String(data?.text ?? '') }); return;
      case 'terminal.data': this.rawSubs.get(`${rt.doc.machine_ref}|${data?.stream_id}`)?.({ seq: Number(data?.seq ?? 0), data_b64: String(data?.data_b64 ?? '') }); return;
      case 'tunnel.data': {
        const cid = String(data?.channel_id ?? '');
        const sub = this.tunnelSubs.get(cid);
        if (!sub || sub.machineRef !== rt.doc.machine_ref) return;
        const b64 = String(data?.data_b64 ?? '');
        try { sub.onData(Buffer.from(b64, 'base64')); } catch { /* ignore */ }
        return;
      }
      case 'tunnel.close': {
        const cid = String(data?.channel_id ?? '');
        const sub = this.tunnelSubs.get(cid);
        if (!sub || sub.machineRef !== rt.doc.machine_ref) return;
        this.tunnelSubs.delete(cid);
        try { sub.onClose(String(data?.reason ?? 'closed')); } catch { /* ignore */ }
        return;
      }
    }
  }

  private onSample(rt: MachineRt, s: Sample): void {
    if (!s || typeof s.cpu_pct !== 'number') return;
    const live = rt.observability === 'connected' ? rt.liveTerminals : undefined;
    let working = 0;
    for (const id of live ?? []) {
      if (this.threads.get(threadRef(rt.doc.machine_ref, id))?.status === 'running') working++;
    }
    rt.sample = s;
    this.store.pushSample(rt.doc.machine_ref, s);
    this.store.recordStats(rt.owner, rt.doc.machine_ref, s, live?.size ?? -1, live ? working : -1);
    const heat = heatOf(s);
    this.events.push(rt.owner, { type: 'sample', machine_ref: rt.doc.machine_ref, sample: s });
    if (heat !== rt.heat) { rt.heat = heat; this.emitMachine(rt); }
  }

  private async pollSample(rt: MachineRt): Promise<void> {
    this.onSample(rt, await this.node(rt, 'telemetry.sample', {}));
  }

  async pollQuota(rt: MachineRt): Promise<void> {
    const accounts = sanitizeAccounts(await this.node(rt, 'quota.read', {}));
    this.quota.set(rt.doc.machine_ref, accounts);
    this.store.put('quota', rt.doc.machine_ref, rt.owner, { machine_ref: rt.doc.machine_ref, accounts });
    this.events.push(rt.owner, { type: 'quota.updated', machine_ref: rt.doc.machine_ref, quota: { accounts, attention: attentionCount(accounts) } });
  }

  // ---------- machine state ----------
  private setState(rt: MachineRt, state: MachineState, reason?: string): void {
    rt.doc.state = state;
    if (reason !== undefined) rt.doc.state_reason = reason; else delete rt.doc.state_reason;
    this.persistMachine(rt);
    this.emitMachine(rt);
  }
  private persistMachine(rt: MachineRt): void { if (!rt.fixture) this.store.put('machine', rt.doc.machine_ref, rt.owner, rt.doc); }

  private view(rt: MachineRt): Machine {
    const mine = [...this.threads.values()].filter((t) => t.machine_ref === rt.doc.machine_ref && t.status !== 'moved');
    const { machine_id: _m, remote_bin: _r, known_hosts_host: _k, ...pub } = rt.doc;
    return {
      ...pub,
      heat: rt.heat,
      ...(rt.sample ? { last_sample: rt.sample } : {}),
      counts: { running: mine.filter((t) => t.status === 'running').length, needs_you: mine.filter((t) => t.status === 'needs_you').length, reported: mine.filter((t) => t.status === 'reported').length, total: mine.length },
    };
  }
  private emitMachine(rt: MachineRt): void { this.events.push(rt.owner, { type: 'machine.updated', machine: this.view(rt), machine_ref: rt.doc.machine_ref }); }
  private visible(rt: MachineRt, owner: string): boolean { return rt.owner === owner || rt.owner === '*'; }

  private rt(owner: string, ref: string): MachineRt {
    const rt = this.rts.get(ref);
    if (!rt || !this.visible(rt, owner)) throw apiErr(404, 'not_found', 'Machine not found.');
    return rt;
  }

  private async node<T = any>(rt: MachineRt, method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    if (!rt.link || rt.link.state !== 'connected') throw apiErr(409, 'machine_offline', `Machine ${rt.doc.machine_ref} is not connected.`, true);
    try { return await rt.link.request<T>(method, params, timeoutMs); } catch (err) { throw mapNodeError(err); }
  }

  // ---------- threads ----------
  private saveThread(rt: MachineRt, t: FleetThread, emit = true): void {
    const before = this.threads.get(t.thread_ref);
    const changed = !before || JSON.stringify(before) !== JSON.stringify(t);
    this.threads.set(t.thread_ref, t);
    if (!changed) return;
    if (!rt.fixture) this.store.put('thread', t.thread_ref, rt.owner, t);
    if (emit) {
      this.events.push(rt.owner, { type: 'thread.updated', thread: t, thread_ref: t.thread_ref });
      if (before?.status !== t.status) this.emitMachine(rt);
    }
  }

  applyAgent(rt: MachineRt, agent: NodeAgent, meta?: Partial<Pick<FleetThread, 'dispatched_by' | 'bot_ref' | 'binding_source' | 'bound_at' | 'title' | 'execution_ref'>>): FleetThread {
    const ref = threadRef(rt.doc.machine_ref, agent.terminal_id);
    if (agent.session_path) {
      this.threadSessions.set(ref, {
        path: agent.session_path,
        ...(agent.session_kind ? { kind: agent.session_kind } : {}),
        runtime: agent.agent,
      });
    }

    const prev = this.threads.get(ref);
    let next = projectAgent(rt.doc.machine_ref, agent, prev, rt.observability);
    if (meta) {
      next = {
        ...next,
        ...(meta.dispatched_by ? { dispatched_by: meta.dispatched_by } : {}),
        ...(meta.bot_ref ? { bot_ref: meta.bot_ref } : {}),
        ...(meta.binding_source ? { binding_source: meta.binding_source } : {}),
        ...(meta.bound_at ? { bound_at: meta.bound_at } : {}),
        ...(meta.title ? { title: meta.title } : {}),
      };
    }
    const executionRef = meta?.execution_ref ?? prev?.execution_ref;
    if (executionRef) {
      next.execution_ref = executionRef;
      const executionOwner = this.store.ownerOf('execution', executionRef)!;
      const execution = rt.observability === 'connected' ? this.executions.observe(executionOwner, executionRef, agent) : this.executions.get(executionOwner, executionRef);
      next.reconcile_required = execution.reconcile_required;
      if (execution.reconcile_required) { next.status = 'unknown'; next.priority = PRIORITY.unknown; }
    }
    if (next.raw_status === 'working' && prev?.raw_status !== 'working') this.throughput.push({ at: Date.now(), type: 'started', owner: rt.owner });
    if (next.raw_status === 'done' && prev?.raw_status !== 'done') this.throughput.push({ at: Date.now(), type: 'done', owner: rt.owner });
    if (this.throughput.length > 5000) this.throughput.splice(0, this.throughput.length - 5000);
    this.saveThread(rt, next);
    void this.enrich(rt, ref).catch(() => undefined);
    return this.threads.get(ref)!;
  }

  private async enrich(rt: MachineRt, ref: string): Promise<void> {
    const t = this.threads.get(ref);
    if (!t?.cwd || rt.fixture || rt.link?.state !== 'connected') return;
    const hit = rt.git.get(t.cwd);
    if (hit && Date.now() - hit.at < GIT_TTL_MS) return;
    rt.git.set(t.cwd, { at: Date.now() });
    let st: any;
    try { st = await rt.link.request('git.status', { cwd: t.cwd }, 5000); } catch { return; }
    rt.git.set(t.cwd, { at: Date.now(), branch: st?.branch, dirty: st?.dirty, toplevel: st?.toplevel ?? st?.root });
    const cur = this.threads.get(ref);
    if (!cur) return;
    this.saveThread(rt, { ...cur, project: projectName(cur.cwd, st?.toplevel ?? st?.root), ...(st?.branch ? { branch: String(st.branch) } : {}), ...(typeof st?.dirty === 'number' ? { dirty: st.dirty } : {}) });
  }

  private onAgentRemoved(rt: MachineRt, terminalId: string): void {
    rt.liveTerminals?.delete(terminalId);
    const t = this.threads.get(threadRef(rt.doc.machine_ref, terminalId));
    if (!t) return;
    if (['running', 'needs_you', 'idle', 'unknown'].includes(t.status)) this.saveThread(rt, { ...t, status: 'stopped', priority: PRIORITY.stopped, updated_at: new Date().toISOString() });
  }

  private markObservability(rt: MachineRt, state: MachineRt['observability']): void {
    if (state === 'observability_disconnected') rt.liveTerminals = undefined;
    const changed = rt.observability !== state;
    rt.observability = state;
    for (const t of this.threads.values()) if (t.machine_ref === rt.doc.machine_ref && t.observability !== state) this.saveThread(rt, { ...t, observability: state });
    if (!this.control || !changed) return;
    const terminalIds = new Set(
      [...this.threads.values()]
        .filter((t) => t.machine_ref === rt.doc.machine_ref)
        .map((t) => t.terminal_id),
    );
    for (const run of this.control.store.runs.values()) {
      if (run.owner_ref !== rt.owner || run.runtime_ref !== 'rt_herdr_core' || !run.herdr_terminal_id || !terminalIds.has(run.herdr_terminal_id)) continue;
      if (state === 'observability_disconnected') {
        if (!this.control.runEvents.openGaps(run.owner_ref, run.ref).length) this.control.runEvents.gap(run.owner_ref, run.ref, 'herdr.observability_disconnected');
      } else {
        this.control.runEvents.closeGap(run.owner_ref, run.ref);
      }
    }
  }

  async refreshAgents(rt: MachineRt): Promise<void> {
    const r = await this.node<{ agents: NodeAgent[]; observability?: string }>(rt, 'agents.list', {});
    const obs = r.observability === 'observability_disconnected' ? 'observability_disconnected' : 'connected';
    rt.observability = obs;
    if (rt.doc.state === 'connected' || rt.doc.state === 'degraded') this.setState(rt, obs === 'connected' ? 'connected' : 'degraded', obs === 'connected' ? undefined : 'observability_disconnected');
    const seen = new Set<string>();
    for (const a of r.agents ?? []) { seen.add(a.terminal_id); this.applyAgent(rt, a); }
    if (obs === 'connected') {
      rt.liveTerminals = seen;
      for (const t of [...this.threads.values()]) if (t.machine_ref === rt.doc.machine_ref && !seen.has(t.terminal_id)) this.onAgentRemoved(rt, t.terminal_id);
    }
    this.markObservability(rt, obs);
  }

  // ---------- reads ----------
  machines(owner: string): Machine[] { return [...this.rts.values()].filter((rt) => this.visible(rt, owner)).map((rt) => this.view(rt)); }
  threadList(owner: string, f: { machine?: string; bot?: string; bot_ref?: string; unassigned?: boolean } = {}): FleetThread[] {
    const vis = new Set([...this.rts.values()].filter((rt) => this.visible(rt, owner)).map((rt) => rt.doc.machine_ref));
    const botFilter = f.bot_ref ?? f.bot;
    return sortThreads(
      [...this.threads.values()].filter((t) => {
        if (!vis.has(t.machine_ref)) return false;
        if (f.machine && t.machine_ref !== f.machine) return false;
        if (f.unassigned && t.bot_ref) return false;
        if (botFilter && t.bot_ref !== botFilter) return false;
        return true;
      }).map(t => this.threadExecutionView(t)),
    );
  }
  thread(owner: string, ref: string): FleetThread {
    const t = this.threads.get(ref);
    if (!t) throw apiErr(404, 'not_found', 'Thread not found.');
    this.rt(owner, t.machine_ref);
    return this.threadExecutionView(t);
  }

  private threadExecutionView(t: FleetThread): FleetThread {
    const ref = t.execution_ref;
    const owner = ref && this.store.ownerOf('execution', ref);
    if (owner && this.executions.get(owner, ref!).reconcile_required) {
      return { ...t, status: 'unknown', priority: PRIORITY.unknown, reconcile_required: true };
    }
    return t;
  }

  quotaView(owner: string): { accounts: (QuotaAccount & { machine_ref: string })[]; attention: number; items: QuotaAttentionItem[] } {
    const accounts: (QuotaAccount & { machine_ref: string })[] = [];
    for (const [ref, list] of this.quota) { const rt = this.rts.get(ref); if (rt && this.visible(rt, owner)) for (const a of list) accounts.push({ ...a, machine_ref: ref }); }
    const items = attentionItems(accounts);
    return { accounts, attention: items.length, items };
  }
  overview(owner: string) {
    const machines = this.machines(owner);
    const threads = this.threadList(owner);
    const local = this.rts.get(LOCAL_REF);
    return {
      schema: 'lares.fleet.v1' as const,
      hub: { machine_ref: LOCAL_REF, label: local?.doc.label ?? (osHostname() || 'hub'), version: FLEET_VERSION },
      counts: {
        running: threads.filter((t) => t.status === 'running').length, needs_you: threads.filter((t) => t.status === 'needs_you').length, reported: threads.filter((t) => t.status === 'reported').length,
        machines: machines.length, machines_connected: machines.filter((m) => m.state === 'connected' || m.state === 'degraded').length,
      },
      machines, threads, quota_attention: this.quotaView(owner).attention, sampled_at: new Date().toISOString(), cursor: this.events.latest,
    };
  }
  telemetry(owner: string, windowMs: number) {
    const since = Date.now() - windowMs;
    const series = this.machines(owner).map((m) => ({ machine_ref: m.machine_ref, points: this.store.seriesFor(m.machine_ref).filter((p) => Date.parse(p.at) >= since) }));
    const bucket = Math.max(60_000, Math.ceil(windowMs / 12 / 60_000) * 60_000);
    const start = Math.floor(since / bucket) * bucket;
    const out: { bucket_start: string; started: number; done: number }[] = [];
    for (let t = start; t <= Date.now(); t += bucket) {
      const inB = this.throughput.filter((x) => (x.owner === owner || x.owner === '*') && x.at >= t && x.at < t + bucket);
      out.push({ bucket_start: new Date(t).toISOString(), started: inB.filter((x) => x.type === 'started').length, done: inB.filter((x) => x.type === 'done').length });
    }
    return { schema: 'lares.fleet.telemetry.v1' as const, series, throughput: out };
  }

  // ---------- placement ----------
  async placements(owner: string, runtime: string, cwd?: string): Promise<Placement[]> {
    const rts = [...this.rts.values()].filter((rt) => this.visible(rt, owner));
    const list = await Promise.all(rts.map(async (rt) => {
      const m = this.view(rt);
      let hasRepo: boolean | undefined;
      if (cwd && rt.link?.state === 'connected' && !rt.fixture) hasRepo = await rt.link.request('git.status', { cwd }, 3000).then(() => true, () => false);
      return scorePlacement({ machine: m, runtime, running: m.counts.running + m.counts.needs_you, hasRepo, quota: runtimeQuota(this.quota.get(rt.doc.machine_ref), runtime) });
    }));
    return rankPlacements(list);
  }

  // ---------- thread operations ----------
  private lock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => { if (this.locks.get(key) === tail) this.locks.delete(key); });
    return run;
  }

  /** Runtime kill switch and device lock stop every new agent launch or prompt, user- or bot-initiated. */
  assertLaunchAllowed(owner: string): void {
    const store = this.control?.store;
    if (!store) return;
    if (store.killSwitches.runtime) throw apiErr(423, 'kill_switch_active', 'The runtime kill switch is on; fleet launches are paused.');
    if (store.deviceLocked.get(owner)) throw apiErr(423, 'device_locked', 'This device is locked; unlock it before starting fleet agents.');
  }

  async dispatch(owner: string, input: DispatchInput, by: 'user' | 'bot', key?: string): Promise<{ thread: FleetThread; placement: Placement }> {
    this.assertLaunchAllowed(owner);
    const placements = await this.placements(owner, input.runtime, input.cwd);
    let placement: Placement | undefined;
    if (!input.machine_ref || input.machine_ref === 'auto') {
      placement = placements.find((p) => !p.blocked);
      if (!placement) throw apiErr(409, 'no_placement_available', 'No connected machine has this runtime installed.', true);
    } else {
      placement = placements.find((p) => p.machine_ref === input.machine_ref);
      if (!placement) throw apiErr(404, 'not_found', 'Machine not found.');
      if (placement.blocked) throw apiErr(409, 'placement_blocked', placement.blocked);
    }
    const rt = this.rt(owner, placement.machine_ref);
    const slug = (input.title ?? 'lares').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 28) || 'lares';
    const ref = key ? 'exec_' + createHash('sha256').update(JSON.stringify([owner, by, key])).digest('hex') : rid('exec');
    const name = slug + '-' + ref.slice(-16);
    const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    await this.executions.begin(owner, ref, rt.doc.machine_ref, name, digest);
    let r: { agent: NodeAgent };
    try {
      r = await this.node(rt, 'agents.start', { cwd: input.cwd, runtime: input.runtime, name, prompt: input.prompt,
        ...(input.pty_mode ? { pty_mode: input.pty_mode } : {}), ...(input.worktree ? { worktree: input.worktree } : {}) }, ACK_SLA_MS + 1);
    } catch (error) {
      if (error instanceof ControlPlaneApiError && ['node_timeout', 'node_disconnected'].includes(error.code)) {
        throw this.executions.uncertain(owner, ref, error.code === 'node_timeout');
      }
      // Explicit node rejection has a known outcome. Only transport uncertainty retains the fence.
      if (!(error instanceof ControlPlaneApiError) ||
        !['machine_offline', 'node_invalid_argument', 'node_unsupported', 'node_forbidden', 'node_busy', 'node_not_found'].includes(error.code)) {
        throw this.executions.uncertain(owner, ref, false);
      }
      this.store.delete('execution', ref);
      throw error;
    }
    const boundAt = input.bot_ref ? new Date().toISOString() : undefined;
    rt.liveTerminals?.add(r.agent.terminal_id);
    const thread = this.applyAgent(rt, r.agent, {
      execution_ref: ref, dispatched_by: by,
      ...(input.bot_ref ? { bot_ref: input.bot_ref, binding_source: 'dispatched', bound_at: boundAt } : {}),
      ...(input.title ? { title: input.title } : {}),
    });
    this.audit(owner, 'fleet.thread.dispatch', { thread_ref: thread.thread_ref, machine_ref: rt.doc.machine_ref, runtime: input.runtime, dispatched_by: by, bot_ref: input.bot_ref, ...(input.bot_ref ? { bot_ref_source: 'claimed' } : {}) });
    const execution = this.executions.get(owner, ref);
    if (execution.reconcile_required) throw this.executions.fence(execution);
    return { thread, placement };
  }

  async reconcileFleetExecution(owner: string, ref: string) {
    const execution = this.executions.get(owner, ref);
    if (!execution.reconcile_required) return execution;
    const rt = this.rt(owner, execution.machine_ref);
    const snapshot = await this.node<{ agents: NodeAgent[]; observability?: string }>(rt, 'agents.list', {}).catch(() => undefined);
    if (!snapshot || snapshot.observability === 'observability_disconnected') return execution;
    const matches = snapshot.agents.filter(a => execution.terminal_id ? a.terminal_id === execution.terminal_id : a.name === execution.name);
    if (matches.length !== 1) return execution;
    const agent = matches[0]!;
    const result = this.executions.observe(owner, ref, agent, true);
    this.applyAgent(rt, agent, { execution_ref: ref });
    return result;
  }

  bindThreadToBot(owner: string, ref: string, botRef: string | null): FleetThread {
    const { t, rt } = this.threadRt(owner, ref);
    const now = new Date().toISOString();
    if (botRef === null) {
      const { bot_ref: prevBotRef, bound_at: _prevBoundAt, ...rest } = t;
      const next: FleetThread = {
        ...rest,
        binding_source: 'unassigned',
        updated_at: now,
      };
      this.saveThread(rt, next);
      this.audit(owner, 'fleet.thread.unbind', {
        thread_ref: ref,
        previous_bot_ref: prevBotRef ?? null,
      });
      return this.threads.get(ref)!;
    }
    const trimmed = botRef.trim();
    if (!trimmed) throw invalid('bot_ref must be a non-empty string or null.');
    if (this.control) {
      const bot = this.control.store.bots.get(trimmed);
      if (!bot || bot.owner_ref !== owner) {
        throw apiErr(404, 'bot_not_found', 'Bot not found.');
      }
    }
    const next: FleetThread = {
      ...t,
      bot_ref: trimmed,
      binding_source: 'manual',
      bound_at: now,
      updated_at: now,
    };
    this.saveThread(rt, next);
    this.audit(owner, 'fleet.thread.bind', {
      thread_ref: ref,
      bot_ref: trimmed,
      previous_bot_ref: t.bot_ref ?? null,
      binding_source: 'manual',
    });
    return this.threads.get(ref)!;
  }

  private threadRt(owner: string, ref: string): { t: FleetThread; rt: MachineRt } {
    const t = this.thread(owner, ref);
    return { t, rt: this.rt(owner, t.machine_ref) };
  }

  async prompt(owner: string, ref: string, text: string): Promise<FleetThread> {
    this.assertLaunchAllowed(owner);
    const { t, rt } = this.threadRt(owner, ref);
    await this.node(rt, 'agents.prompt', { terminal_id: t.terminal_id, text });
    this.audit(owner, 'fleet.thread.prompt', { thread_ref: ref, chars: text.length });
    return this.threads.get(ref)!;
  }

  async stopThread(owner: string, ref: string): Promise<FleetThread> {
    const { t, rt } = this.threadRt(owner, ref);
    await this.node(rt, 'agents.stop', { terminal_id: t.terminal_id });
    rt.liveTerminals?.delete(t.terminal_id);
    if (t.execution_ref) this.executions.stopped(owner, t.execution_ref);
    this.saveThread(rt, { ...t, ...(t.execution_ref ? { reconcile_required: false } : {}), status: 'stopped', priority: PRIORITY.stopped, updated_at: new Date().toISOString() });
    this.audit(owner, 'fleet.thread.stop', { thread_ref: ref });
    return this.threads.get(ref)!;
  }

  settle(owner: string, ref: string): FleetThread {
    const { t, rt } = this.threadRt(owner, ref);
    if (t.status !== 'reported') throw apiErr(409, 'invalid_state', `Only reported threads can be settled (status: ${t.status}).`);
    this.saveThread(rt, { ...t, status: 'settled', priority: PRIORITY.settled });
    this.audit(owner, 'fleet.thread.settle', { thread_ref: ref });
    return this.threads.get(ref)!;
  }

  async read(owner: string, ref: string, lines: number): Promise<string> {
    const { t, rt } = this.threadRt(owner, ref);
    const r = await this.node<{ text: string }>(rt, 'agents.read', { terminal_id: t.terminal_id, source: 'recent', lines, format: 'text' });
    return String(r?.text ?? '');
  }

  async readTranscript(owner: string, ref: string, limit = 120): Promise<TranscriptSnapshot> {
    const { t, rt } = this.threadRt(owner, ref);
    const sess = this.threadSessions.get(ref);
    if (!sess?.path) {
      throw apiErr(404, 'transcript_unavailable', 'This thread has no structured session transcript.');
    }
    const raw = await this.node<TranscriptSnapshot>(rt, 'transcript.read', {
      session_path: sess.path,
      ...(sess.kind ? { session_kind: sess.kind } : {}),
      runtime: sess.runtime || t.runtime,
      limit,
    });
    const redact = (v?: string) => (v ? stripSecretText(v).text : v);
    const items: TranscriptItem[] = Array.isArray(raw?.items)
      ? raw.items.map((it) => ({
          ...it,
          ...(it.text ? { text: redact(it.text) } : {}),
          ...(it.arguments ? { arguments: redact(it.arguments) } : {}),
          ...(it.diff_text ? { diff_text: redact(it.diff_text) } : {}),
        }))
      : [];
    return {
      runtime: typeof raw?.runtime === 'string' ? raw.runtime : t.runtime,
      ...(typeof raw?.session_id === 'string' && raw.session_id ? { session_id: raw.session_id } : {}),
      ...(typeof raw?.model === 'string' && raw.model ? { model: raw.model } : {}),
      items,
      cursor: typeof raw?.cursor === 'number' ? raw.cursor : 0,
      ...(raw?.truncated ? { truncated: true } : {}),
    };
  }

  /** git.bundle (source) -> git.apply (target) -> agents.start (target, handoff prompt) -> source marked moved. */
  move(owner: string, ref: string, targetRef: string): Promise<{ thread: FleetThread; moved_from: string }> {
    this.assertLaunchAllowed(owner);
    return this.lock(`thread:${ref}`, async () => {
      const { t, rt: src } = this.threadRt(owner, ref);
      if (t.status === 'moved') throw apiErr(409, 'invalid_state', 'Thread was already moved.');
      const dst = this.rt(owner, targetRef);
      if (dst === src) throw invalid('Target machine is the source machine.');
      if (!t.cwd) throw apiErr(409, 'invalid_state', 'Thread has no cwd to move.');
      if (!dst.doc.runtimes.includes(t.runtime)) throw apiErr(409, 'placement_blocked', `未安装 ${t.runtime}`);
      const bundle = await this.node<{ bundle_b64: string; patch: string; branch: string }>(src, 'git.bundle', { cwd: t.cwd }, 120_000);
      const tail = await this.node<{ text: string }>(src, 'agents.read', { terminal_id: t.terminal_id, source: 'recent', lines: 60, format: 'text' }).then((r) => String(r?.text ?? ''), () => '');
      const project = t.project ?? projectName(t.cwd) ?? 'repo';
      // Always a fresh directory: applying into an existing checkout on the target would
      // force-reset whatever branch the user has there.
      const targetCwd = `~/lares-worktrees/${project}-${rid('w').slice(2, 8)}`;
      await this.node(dst, 'git.apply', { cwd: targetCwd, bundle_b64: bundle.bundle_b64, patch: bundle.patch, branch: bundle.branch }, 120_000);
      const prompt = `这是从另一台机器迁移过来的任务，请接着做。\n任务：${t.title}\n\n上一台机器终端最后 60 行：\n${tail.split('\n').slice(-60).join('\n')}`;
      const started = await this.node<{ agent: NodeAgent }>(dst, 'agents.start', { cwd: targetCwd, runtime: t.runtime, name: `moved-${rid('x').slice(2, 6)}`, prompt }, 60_000);
      const next = this.applyAgent(dst, started.agent, {
        dispatched_by: t.dispatched_by ?? 'user',
        ...(t.bot_ref ? { bot_ref: t.bot_ref, binding_source: t.binding_source ?? 'dispatched', ...(t.bound_at ? { bound_at: t.bound_at } : {}) } : {}),
        title: t.title,
      });
      await this.node(src, 'agents.stop', { terminal_id: t.terminal_id }).catch(() => undefined);
      if (t.execution_ref) this.executions.stopped(owner, t.execution_ref);
      this.saveThread(src, { ...this.threads.get(ref)!, status: 'moved', priority: PRIORITY.moved, moved_to: next.thread_ref, updated_at: new Date().toISOString() });
      this.audit(owner, 'fleet.thread.move', { thread_ref: ref, to: next.thread_ref, target_machine_ref: targetRef });
      return { thread: next, moved_from: ref };
    });
  }

  // ---------- terminal stream ----------
  async attachTerminal(
    owner: string,
    ref: string,
    onFrame: (f: { seq: number; text: string }) => void,
    opts?: {
      historyLines?: number;
      mode?: 'raw' | 'raster' | 'auto';
      cols?: number;
      rows?: number;
      onData?: (d: { seq: number; data_b64: string }) => void;
    },
  ): Promise<{
    thread: FleetThread;
    mode: 'raw' | 'raster';
    resize_supported: boolean;
    history?: string;
    initial_b64?: string;
    detach: () => Promise<void>;
    input: (p: { text?: string; keys?: string[] }) => Promise<void>;
    inputRaw: (dataB64: string) => Promise<void>;
    resize: (cols: number, rows: number) => Promise<void>;
  }> {
    const { t, rt } = this.threadRt(owner, ref);
    const historyLines = Math.min(Math.max(Number(opts?.historyLines ?? 120) || 120, 0), 1000);
    const r = await this.node<{
      stream_id: string;
      mode?: string;
      resize_supported?: boolean;
      history?: string;
      initial_b64?: string;
    }>(rt, 'terminal.attach', {
      terminal_id: t.terminal_id,
      format: 'ansi',
      history_lines: historyLines,
      ...(opts?.mode ? { mode: opts.mode } : {}),
      ...(opts?.cols ? { cols: opts.cols } : {}),
      ...(opts?.rows ? { rows: opts.rows } : {}),
    });
    const key = `${rt.doc.machine_ref}|${r.stream_id}`;
    this.frameSubs.set(key, onFrame);
    if (opts?.onData) this.rawSubs.set(key, opts.onData);
    const mode: 'raw' | 'raster' = r.mode === 'raw' ? 'raw' : 'raster';
    return {
      thread: t,
      mode,
      resize_supported: r.resize_supported === true || mode === 'raw',
      ...(typeof r.history === 'string' && r.history ? { history: r.history } : {}),
      ...(typeof r.initial_b64 === 'string' && r.initial_b64 ? { initial_b64: r.initial_b64 } : {}),
      detach: async () => {
        this.frameSubs.delete(key);
        this.rawSubs.delete(key);
        await rt.link?.request('terminal.detach', { stream_id: r.stream_id }, 5000).catch(() => undefined);
      },
      input: async ({ text, keys }) => {
        await this.node(rt, 'terminal.input', { terminal_id: t.terminal_id, ...(text !== undefined ? { text } : {}), ...(keys ? { keys } : {}) });
        this.auditTerminalInput(owner, ref, (text?.length ?? 0) + (keys?.length ?? 0));
      },
      inputRaw: async (dataB64: string) => {
        await this.node(rt, 'terminal.input_raw', { terminal_id: t.terminal_id, data_b64: dataB64 });
        this.auditTerminalInput(owner, ref, dataB64.length);
      },
      resize: async (cols, rows) => {
        try {
          await this.node(rt, 'terminal.resize', { terminal_id: t.terminal_id, cols, rows }, 3000);
        } catch (err) {
          if (err instanceof ControlPlaneApiError && err.code === 'node_unsupported') return;
          throw err;
        }
      },
    };
  }

  directHosts(owner: string): HostDirectEndpoint[] {
    return this.store.list<HostDirectEndpoint>('direct', owner, false);
  }

  private endpointKey(owner: string, ref: string): string { return JSON.stringify([owner, ref]); }

  async probeDirect(owner: string, input: HostProbeRequest): Promise<HostProbeResponse> {
    this.assertLaunchAllowed(owner);
    const key = this.endpointKey(owner, input.host_ref ?? '');
    const saved = this.store.get<HostDirectEndpoint>('direct', key);
    const result = await probeEndpoint(input);
    // A preview of an edited address must never change the status of the saved one.
    if (saved && this.store.get('direct', key) === saved && saved.address === input.address && saved.port === input.port &&
        saved.protocol === input.protocol && saved.base_path === input.base_path && saved.tls_verify === input.tls_verify) {
      this.store.put('direct', key, owner, { ...saved, services: result.discovered_services,
        probe_status: result.reachable ? 'reachable' : 'unreachable', probe_error: result.error_message,
        last_rtt_ms: result.reachable ? result.rtt_ms : undefined, updated_at: new Date().toISOString() });
    }
    return result;
  }

  saveEndpoint(owner: string, fields: Record<string, unknown>, updateRef?: string): Promise<HostDirectEndpoint> {
    const ref = updateRef ?? endpointInput(fields, undefined, true).host_ref ?? rid('host');
    const key = this.endpointKey(owner, ref);
    return this.lock('endpoint:' + key, async () => {
      this.assertLaunchAllowed(owner);
      const previous = this.store.get<HostDirectEndpoint>('direct', key);
      if (updateRef && !previous) throw apiErr(404, 'not_found', 'Direct endpoint not found.');
      if (!updateRef && previous) throw apiErr(409, 'host_exists', 'Direct endpoint already registered.');
      if (this.rts.has(ref)) this.rt(owner, ref);
      if (fields.host_ref !== undefined && fields.host_ref !== ref) throw invalid('host_ref does not match the route.');
      const input = endpointInput(fields, previous, true);
      const probe = await probeEndpoint(input);
      if (!probe.reachable) throw apiErr(502, probe.error_code!, probe.error_message!);
      this.assertLaunchAllowed(owner);
      const duplicate = this.directHosts(owner).some(h => h.host_ref !== ref && h.protocol === input.protocol &&
        h.address === input.address && h.port === input.port && (h.base_path ?? '/') === (input.base_path ?? '/'));
      if (duplicate) throw apiErr(409, 'endpoint_exists', 'This endpoint is already registered.');
      const host: HostDirectEndpoint = {
        host_ref: ref, label: input.label ?? input.address, address: input.address, port: input.port,
        protocol: input.protocol, base_path: input.base_path, auth_type: input.auth_type!, tls_verify: input.tls_verify!,
        services: probe.discovered_services, last_rtt_ms: probe.rtt_ms, probe_status: 'reachable', updated_at: new Date().toISOString(),
      };
      this.store.put('direct', key, owner, host);
      this.audit(owner, updateRef ? 'fleet.endpoint.update' : 'fleet.endpoint.connect', { host_ref: ref });
      return host;
    });
  }

  removeEndpoint(owner: string, ref: string): Promise<void> {
    const key = this.endpointKey(owner, ref);
    return this.lock('endpoint:' + key, async () => {
      if (!this.store.get('direct', key)) throw apiErr(404, 'not_found', 'Direct endpoint not found.');
      this.store.delete('direct', key);
      this.audit(owner, 'fleet.endpoint.remove', { host_ref: ref });
    });
  }

  // ---------- machines ----------
  async probe(owner: string, target: unknown, label?: string): Promise<ProbeDoc> {
    const problem = sshTargetProblem(target);
    if (problem) throw invalid(problem);
    let r;
    try { r = await this.ssh.probe(target as string); } catch (err) { throw mapNodeError(err); }
    const doc: ProbeDoc = { probe_ref: rid('probe'), ssh_target: target as string, ...(label ? { label } : {}), ...r, created_at: new Date().toISOString() };
    this.store.put('probe', doc.probe_ref, owner, doc, false);
    return doc;
  }

  addMachine(owner: string, probeRef: string, confirm: string, label?: string): Machine {
    const probe = this.store.get<ProbeDoc>('probe', probeRef);
    if (!probe || Date.now() - Date.parse(probe.created_at) > PROBE_TTL_MS) throw apiErr(404, 'probe_not_found', 'Probe not found or expired; probe again.');
    if (confirm !== probe.host_key_fingerprint) throw apiErr(409, 'fingerprint_mismatch', 'Confirmed fingerprint does not match the probed host key.');
    if ([...this.rts.values()].some((r) => r.doc.ssh_target === probe.ssh_target && this.visible(r, owner))) throw apiErr(409, 'machine_exists', 'This ssh_target is already registered.');
    this.ssh.trust(probe.known_hosts_line);
    const doc: MachineDoc = {
      machine_ref: rid('mach'), label: (label ?? probe.label ?? probe.ssh_target).slice(0, 80), kind: 'unknown', is_local: false, is_hub: false, ssh_target: probe.ssh_target,
      known_hosts_host: probe.known_hosts_line.split(/\s+/)[0], host_key_fingerprint: probe.host_key_fingerprint, executor: 'native', runtimes: [], state: 'installing', install: { step: 'upload' },
    };
    const rt = this.makeRt(doc, owner);
    this.rts.set(doc.machine_ref, rt);
    this.persistMachine(rt);
    this.store.delete('probe', probeRef);
    this.audit(owner, 'fleet.machine.add', { machine_ref: doc.machine_ref, ssh_target: probe.ssh_target, fingerprint: probe.host_key_fingerprint });
    this.emitMachine(rt);
    void this.provision(rt);
    return this.view(rt);
  }

  private async provision(rt: MachineRt): Promise<void> {
    try {
      const { remoteBin } = await this.ssh.install(rt.doc.ssh_target!, (step, message) => { rt.doc.install = { step, ...(message ? { message } : {}) }; this.emitMachine(rt); });
      rt.doc.remote_bin = remoteBin;
      this.connect(rt);
    } catch (err) {
      rt.doc.install = { step: 'failed', message: (err as Error).message };
      this.setState(rt, 'error', err instanceof NodeError ? err.code : 'install_failed');
    }
  }

  /** Version-mismatch / manual update: drain, then (drained or forced) replace the remote binary under a per-machine lock. */
  update(owner: string, ref: string, force: boolean, auto = false): Promise<Machine> {
    return this.lock(`machine:${ref}`, async () => {
      const rt = this.rt(owner, ref);
      if (rt.doc.is_local || !rt.doc.ssh_target) throw apiErr(409, 'local_machine', 'The local node is updated with the Hub.');
      if (force && rt.doc.state !== 'drain_timeout') throw apiErr(409, 'not_drain_timeout', 'force requires state drain_timeout.');
      this.setState(rt, 'updating');
      if (!force) {
        let drain: { drained: boolean; busy_agents: number } | undefined;
        try { drain = await this.node(rt, 'node.drain', { timeout_ms: 60_000 }, 70_000); } catch { drain = undefined; }
        if (drain && !drain.drained) { this.setState(rt, 'drain_timeout', `busy_agents=${drain.busy_agents}`); return this.view(rt); }
      }
      await rt.link?.stop();
      try {
        rt.doc.install = { step: 'upload' };
        const { remoteBin } = await this.ssh.install(rt.doc.ssh_target, (step, message) => { rt.doc.install = { step, ...(message ? { message } : {}) }; this.emitMachine(rt); }, { requirePinned: auto });
        rt.doc.remote_bin = remoteBin;
      } catch (err) { rt.doc.install = { step: 'failed', message: (err as Error).message }; this.setState(rt, 'error', `update_failed: ${(err as Error).message}`); return this.view(rt); }
      this.audit(owner, 'fleet.machine.update', { machine_ref: ref, force });
      this.connect(rt);
      return this.view(rt);
    });
  }

  async restart(owner: string, ref: string): Promise<Machine> {
    const rt = this.rt(owner, ref);
    if (rt.fixture) throw apiErr(409, 'fixture_mode', 'Fixture machines cannot be restarted.');
    if (!rt.link) { if (rt.doc.is_local) this.registerLocal(rt.owner); else this.connect(rt); }
    else { this.setState(rt, 'connecting'); await rt.link.restart(); }
    this.audit(owner, 'fleet.machine.restart', { machine_ref: ref });
    return this.view(this.rts.get(ref)!);
  }

  async remove(owner: string, ref: string): Promise<void> {
    const rt = this.rt(owner, ref);
    if (rt.doc.is_local) throw apiErr(409, 'local_machine', 'The local machine cannot be removed.');
    await rt.link?.stop();
    for (const t of [...this.threads.values()]) if (t.machine_ref === ref) { this.threads.delete(t.thread_ref); this.store.delete('thread', t.thread_ref); this.events.push(rt.owner, { type: 'thread.removed', thread_ref: t.thread_ref, machine_ref: ref }); }
    for (const f of [...this.forwards.values()]) if (f.machine_ref === ref) { this.previews.stop(f.forward_ref); this.forwards.delete(f.forward_ref); this.forwardTraffic.delete(f.forward_ref); this.store.delete('forward', f.forward_ref); this.events.push(rt.owner, { type: 'forward.removed', forward_ref: f.forward_ref, machine_ref: ref }); }
    this.rts.delete(ref); this.quota.delete(ref); this.store.delete('machine', ref); this.store.delete('quota', ref); this.store.dropSamples(ref, rt.owner);
    const host = rt.doc.known_hosts_host;
    if (host && ![...this.rts.values()].some((o) => o.doc.known_hosts_host === host)) this.ssh.untrust(host);
    this.events.push(rt.owner, { type: 'machine.removed', machine_ref: ref });
    this.audit(owner, 'fleet.machine.remove', { machine_ref: ref });
  }

  // ---------- workspace fs / diff / ports / forwards ----------
  async fsRoots(owner: string, machineRef: string, threadCwd?: string) {
    const rt = this.rt(owner, machineRef);
    if (rt.fixture) {
      return { roots: [{ root: threadCwd || '/work/lares', label: 'lares', kind: 'repo', read_only: true }] };
    }
    return await this.node<{ roots: any[] }>(rt, 'fs.roots', { ...(threadCwd ? { thread_cwd: threadCwd } : {}) });
  }

  async fsList(owner: string, machineRef: string, opts: { root: string; path?: string; show_hidden?: boolean; limit?: number }) {
    const rt = this.rt(owner, machineRef);
    return await this.node(rt, 'fs.list', { root: opts.root, path: opts.path ?? '', show_hidden: Boolean(opts.show_hidden), ...(opts.limit ? { limit: opts.limit } : {}) });
  }

  async fsSearch(owner: string, machineRef: string, opts: { root: string; query: string; limit?: number }) {
    const rt = this.rt(owner, machineRef);
    return await this.node(rt, 'fs.search', { root: opts.root, query: opts.query, ...(opts.limit ? { limit: opts.limit } : {}) });
  }

  async fsRead(owner: string, machineRef: string, opts: { root: string; path: string; offset_bytes?: number; max_bytes?: number }) {
    const rt = this.rt(owner, machineRef);
    return await this.node(rt, 'fs.read', { root: opts.root, path: opts.path, ...(opts.offset_bytes ? { offset_bytes: opts.offset_bytes } : {}), ...(opts.max_bytes ? { max_bytes: opts.max_bytes } : {}) });
  }

  async gitDiff(owner: string, machineRef: string, opts: { cwd: string; path?: string; staged?: boolean }) {
    const rt = this.rt(owner, machineRef);
    return await this.node(rt, 'git.diff', { cwd: opts.cwd, ...(opts.path ? { path: opts.path } : {}), staged: Boolean(opts.staged) });
  }

  async portsList(owner: string, machineRef: string, includeSystem = false): Promise<ListeningPort[]> {
    const rt = this.rt(owner, machineRef);
    let ports: ListeningPort[] = [];
    if (rt.fixture) {
      ports = [
        { port: 4238, bind_addr: '127.0.0.1', pid: 4102, process_name: 'vite', cwd: '/work/lares', protocol_hint: 'http' },
        { port: 28878, bind_addr: '127.0.0.1', pid: 4100, process_name: 'bun', cwd: '/work/lares', protocol_hint: 'http' },
        { port: 5432, bind_addr: '127.0.0.1', pid: 1820, process_name: 'postgres', protocol_hint: 'postgres' },
      ];
    } else {
      const res = await this.node<{ ports: ListeningPort[] }>(rt, 'ports.list', { include_system: includeSystem });
      ports = Array.isArray(res?.ports) ? res.ports : [];
    }
    const mineThreads = [...this.threads.values()].filter((t) => t.machine_ref === machineRef && t.status !== 'moved' && t.status !== 'stopped');
    const mineFwds = [...this.forwards.values()].filter((f) => f.machine_ref === machineRef && f.state === 'active');
    return ports.map((p) => {
      const thr = p.cwd ? mineThreads.find((t) => t.cwd && (p.cwd === t.cwd || p.cwd!.startsWith(`${t.cwd}/`))) : undefined;
      const fwd = mineFwds.find((f) => f.remote_port === p.port);
      return { ...p, ...(thr ? { thread_ref: thr.thread_ref } : {}), ...(fwd ? { forward_ref: fwd.forward_ref } : {}) };
    });
  }

  private forwardHostAllowed(host: string): boolean {
    const h = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (h === '127.0.0.1' || h === '::1' || h === 'localhost') return true;
    const allow = (process.env.LARES_FLEET_FORWARD_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    return allow.includes(h);
  }

  private viewForward(doc: FleetForwardDoc): FleetForward {
    const tr = this.forwardTraffic.get(doc.forward_ref) ?? { active_conns: 0, bytes_tx: 0, bytes_rx: 0 };
    const domain = process.env.LARES_PREVIEW_DOMAIN?.trim();
    let previewUrl: string | undefined;
    if (doc.state === 'active' && doc.exposure === 'preview_origin') {
      if (domain) previewUrl = `https://${doc.forward_ref}.${domain}`;
      else if (doc.preview_port) previewUrl = `http://${this.previews.bindHost() === '0.0.0.0' ? '127.0.0.1' : this.previews.bindHost()}:${doc.preview_port}`;
    }
    return {
      ...doc,
      ...(previewUrl ? { preview_url: previewUrl } : {}),
      path_proxy_url: `/v1/fleet/forwards/${encodeURIComponent(doc.forward_ref)}/proxy/`,
      tcp_ws_path: `/v1/fleet/forwards/${encodeURIComponent(doc.forward_ref)}/tcp`,
      active_conns: tr.active_conns,
      bytes_tx: tr.bytes_tx,
      bytes_rx: tr.bytes_rx,
    };
  }

  private saveForward(owner: string, doc: FleetForwardDoc, fixture = false): FleetForward {
    this.forwards.set(doc.forward_ref, doc);
    if (!fixture) this.store.put('forward', doc.forward_ref, owner, doc);
    const v = this.viewForward(doc);
    this.events.push(owner, { type: 'forward.updated', forward: v, forward_ref: doc.forward_ref, machine_ref: doc.machine_ref });
    return v;
  }

  private assertForwardVisible(owner: string, ref: string): { owner: string; doc: FleetForwardDoc; rt: MachineRt } {
    const doc = this.forwards.get(ref);
    if (!doc) throw apiErr(404, 'not_found', 'Port forward not found.');
    const rt = this.rt(owner, doc.machine_ref);
    const docOwner = this.store.ownerOf('forward', ref) ?? rt.owner;
    if (docOwner !== owner && docOwner !== '*') throw apiErr(404, 'not_found', 'Port forward not found.');
    return { owner: docOwner === '*' ? owner : docOwner, doc, rt };
  }

  forwardsList(owner: string, filter: { machine?: string; thread?: string } = {}): FleetForward[] {
    const vis = new Set([...this.rts.values()].filter((rt) => this.visible(rt, owner)).map((rt) => rt.doc.machine_ref));
    return [...this.forwards.values()]
      .filter((f) => vis.has(f.machine_ref) && (!filter.machine || f.machine_ref === filter.machine) && (!filter.thread || f.thread_ref === filter.thread))
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((f) => this.viewForward(f));
  }

  forwardGet(owner: string, ref: string): FleetForward {
    return this.viewForward(this.assertForwardVisible(owner, ref).doc);
  }

  createForward(owner: string, input: {
    machine_ref: string; remote_port: number; remote_host?: string; label?: string;
    protocol?: ForwardProtocol; exposure?: ForwardExposure; thread_ref?: string; local_port_hint?: number;
  }): FleetForward {
    this.assertLaunchAllowed(owner);
    const rt = this.rt(owner, input.machine_ref);
    const host = (input.remote_host?.trim() || '127.0.0.1');
    if (!this.forwardHostAllowed(host)) throw apiErr(403, 'forbidden_target', 'Only loopback forward targets are allowed by default.');
    if (!Number.isInteger(input.remote_port) || input.remote_port < 1 || input.remote_port > 65535) throw invalid('remote_port must be 1..65535.');
    if (input.thread_ref) this.thread(owner, input.thread_ref);
    const exposure: ForwardExposure = input.exposure ?? 'preview_origin';
    const protocol: ForwardProtocol = input.protocol ?? 'http';
    const now = new Date().toISOString();
    const doc: FleetForwardDoc = {
      forward_ref: rid('fwd'),
      machine_ref: input.machine_ref,
      ...(input.thread_ref ? { thread_ref: input.thread_ref } : {}),
      label: (input.label?.trim() || `${rt.doc.label}:${input.remote_port}`).slice(0, 80),
      remote_host: host,
      remote_port: input.remote_port,
      protocol,
      exposure,
      ...(input.local_port_hint ? { local_port_hint: input.local_port_hint } : {}),
      state: 'active',
      created_at: now,
      updated_at: now,
    };
    if (exposure === 'preview_origin' && !process.env.LARES_PREVIEW_DOMAIN?.trim()) {
      doc.preview_port = this.previews.ensureStarted(doc);
    }
    const view = this.saveForward(owner, doc, Boolean(rt.fixture));
    this.audit(owner, 'fleet.forward.create', { forward_ref: doc.forward_ref, machine_ref: doc.machine_ref, remote_port: doc.remote_port, exposure });
    return view;
  }

  startForward(owner: string, ref: string): FleetForward {
    this.assertLaunchAllowed(owner);
    const { doc, rt } = this.assertForwardVisible(owner, ref);
    if (doc.state === 'active') return this.viewForward(doc);
    const next: FleetForwardDoc = { ...doc, state: 'active', updated_at: new Date().toISOString() };
    delete next.error_reason;
    if (next.exposure === 'preview_origin' && !process.env.LARES_PREVIEW_DOMAIN?.trim()) {
      next.preview_port = this.previews.ensureStarted(next);
    }
    const view = this.saveForward(owner, next, Boolean(rt.fixture));
    this.audit(owner, 'fleet.forward.start', { forward_ref: ref });
    return view;
  }

  stopForward(owner: string, ref: string): FleetForward {
    const { doc, rt } = this.assertForwardVisible(owner, ref);
    this.previews.stop(ref);
    const next: FleetForwardDoc = { ...doc, state: 'stopped', updated_at: new Date().toISOString() };
    const view = this.saveForward(owner, next, Boolean(rt.fixture));
    this.audit(owner, 'fleet.forward.stop', { forward_ref: ref });
    return view;
  }

  removeForward(owner: string, ref: string): void {
    const { doc } = this.assertForwardVisible(owner, ref);
    this.previews.stop(ref);
    this.forwards.delete(ref);
    this.forwardTraffic.delete(ref);
    this.store.delete('forward', ref);
    this.events.push(owner, { type: 'forward.removed', forward_ref: ref, machine_ref: doc.machine_ref });
    this.audit(owner, 'fleet.forward.remove', { forward_ref: ref });
  }

  issueForwardAccessTicket(owner: string, ref: string, reqUrl: URL): {
    schema: string;
    ticket: string;
    expires_at: string;
    preview_origin_url?: string;
    path_proxy_url: string;
    tcp_ws_url: string;
  } {
    const { doc } = this.assertForwardVisible(owner, ref);
    if (doc.state !== 'active') throw apiErr(409, 'forward_stopped', 'Forward is not active.');
    const { ticket, expires_at } = issueForwardTicket(owner, ref);
    const wsProto = reqUrl.protocol === 'https:' ? 'wss:' : 'ws:';
    const domain = process.env.LARES_PREVIEW_DOMAIN?.trim();
    let previewOriginUrl: string | undefined;
    if (doc.exposure === 'preview_origin') {
      if (domain) previewOriginUrl = `https://${doc.forward_ref}.${domain}/?__lares_preview_ticket=${encodeURIComponent(ticket)}`;
      else if (doc.preview_port) previewOriginUrl = `${reqUrl.protocol}//${reqUrl.hostname}:${doc.preview_port}/?__lares_preview_ticket=${encodeURIComponent(ticket)}`;
    }
    return {
      schema: 'lares.fleet.forward_ticket.v1',
      ticket,
      expires_at,
      ...(previewOriginUrl ? { preview_origin_url: previewOriginUrl } : {}),
      path_proxy_url: `${reqUrl.origin}/v1/fleet/forwards/${encodeURIComponent(ref)}/proxy/?__lares_preview_ticket=${encodeURIComponent(ticket)}`,
      tcp_ws_url: `${wsProto}//${reqUrl.host}/v1/fleet/forwards/${encodeURIComponent(ref)}/tcp?ticket=${encodeURIComponent(ticket)}`,
    };
  }

  async openForwardTunnel(owner: string, forwardRef: string): Promise<{ channel: TunnelChannel; fwd: FleetForwardDoc }> {
    this.assertLaunchAllowed(owner);
    const { doc, rt } = this.assertForwardVisible(owner, forwardRef);
    if (doc.state !== 'active') throw apiErr(409, 'forward_stopped', 'Forward is not active.');
    const channelId = rid('ch');
    let dataCb: ((b: Uint8Array) => void) | undefined;
    let closeCb: ((reason: string) => void) | undefined;
    const buffered: Uint8Array[] = [];
    let closedReason: string | undefined;

    this.tunnelSubs.set(channelId, {
      machineRef: rt.doc.machine_ref,
      onData: (b) => {
        if (dataCb) dataCb(b);
        else buffered.push(b);
      },
      onClose: (reason) => {
        if (closeCb) closeCb(reason);
        else closedReason = reason;
      },
    });

    try {
      await this.node(rt, 'tunnel.open', { channel_id: channelId, target_host: doc.remote_host, target_port: doc.remote_port }, 10_000);
    } catch (err) {
      this.tunnelSubs.delete(channelId);
      throw err;
    }

    const channel: TunnelChannel = {
      channelId,
      write: async (bytes) => {
        for (let off = 0; off < bytes.length; off += 32 * 1024) {
          const slice = bytes.subarray(off, Math.min(bytes.length, off + 32 * 1024));
          await this.node(rt, 'tunnel.data', { channel_id: channelId, data_b64: Buffer.from(slice).toString('base64') }, 15_000);
        }
      },
      ack: (bytes) => {
        if (bytes > 0) void rt.link?.request('tunnel.ack', { channel_id: channelId, bytes }, 5000).catch(() => undefined);
      },
      close: (reason = 'closed') => {
        this.tunnelSubs.delete(channelId);
        void rt.link?.request('tunnel.close', { channel_id: channelId, reason }, 5000).catch(() => undefined);
      },
      onData: (cb) => {
        dataCb = cb;
        while (buffered.length > 0) cb(buffered.shift()!);
      },
      onClose: (cb) => {
        closeCb = cb;
        if (closedReason !== undefined) cb(closedReason);
      },
    };
    return { channel, fwd: doc };
  }

  // ---------- audit ----------
  audit(owner: string, action: string, detail: Record<string, unknown>): void {
    const ref = rid('aud');
    this.store.put('audit', ref, owner, { audit_ref: ref, action, owner_ref: owner, at: new Date().toISOString(), detail });
    this.auditRefs.push(ref);
    if (this.auditRefs.length > 1500) for (const old of this.auditRefs.splice(0, 500)) this.store.delete('audit', old);
  }
  /** Keystrokes are coalesced per thread per minute and only lengths are recorded (never content). */
  private auditTerminalInput(owner: string, thread: string, length: number): void {
    const bucket = Math.floor(Date.now() / 60_000);
    const ref = `aud_tin_${thread}_${bucket}`;
    const cur = this.store.get<{ detail: { inputs: number; chars: number } }>('audit', ref);
    this.store.put('audit', ref, owner, { audit_ref: ref, action: 'fleet.terminal.input', owner_ref: owner, at: new Date().toISOString(), detail: { thread_ref: thread, inputs: (cur?.detail.inputs ?? 0) + 1, chars: (cur?.detail.chars ?? 0) + length } });
  }
  auditEntries(): { action: string; owner_ref: string; detail: Record<string, any> }[] { return this.store.list('audit'); }

  // ---------- fixture ----------
  private seedFixture(): void {
    const kinds: Machine['kind'][] = ['server', 'desktop', 'laptop', 'vm', 'container'];
    const runtimesAll = ['claude', 'codex', 'pi', 'opencode', 'gemini', 'kimi'];
    const now = Date.now();
    for (let i = 1; i <= 20; i++) {
      const ref = i === 1 ? LOCAL_REF : `mach_fx${String(i).padStart(2, '0')}`;
      const state: MachineState = i === 7 ? 'offline' : i === 12 ? 'degraded' : i === 15 ? 'installing' : i === 18 ? 'drain_timeout' : 'connected';
      const doc: MachineDoc = {
        machine_ref: ref, label: i === 1 ? '本机' : `fixture-${String(i).padStart(2, '0')}`, hostname: `fx-host-${i}`, kind: kinds[i % kinds.length]!, is_local: i === 1, is_hub: i === 1,
        os: i % 4 === 0 ? 'darwin' : 'linux', arch: i % 3 === 0 ? 'arm64' : 'amd64', node_version: FLEET_VERSION, executor: i % 2 ? 'herdr' : 'native', herdr: { available: i % 2 === 1, version: '0.9.5' },
        runtimes: runtimesAll.filter((_, k) => (i + k) % 3 !== 0), state, ...(state === 'offline' ? { state_reason: 'ssh_timeout' } : {}), ...(state === 'installing' ? { install: { step: 'upload' as const } } : {}),
        connected_at: new Date(now - i * 3_600_000).toISOString(), last_seen_at: new Date(now - (state === 'offline' ? 600_000 : 3000)).toISOString(),
      };
      const rt = this.makeRt(doc, '*');
      rt.fixture = true;
      const cpu = i % 5 === 0 ? 92 : i % 5 === 1 ? 68 : 12 + i * 2;
      rt.sample = { at: new Date(now).toISOString(), cpu_pct: cpu, mem_pct: 30 + i * 2, load1: cpu / 100 * 8, ncpu: 8, disk_pct: 40 + i, uptime_s: 86_400 * i };
      rt.heat = heatOf(rt.sample);
      this.rts.set(ref, rt);
      for (let k = 120; k >= 0; k--) this.store.pushSample(ref, { ...rt.sample, at: new Date(now - k * 10_000).toISOString(), cpu_pct: Math.max(1, Math.min(99, cpu + Math.sin((k + i) / 7) * 8)) });
    }
    const statuses = ['working', 'working', 'blocked', 'done', 'idle', 'working', 'blocked', 'done', 'working', 'idle', 'working'] as const;
    const projects = ['yeisme-agent', 'scaena', 'auctra', 'lares', 'eikona', 'sonora'];
    for (let i = 0; i < 22; i++) {
      const rt = [...this.rts.values()].filter((r) => r.doc.state === 'connected' || r.doc.state === 'degraded')[i % 15]!;
      const raw = statuses[i % statuses.length]!;
      const agent: NodeAgent = {
        terminal_id: `fx${i + 1}`, agent: rt.doc.runtimes[i % Math.max(1, rt.doc.runtimes.length)] ?? 'claude', status: raw, name: `fx-${i + 1}`,
        title: `${projects[i % projects.length]} 任务 ${i + 1}`, cwd: `/work/${projects[i % projects.length]}`, updated_at: new Date(now - i * 90_000).toISOString(),
      };
      const t = projectAgent(rt.doc.machine_ref, agent, undefined, 'connected');
      this.threads.set(t.thread_ref, { ...t, branch: 'main', dirty: i % 4, dispatched_by: i % 5 === 0 ? 'bot' : 'user', ...(i % 5 === 0 ? { bot_ref: 'bot_fixture', binding_source: 'dispatched' as const, bound_at: t.created_at } : {}) });
    }
    this.quota.set(LOCAL_REF, [{ provider: 'anthropic', account_label: 'fixture', windows: [{ kind: 'burst_5h', used_pct: 86, source: 'measured' }, { kind: 'weekly', used_pct: 41, source: 'estimated' }] }]);
  }

  testRt(ref: string): MachineRt | undefined { return this.rts.get(ref); }
}

const hubs = new WeakMap<ControlPlane, FleetHub>();
export function fleetFor(control: ControlPlane): FleetHub {
  let hub = hubs.get(control);
  if (!hub) { hub = new FleetHub(control); hubs.set(control, hub); }
  return hub;
}

/** main.ts: registers the local machine (or fixture data) and starts pollers. LARES_FLEET_ENABLED=false disables it. */
export function startFleet(control: ControlPlane, owner: string): { stop(): Promise<void> } {
  const hub = fleetFor(control);
  void hub.start(owner).catch((err) => console.error('fleet start failed', err));
  return { stop: () => hub.stop() };
}

export async function attachFleetDb(control: ControlPlane, db: import('../db/client.js').AssistantDb): Promise<void> { await fleetFor(control).store.attach(db); }
