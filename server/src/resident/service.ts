import type { ControlPlane, BotProfile, Event, NotificationEnvelope } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import { stewardFor } from '../steward/service.js';
import { routinesFor } from '../routines/service.js';
import { extraInboxItems, inboxReadFor, isExtraInboxId } from '../routines/inbox-extra.js';
import { budgetsFor } from '../routines/budgets.js';
import { computeBotVitals, type BotLifecycle, type BotVitals, type ResidentConfig } from './vitals.js';

export const MIN_RESIDENT_INTERVAL_MIN = 5;
export const MAX_RESIDENT_INTERVAL_MIN = 7 * 24 * 60;
const MAX_PROMPT = 1000;
const DEFAULT_INBOX_LIMIT = 50;
const MAX_INBOX_LIMIT = 200;
const ACTIVE = new Set(['accepted', 'running', 'waiting_approval']);
const TERMINAL = new Set(['completed', 'failed', 'permission_denied']);
/** 用户自己在对话里发起的运行，用户正盯着看，不进收件箱 */
const WATCHED_TRIGGERS = new Set(['user', 'quick_intent']);

export type InboxKind = 'run_result' | 'artifact' | 'approval' | 'todo_review' | 'stage_gate' | 'check_failed' | 'budget';
export type Severity = 'info' | 'success' | 'warning' | 'critical';
export type InboxItem = {
  schema: 'lares.inbox_item.v1';
  item_id: string;
  kind: InboxKind;
  title: string;
  summary: string;
  severity: Severity;
  read: boolean;
  /** 要你做决定（审批、确认完成）的条目不能只靠「已读」清掉 */
  needs_decision: boolean;
  bot_ref?: string;
  run_ref?: string;
  team_ref?: string;
  routine_ref?: string;
  staged_run_ref?: string;
  target: { kind: string; ref: string };
  url: string;
  created_at: string;
};

const iso = () => new Date().toISOString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const invalid = (m: string) => new ControlPlaneApiError(400, 'invalid_argument', m);

function defaultSeverity(n: NotificationEnvelope): Severity {
  if (n.severity) return n.severity;
  if (n.category === 'reconcile_alert') return 'critical';
  if (n.category === 'commitment_due' || n.category === 'approval_pending') return 'warning';
  return 'info';
}

export class ResidentService {
  constructor(private readonly control: ControlPlane) {}

  private get store() { return this.control.store; }

  private ownedBot(owner: string, botRef: string): BotProfile {
    const bot = this.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
    return bot;
  }

  private bumpBot(bot: BotProfile, changed: string[]) {
    bot.revision = (bot.revision ?? 1) + 1;
    bot.updated_at = iso();
    this.store.emit('bot.updated', bot.bot_ref, { bot_ref: bot.bot_ref, owner_ref: bot.owner_ref }, { changed }, bot.revision);
  }

  // ---------- 常驻 ----------

  setResident(owner: string, botRef: string, input: Record<string, unknown> | null): BotProfile {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    if (bot.editable === false) throw new ControlPlaneApiError(409, 'permission_denied', 'This bot is held by an external session and cannot be edited here.');
    if (input === null) {
      if (bot.resident) { delete bot.resident; this.bumpBot(bot, ['resident']); }
      return bot;
    }
    if (bot.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', 'Restore the bot before making it resident.');
    const cur: ResidentConfig = bot.resident ?? { enabled: false, interval_minutes: 60, prompt: '', updated_at: iso() };
    const next: ResidentConfig = { ...cur };
    if ('enabled' in input) {
      if (typeof input.enabled !== 'boolean') throw invalid('enabled must be a boolean.');
      next.enabled = input.enabled;
    }
    if ('interval_minutes' in input) {
      const v = input.interval_minutes;
      if (typeof v !== 'number' || !Number.isInteger(v) || v < MIN_RESIDENT_INTERVAL_MIN || v > MAX_RESIDENT_INTERVAL_MIN) {
        throw invalid(`interval_minutes must be an integer in [${MIN_RESIDENT_INTERVAL_MIN}, ${MAX_RESIDENT_INTERVAL_MIN}].`);
      }
      next.interval_minutes = v;
    }
    if ('prompt' in input) {
      if (typeof input.prompt !== 'string') throw invalid('prompt must be a string.');
      next.prompt = input.prompt.trim().slice(0, MAX_PROMPT);
    }
    if (next.enabled && !next.prompt) throw invalid('A resident bot needs a prompt (what to do on every wake-up).');
    next.updated_at = iso();
    bot.resident = next;
    this.bumpBot(bot, ['resident']);
    return bot;
  }

  /** 到点的常驻 Bot 各起一次运行；同一间隔窗口内幂等，Bot 手上还有活就跳过。 */
  async tick(owner: string, nowMs = Date.now()): Promise<string[]> {
    if (this.store.killSwitches.writer || this.store.killSwitches.surface) return [];
    const started: string[] = [];
    for (const bot of [...this.store.bots.values()]) {
      const cfg = bot.resident;
      if (bot.owner_ref !== owner || bot.archived_at || !cfg?.enabled) continue;
      const last = cfg.last_run_at ? Date.parse(cfg.last_run_at) : 0;
      if (nowMs - last < cfg.interval_minutes * 60_000) continue;
      // Resident wake-ups are automation: a paused run budget holds them (manual `runNow` and chat are unaffected).
      if (budgetsFor(this.control).check(owner, { bot_ref: bot.bot_ref }, nowMs).state === 'paused') continue;
      if ([...this.store.runs.values()].some((r) => r.bot_ref === bot.bot_ref && ACTIVE.has(r.status))) continue;
      const ref = await this.runNow(owner, bot.bot_ref, nowMs).catch((err) => {
        console.error('resident run failed to start', bot.bot_ref, err);
        return undefined;
      });
      if (ref) started.push(ref);
    }
    return started;
  }

  async runNow(owner: string, botRef: string, nowMs = Date.now()): Promise<string> {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    const cfg = bot.resident;
    if (!cfg?.prompt) throw new ControlPlaneApiError(409, 'resident_not_configured', 'Set a resident prompt first.');
    if (bot.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', 'Restore the bot first.');
    // 先推进时间戳：启动失败也不会每个 tick 都重试轰炸运行时
    cfg.last_run_at = new Date(nowMs).toISOString();
    const slot = Math.floor(nowMs / (cfg.interval_minutes * 60_000));
    const goal = this.control.createGoal(owner, {
      title: clip(`常驻：${bot.display_name}`, 200),
      success_criteria: cfg.prompt,
    }, `resident:${bot.bot_ref}:${slot}:${nowMs}`);
    const run = await this.control.startRun(owner, goal, 'lead', 'resident', `${owner}:resident:${bot.bot_ref}:${slot}:${nowMs}`, {
      bot_ref: bot.bot_ref,
      runtime_ref: bot.runtime_ref ?? this.control.defaultRuntimeRef,
      dispatched_by: { kind: 'schedule' },
      brief: cfg.prompt,
      tags: ['resident'],
    });
    cfg.last_run_ref = run.ref;
    // Best effort: give the projected `rtn_resident_<bot>` routine a history. Never blocks or fails the wake-up.
    try { routinesFor(this.control).recordResidentFiring(owner, bot.bot_ref, run.ref, nowMs); } catch (err) { console.error('resident firing record failed', err); }
    this.store.onMutation();
    return run.ref;
  }

  // ---------- 生命周期（软淘汰）----------

  vitals(bot: BotProfile): BotVitals { return computeBotVitals(this.store, bot); }

  listBots(owner: string, q: { lifecycle?: string; sort?: string } = {}) {
    if (q.lifecycle && !['active', 'idle', 'stale', 'archived'].includes(q.lifecycle)) throw invalid('Unknown lifecycle.');
    const rows = [...this.store.bots.values()]
      .filter((b) => b.owner_ref === owner)
      .map((b) => ({
        bot_ref: b.bot_ref,
        display_name: b.display_name,
        job: b.job,
        runtime_ref: b.runtime_ref ?? this.control.defaultRuntimeRef,
        resident: b.resident ?? null,
        archived_at: b.archived_at ?? null,
        ...this.vitals(b),
      }))
      .filter((r) => !q.lifecycle || r.lifecycle === q.lifecycle);
    const rank: Record<BotLifecycle, number> = { active: 0, idle: 1, stale: 2, archived: 3 };
    if (q.sort === 'success') rows.sort((a, b) => (b.success_rate ?? -1) - (a.success_rate ?? -1));
    else if (q.sort === 'name') rows.sort((a, b) => a.display_name.localeCompare(b.display_name));
    else rows.sort((a, b) => rank[a.lifecycle] - rank[b.lifecycle] || b.last_active_at.localeCompare(a.last_active_at));
    return { bots: rows, counts: { active: 0, idle: 0, stale: 0, archived: 0, ...countBy(rows.map((r) => r.lifecycle)) } };
  }

  archiveBot(owner: string, botRef: string) {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    if (bot.archived_at) return { bot_ref: botRef, archived_at: bot.archived_at, replayed: true };
    if ([...this.store.runs.values()].some((r) => r.bot_ref === botRef && ACTIVE.has(r.status))) {
      throw new ControlPlaneApiError(409, 'bot_busy', 'This bot still has active runs; wait for them or cancel first.');
    }
    if (stewardFor(this.control).stewardBotRef(owner) === botRef) {
      throw new ControlPlaneApiError(409, 'steward_bot_in_use', 'This bot is the steward; pick another steward first.');
    }
    bot.archived_at = iso();
    if (bot.resident?.enabled) bot.resident = { ...bot.resident, enabled: false, updated_at: iso() };
    this.bumpBot(bot, ['archived_at']);
    this.store.emit('bot.archived', botRef, { bot_ref: botRef, owner_ref: owner }, { archived_at: bot.archived_at }, bot.revision);
    return { bot_ref: botRef, archived_at: bot.archived_at, replayed: false };
  }

  restoreBot(owner: string, botRef: string) {
    this.control.assertWritable();
    const bot = this.ownedBot(owner, botRef);
    if (!bot.archived_at) return { bot_ref: botRef, archived_at: null, replayed: true };
    delete bot.archived_at;
    this.bumpBot(bot, ['archived_at']);
    this.store.emit('bot.restored', botRef, { bot_ref: botRef, owner_ref: owner }, {}, bot.revision);
    return { bot_ref: botRef, archived_at: null, replayed: false };
  }

  // ---------- Agent team：筛选、排序、推荐 ----------

  teamOverview(owner: string, q: { state?: string; lifecycle?: string; role?: string; min_success_rate?: number; sort?: string } = {}) {
    const out = [];
    for (const team of this.control.listTeams(owner)) {
      if (q.state && team.state !== q.state) continue;
      const rows = team.members
        .filter((m) => !q.role || m.role === q.role)
        .map((m) => {
          const bot = m.kind === 'bot' ? this.store.bots.get(m.member_ref) : undefined;
          const v = bot ? this.vitals(bot) : undefined;
          return { member_ref: m.member_ref, kind: m.kind, role: m.role, ...(v ? { lifecycle: v.lifecycle, last_active_at: v.last_active_at, success_rate: v.success_rate } : {}) };
        })
        .filter((m) => !q.lifecycle || ('lifecycle' in m && m.lifecycle === q.lifecycle));
      if ((q.lifecycle || q.role) && rows.length === 0) continue;
      const rated = rows.flatMap((m) => ('success_rate' in m && typeof m.success_rate === 'number' ? [m.success_rate] : []));
      const avg = rated.length ? Math.round((rated.reduce((a, b) => a + b, 0) / rated.length) * 1000) / 1000 : null;
      if (q.min_success_rate !== undefined && (avg === null || avg < q.min_success_rate)) continue;
      const lastActive = rows.reduce((m, r) => ('last_active_at' in r && r.last_active_at && r.last_active_at > m ? r.last_active_at : m), '');
      out.push({
        ...team,
        member_vitals: rows,
        health: {
          active_members: rows.filter((r) => 'lifecycle' in r && r.lifecycle === 'active').length,
          stale_members: rows.filter((r) => 'lifecycle' in r && (r.lifecycle === 'stale' || r.lifecycle === 'archived')).length,
          avg_success_rate: avg,
          last_active_at: lastActive || null,
        },
      });
    }
    if (q.sort === 'success') out.sort((a, b) => (b.health.avg_success_rate ?? -1) - (a.health.avg_success_rate ?? -1));
    else if (q.sort === 'name') out.sort((a, b) => a.display_name.localeCompare(b.display_name));
    else if (q.sort === 'members') out.sort((a, b) => b.members.length - a.members.length);
    else out.sort((a, b) => (b.health.last_active_at ?? '').localeCompare(a.health.last_active_at ?? ''));
    return { teams: out };
  }

  /** 推荐合作人选：活跃、成功率高、和现有成员一起干过活的优先；已归档与已在队里的排除。 */
  recommendMembers(owner: string, q: { team_ref?: string; role?: string; query?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(q.limit ?? 5, 1), 20);
    const team = q.team_ref ? this.control.getTeam(owner, q.team_ref) : undefined;
    const inTeam = new Set(team?.members.map((m) => m.member_ref) ?? []);
    const peers = new Set<string>();
    if (team) {
      for (const other of this.store.agentTeams.values()) {
        if (other.owner_ref !== owner || other.team_ref === team.team_ref) continue;
        if (other.members.some((m) => inTeam.has(m.member_ref))) for (const m of other.members) peers.add(m.member_ref);
      }
    }
    const needle = (q.query ?? q.role ?? '').trim().toLowerCase();
    const scored = [];
    for (const bot of this.store.bots.values()) {
      if (bot.owner_ref !== owner || inTeam.has(bot.bot_ref) || bot.archived_at) continue;
      const v = this.vitals(bot);
      if (v.lifecycle === 'stale') continue;
      const reasons: string[] = [];
      let score = v.lifecycle === 'active' ? 0.3 : 0.1;
      if (v.lifecycle === 'active') reasons.push('近期活跃');
      if (v.success_rate !== null) { score += 0.4 * v.success_rate; if (v.success_rate >= 0.8) reasons.push(`成功率 ${Math.round(v.success_rate * 100)}%`); }
      if (peers.has(bot.bot_ref)) { score += 0.2; reasons.push('和现有成员合作过'); }
      if (needle && `${bot.job ?? ''} ${bot.role_summary} ${bot.display_name}`.toLowerCase().includes(needle)) { score += 0.3; reasons.push('职责匹配'); }
      scored.push({ bot_ref: bot.bot_ref, display_name: bot.display_name, job: bot.job, score: Math.round(score * 1000) / 1000, reasons, ...v });
    }
    scored.sort((a, b) => b.score - a.score || a.display_name.localeCompare(b.display_name));
    return { candidates: scored.slice(0, limit) };
  }

  // ---------- 通知（应用内）----------

  private noticeCreatedAt(n: NotificationEnvelope) { return n.created_at ?? n.updated_at; }

  listNotices(owner: string, q: { unread_only?: boolean; limit?: number } = {}) {
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 200);
    const all = [...this.store.notifications.values()].filter((n) => n.owner_ref === owner);
    const rows = all
      .map((n) => ({ ...n, severity: defaultSeverity(n), read: Boolean(n.read_at), created_at: this.noticeCreatedAt(n) }))
      .filter((n) => !q.unread_only || !n.read)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return { notices: rows.slice(0, limit), unread: all.filter((n) => !n.read_at).length, total: all.length };
  }

  markNotices(owner: string, input: { ids?: string[]; all?: boolean; read?: boolean }) {
    this.control.assertWritable();
    const read = input.read !== false;
    const want = input.all ? null : new Set(input.ids ?? []);
    if (want && want.size === 0) throw invalid('Provide ids or all=true.');
    const marked: string[] = [];
    for (const n of this.store.notifications.values()) {
      if (n.owner_ref !== owner || (want && !want.has(n.notification_id))) continue;
      if (read === Boolean(n.read_at)) continue;
      if (read) n.read_at = iso(); else delete n.read_at;
      marked.push(n.notification_id);
    }
    if (marked.length) this.store.onMutation();
    return { marked, ...this.listNotices(owner, { limit: 1 }) };
  }

  /** 事件监听：常驻 Bot 的运行结束时留一条应用内通知，并发 resident.run_completed 给推送。 */
  onEvent = (event: Event): void => {
    if (event.event_type !== 'run.status_changed') return;
    const status = event.data.status;
    if (status !== 'completed' && status !== 'failed') return;
    const runRef = event.correlation.run_ref || event.aggregate_ref;
    const run = this.store.runs.get(runRef);
    if (!run || run.trigger !== 'resident' || !run.bot_ref) return;
    const id = `ntf_run_${run.ref}`;
    if (this.store.notifications.has(id)) return;
    const bot = this.store.bots.get(run.bot_ref);
    const name = bot?.display_name ?? '常驻 Bot';
    const failed = status === 'failed';
    const at = iso();
    this.store.notifications.set(id, {
      notification_id: id,
      owner_ref: run.owner_ref,
      category: 'resident_result',
      severity: failed ? 'warning' : 'success',
      sensitivity: 'private',
      title: failed ? `${name} 的常驻任务出错了` : `${name} 完成了一次常驻任务`,
      full_summary: clip(run.summary ?? (failed ? '运行失败，请查看详情。' : '已完成，结果在收件箱等你查看。'), 400),
      redacted_preview: failed ? '常驻任务出错了' : '常驻 Bot 有新结果',
      bot_ref: run.bot_ref,
      run_ref: run.ref,
      url: `#/runs/${encodeURIComponent(run.ref)}`,
      created_at: at,
      allowed_actions: [],
      revision: 1,
      updated_at: at,
    });
    this.store.emit(
      'resident.run_completed',
      run.ref,
      { owner_ref: run.owner_ref, run_ref: run.ref, bot_ref: run.bot_ref },
      { status, bot_ref: run.bot_ref },
    );
  };

  // ---------- 结果收件箱 ----------

  private runRead(runRef: string, turnSeq: number): boolean {
    const st = this.store.triageStates.get(`run:${runRef}`);
    return Boolean(st?.settled_at && (st.settled_turn ?? 0) >= turnSeq);
  }

  inbox(owner: string, q: { state?: string; kind?: string; limit?: number } = {}) {
    const all = q.state === 'all';
    const limit = Math.min(Math.max(q.limit ?? DEFAULT_INBOX_LIMIT, 1), MAX_INBOX_LIMIT);
    const items: InboxItem[] = [];
    for (const run of this.store.runs.values()) {
      if (run.owner_ref !== owner || !TERMINAL.has(run.status) || run.parent_run_ref || WATCHED_TRIGGERS.has(run.trigger ?? '')) continue;
      const read = this.runRead(run.ref, run.turn_seq ?? run.revision ?? 1);
      const bot = run.bot_ref ? this.store.bots.get(run.bot_ref) : undefined;
      items.push({
        schema: 'lares.inbox_item.v1',
        item_id: `run:${run.ref}`,
        kind: 'run_result',
        title: `${bot?.display_name ?? run.role} · ${run.status === 'completed' ? '完成' : '出错'}`,
        summary: clip(run.summary ?? run.status, 200),
        severity: run.status === 'completed' ? 'success' : 'warning',
        read,
        needs_decision: false,
        ...(run.bot_ref ? { bot_ref: run.bot_ref } : {}),
        run_ref: run.ref,
        target: { kind: 'run', ref: run.ref },
        url: `#/runs/${encodeURIComponent(run.ref)}`,
        created_at: run.updated_at,
      });
    }
    for (const a of this.store.artifacts.values()) {
      if (a.owner_ref !== owner || (!a.run_ref && !a.bot_ref)) continue;
      items.push({
        schema: 'lares.inbox_item.v1',
        item_id: `artifact:${a.artifact_ref}`,
        kind: 'artifact',
        title: a.title,
        summary: `${a.kind} · ${a.mime}`,
        severity: 'info',
        read: Boolean(a.seen_at),
        needs_decision: false,
        ...(a.bot_ref ? { bot_ref: a.bot_ref } : {}),
        ...(a.run_ref ? { run_ref: a.run_ref } : {}),
        target: { kind: 'artifact', ref: a.artifact_ref },
        url: `#/assets?artifact=${encodeURIComponent(a.artifact_ref)}`,
        created_at: a.created_at,
      });
    }
    for (const ap of this.store.approvals.values()) {
      if (ap.owner_ref !== owner || ap.status !== 'pending') continue;
      items.push({
        schema: 'lares.inbox_item.v1',
        item_id: `approval:${ap.ref}`,
        kind: 'approval',
        title: '有一项等你批准',
        summary: ap.feedback ? clip(ap.feedback, 200) : '需要你的决定后才能继续',
        severity: 'warning',
        read: false,
        needs_decision: true,
        run_ref: ap.run_ref,
        target: { kind: 'approval', ref: ap.ref },
        url: '#/quests?tab=decide',
        created_at: ap.created_at,
      });
    }
    for (const t of this.control.todos.list(owner)) {
      if (!t.review_needed || t.status === 'done' || t.status === 'cancelled') continue;
      items.push({
        schema: 'lares.inbox_item.v1',
        item_id: `todo_review:${t.todo_ref}`,
        kind: 'todo_review',
        title: t.title,
        summary: '运行结束了，等你确认这条待办是否完成',
        severity: 'info',
        read: false,
        needs_decision: true,
        ...(t.run_ref ? { run_ref: t.run_ref } : {}),
        target: { kind: 'todo', ref: t.todo_ref },
        url: `#/tasks?side=todo:${encodeURIComponent(t.todo_ref)}`,
        created_at: t.updated_at,
      });
    }
    for (const plan of this.store.videoCutPlans.values()) {
      if (plan.owner_ref !== owner || !plan.inbox_triage_ref || plan.status !== 'needs_ruling') continue;
      items.push({ schema: 'lares.inbox_item.v1', item_id: plan.inbox_triage_ref, kind: 'approval', title: plan.title,
        summary: plan.summary.needs_you_count + ' video segments need a ruling.', severity: 'warning', read: false, needs_decision: true,
        target: { kind: 'video_cut_plan', ref: plan.plan_ref }, url: '#/assets?tab=video-cut&plan=' + plan.plan_ref, created_at: plan.updated_at });
    }
    items.push(...extraInboxItems(this.control, owner));
    const kinds = ['run_result', 'artifact', 'approval', 'todo_review', 'stage_gate', 'check_failed', 'budget'] as const;
    const unreadItems = items.filter((i) => !i.read);
    const by_kind = Object.fromEntries(kinds.map((k) => [k, unreadItems.filter((i) => i.kind === k).length]));
    const shown = items
      .filter((i) => (all || !i.read) && (!q.kind || i.kind === q.kind))
      .sort((a, b) => Number(a.read) - Number(b.read) || Number(b.needs_decision) - Number(a.needs_decision) || b.created_at.localeCompare(a.created_at));
    return { items: shown.slice(0, limit), unread: unreadItems.length, by_kind, total: items.length };
  }

  async markInbox(owner: string, input: { item_ids?: string[]; all?: boolean; read?: boolean }) {
    this.control.assertWritable();
    const read = input.read !== false;
    let ids = input.item_ids ?? [];
    if (input.all) ids = this.inbox(owner, { state: read ? 'unread' : 'all', limit: MAX_INBOX_LIMIT }).items.filter((i) => !i.needs_decision && i.read !== read).map((i) => i.item_id);
    else if (ids.length === 0) throw invalid('Provide item_ids or all=true.');
    const marked: string[] = [];
    const skipped: { item_id: string; reason: string }[] = [];
    for (const itemId of ids) {
      const sep = itemId.indexOf(':');
      const kind = itemId.slice(0, sep);
      const ref = itemId.slice(sep + 1);
      if (kind === 'run') {
        await this.control.settleTriageTarget(owner, 'run', ref, { settled: read });
        marked.push(itemId);
      } else if (kind === 'artifact') {
        const a = this.control.artifacts.require(owner, ref);
        if (Boolean(a.seen_at) !== read) this.control.artifacts.patch(owner, ref, { seen: read }, undefined, false);
        marked.push(itemId);
      } else if (isExtraInboxId(itemId)) {
        const item = extraInboxItems(this.control, owner).find((i) => i.item_id === itemId);
        if (!item) skipped.push({ item_id: itemId, reason: 'unknown_item' });
        else if (item.needs_decision) skipped.push({ item_id: itemId, reason: 'needs_decision' });
        else { inboxReadFor(this.control).set(owner, itemId, read); marked.push(itemId); }
      } else if (kind === 'approval' || kind === 'todo_review') {
        skipped.push({ item_id: itemId, reason: 'needs_decision' });
      } else {
        skipped.push({ item_id: itemId, reason: 'unknown_item' });
      }
    }
    return { marked, skipped, ...this.inbox(owner, { limit: 1 }) };
  }
}

function countBy(values: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return out;
}

const services = new WeakMap<ControlPlane, ResidentService>();
export function residentFor(control: ControlPlane): ResidentService {
  let svc = services.get(control);
  if (!svc) { svc = new ResidentService(control); services.set(control, svc); }
  return svc;
}

/** ControlPlane 构造时调用：常驻 Bot 的运行结束后自动留通知 */
export function attachResident(control: ControlPlane): void {
  if (services.has(control)) return;
  const svc = residentFor(control);
  control.store.subscribers.add(svc.onEvent);
}
