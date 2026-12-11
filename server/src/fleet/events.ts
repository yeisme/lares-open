import type { FleetEvent } from './types.js';

const CAP = 2000;
type Entry = { owner: string; evt: FleetEvent };

/** In-memory fleet event log with a monotonically increasing cursor (owner '*' = visible to every owner). */
export class FleetEventLog {
  private log: Entry[] = [];
  private cursor = 0;
  private subs = new Set<(e: Entry) => void>();

  get latest(): number { return this.cursor; }

  push(owner: string, e: Omit<FleetEvent, 'cursor' | 'at'>): FleetEvent {
    const evt: FleetEvent = { ...e, cursor: ++this.cursor, at: new Date().toISOString() };
    const entry = { owner, evt };
    this.log.push(entry);
    if (this.log.length > CAP) this.log.splice(0, this.log.length - CAP);
    for (const fn of [...this.subs]) { try { fn(entry); } catch { /* subscriber failure is isolated */ } }
    return evt;
  }

  /** undefined = cursor expired (ahead of head, or older than the retained window). */
  since(owner: string, cursor: number): FleetEvent[] | undefined {
    if (cursor > this.cursor) return undefined;
    const first = this.log[0]?.evt.cursor;
    if (cursor > 0 && first !== undefined && cursor + 1 < first) return undefined;
    return this.log.filter((e) => e.evt.cursor > cursor && (e.owner === owner || e.owner === '*')).map((e) => e.evt);
  }

  subscribe(fn: (e: Entry) => void): () => void { this.subs.add(fn); return () => this.subs.delete(fn); }
}

export type TimeoutServer = { timeout(request: Request, seconds: number): void };

export function sseResponse(request: Request, server: TimeoutServer | undefined, log: FleetEventLog, owner: string, rawCursor: string): Response {
  const cursor = Number(rawCursor);
  const replay = Number.isInteger(cursor) && cursor >= 0 ? log.since(owner, cursor) : undefined;
  if (!replay) {
    return Response.json({ error: 'cursor_expired', code: 'cursor_expired', message: 'Event cursor has expired; fetch /v1/fleet again.', retryable: false, recovery: 'fetch_overview' }, { status: 410 });
  }
  server?.timeout(request, 0);
  let unsub: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream({
    start(controller) {
      const enc = new TextEncoder();
      const send = (evt: FleetEvent) => controller.enqueue(enc.encode(`id: ${evt.cursor}\ndata: ${JSON.stringify(evt)}\n\n`));
      unsub = log.subscribe((e) => { if (e.owner === owner || e.owner === '*') send(e.evt); });
      for (const evt of replay) send(evt);
      controller.enqueue(enc.encode(': open\n\n'));
      heartbeat = setInterval(() => controller.enqueue(enc.encode(': ping\n\n')), 15_000);
    },
    cancel() { unsub?.(); if (heartbeat) clearInterval(heartbeat); },
  });
  // No `access-control-allow-origin: *` here: dispatchFleetRoutes echoes an allowed origin only.
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' } });
}
