import { roiLedger } from './roi-ledger.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeRollup, computeUsageBoard, parseRange, runDurationMs, usageBoardCsv } from './rollup.js';
import { renderTaskStatsMarkdown, taskStatsFor, type TaskStatsRecordInput } from './task-stats.js';

const DAY_MS = 86_400_000;
const MAX_WINDOW_MS = 14 * DAY_MS;
const MAX_PER_LANE = 200;
const MAX_TOTAL = 2000;
const OPEN = new Set(['accepted', 'running', 'waiting_approval']);

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'access-control-allow-origin': '*' } });
const bad = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);

export function computeSwimlane(
  control: ControlPlane,
  owner: string,
  q: { from?: string | null; to?: string | null; bot_ref?: string | null; include_steps?: boolean },
  nowMs = Date.now(),
) {
  const toMs = q.to ? Date.parse(q.to) : nowMs;
  const fromMs = q.from ? Date.parse(q.from) : toMs - DAY_MS;
  if (!Number.isFinite(toMs) || !Number.isFinite(fromMs)) throw bad('from/to must be ISO timestamps.');
  if (fromMs >= toMs) throw bad('from must be earlier than to.');
  if (toMs - fromMs > MAX_WINDOW_MS) throw bad('window must not exceed 14 days.');
  const todoByRun = new Map<string, string>();
  for (const t of control.store.todos.values()) if (t.run_ref) todoByRun.set(t.run_ref, t.todo_ref);

  const lanes = new Map<string, Array<Record<string, unknown>>>();
  let total = 0;
  let truncated = false;
  const runs = [...control.store.runs.values()]
    .filter((r) => r.owner_ref === owner && (!q.bot_ref || (r.bot_ref ?? 'unassigned') === q.bot_ref))
    .map((r) => ({ r, start: Date.parse(r.queue_claimed_at ?? r.created_at) }))
    .filter(({ r, start }) => {
      const end = OPEN.has(r.status) ? nowMs : Date.parse(r.updated_at);
      return start <= toMs && end >= fromMs;
    })
    .sort((a, b) => a.start - b.start);
  for (const { r, start } of runs) {
    const lane = r.bot_ref ?? 'unassigned';
    const list = lanes.get(lane) ?? [];
    if (list.length >= MAX_PER_LANE || total >= MAX_TOTAL) { truncated = true; continue; }
    const open = OPEN.has(r.status);
    const steps = q.include_steps
      ? (control.store.runSteps.get(r.ref) ?? []).map((s) => ({ step_ref: s.step_ref, kind: s.kind, title: s.title, status: s.status, start: s.started_at, end: s.ended_at ?? null }))
      : undefined;
    list.push({
      run_ref: r.ref,
      start: new Date(start).toISOString(),
      end: open ? null : r.updated_at,
      duration_ms: runDurationMs(r, nowMs),
      status: r.status,
      todo_ref: todoByRun.get(r.ref) ?? null,
      team_ref: r.team_ref ?? null,
      ...(steps ? { steps } : {}),
    });
    lanes.set(lane, list);
    total += 1;
  }
  return {
    schema: 'assistant.swimlane.v1',
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    truncated,
    lanes: [...lanes].map(([bot_ref, intervals]) => ({
      bot_ref,
      display_name: control.store.bots.get(bot_ref)?.display_name ?? (bot_ref === 'unassigned' ? '未指派' : bot_ref),
      intervals,
    })),
  };
}

/** `/v1/stats/rollup` 仅在带 `range` 参数时由这里接管；旧的 `days` 形态继续走 tooling 的实现。 */
export async function dispatchStatsRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const path = url.pathname;
  if (!path.startsWith('/v1/stats/')) return undefined;
  const q = url.searchParams;

  if (request.method === 'POST') {
    const recordMatch = path.match(/^\/v1\/stats\/tasks\/([^/]+)\/record$/);
    if (recordMatch) {
      const ref = decodeURIComponent(recordMatch[1] ?? '');
      const rawBody = (await request.json().catch(() => ({}))) as TaskStatsRecordInput;
      const { created, record } = await taskStatsFor(control).record(owner, ref, rawBody);
      return json(
        {
          schema: 'assistant.task_stats_detail.v1',
          stats: record,
          markdown: renderTaskStatsMarkdown(record),
        },
        created ? 201 : 200,
      );
    }
    return undefined;
  }

  if (request.method !== 'GET') return undefined;
  if (path === '/v1/stats/roi-ledger') return json(roiLedger(control, owner, Number(q.get('days') ?? 30)));
  if (path === '/v1/stats/rollup' && q.has('range')) {
    const out = computeRollup(control, owner, parseRange(q.get('range')));
    control.store.emit('stats.usage_rollup.read', owner, { owner_ref: owner }, { range: out.range });
    return json(out);
  }
  if (path === '/v1/stats/usage-board') {
    const format = q.get('format') ?? 'json';
    if (format !== 'json' && format !== 'csv') throw bad('format must be json or csv.');
    const board = computeUsageBoard(control, owner, parseRange(q.get('range')));
    control.store.emit('stats.usage_board.read', owner, { owner_ref: owner }, { range: board.range, format });
    if (format === 'json') return json(board);
    return new Response(usageBoardCsv(board), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="usage-board-${board.range}.csv"`, 'access-control-allow-origin': '*' },
    });
  }
  if (path === '/v1/stats/swimlane') {
    return json(computeSwimlane(control, owner, { from: q.get('from'), to: q.get('to'), bot_ref: q.get('bot_ref'), include_steps: q.get('include_steps') === 'true' }));
  }
  if (path === '/v1/stats/tasks') {
    const days = q.has('days') ? Number(q.get('days')) : undefined;
    const limit = q.has('limit') ? Number(q.get('limit')) : undefined;
    const out = await taskStatsFor(control).list(owner, {
      kind: q.get('kind'),
      ...(days !== undefined && Number.isFinite(days) ? { days } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
    });
    return json(out);
  }
  const taskMatch = path.match(/^\/v1\/stats\/tasks\/([^/]+)$/);
  if (taskMatch) {
    const ref = decodeURIComponent(taskMatch[1] ?? '');
    const format = q.get('format') ?? 'json';
    if (format !== 'json' && format !== 'markdown') throw bad('format must be json or markdown.');
    const record = await taskStatsFor(control).get(owner, ref);
    const markdown = renderTaskStatsMarkdown(record);
    if (format === 'markdown') {
      return new Response(markdown, {
        status: 200,
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `inline; filename="task-stats-${encodeURIComponent(ref)}.md"`,
          'access-control-allow-origin': '*',
        },
      });
    }
    return json({
      schema: 'assistant.task_stats_detail.v1',
      stats: record,
      markdown,
    });
  }
  return undefined;
}
