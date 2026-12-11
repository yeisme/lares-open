import type { ControlPlane, Event } from '../core.js';
import { seedWorkbenchStore } from '../workbench-seed.js';
import { CORS_HEADERS, jsonWithCors } from '../http/responses.js';

type WorkbenchEvent = {
  id: string;
  seq: number;
  t: string;
  agent_ref: string | null;
  kind: string | null;
  tool: string | null;
  dur_ms: number | null;
  ok: boolean | null;
  files: string[] | null;
  first_line: string | null;
};

const nowIso = () => new Date().toISOString();
const nullable = <T>(value: T | undefined): T | null => value === undefined ? null : value;
const elapsed = (at: string | undefined): number | null => {
  if (!at) return null;
  const value = Date.now() - Date.parse(at);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

function ownerEvents(control: ControlPlane, owner: string): Event[] {
  return control.store.events.filter((event) => event.correlation.owner_ref === owner);
}

function eventProjection(event: Event): WorkbenchEvent {
  const data = event.data;
  const started = typeof data.started_at === 'string' ? Date.parse(data.started_at) : Date.parse(event.occurred_at);
  const ended = typeof data.ended_at === 'string' ? Date.parse(data.ended_at) : NaN;
  const status = typeof data.status === 'string' ? data.status : undefined;
  const files = Array.isArray(data.files) && data.files.every((file) => typeof file === 'string') ? data.files as string[] : null;
  return {
    id: event.event_id,
    seq: Number(event.cursor ?? 0),
    t: typeof data.t === 'string' ? data.t : event.occurred_at,
    agent_ref: typeof data.agent_ref === 'string' ? data.agent_ref : nullable(event.correlation.agent_ref),
    kind: typeof data.kind === 'string' ? data.kind : event.event_type,
    tool: typeof data.tool === 'string' ? data.tool : null,
    dur_ms: Number.isFinite(started) && Number.isFinite(ended) ? Math.max(0, ended - started) : null,
    ok: status === undefined ? null : status === 'ok' || status === 'succeeded' || status === 'done',
    files,
    first_line: typeof data.first_line === 'string' ? data.first_line : null,
  };
}

function eventBySeq(control: ControlPlane, owner: string, seq: number): Event | undefined {
  return ownerEvents(control, owner).find((event) => Number(event.cursor) === seq);
}

function mockIfRequested(control: ControlPlane, owner: string, mode: string | null): void {
  if (mode !== 'mock') return;
  const hasData = [...control.store.bots.values()].some((bot) => bot.owner_ref === owner) ||
    [...control.store.runs.values()].some((run) => run.owner_ref === owner) ||
    [...control.store.herdrPanes.values()].some((pane) => pane.owner_ref === owner);
  if (!hasData) seedWorkbenchStore(control.store, owner);
}

function snapshot(control: ControlPlane, owner: string) {
  const bots = [...control.store.bots.values()].filter((bot) => bot.owner_ref === owner);
  const teams = [...control.store.agentTeams.values()].filter((team) => team.owner_ref === owner);
  const goals = [...control.store.goals.values()].filter((goal) => goal.owner_ref === owner);
  const tasks = [...control.store.todos.values()].filter((task) => task.owner_ref === owner);
  const panes = [...control.store.herdrPanes.values()].filter((pane) => pane.owner_ref === owner);
  const locked = control.store.deviceLocked.get(owner) ?? false;
  const artifacts = control.artifacts.recent(owner, locked).map((artifact) => ({
    ref: artifact.artifact_ref,
    kind: artifact.kind,
    title: artifact.title,
    meta: nullable(artifact.note),
    created_at: artifact.created_at,
  }));
  const parentByTerminal = new Map(panes.filter((pane) => pane.terminal_id).map((pane) => [pane.terminal_id!, pane.agent_ref]));
  return {
    generated_at: nowIso(),
    queues: {
      bots: bots.map((bot) => ({ ref: bot.bot_ref, name: bot.display_name, state: bot.live_owner_state === 'active_gateway' || bot.live_owner_state === 'busy' ? 'working' : bot.live_owner_state === 'offline' ? 'unknown' : 'idle', elapsed_ms: elapsed(bot.updated_at), tokens: null })),
      teams: teams.map((team) => ({ ref: team.team_ref, name: team.display_name, state: team.usage.active_runs > 0 ? 'working' : team.state === 'paused' ? 'blocked' : team.state === 'archived' ? 'done' : 'idle', elapsed_ms: null, tokens: null })),
      quests: goals.map((goal) => ({ ref: goal.ref, name: goal.title, state: goal.status === 'active' ? 'working' : goal.status === 'waiting_approval' ? 'blocked' : goal.status === 'blocked' ? 'blocked' : goal.status === 'completed' ? 'done' : 'unknown', elapsed_ms: null, tokens: null })),
      tasks: tasks.map((task) => ({ ref: task.todo_ref, name: task.title, state: task.status, blocked_by: task.blocked_by?.length ? task.blocked_by : null })),
    },
    agents: panes.map((pane) => ({
      ref: pane.agent_ref,
      name: pane.labels?.name ?? pane.agent_ref,
      seq: pane.state_seq,
      state: pane.state === 'disconnected' || pane.state === 'events_lost' ? 'offline' : pane.state,
      elapsed_ms: elapsed(pane.last_seen_at),
      tokens: null,
      parent_ref: nullable(pane.parent_terminal_id ? parentByTerminal.get(pane.parent_terminal_id) : undefined),
      pane_ref: nullable(pane.pane_ref),
      last_event_at: nullable(pane.last_seen_at),
    })),
    artifacts,
    telemetry: { calls_per_15s: null, tool_stream: null, tokens: { rate_per_s: null, series: [] }, tool_time: null },
  };
}

function parseLimit(value: string | null): number {
  const parsed = Number(value ?? 200);
  return Number.isFinite(parsed) && parsed > 0 ? Math.min(1000, Math.floor(parsed)) : 200;
}

function eventsResponse(control: ControlPlane, owner: string, since: number, limit: number) {
  const events = ownerEvents(control, owner).filter((event) => Number(event.cursor ?? 0) > since);
  const truncated = events.length > limit;
  const selected = events.slice(0, limit).map(eventProjection);
  return { events: selected, next_seq: selected.length ? selected[selected.length - 1]!.seq + 1 : since + 1, ...(truncated ? { truncated: true } : {}) };
}

function sseLine(event: string, data: unknown, id?: number): string {
  const prefix = id === undefined ? '' : 'id: ' + id + '\n';
  return prefix + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}

type TimeoutServer = { timeout(request: Request, seconds: number): void };

function streamResponse(request: Request, server: TimeoutServer, control: ControlPlane, owner: string): Response {
  const raw = request.headers.get('last-event-id');
  const since = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
  let cursor = since;
  let closed = false;
  let listener: ((event: Event) => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let pendingQueue: Event[] = [];
  let flushScheduled = false;
  server.timeout(request, 0);
  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (listener) {
      control.store.subscribers.delete(listener);
      listener = undefined;
    }
    if (heartbeat) {
      clearInterval(heartbeat);
      heartbeat = undefined;
    }
    request.signal?.removeEventListener('abort', cleanup);
  };
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      const write = (value: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(value));
        } catch {
          cleanup();
        }
      };
      if (since > 0 && !eventBySeq(control, owner, since)) {
        write(sseLine('reset', { reason: 'cursor_not_found' }));
        cleanup();
        controller.close();
        return;
      }
      const flushEvents = (batch: Event[]) => {
        if (closed || batch.length === 0) return;
        const fresh = batch.filter((event) => Number(event.cursor ?? 0) > cursor);
        if (!fresh.length) return;
        const dropped = Math.max(0, fresh.length - 200);
        const selected = fresh.slice(-200).map(eventProjection);
        cursor = selected[selected.length - 1]!.seq;
        write(sseLine('batch', { seq: cursor, events: selected, dropped }, cursor));
      };
      // Push-driven subscriber replaces 50ms polling loop. Subscribe BEFORE replay so no event is missed.
      listener = (event: Event) => {
        if (closed || event.correlation.owner_ref !== owner) return;
        if (Number(event.cursor ?? 0) <= cursor) return;
        pendingQueue.push(event);
        if (!flushScheduled) {
          flushScheduled = true;
          queueMicrotask(() => {
            flushScheduled = false;
            const batch = pendingQueue;
            pendingQueue = [];
            flushEvents(batch);
          });
        }
      };
      control.store.subscribers.add(listener);
      request.signal?.addEventListener('abort', cleanup, { once: true });
      // Initial backlog replay since cursor; write SSE comment when empty so headers flush immediately.
      const initialPending = ownerEvents(control, owner).filter((event) => Number(event.cursor ?? 0) > cursor);
      if (initialPending.length > 0) {
        flushEvents(initialPending);
      } else {
        write(': connected\n\n');
      }
      heartbeat = setInterval(() => write(sseLine('ping', { at: nowIso() })), 15_000);
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(stream, { status: 200, headers: { ...CORS_HEADERS, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' } });
}

export function dispatchWorkbenchRoutes(request: Request, url: URL, owner: string, control: ControlPlane, server: TimeoutServer): Response | undefined {
  const pathname = url.pathname.replace(/^\/v1(?=\/workbench\/)/, '/api/v1');
  if (!pathname.startsWith('/api/v1/workbench/')) return undefined;
  mockIfRequested(control, owner, url.searchParams.get('mode'));
  if (request.method === 'GET' && pathname === '/api/v1/workbench/snapshot') return jsonWithCors(snapshot(control, owner), { headers: { 'cache-control': 'no-store' } });
  if (request.method === 'GET' && pathname === '/api/v1/workbench/events') {
    const since = Number(url.searchParams.get('since') ?? 0);
    return jsonWithCors(eventsResponse(control, owner, Number.isFinite(since) && since >= 0 ? Math.floor(since) : 0, parseLimit(url.searchParams.get('limit'))));
  }
  const detail = pathname.match(/^\/api\/v1\/workbench\/events\/([^/]+)$/);
  if (request.method === 'GET' && detail) {
    const event = ownerEvents(control, owner).find((candidate) => candidate.event_id === decodeURIComponent(detail[1]!));
    if (!event) return jsonWithCors({ error: 'not_found' }, { status: 404 });
    return jsonWithCors({ ...eventProjection(event), raw: event.data ?? null });
  }
  if (request.method === 'GET' && pathname === '/api/v1/workbench/stream') return streamResponse(request, server, control, owner);
  return undefined;
}
