import type { BotProfile, ControlPlane, Run } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { computeBotVitals } from '../resident/vitals.js';
import type { TodoItem } from '../todo-types.js';
import {
  MAX_BOT_CONCURRENCY, MAX_BOT_QUEUE_LIMIT, botConcurrencyCap, botQueueLimit, getQueueSettings, isActiveRun, isQueuedRun,
  ownerActiveRuns, runBotRef, setGlobalCap,
} from './limits.js';

const PRIORITIES = [100, 80, 70, 40, 20] as const;
type Priority = (typeof PRIORITIES)[number];
const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);
const iso = () => new Date().toISOString();
const RUN_ACTIVE = new Set(['accepted', 'running', 'waiting_approval', 'unknown', 'reconcile_required']);
const REASSIGNABLE = new Set(['open', 'doing', 'blocked', 'unknown']);

export type Assignee = { kind: 'bot' | 'team'; ref: string };

export class QueueService {
  constructor(private readonly control: ControlPlane) {}

  private get store() { return this.control.store; }

  private ownedBot(owner: string, botRef: string): BotProfile {
    const bot = this.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
    return bot;
  }

  private ownedRun(owner: string, runRef: string): Run {
    const run = this.store.runs.get(runRef);
    if (!run || run.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Run not found.');
    return run;
  }

  private bump(bot: BotProfile, changed: string[]) {
    bot.revision = (bot.revision ?? 1) + 1;
    bot.updated_at = iso();
    this.store.emit('bot.updated', bot.bot_ref, { bot_ref: bot.bot_ref, owner_ref: bot.owner_ref }, { changed }, bot.revision);
  }

  private runItem(run: Run) {
    return {
      run_ref: run.ref, ...(run.summary ? { title: run.summary.slice(0, 60) } : {}), status: run.status, queue_state: run.queue_state ?? null, priority: run.queue_priority ?? null,
      enqueued_at: run.queue_enqueued_at ?? run.created_at, started_at: run.queue_claimed_at ?? null, created_at: run.created_at, todo_ref: run.dispatched_by?.kind === 'todo' ? run.dispatched_by.ref : null,
    };
  }

  private load(owner: string, bot: BotProfile) {
    const runs = [...this.store.runs.values()].filter((r) => r.owner_ref === owner && runBotRef(this.store, r) === bot.bot_ref && RUN_ACTIVE.has(r.status));
    const running = runs.filter(isActiveRun);
    const queued = runs.filter(isQueuedRun).sort((a, b) => (b.queue_priority ?? 0) - (a.queue_priority ?? 0) || Date.parse(a.queue_enqueued_at ?? a.created_at) - Date.parse(b.queue_enqueued_at ?? b.created_at));
    return { running, queued };
  }

  lanes(owner: string) {
    const bots = [...this.store.bots.values()].filter((b) => b.owner_ref === owner && !b.archived_at);
    const lanes = bots.map((bot) => {
      const { running, queued } = this.load(owner, bot);
      const cap = botConcurrencyCap(bot);
      return {
        bot_ref: bot.bot_ref, display_name: bot.display_name, max_concurrent_runs: cap, queue_limit: botQueueLimit(bot), paused: bot.queue_paused === true,
        running: running.map((r) => this.runItem(r)), queued: queued.map((r) => this.runItem(r)),
        free_slots: Math.max(0, cap - running.length), queue_room: Math.max(0, botQueueLimit(bot) - queued.length),
      };
    });
    const settings = getQueueSettings(owner);
    return {
      lanes,
      global: { max_concurrent_runs: settings.global_max_concurrent_runs, active_runs: ownerActiveRuns(this.store, owner) },
      limits: { max_bot_concurrency: MAX_BOT_CONCURRENCY, max_bot_queue_limit: MAX_BOT_QUEUE_LIMIT, priorities: [...PRIORITIES] },
    };
  }

  async setConcurrency(owner: string, botRef: string, input: { max_concurrent_runs?: unknown; queue_limit?: unknown }) {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    const changed: string[] = [];
    const num = (v: unknown, name: string, max: number) => {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw invalid(`${name} must be an integer 1..${max}.`);
      return v;
    };
    if (input.max_concurrent_runs !== undefined) { bot.max_concurrent_runs = num(input.max_concurrent_runs, 'max_concurrent_runs', MAX_BOT_CONCURRENCY); changed.push('max_concurrent_runs'); }
    if (input.queue_limit !== undefined) { bot.queue_limit = num(input.queue_limit, 'queue_limit', MAX_BOT_QUEUE_LIMIT); changed.push('queue_limit'); }
    if (!changed.length) throw invalid('Provide max_concurrent_runs and/or queue_limit.');
    this.bump(bot, changed);
    await this.control.drainQueuedRuns(owner);
    return this.lane(owner, botRef);
  }

  setGlobal(owner: string, cap: unknown) {
    this.control.assertWritable();
    if (cap !== null && typeof cap !== 'number') throw invalid('global_max_concurrent_runs must be a number or null.');
    const next = setGlobalCap(owner, cap as number | null);
    this.store.emit('queue.settings_updated', owner, { owner_ref: owner }, { ...next });
    return next;
  }

  lane(owner: string, botRef: string) {
    const lane = this.lanes(owner).lanes.find((l) => l.bot_ref === botRef);
    if (!lane) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
    return lane;
  }

  async setPaused(owner: string, botRef: string, paused: boolean) {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    if ((bot.queue_paused === true) !== paused) {
      bot.queue_paused = paused;
      this.bump(bot, ['queue_paused']);
    }
    if (!paused) await this.control.drainQueuedRuns(owner);
    return this.lane(owner, botRef);
  }

  reorder(owner: string, runRef: string, input: { priority?: unknown; position?: unknown }) {
    this.control.assertWritable();
    const run = this.ownedRun(owner, runRef);
    if (!isQueuedRun(run) || run.status !== 'accepted') throw new ControlPlaneApiError(409, 'not_queued', 'Only queued runs can be reordered.');
    if (input.priority === undefined && input.position === undefined) throw invalid('Provide priority and/or position (front|back).');
    if (input.priority !== undefined) {
      if (!PRIORITIES.includes(input.priority as Priority)) throw invalid(`priority must be one of ${PRIORITIES.join(', ')}.`);
      run.queue_priority = input.priority as Priority;
    }
    if (input.position !== undefined) {
      if (input.position !== 'front' && input.position !== 'back') throw invalid('position must be front or back.');
      const peers = [...this.store.runs.values()].filter((r) => r.owner_ref === owner && r.ref !== runRef && isQueuedRun(r) && runBotRef(this.store, r) === runBotRef(this.store, run));
      if (input.position === 'back') run.queue_enqueued_at = iso();
      else {
        run.queue_priority = 100;
        const earliest = Math.min(Date.parse(run.queue_enqueued_at ?? run.created_at), ...peers.filter((r) => (r.queue_priority ?? 0) >= 100).map((r) => Date.parse(r.queue_enqueued_at ?? r.created_at)));
        run.queue_enqueued_at = new Date(earliest - 1).toISOString();
      }
    }
    run.revision++;
    run.updated_at = iso();
    this.store.emit('run.queue_reordered', run.ref, { run_ref: run.ref, owner_ref: owner }, { queue_priority: run.queue_priority, queue_enqueued_at: run.queue_enqueued_at }, run.revision);
    return this.runItem(run);
  }

  async cancelQueued(owner: string, runRef: string) {
    this.control.assertWritable();
    const run = this.ownedRun(owner, runRef);
    if (!isQueuedRun(run) || run.status !== 'accepted') throw new ControlPlaneApiError(409, 'not_queued', 'Only queued runs can be cancelled here; use stop for running runs.');
    await this.control.stopRun(owner, runRef);
    this.store.emit('run.queue_cancelled', runRef, { run_ref: runRef, owner_ref: owner }, {}, run.revision);
    return this.runItem(this.ownedRun(owner, runRef));
  }
}

const services = new WeakMap<ControlPlane, QueueService>();
export function queueFor(control: ControlPlane): QueueService {
  let svc = services.get(control);
  if (!svc) { svc = new QueueService(control); services.set(control, svc); }
  return svc;
}
