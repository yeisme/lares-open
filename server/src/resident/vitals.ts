import type { BotProfile, Run, Store } from '../core.js';

export type ResidentConfig = {
  enabled: boolean;
  interval_minutes: number;
  prompt: string;
  last_run_at?: string;
  last_run_ref?: string;
  updated_at: string;
};

export type BotLifecycle = 'active' | 'idle' | 'stale' | 'archived';

export type BotVitals = {
  last_active_at: string;
  lifecycle: BotLifecycle;
  /** 近 30 天已结束运行里成功的比例；没有已结束运行时为 null */
  success_rate: number | null;
  runs_30d: number;
};

const DAY_MS = 86_400_000;
const num = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
export const idleDays = () => num(process.env.LARES_BOT_IDLE_DAYS, 3);
export const staleDays = () => num(process.env.LARES_BOT_STALE_DAYS, 14);

const SUCCESS = new Set(['completed']);
const FAILURE = new Set(['failed', 'permission_denied']);

function runBotRef(store: Pick<Store, 'agentTeams'>, run: Run): string | undefined {
  if (run.bot_ref) return run.bot_ref;
  if (!run.team_ref || run.parent_run_ref) return undefined;
  return store.agentTeams.get(run.team_ref)?.lead_bot_ref;
}

/** 软淘汰只做标记：活跃度来自最近一次运行或会话消息，绝不删除任何东西。 */
export function computeBotVitals(
  store: Pick<Store, 'runs' | 'agentTeams' | 'chatMessages'>,
  bot: BotProfile,
  nowMs = Date.now(),
): BotVitals {
  let lastMs = Date.parse(bot.updated_at) || 0;
  let done = 0;
  let failed = 0;
  let runs30 = 0;
  const since = nowMs - 30 * DAY_MS;
  for (const run of store.runs.values()) {
    if (run.owner_ref !== bot.owner_ref || runBotRef(store, run) !== bot.bot_ref) continue;
    const at = Date.parse(run.updated_at) || 0;
    if (at > lastMs) lastMs = at;
    if (at >= since) {
      runs30++;
      if (SUCCESS.has(run.status)) done++;
      else if (FAILURE.has(run.status)) failed++;
    }
  }
  const msgs = store.chatMessages.get(`bot:${bot.bot_ref}`);
  const lastMsg = msgs?.[msgs.length - 1];
  if (lastMsg) {
    const at = Date.parse(lastMsg.created_at) || 0;
    if (at > lastMs) lastMs = at;
  }
  const age = nowMs - lastMs;
  const lifecycle: BotLifecycle = bot.archived_at ? 'archived' : age >= staleDays() * DAY_MS ? 'stale' : age >= idleDays() * DAY_MS ? 'idle' : 'active';
  const terminal = done + failed;
  return {
    last_active_at: new Date(lastMs || nowMs).toISOString(),
    lifecycle,
    success_rate: terminal ? Math.round((done / terminal) * 1000) / 1000 : null,
    runs_30d: runs30,
  };
}
