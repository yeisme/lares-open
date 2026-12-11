import type { FleetStatsRange, FleetStatsResponse, HostStatsSummary } from '../../../packages/contracts/src/fleet-direct.js';
import type { ControlPlane, Run } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import type { UsageEntry } from '../usage/index.js';
import { LOCAL_REF, type FleetHub } from './service.js';
import { STATS_BUCKET_MS, type StatsPoint } from './store.js';

const UNKNOWN = -1;
const terminal = new Set<Run['status']>(['completed', 'failed', 'permission_denied', 'cancelled']);
const sum = (values: number[]) => values.includes(UNKNOWN) ? UNKNOWN : values.reduce((a, b) => a + b, 0);
const average = (total: number, count: number) => count && total !== UNKNOWN ? total / count : UNKNOWN;
const hostRef = (ref: string) => ref === 'local' ? LOCAL_REF : ref;

function indexHost(map: Map<string, string | null>, id: string, ref: string) {
  const host = hostRef(ref);
  map.set(id, map.has(id) && map.get(id) !== host ? null : host);
}

function runAttribution(control: ControlPlane, hub: FleetHub, owner: string, runs: Run[]) {
  const byTerminal = new Map<string, string | null>();
  const byRun = new Map<string, string | null>();
  for (const t of hub.threadList(owner)) indexHost(byTerminal, t.terminal_id, t.machine_ref);
  for (const p of control.store.herdrPanes.values()) {
    if (p.owner_ref !== owner || !p.machine_ref) continue;
    if (p.terminal_id) indexHost(byTerminal, p.terminal_id, p.machine_ref);
    if (p.labels?.pa_run) indexHost(byRun, p.labels.pa_run, p.machine_ref);
  }
  const bots = new Set(runs.filter(r => !r.herdr_terminal_id).map(r => r.bot_ref ?? 'run_bot_' + r.ref));
  for (const bot of bots) {
    for (const s of control.botSessions.listByBot(owner, bot)) if (s.run_ref) indexHost(byRun, s.run_ref, s.machine_ref);
  }
  return (run: Run) => byRun.has(run.ref) ? byRun.get(run.ref) : byTerminal.get(run.herdr_terminal_id ?? '');
}

function usageForRun(entries: UsageEntry[]) {
  // The execution driver also emits a latency-only run receipt alongside metered model calls.
  const calls = entries.filter(e => e.route_ref || e.provider_ref || e.model_ref || e.reservation_ref || e.input_tokens !== undefined || e.output_tokens !== undefined || e.cost_minor !== undefined || e.latency_ms === undefined);
  if (!calls.length) return { tokens: UNKNOWN, cents: UNKNOWN };
  return {
    tokens: sum(calls.map(e => e.input_tokens !== undefined && e.output_tokens !== undefined ? e.input_tokens + e.output_tokens : UNKNOWN)),
    cents: sum(calls.map(e => e.cost_state !== 'unknown' && e.currency === 'USD' ? e.cost_minor ?? UNKNOWN : UNKNOWN)),
  };
}

function fleetSeries(rows: StatsPoint[][]): StatsPoint[] {
  const buckets = new Map<number, StatsPoint[]>();
  for (const series of rows) for (const p of series) {
    const bucket = Math.floor(Date.parse(p.timestamp) / STATS_BUCKET_MS) * STATS_BUCKET_MS;
    const samples = buckets.get(bucket) ?? [];
    samples.push(p);
    buckets.set(bucket, samples);
  }
  return [...buckets.entries()].sort(([a], [b]) => a - b).map(([bucket, points]) => ({
    timestamp: new Date(bucket).toISOString(),
    cpu_pct: average(sum(points.map(p => p.cpu_pct)), points.length),
    mem_pct: average(sum(points.map(p => p.mem_pct)), points.length),
    disk_pct: average(sum(points.map(p => p.disk_pct)), points.length),
    active_ptys: points.length === rows.length ? sum(points.map(p => p.active_ptys)) : UNKNOWN,
    active_agents: points.length === rows.length ? sum(points.map(p => p.active_agents)) : UNKNOWN,
  }));
}

export function fleetStats(control: ControlPlane, hub: FleetHub, owner: string, range: FleetStatsRange, filter?: string) {
  const until = Date.now();
  const since = until - (range === '7d' ? 7 : 1) * 86_400_000;
  const machines = new Map(hub.machines(owner).map(m => [m.machine_ref, m]));
  const direct = new Map(hub.directHosts(owner).map(h => [h.host_ref, h]));
  const refs = [...new Set([...machines.keys(), ...direct.keys()])].filter(ref => !filter || ref === filter);
  if (filter && !refs.length) throw new ControlPlaneApiError(404, 'not_found', 'Fleet host not found.');
  const usage = new Map<string, UsageEntry[]>();
  for (const e of control.usage.listUsage(owner, new Date(since).toISOString()).entries) {
    if (!e.run_ref || Date.parse(e.at) > until) continue;
    const group = usage.get(e.run_ref) ?? [];
    group.push(e);
    usage.set(e.run_ref, group);
  }
  const runs = [...control.store.runs.values()].filter(r => r.owner_ref === owner && Date.parse(r.created_at) <= until && (Date.parse(r.created_at) >= since || usage.has(r.ref)));
  const locate = runAttribution(control, hub, owner, runs);
  const byHost = new Map<string, Run[]>();
  for (const run of runs) {
    const host = locate(run);
    if (!host) continue;
    const group = byHost.get(host) ?? [];
    group.push(run);
    byHost.set(host, group);
  }
  const forwards = hub.forwardsList(owner).filter(f => f.state === 'active');
  let finished = 0, successes = 0, duration = 0, timed = 0;
  const hosts = refs.map(ref => {
    const machine = machines.get(ref);
    const endpoint = direct.get(ref);
    const series = machine ? hub.store.statsPoints(hub.store.ownerOf('machine', ref) ?? owner, ref, since, until) : [];
    const last = series.at(-1);
    const associated = byHost.get(ref) ?? [];
    const started = associated.filter(r => Date.parse(r.created_at) >= since);
    const outcomes = started.filter(r => terminal.has(r.status));
    const ok = outcomes.filter(r => r.status === 'completed').length;
    const durations = outcomes.map(r => Date.parse(r.updated_at) - Date.parse(r.queue_claimed_at ?? r.created_at)).filter(ms => ms >= 0);
    const elapsed = sum(durations);
    finished += outcomes.length; successes += ok; duration += elapsed; timed += durations.length;
    const costs = associated.map(r => usageForRun(usage.get(r.ref) ?? []));
    const cents = costs.length || machine ? sum(costs.map(c => c.cents)) : UNKNOWN;
    return {
      host_ref: ref, label: endpoint?.label ?? machine!.label,
      online: machine ? machine.state === 'connected' || machine.state === 'degraded' : endpoint?.probe_status === 'reachable',
      rtt_ms: endpoint?.last_rtt_ms ?? UNKNOWN, cpu_pct: last?.cpu_pct ?? UNKNOWN, mem_pct: last?.mem_pct ?? UNKNOWN, disk_pct: last?.disk_pct ?? UNKNOWN,
      agent_run_count: machine || associated.length ? started.length : UNKNOWN, agent_success_rate: average(ok, outcomes.length), avg_duration_ms: average(elapsed, durations.length),
      total_tokens: costs.length || machine ? sum(costs.map(c => c.tokens)) : UNKNOWN, total_cost_usd: cents === UNKNOWN ? UNKNOWN : cents / 100,
      active_forwards: forwards.filter(f => f.machine_ref === ref).length, series,
    } satisfies HostStatsSummary;
  });
  const cents = sum(hosts.map(h => h.total_cost_usd === UNKNOWN ? UNKNOWN : Math.round(h.total_cost_usd * 100)));
  const totals = {
    hosts_total: hosts.length, hosts_online: hosts.filter(h => h.online).length, agent_run_count: sum(hosts.map(h => h.agent_run_count)),
    agent_success_rate: average(successes, finished), avg_duration_ms: average(duration, timed), total_tokens: sum(hosts.map(h => h.total_tokens)),
    total_cost_usd: cents === UNKNOWN ? UNKNOWN : cents / 100, active_forwards: sum(hosts.map(h => h.active_forwards)), series: fleetSeries(hosts.map(h => h.series)),
  };
  return { range, hosts, totals } satisfies FleetStatsResponse;
}
