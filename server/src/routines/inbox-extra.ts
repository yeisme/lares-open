import { and, eq } from 'drizzle-orm';
import type { ControlPlane } from '../core.js';
import type { AssistantDb } from '../db/client.js';
import { ensureRoutineTables } from '../db/migrate.js';
import { assistantInboxRead } from '../db/schema.js';
import { budgetsFor } from './budgets.js';
import { routinesFor, routinesEnabled } from './service.js';
import { stagedFor } from './orchestrator.js';

/**
 * Inbox kinds added by the routines/orchestration slice: `stage_gate`, `check_failed`, `budget`.
 * Items are derived from live state (staged runs, routine firings, budgets); only their READ state is persisted, in
 * `assistant_inbox_read` (memory-first, write-through). Decision items (open gates, paused budgets) cannot be dismissed
 * with "read": they leave the inbox when the underlying state changes.
 */
export const EXTRA_INBOX_PREFIXES = ['stage_gate', 'check_failed', 'budget'] as const;
export type ExtraInboxKind = (typeof EXTRA_INBOX_PREFIXES)[number];
export const isExtraInboxId = (id: string): boolean => EXTRA_INBOX_PREFIXES.some((p) => id.startsWith(`${p}:`));

/** Failures older than this are history, not inbox material. */
export const CHECK_FAILED_WINDOW_MS = 7 * 86_400_000;

export interface ExtraInboxItem {
  schema: 'lares.inbox_item.v1';
  item_id: string;
  kind: ExtraInboxKind;
  title: string;
  summary: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  read: boolean;
  needs_decision: boolean;
  bot_ref?: string;
  run_ref?: string;
  team_ref?: string;
  routine_ref?: string;
  staged_run_ref?: string;
  target: { kind: string; ref: string };
  url: string;
  created_at: string;
}

export class InboxReadStore {
  private readonly read = new Map<string, string>();
  private db?: AssistantDb;
  private pending: Promise<unknown>[] = [];
  lastWriteError?: unknown;

  async attach(db: AssistantDb): Promise<void> {
    await ensureRoutineTables(db);
    this.db = db;
    for (const r of await db.select().from(assistantInboxRead)) this.read.set(`${r.ownerRef}\u0000${r.itemId}`, r.readAt.toISOString());
  }
  reset(): void { this.read.clear(); this.db = undefined; this.pending = []; }
  async settle(): Promise<void> { const p = this.pending; this.pending = []; await Promise.all(p); }
  private write(op: Promise<unknown>): void {
    this.pending.push(op.catch((err) => { this.lastWriteError = err; console.error('inbox read store write failed', err); }));
  }

  isRead(owner: string, itemId: string): boolean { return this.read.has(`${owner}\u0000${itemId}`); }

  set(owner: string, itemId: string, read: boolean): void {
    const key = `${owner}\u0000${itemId}`;
    if (read === this.read.has(key)) return;
    if (read) this.read.set(key, new Date().toISOString());
    else this.read.delete(key);
    if (!this.db) return;
    if (read) this.write(this.db.insert(assistantInboxRead).values({ ownerRef: owner, itemId }).onConflictDoNothing());
    else this.write(this.db.delete(assistantInboxRead).where(and(eq(assistantInboxRead.ownerRef, owner), eq(assistantInboxRead.itemId, itemId))));
  }
}

const stores = new WeakMap<ControlPlane, InboxReadStore>();
export function inboxReadFor(control: ControlPlane): InboxReadStore {
  let s = stores.get(control);
  if (!s) { s = new InboxReadStore(); stores.set(control, s); }
  return s;
}
export async function attachInboxReadDb(control: ControlPlane, db: AssistantDb): Promise<void> {
  await inboxReadFor(control).attach(db);
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const enc = encodeURIComponent;

export function extraInboxItems(control: ControlPlane, owner: string, nowMs = Date.now()): ExtraInboxItem[] {
  if (!routinesEnabled()) return [];
  const reads = inboxReadFor(control);
  const cp = control.store;
  const items: ExtraInboxItem[] = [];
  const cutoff = nowMs - CHECK_FAILED_WINDOW_MS;

  for (const rec of stagedFor(control).store.runs.values()) {
    if (rec.owner_ref !== owner) continue;
    const team = cp.agentTeams.get(rec.team_ref);
    const teamName = team?.display_name ?? rec.team_ref;
    for (const s of rec.stages) {
      const base = { schema: 'lares.inbox_item.v1' as const, team_ref: rec.team_ref, staged_run_ref: rec.staged_run_ref, target: { kind: 'staged_run', ref: rec.staged_run_ref }, url: `#/teams/${enc(rec.team_ref)}` };
      if (s.state === 'waiting_gate') {
        items.push({
          ...base, item_id: `stage_gate:${rec.staged_run_ref}:${s.stage_id}`, kind: 'stage_gate',
          title: `${teamName}：「${s.title}」阶段等你批准`, summary: clip(s.gate?.reason ?? '下一阶段需要你的确认', 200),
          severity: 'warning', read: false, needs_decision: true, ...(s.run_ref ? { run_ref: s.run_ref } : {}), created_at: s.started_at ?? rec.updated_at,
        });
      } else if ((s.state === 'failed' || s.state === 'needs_reconcile') && rec.state !== 'cancelled' && Date.parse(rec.updated_at) >= cutoff) {
        const id = `check_failed:stage:${rec.staged_run_ref}:${s.stage_id}:a${rec.attempts[s.stage_id] ?? 0}:${s.state}`;
        items.push({
          ...base, item_id: id, kind: 'check_failed',
          title: `${teamName}：「${s.title}」${s.state === 'needs_reconcile' ? '状态未知，需要核对' : '没有通过'}`,
          summary: clip(s.reason ?? (s.state === 'needs_reconcile' ? '无法确认这个阶段的结果，等待核对' : '阶段失败'), 200),
          severity: s.state === 'needs_reconcile' ? 'critical' : 'warning', read: reads.isRead(owner, id), needs_decision: false,
          ...(s.run_ref ? { run_ref: s.run_ref } : {}), created_at: s.ended_at ?? rec.updated_at,
        });
      }
    }
  }

  const routines = routinesFor(control).store;
  for (const f of routines.firings.values()) {
    if (f.owner_ref !== owner || f.decision !== 'start_failed') continue;
    const at = f.finished_at ?? f.fired_at;
    if (Date.parse(at) < cutoff) continue;
    const r = routines.routines.get(f.routine_ref);
    const id = `check_failed:firing:${f.firing_ref}`;
    items.push({
      schema: 'lares.inbox_item.v1', item_id: id, kind: 'check_failed', title: `${r?.display_name ?? '例行任务'}：没能启动`,
      summary: clip(f.reason ?? '启动失败', 200), severity: 'warning', read: reads.isRead(owner, id), needs_decision: false,
      routine_ref: f.routine_ref, ...(f.run_ref ? { run_ref: f.run_ref } : {}), target: { kind: 'routine', ref: f.routine_ref }, url: '#/routines', created_at: at,
    });
  }

  const budgets = budgetsFor(control);
  for (const rec of budgets.list(owner)) {
    const status = budgets.statusOf(rec, nowMs);
    if (status.state === 'ok') continue;
    const { kind, ref } = rec.scope;
    const name = kind === 'bot' ? cp.bots.get(ref)?.display_name ?? ref : cp.agentTeams.get(ref)?.display_name ?? ref;
    const dayStart = new Date(Math.floor(nowMs / 86_400_000) * 86_400_000).toISOString();
    const paused = status.state === 'paused';
    const stamp = paused ? rec.paused_at ?? dayStart : Object.values(rec.warned).sort().at(-1) ?? dayStart;
    const id = `budget:${kind}:${ref}:${paused ? 'paused' : 'warning'}:${stamp}`;
    const u = status.usage;
    const parts = [
      rec.runs_per_hour ? `本小时 ${u.runs_hour}/${rec.runs_per_hour} 次` : '',
      rec.runs_per_day ? `今日 ${u.runs_day}/${rec.runs_per_day} 次` : '',
      rec.tokens_per_day ? `今日已知 token ${u.tokens_known_day}/${rec.tokens_per_day}` : '',
    ].filter(Boolean);
    items.push({
      schema: 'lares.inbox_item.v1', item_id: id, kind: 'budget',
      title: paused ? `${name} 的自动化已暂停（达到运行上限）` : `${name} 的运行预算接近上限`, summary: parts.join('；') || '运行预算',
      severity: paused ? 'critical' : 'warning', read: paused ? false : reads.isRead(owner, id), needs_decision: paused,
      ...(kind === 'team' ? { team_ref: ref } : { bot_ref: ref }), target: { kind: 'budget', ref: `${kind}:${ref}` },
      url: kind === 'team' ? `#/teams/${enc(ref)}` : `#/bots/bot/${enc(ref)}`, created_at: rec.paused_at && paused ? rec.paused_at : rec.updated_at,
    });
  }
  return items;
}
