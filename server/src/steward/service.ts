import { randomUUID } from 'node:crypto';
import { buildPersonaSystemPrompt, classifyScene, compileBotPrompt } from '../persona/index.js';
import { channelsFor } from '../channels/service.js';
import type { ControlPlane } from '../core.js';
import { ControlPlaneApiError } from '../errors.js';
import {
  MAX_VISION_IMAGE_BYTES,
  VISION_IMAGE_MIMES,
  buildMultimodalUserContent,
  chatComplete,
  chatStreamWithTools,
  chatWithTools,
  estimateTokens,
  isVisionCapableModel,
  resolveLlmProtocol,
  type ChatMessageIn,
  type LlmConfig,
  type LlmOutcome,
  type LlmToolDefinition,
  type LlmUsage,
  type ResolvedMultimodalAttachment,
  type ToolTraceEntry,
} from './llm.js';
import {
  byokStore,
  isByokProviderId,
  resolveActiveLlmConfig,
  resolveRouterLlmConfig,
  type ByokProviderId,
  type LlmModelTier,
  type ResolvedLlmConfig,
} from './byok-store.js';
import { memoryFor } from '../memory/memory-service.js';
import * as nativeToolsModule from '../runtime/native-tools.js';
import { registerLocalManagementSnapshotProvider } from '../runtime/pa-native.js';
import { buildBotPromptSituationalBrief, isLeafDelegationThread } from '../teams/situational-brief.js';
import { stewardStore, type StewardStore } from './store.js';

/**
 * 管家（steward）：一个真实的私人 Bot 闭环。
 * - 模型设置：OpenAI 兼容端点（推荐 Aigora）+ 每日 token 预算；付费调用默认关，必须在设置里显式开启。
 * - 晨报：每天到点汇总待办、审批、待处理和昨天的运行，有模型时由模型改写，没有时用模板；发到管家会话（随之触发推送）。
 * - 提醒：快到期 / 已逾期的待办、等太久的审批，每项每天最多提醒一次，不花钱。
 * - 对话：开启后，原生运行时的 Bot 用这里配置的模型回复，同样受预算约束。
 */
export const STEWARD_SETTINGS_SCHEMA = 'lares.steward_settings.v1';
export const STEWARD_BRIEF_SCHEMA = 'lares.steward_brief.v1';
const MAX_BUDGET = 5_000_000;
const BRIEF_MAX_TOKENS = 700;
const CHAT_MAX_TOKENS = 800;
const TEST_MAX_TOKENS = 16;
const APPROVAL_NUDGE_MS = 4 * 3600_000;
const DUE_SOON_MS = 60 * 60_000;

type StoredSettings = {
  enabled: boolean;
  base_url: string;
  model: string;
  api_key?: string;
  daily_token_budget: number;
  brief_enabled: boolean;
  brief_time: string;
  timezone: string;
  nudges_enabled: boolean;
  steward_bot_ref?: string;
  last_auto_brief_day?: string;
  revision: number;
  updated_at: string;
};

export type StewardSettingsView = Omit<StoredSettings, 'api_key' | 'last_auto_brief_day'> & {
  schema: typeof STEWARD_SETTINGS_SCHEMA;
  api_key_set: boolean;
  api_key_source: 'settings' | 'env' | 'none';
  api_key_hint?: string;
  ready: boolean;
};

export type Spend = { day: string; used_tokens: number; reserved_tokens: number; unknown_tokens: number; calls: number; estimated_calls: number; unknown_calls: number; failed_calls: number };
export type SpendView = Spend & { budget_tokens: number; remaining_tokens: number };

export type BriefFacts = {
  overdue: Array<{ todo_ref: string; title: string; due_at: string }>;
  due_today: Array<{ todo_ref: string; title: string; due_at: string }>;
  high_priority: Array<{ todo_ref: string; title: string }>;
  open_todos: number;
  approvals_pending: number;
  oldest_approval_hours?: number;
  needs_you: number;
  runs_completed_24h: number;
  runs_failed_24h: number;
};

export type Brief = {
  schema: typeof STEWARD_BRIEF_SCHEMA;
  brief_ref: string;
  owner_ref: string;
  day: string;
  trigger: 'scheduled' | 'manual';
  source: 'model' | 'template';
  fallback_reason?: string;
  model?: string;
  usage?: LlmUsage;
  text: string;
  facts: BriefFacts;
  message_ref?: string;
  /** True only when the brief was actually posted to a channel. */
  delivered: boolean;
  delivered_at?: string;
  /** 确认送达的通道（chat + sent 的外部通道）；未配置/被抑制的不计入。 */
  channels: string[];
  /** 可选投递明细（每个通道 status: sent/unknown/denied/skipped/suppressed + reason）。 */
  delivery?: Array<{ channel: string; status: 'sent' | 'unknown' | 'denied' | 'skipped' | 'suppressed' | 'failed'; reason?: string }>;
  created_at: string;
};

export type FallbackTraceEntry = {
  from: string;
  to: string;
  reason: string;
  latency_ms: number;
  ok: boolean;
};

export type ModelReply =
  | { kind: 'done'; text: string; model?: string; tool_trace?: ToolTraceEntry[]; fallback_trace?: FallbackTraceEntry[] }
  | { kind: 'unknown'; message: string; fallback_trace?: FallbackTraceEntry[] }
  | { kind: 'failed'; message: string; fallback_trace?: FallbackTraceEntry[] };

type Deps = { store?: StewardStore; now?: () => Date; fetchImpl?: typeof fetch };

export function timeOfDayGreeting(date: Date, timeZone?: string): string {
  let hour = date.getHours();
  if (timeZone) {
    try {
      const part = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        hour: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(date)
        .find((x) => x.type === 'hour')?.value;
      const parsed = Number(part);
      if (Number.isFinite(parsed)) hour = parsed % 24;
    } catch {
      hour = date.getHours();
    }
  }
  if (hour >= 5 && hour <= 10) return '早上好';
  if (hour >= 11 && hour <= 12) return '中午好';
  if (hour >= 13 && hour <= 17) return '下午好';
  if (hour >= 18 && hour <= 22) return '晚上好';
  return '夜深了';
}

export class StewardService {
  readonly store: StewardStore;
  now: () => Date;
  fetchImpl?: typeof fetch;
  private nextBriefSeq = new Map<string, number>();
  private reservedBriefRefs = new Set<string>();

  constructor(private readonly control: ControlPlane, deps: Deps = {}) {
    this.store = deps.store ?? stewardStore;
    this.now = deps.now ?? (() => new Date());
    this.fetchImpl = deps.fetchImpl;
    if (control.paNative) {
      registerLocalManagementSnapshotProvider(control.paNative, (owner) => {
        const sp = this.spend(owner);
        const goals = [...this.control.store.goals.values()].filter(
          (g) => g.owner_ref === owner && g.status !== 'completed' && g.status !== 'cancelled',
        );
        const runs = [...this.control.store.runs.values()].filter(
          (r) => r.owner_ref === owner && ['accepted', 'running', 'waiting_approval'].includes(r.status),
        );
        const approvals = [...this.control.store.approvals.values()].filter(
          (a) => a.owner_ref === owner && a.status === 'pending',
        );
        const openTodos = this.control.todos.list(owner).filter((t) => t.status === 'open' || t.status === 'doing');
        return {
          open_todos: openTodos.length,
          todo_titles: openTodos.map((t) => t.title),
          active_goals: goals.length,
          active_runs: runs.length,
          pending_approvals: approvals.length,
          approval_items: approvals.slice(0, 5).map((a) => ({
            ref: a.ref,
            summary: this.control.store.runs.get(a.run_ref)?.summary ?? a.kind ?? a.ref,
          })),
          budget_tokens: sp.budget_tokens,
          used_tokens: sp.used_tokens,
          reserved_tokens: sp.reserved_tokens,
          unknown_tokens: sp.unknown_tokens,
          remaining_tokens: sp.remaining_tokens,
        };
      });
    }
  }

  // ---------- 设置 ----------

  private defaults(): StoredSettings {
    return {
      enabled: false,
      base_url: env('LARES_LLM_BASE_URL', 'PA_LLM_BASE_URL') ?? '',
      model: env('LARES_LLM_MODEL', 'PA_LLM_MODEL') ?? '',
      daily_token_budget: 50_000,
      brief_enabled: true,
      brief_time: '08:30',
      timezone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      nudges_enabled: true,
      revision: 0,
      updated_at: this.now().toISOString(),
    };
  }

  private raw(owner: string): StoredSettings {
    return { ...this.defaults(), ...(this.store.get<StoredSettings>('settings', owner) ?? {}) };
  }

  private apiKey(s: StoredSettings): { key?: string; source: StewardSettingsView['api_key_source'] } {
    if (s.api_key) return { key: s.api_key, source: 'settings' };
    const fromEnv = env('LARES_LLM_API_KEY', 'PA_LLM_API_KEY');
    return fromEnv ? { key: fromEnv, source: 'env' } : { source: 'none' };
  }

  private llmConfig(s: StoredSettings, allowDisabled = false): LlmConfig | undefined {
    const { key } = this.apiKey(s);
    if ((!s.enabled && !allowDisabled) || !s.base_url || !s.model || !key) return undefined;
    return { base_url: s.base_url, model: s.model, api_key: key, protocol: resolveLlmProtocol({ base_url: s.base_url }) };
  }

  settings(owner: string): StewardSettingsView {
    const s = this.raw(owner);
    const { key, source } = this.apiKey(s);
    const { api_key: _k, last_auto_brief_day: _d, ...rest } = s;
    return {
      schema: STEWARD_SETTINGS_SCHEMA,
      ...rest,
      api_key_set: Boolean(key),
      api_key_source: source,
      ...(key ? { api_key_hint: `…${key.slice(-4)}` } : {}),
      ready: Boolean(this.llmConfig(s)),
    };
  }

  updateSettings(owner: string, input: Record<string, unknown>, expectedRevision: number | undefined): StewardSettingsView {
    const cur = this.raw(owner);
    if (expectedRevision === undefined || !Number.isInteger(expectedRevision)) {
      throw new ControlPlaneApiError(428, 'precondition_required', 'Updating steward settings requires expected_revision or If-Match.');
    }
    if (expectedRevision !== cur.revision) {
      throw new ControlPlaneApiError(409, 'revision_conflict', 'Steward settings changed elsewhere; reload and retry.', true, 'reload');
    }
    const next: StoredSettings = { ...cur };
    if ('base_url' in input) next.base_url = validBaseUrl(input.base_url);
    if ('model' in input) next.model = str(input.model, 'model', 120);
    if ('api_key' in input) {
      if (input.api_key === null || input.api_key === '') delete next.api_key;
      else next.api_key = str(input.api_key, 'api_key', 400);
    }
    if ('daily_token_budget' in input) next.daily_token_budget = int(input.daily_token_budget, 'daily_token_budget', 0, MAX_BUDGET);
    if ('brief_time' in input) {
      const t = str(input.brief_time, 'brief_time', 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) throw invalid('brief_time must be HH:MM.');
      next.brief_time = t;
    }
    if ('timezone' in input) {
      const tz = str(input.timezone, 'timezone', 64);
      try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { throw invalid('Unknown timezone.'); }
      next.timezone = tz;
    }
    for (const k of ['enabled', 'brief_enabled', 'nudges_enabled'] as const) {
      if (k in input) {
        if (typeof input[k] !== 'boolean') throw invalid(`${k} must be a boolean.`);
        next[k] = input[k] as boolean;
      }
    }
    if (next.enabled && (!next.base_url || !next.model || !this.apiKey(next).key)) {
      throw new ControlPlaneApiError(400, 'model_not_configured', 'Turning on the model needs a base URL, a model name and an API key.');
    }
    next.revision = cur.revision + 1;
    next.updated_at = this.now().toISOString();
    this.store.put('settings', owner, owner, next);
    if (next.brief_enabled || next.nudges_enabled) this.ensureStewardBot(owner);
    return this.settings(owner);
  }

  // ---------- 预算 ----------

  private spendRaw(owner: string, day: string): Spend {
    return this.store.get<Spend>('spend', `${owner}|${day}`) ?? { day, used_tokens: 0, reserved_tokens: 0, unknown_tokens: 0, calls: 0, estimated_calls: 0, unknown_calls: 0, failed_calls: 0 };
  }

  spend(owner: string): SpendView {
    const s = this.raw(owner);
    const sp = this.spendRaw(owner, this.localDay(s));
    return { ...sp, budget_tokens: s.daily_token_budget, remaining_tokens: Math.max(0, s.daily_token_budget - sp.used_tokens - sp.reserved_tokens - sp.unknown_tokens) };
  }

  /** 预留 → 调用 → 结算。未知结果按预留额计入 unknown_tokens，绝不当 0。 */
  private async callModel(owner: string, messages: ChatMessageIn[], maxTokens: number, allowDisabled = false): Promise<LlmOutcome | { kind: 'skipped'; code: string; message: string }> {
    const s = this.raw(owner);
    const cfg = this.llmConfig(s, allowDisabled);
    if (!cfg) return { kind: 'skipped', code: 'model_off', message: '模型未开启。' };
    if (this.control.store.killSwitches.runtime) return { kind: 'skipped', code: 'kill_switch', message: '运行时熔断开关已拉下。' };
    const day = this.localDay(s);
    const reserve = estimateTokens(messages) + maxTokens;
    const before = this.spendRaw(owner, day);
    if (before.used_tokens + before.reserved_tokens + before.unknown_tokens + reserve > s.daily_token_budget) {
      return { kind: 'skipped', code: 'budget_exhausted', message: '今天的模型额度不够了。' };
    }
    this.store.put('spend', `${owner}|${day}`, owner, { ...before, reserved_tokens: before.reserved_tokens + reserve });
    const out = await chatComplete(cfg, messages, { max_tokens: maxTokens, ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}) });
    const sp = this.spendRaw(owner, day);
    sp.reserved_tokens = Math.max(0, sp.reserved_tokens - reserve);
    sp.calls += 1;
    if (out.kind === 'ok') {
      if (out.usage) sp.used_tokens += out.usage.total_tokens;
      else { sp.used_tokens += estimateTokens([...messages, { role: 'assistant', content: out.text }]); sp.estimated_calls += 1; }
    } else if (out.kind === 'unknown') {
      sp.unknown_tokens += reserve;
      sp.unknown_calls += 1;
    } else {
      sp.failed_calls += 1;
    }
    this.store.put('spend', `${owner}|${day}`, owner, sp);
    this.control.usage?.recordUsage(owner, {
      at: this.now().toISOString(),
      ...(s.steward_bot_ref ? { bot_ref: s.steward_bot_ref } : {}),
      runtime_kind: 'pa_native',
      provider_ref: 'steward_openai_compat',
      model_ref: cfg.model,
      ...(out.kind === 'ok' && out.usage
        ? { input_tokens: out.usage.prompt_tokens, output_tokens: out.usage.completion_tokens }
        : {}),
      cost_state: 'unknown',
      ...(out.kind === 'ok' ? { latency_ms: out.latency_ms } : {}),
      outcome: out.kind === 'ok' ? 'ok' : out.kind === 'unknown' ? 'unknown' : out.code === 'timeout' ? 'timeout' : 'error',
      stream: false,
    });
    return out;
  }

  lastVerifiedAt(owner: string): string | null {
    const s = this.raw(owner);
    const v = this.store.get<{ verified_at?: string; base_url?: string; model?: string }>('verified', owner);
    if (!v?.verified_at || v.base_url !== s.base_url || v.model !== s.model) return null;
    return v.verified_at;
  }

  readinessProbe(owner: string): {
    live_ready: boolean;
    last_verified_at: string | null;
    budget_remaining_tokens: number | null;
    budget_has_unknown: boolean;
  } {
    const st = this.settings(owner);
    const sp = this.spend(owner);
    const hasUnknown = sp.unknown_calls > 0 || sp.unknown_tokens > 0;
    const budgetRemaining = st.daily_token_budget > 0 ? sp.remaining_tokens : null;
    const liveReady = Boolean(st.ready && !this.control.store.killSwitches.runtime && sp.remaining_tokens > 0);
    return {
      live_ready: liveReady,
      last_verified_at: this.lastVerifiedAt(owner),
      budget_remaining_tokens: budgetRemaining,
      budget_has_unknown: hasUnknown,
    };
  }

  async testConnection(owner: string): Promise<{ ok: boolean; code?: string; message: string; latency_ms?: number; reply_preview?: string; usage?: LlmUsage; verified_at?: string }> {
    const s = this.raw(owner);
    if (!s.base_url || !s.model || !this.apiKey(s).key) return { ok: false, code: 'model_not_configured', message: '先填好地址、模型和密钥。' };
    // 测试连接不要求先开启，但同样记账、同样受预算约束；验证时间戳独立存盘，不改动 settings.revision
    const out = await this.callModel(owner, [{ role: 'user', content: '只回复两个字：在的' }], TEST_MAX_TOKENS, true);
    if (out.kind === 'ok') {
      const verifiedAt = this.now().toISOString();
      this.store.put('verified', owner, owner, { verified_at: verifiedAt, base_url: s.base_url, model: s.model });
      return { ok: true, message: '连接正常。', latency_ms: out.latency_ms, reply_preview: out.text.slice(0, 40), verified_at: verifiedAt, ...(out.usage ? { usage: out.usage } : {}) };
    }
    return { ok: false, code: out.code, message: out.message };
  }

  // ---------- 管家 Bot ----------

  stewardBotRef(owner: string): string | undefined {
    const ref = this.raw(owner).steward_bot_ref;
    return ref && this.control.store.bots.get(ref)?.owner_ref === owner ? ref : undefined;
  }

  /** 把任意一个自己的 Bot 设为主管家（bot_ref=null 退回自动创建的「管家」）。运行时跟着这个 Bot 自己的 runtime_ref。 */
  setStewardBot(owner: string, botRef: string | null): StewardSettingsView {
    const cur = this.raw(owner);
    if (botRef !== null) {
      const bot = this.control.store.bots.get(botRef);
      if (!bot || bot.owner_ref !== owner) throw new ControlPlaneApiError(404, 'not_found', 'Bot profile not found.');
      if (bot.archived_at) throw new ControlPlaneApiError(409, 'bot_archived', 'Restore the bot before making it the steward.');
    }
    const next: StoredSettings = { ...cur, revision: cur.revision + 1, updated_at: this.now().toISOString() };
    if (botRef === null) delete next.steward_bot_ref; else next.steward_bot_ref = botRef;
    this.store.put('settings', owner, owner, next);
    this.control.store.emit('steward.bot_changed', botRef ?? owner, { owner_ref: owner }, { steward_bot_ref: botRef });
    return this.settings(owner);
  }

  ensureStewardBot(owner: string): string {
    const existing = this.stewardBotRef(owner);
    if (existing) return existing;
    const created = this.control.createBot(owner, {
      display_name: '管家',
      job: 'chief_of_staff',
      role_summary: '每天发晨报，盯着快到期的待办和等你的审批，只在需要你时打扰你。',
    }, `steward-bot:${owner}`);
    const ref = created.bot.bot_ref;
    const s = this.raw(owner);
    this.store.put('settings', owner, owner, { ...s, steward_bot_ref: ref });
    return ref;
  }

  // ---------- 晨报 ----------

  facts(owner: string): BriefFacts {
    const nowMs = this.now().getTime();
    const s = this.raw(owner);
    const today = this.localDay(s);
    const open = this.control.todos.list(owner).filter((t) => t.status !== 'done' && t.status !== 'cancelled');
    const withDue = open.filter((t) => t.due_at && Number.isFinite(Date.parse(t.due_at)));
    const overdue = withDue.filter((t) => Date.parse(t.due_at!) < nowMs).sort(byDue);
    const dueToday = withDue.filter((t) => Date.parse(t.due_at!) >= nowMs && this.localDay(s, new Date(t.due_at!)) === today).sort(byDue);
    const high = open.filter((t) => t.priority === 'p0' || t.priority === 'p1').slice(0, 5);
    const approvals = [...this.control.store.approvals.values()].filter((a) => a.owner_ref === owner && a.status === 'pending');
    const oldest = approvals.reduce((m, a) => Math.min(m, Date.parse(a.created_at)), Infinity);
    const since = nowMs - 24 * 3600_000;
    const runs = [...this.control.store.runs.values()].filter((r) => r.owner_ref === owner && Date.parse(r.updated_at) >= since);
    return {
      overdue: overdue.slice(0, 8).map((t) => ({ todo_ref: t.todo_ref, title: t.title, due_at: t.due_at! })),
      due_today: dueToday.slice(0, 8).map((t) => ({ todo_ref: t.todo_ref, title: t.title, due_at: t.due_at! })),
      high_priority: high.map((t) => ({ todo_ref: t.todo_ref, title: t.title })),
      open_todos: open.length,
      approvals_pending: approvals.length,
      ...(Number.isFinite(oldest) ? { oldest_approval_hours: Math.floor((nowMs - oldest) / 3600_000) } : {}),
      needs_you: this.control.listInboxTriage(owner).filter((i) => i.needs_you).length,
      runs_completed_24h: runs.filter((r) => r.status === 'completed').length,
      runs_failed_24h: runs.filter((r) => r.status === 'failed').length,
    };
  }

  templateBrief(facts: BriefFacts, tz: string, at = this.now()): string {
    const lines: string[] = [`${timeOfDayGreeting(at, tz)}，这是今天的简报。`];
    const time = (iso: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: tz, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    if (facts.overdue.length) lines.push(`已逾期 ${facts.overdue.length} 项：${facts.overdue.slice(0, 3).map((t) => `「${t.title}」（${time(t.due_at)}）`).join('、')}。`);
    if (facts.due_today.length) lines.push(`今天到期 ${facts.due_today.length} 项：${facts.due_today.slice(0, 3).map((t) => `「${t.title}」（${time(t.due_at)}）`).join('、')}。`);
    if (facts.approvals_pending) lines.push(`有 ${facts.approvals_pending} 项等你批准${facts.oldest_approval_hours !== undefined ? `，最早的已经等了 ${facts.oldest_approval_hours} 小时` : ''}。`);
    if (facts.needs_you) lines.push(`待处理里有 ${facts.needs_you} 件需要你。`);
    if (facts.runs_completed_24h || facts.runs_failed_24h) lines.push(`过去 24 小时 Bot 们完成 ${facts.runs_completed_24h} 次运行${facts.runs_failed_24h ? `，失败 ${facts.runs_failed_24h} 次` : ''}。`);
    if (facts.high_priority.length && !facts.overdue.length && !facts.due_today.length) lines.push(`高优先级：${facts.high_priority.slice(0, 3).map((t) => `「${t.title}」`).join('、')}。`);
    if (lines.length === 1) lines.push(`没有到期或等你的事，共 ${facts.open_todos} 项未完成待办。`);
    return lines.join('\n');
  }

  async generateBrief(owner: string, trigger: Brief['trigger']): Promise<Brief> {
    const s = this.raw(owner);
    const botRef = this.ensureStewardBot(owner);
    const facts = this.facts(owner);
    const template = this.templateBrief(facts, s.timezone);
    let text = template;
    let source: Brief['source'] = 'template';
    let fallback: string | undefined;
    let usage: LlmUsage | undefined;
    const out = await this.callModel(owner, [
      { role: 'system', content: '你是用户的私人管家 Bot。把给定事实写成一段简短的中文每日简报，按当前时段自然问候：先说最要紧的一两件事，再列其余，最多 8 行。只用给定事实，不编造任何事项、时间或数字；没有的就不提。不要寒暄过度，不要用 Markdown 标题。' },
      { role: 'user', content: `当前时间：${this.localStamp(s)}（${s.timezone}）\n事实（JSON）：${JSON.stringify(facts)}\n参考稿：\n${template}` },
    ], BRIEF_MAX_TOKENS);
    if (out.kind === 'ok' && out.text) { text = out.text.slice(0, 2000); source = 'model'; usage = out.usage; }
    else if (out.kind !== 'ok') fallback = out.code;
    const day = this.localDay(s);
    const briefRef = await this.allocateBriefRef(owner, day);
    const brief: Brief = {
      schema: STEWARD_BRIEF_SCHEMA,
      brief_ref: briefRef,
      owner_ref: owner,
      day,
      trigger,
      source,
      ...(fallback ? { fallback_reason: fallback } : {}),
      ...(source === 'model' ? { model: s.model } : {}),
      ...(usage ? { usage } : {}),
      text,
      facts,
      delivered: false,
      channels: [],
      created_at: this.now().toISOString(),
    };
    const note = fallback === 'budget_exhausted' ? '\n（今天的模型额度不够，这份是模板简报。）' : fallback && fallback !== 'model_off' ? '\n（模型这次没回上，这份是模板简报。）' : '';
    // chat 承载完整内容；推送静默（走专用晨报通道），避免 chat.message_posted 重复推
    const msg = this.control.postBotMessageAs(owner, botRef, `${text}${note}`, undefined, { silent_push: true });
    if (msg) { brief.message_ref = msg.message_ref; brief.delivered = true; brief.delivered_at = this.now().toISOString(); brief.channels = ['chat']; }
    this.store.put('brief', `${owner}|${brief.brief_ref}`, owner, brief);
    this.reservedBriefRefs.delete(`${owner}|${brief.brief_ref}`);
    if (trigger === 'scheduled') {
      this.control.store.emit(
        'steward.daily_brief_sent',
        brief.brief_ref,
        { owner_ref: owner },
        {
          brief_ref: brief.brief_ref,
          day,
          summary: text.slice(0, 1000),
        },
      );
    }
    // 外部通道（feishu/webhook/web_push）异步非阻塞扇出：只发计数级摘要，绝不串行 await 外部端点拖住 HTTP 响应/定时器；
    // 完成后把「确认送达」的通道与投递明细合并回持久化的 Brief。
    void channelsFor(this.control)
      .deliverBrief(owner, {
        brief_ref: brief.brief_ref,
        day,
        counts: {
          open_todos: facts.open_todos,
          approvals_pending: facts.approvals_pending,
          overdue: facts.overdue.length,
          needs_you: facts.needs_you,
        },
        bot_ref: botRef,
      })
      .then((records) => this.applyBriefDelivery(owner, brief.brief_ref, records))
      .catch(() => undefined);
    return brief;
  }

  private async allocateBriefRef(owner: string, day: string): Promise<string> {
    const key = `${owner}|${day}`;
    const existing = this.store.list<Brief>('brief', owner).filter((b) => b.day === day);
    let seq = Math.max(this.nextBriefSeq.get(key) ?? 0, existing.length);
    // Check immediately before the caller writes; retry a bounded number of collisions rather than overwrite.
    for (let attempt = 0; attempt < 8; attempt++) {
      seq += 1;
      this.nextBriefSeq.set(key, seq);
      const candidate = `brief_${day}_${seq}_${randomUUID().replaceAll('-', '').slice(0, 10)}`;
      if (!this.reservedBriefRefs.has(`${owner}|${candidate}`) && !this.store.get<Brief>('brief', `${owner}|${candidate}`)) {
        this.reservedBriefRefs.add(`${owner}|${candidate}`);
        return candidate;
      }
    }
    throw new Error('brief_ref_collision');
  }

  /** 把异步外部投递结果合并回持久化 Brief：channels 只记 sent，delivery 记全量明细。 */
  private applyBriefDelivery(
    owner: string,
    briefRef: string,
    records: Array<{ channel: string; status: string; reason?: string }>,
  ): void {
    const current = this.store.get<Brief>('brief', `${owner}|${briefRef}`);
    if (!current) return;
    const channels = [...(current.channels ?? [])];
    for (const r of records) {
      if (r.status === 'sent' && !channels.includes(r.channel === 'web_push' ? 'web_push' : r.channel)) {
        channels.push(r.channel === 'web_push' ? 'web_push' : r.channel);
      }
    }
    const prior = current.delivery ?? [];
    const merged = [...prior, ...records.map((r) => ({ channel: r.channel, status: r.status as NonNullable<Brief['delivery']>[number]['status'], ...(r.reason ? { reason: r.reason } : {}) }))];
    const delivery = merged.filter((item, index, all) => all.findIndex((x) => x.channel === item.channel && x.status === item.status && x.reason === item.reason) === index);
    const updated: Brief = {
      ...current,
      channels,
      delivery,
      delivered: current.delivered || records.some((r) => r.status === 'sent'),
      ...(current.delivered || records.some((r) => r.status === 'sent') ? { delivered_at: current.delivered_at ?? this.now().toISOString() } : {}),
    };
    this.store.put('brief', `${owner}|${briefRef}`, owner, updated);
  }

  briefs(owner: string, limit = 7): Brief[] {
    return this.store.list<Brief>('brief', owner).map((b) => this.withDelivery(b)).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, Math.max(1, Math.min(30, limit)));
  }

  /** Briefs stored before `delivered` existed: a recorded message_ref means it was posted to chat. */
  private withDelivery(b: Brief): Brief {
    if (typeof b.delivered === 'boolean') return { ...b, channels: b.channels ?? [] };
    return { ...b, delivered: Boolean(b.message_ref), channels: b.message_ref ? ['chat'] : [] };
  }

  /**
   * 7-day acceptance rows (oldest first). Unknown is null, never 0:
   * - brief_delivered: null when no brief exists for a day before the first recorded brief; false when the day had none/undelivered after that.
   * - spend: null when no spend record exists for the day. budget is today's setting (history is not kept).
   * - unapproved_external_writes: audited source = ActionIntents (Tier>=2 that reached execution). Connector and relay sends are NOT audited,
   *   so they are not counted; days before the audit coverage start (store boot) are null.
   */
  acceptance(owner: string, days = 7) {
    const s = this.raw(owner);
    const n = Math.max(1, Math.min(30, Math.floor(days) || 7));
    const nowAt = this.now();
    const dayList: string[] = [];
    for (let i = n - 1; i >= 0; i--) dayList.push(this.localDay(s, new Date(nowAt.getTime() - i * 86400_000)));
    const briefs = this.store.list<Brief>('brief', owner).map((b) => this.withDelivery(b));
    const firstBriefDay = briefs.map((b) => b.day).sort()[0];
    const coverageDay = this.localDay(s, new Date(this.control.store.bootedAt));
    const executed = new Set(['executing', 'succeeded', 'unknown', 'reconcile_required']);
    const intents = [...this.control.store.actionIntents.values()].filter((i) => i.owner_ref === owner && i.risk_tier >= 2 && executed.has(i.status) && !i.approved_at);
    return {
      schema: 'lares.steward_acceptance.v1' as const,
      days: n,
      audit_coverage_since: coverageDay,
      rows: dayList.map((date) => {
        const dayBriefs = briefs.filter((b) => b.day === date);
        const sp = this.store.get<Spend>('spend', `${owner}|${date}`);
        return {
          date,
          brief_delivered: dayBriefs.length ? dayBriefs.some((b) => b.delivered) : firstBriefDay !== undefined && date >= firstBriefDay ? false : null,
          spend: sp ? { used_tokens: sp.used_tokens, budget_tokens: s.daily_token_budget, unknown_tokens: sp.unknown_tokens, unknown_count: sp.unknown_calls } : null,
          unapproved_external_writes: date < coverageDay ? null : intents.filter((i) => this.localDay(s, new Date(i.updated_at)) === date).length,
        };
      }),
      generated_at: nowAt.toISOString(),
    };
  }

  // ---------- 定时：晨报 + 提醒 ----------

  async tick(owner: string): Promise<{ brief?: string; nudges: number }> {
    const s = this.raw(owner);
    const day = this.localDay(s);
    const result: { brief?: string; nudges: number } = { nudges: 0 };
    if (s.brief_enabled && s.last_auto_brief_day !== day && this.localMinutes(s) >= toMinutes(s.brief_time)) {
      // 先记下今天已发，避免下一拍重复；生成失败也不会在同一天反复花钱
      this.store.put('settings', owner, owner, { ...s, last_auto_brief_day: day });
      result.brief = (await this.generateBrief(owner, 'scheduled')).brief_ref;
    }
    if (s.nudges_enabled && !this.nudgeQuiet(owner)) result.nudges = await this.nudge(owner);
    return result;
  }

  /** 提醒静默时段与 channel_settings.quiet_hours 统一：通道设置启用时以其为准，未启用回退管家自带 22-7。 */
  private nudgeQuiet(owner: string): boolean {
    return channelsFor(this.control).nudgeQuiet(owner, { now: this.now(), fallbackTimezone: this.raw(owner).timezone });
  }

  private nudge(owner: string): number {
    const s = this.raw(owner);
    const day = this.localDay(s);
    const nowMs = this.now().getTime();
    const items: Array<{ key: string; text: string }> = [];
    for (const t of this.control.todos.list(owner)) {
      if (t.status === 'done' || t.status === 'cancelled' || !t.due_at) continue;
      const due = Date.parse(t.due_at);
      if (!Number.isFinite(due)) continue;
      if (due < nowMs) items.push({ key: `overdue:${t.todo_ref}`, text: `「${t.title}」已经过了截止时间。` });
      else if (due - nowMs <= DUE_SOON_MS) items.push({ key: `due:${t.todo_ref}`, text: `「${t.title}」${Math.max(1, Math.round((due - nowMs) / 60_000))} 分钟后到期。` });
    }
    for (const a of this.control.store.approvals.values()) {
      if (a.owner_ref !== owner || a.status !== 'pending') continue;
      if (nowMs - Date.parse(a.created_at) >= APPROVAL_NUDGE_MS) items.push({ key: `approval:${a.ref}`, text: `有一项审批已经等了 ${Math.floor((nowMs - Date.parse(a.created_at)) / 3600_000)} 小时。` });
    }
    const fresh = items.filter((i) => !this.store.get('nudge', `${owner}|${i.key}|${day}`)).slice(0, 5);
    if (!fresh.length) return 0;
    const botRef = this.ensureStewardBot(owner);
    // 多件事合成一条，避免一拍里连发好几条推送
    this.control.postBotMessageAs(
      owner,
      botRef,
      fresh.length === 1 ? `提醒：${fresh[0]!.text}` : `提醒：\n${fresh.map((i) => `· ${i.text}`).join('\n')}`,
      undefined,
      { silent_push: true },
    );
    const alertSummary = fresh.length === 1 ? `提醒：${fresh[0]!.text}` : `提醒：\n${fresh.map((i) => `· ${i.text}`).join('\n')}`;
    this.control.store.emit(
      'steward.alert',
      `${owner}:${day}:${fresh[0]!.key}`,
      { owner_ref: owner },
      {
        count: fresh.length,
        summary: alertSummary.slice(0, 1000),
      },
    );
    for (const i of fresh) this.store.put('nudge', `${owner}|${i.key}|${day}`, owner, { key: i.key, day, at: this.now().toISOString() });
    // 外部通道异步非阻塞扇出（计数级摘要：只发条数，不发标题/正文）
    void channelsFor(this.control)
      .deliverNudge(owner, {
        count: fresh.length,
        dedupe_key: `${day}:${fresh.map((i) => i.key).join(',')}`,
        bot_ref: botRef,
      })
      .catch(() => undefined);
    return fresh.length;
  }

  // ---------- 对话 ----------

  /** 原生运行时调用：优先使用 Steward 设置，其次 BYOK / 环境变量 / 本地 Ollama，支持多轮工具调用；全部未配置返回 null。 */
  async reply(
    owner: string,
    botRef: string,
    prompt: string,
    opts?: {
      threadKey?: string;
      incognito?: boolean;
      attachments?: ResolvedMultimodalAttachment[];
      attachmentRefs?: string[];
      onToolStep?: (entry: ToolTraceEntry) => void;
    },
  ): Promise<ModelReply | null> {
    return this.executeReply(owner, botRef, prompt, { stream: false, ...opts });
  }

  /** 原生运行时流式调用：支持真实 SSE Token 增量、工具起止回调与 AbortSignal 中止。 */
  async replyStream(
    owner: string,
    botRef: string,
    prompt: string,
    callbacks: {
      threadKey?: string;
      incognito?: boolean;
      attachments?: ResolvedMultimodalAttachment[];
      attachmentRefs?: string[];
      signal?: AbortSignal;
      onDelta?: (delta: string) => void;
      onToolStart?: (name: string, args: Record<string, unknown>, toolCallId: string) => void;
      onToolEnd?: (entry: ToolTraceEntry) => void;
      onToolStep?: (entry: ToolTraceEntry) => void;
    } = {},
  ): Promise<ModelReply | null> {
    return this.executeReply(owner, botRef, prompt, { stream: true, ...callbacks });
  }

  private resolveTurnAttachments(
    owner: string,
    threadKey: string,
    botRef: string,
    prompt: string,
    explicitRefs?: string[],
    explicitAttachments?: ResolvedMultimodalAttachment[],
  ): ResolvedMultimodalAttachment[] {
    if (explicitAttachments && explicitAttachments.length > 0) {
      return explicitAttachments;
    }
    let refs: string[] = explicitRefs ? [...explicitRefs] : [];
    if (refs.length === 0) {
      const messages =
        this.control.store.chatMessages.get(threadKey) ??
        this.control.store.chatMessages.get(`bot:${botRef}`) ??
        [];
      const trimmedPrompt = prompt.trim();
      for (let i = messages.length - 1; i >= Math.max(0, messages.length - 4); i--) {
        const m = messages[i];
        if (!m || m.author.kind !== 'user') continue;
        if (m.attachments && m.attachments.length > 0 && (m.body.trim() === trimmedPrompt || i === messages.length - 1)) {
          refs = [...m.attachments];
          break;
        }
      }
    }
    if (refs.length === 0) return [];
    const locked = this.control.store.deviceLocked.get(owner) ?? false;
    const resolved: ResolvedMultimodalAttachment[] = [];
    for (const ref of refs) {
      const art = this.control.store.artifacts.get(ref);
      if (!art || art.owner_ref !== owner) continue;
      const mime = (art.mime || '').toLowerCase().split(';')[0]!.trim();
      let bytes: Uint8Array | undefined;
      if (VISION_IMAGE_MIMES.has(mime) && art.size_bytes <= MAX_VISION_IMAGE_BYTES) {
        try {
          bytes = this.control.artifacts.readRawBytes(owner, ref, locked).bytes;
        } catch {
          // Locked or missing blob degrades gracefully to metadata summary.
        }
      }
      resolved.push({
        artifact_ref: art.artifact_ref,
        title: art.title,
        mime: art.mime,
        size_bytes: bytes ? bytes.byteLength : art.size_bytes,
        kind: art.kind,
        ...(bytes ? { bytes } : {}),
        preview: {
          ...(art.preview?.width !== undefined ? { width: art.preview.width } : {}),
          ...(art.preview?.height !== undefined ? { height: art.preview.height } : {}),
          ...(art.preview?.duration_ms !== undefined ? { duration_ms: art.preview.duration_ms } : {}),
          ...(art.preview?.excerpt !== undefined ? { excerpt: art.preview.excerpt } : {}),
        },
      });
    }
    return resolved;
  }

  private classifyLlmError(code: string): 'rate_limit' | 'timeout' | 'auth' | 'unavailable' {
    if (code === 'rate_limited') return 'rate_limit';
    if (code === 'timeout') return 'timeout';
    if (code === 'unauthorized' || code === 'invalid_api_key') return 'auth';
    return 'unavailable';
  }

  private async resolvePrimaryLlmCfg(
    owner: string,
    bot: NonNullable<ReturnType<ControlPlane['store']['bots']['get']>>,
    stewardCfg: LlmConfig | undefined,
    isTaskRun: boolean,
    skipOllamaProbe: boolean,
  ): Promise<ResolvedLlmConfig | null> {
    if (bot.model_override?.model) {
      const pid = bot.model_override.provider_id;
      if (pid && isByokProviderId(pid)) {
        const direct = byokStore.resolveProviderForTest(owner, pid as ByokProviderId, bot.model_tier as LlmModelTier | undefined);
        if (direct) {
          return { ...direct, model: bot.model_override.model, provider_id: pid as ByokProviderId, source: 'byok', protocol: resolveLlmProtocol(direct) };
        }
      }
      if (stewardCfg) {
        return { ...stewardCfg, model: bot.model_override.model, source: 'byok', provider_id: 'custom', protocol: resolveLlmProtocol(stewardCfg) };
      }
      const base = await resolveActiveLlmConfig(owner, (bot.model_tier as LlmModelTier | undefined) ?? 'balanced_work', { skipOllamaProbe });
      if (base) return { ...base, model: bot.model_override.model };
      return null;
    }
    if (stewardCfg) {
      return {
        ...stewardCfg,
        source: 'byok',
        provider_id: 'custom',
        protocol: resolveLlmProtocol(stewardCfg),
      };
    }
    if (bot.model_tier) {
      if (bot.model_tier === 'router_chat') {
        return resolveRouterLlmConfig(owner, { skipOllamaProbe });
      }
      return resolveActiveLlmConfig(owner, bot.model_tier as LlmModelTier, { skipOllamaProbe });
    }
    return isTaskRun
      ? resolveActiveLlmConfig(owner, 'balanced_work', { skipOllamaProbe })
      : resolveRouterLlmConfig(owner, { skipOllamaProbe });
  }

  private async resolveFallbackModelCfg(
    owner: string,
    step: { provider_id?: string; model?: string; model_tier?: LlmModelTier },
    baseCfg: ResolvedLlmConfig,
    skipOllamaProbe: boolean,
  ): Promise<ResolvedLlmConfig | null> {
    if (step.provider_id && isByokProviderId(step.provider_id)) {
      const resolved = byokStore.resolveProviderForTest(owner, step.provider_id, step.model_tier);
      if (!resolved) return null;
      return {
        ...resolved,
        ...(step.model ? { model: step.model } : {}),
        provider_id: step.provider_id,
        source: 'byok',
        protocol: resolveLlmProtocol(resolved),
      };
    }
    if (step.model_tier) {
      const resolved =
        step.model_tier === 'router_chat'
          ? await resolveRouterLlmConfig(owner, { skipOllamaProbe })
          : await resolveActiveLlmConfig(owner, step.model_tier, { skipOllamaProbe });
      if (resolved) {
        return { ...resolved, ...(step.model ? { model: step.model } : {}) };
      }
    }
    if (step.model) {
      return { ...baseCfg, model: step.model };
    }
    return null;
  }

  /** Execute a single model fallback step on behalf of runtime fallback orchestration in core.ts. */
  async replyWithModelStep(
    owner: string,
    botRef: string,
    prompt: string,
    step: { provider_id?: string; model?: string; model_tier?: LlmModelTier },
    opts: { threadKey?: string; incognito?: boolean; attachments?: ResolvedMultimodalAttachment[]; attachmentRefs?: string[] } = {},
  ): Promise<ModelReply | null> {
    const bot = this.control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) return null;
    if (this.control.store.killSwitches.runtime) {
      return { kind: 'failed', message: '运行时熔断开关已拉下。' };
    }
    const s = this.raw(owner);
    const stewardCfg = this.llmConfig(s);
    const skipOllamaProbe = Boolean(this.fetchImpl) || process.env.LARES_SKIP_OLLAMA_PROBE === '1';
    const fallbackBase: ResolvedLlmConfig = stewardCfg
      ? { ...stewardCfg, source: 'byok', provider_id: 'custom', protocol: resolveLlmProtocol(stewardCfg) }
      : (await resolveActiveLlmConfig(owner, 'fast_daily', { skipOllamaProbe })) ?? {
          base_url: '',
          api_key: '',
          model: '',
          provider_id: 'custom',
          source: 'byok',
          protocol: 'openai',
        };
    const cfg = await this.resolveFallbackModelCfg(owner, step, fallbackBase, skipOllamaProbe);
    if (!cfg || !cfg.base_url || !cfg.model) return null;
    const threadKey = opts.threadKey ?? `bot:${botRef}`;
    const history = this.control.recentBotTurns(owner, botRef, 12);
    const last = history[history.length - 1];
    const turns: ChatMessageIn[] = last?.role === 'user' && last.content === prompt ? [...history] : [...history, { role: 'user', content: prompt }];
    const turnAttachments = this.resolveTurnAttachments(
      owner,
      threadKey,
      botRef,
      prompt,
      opts.attachmentRefs,
      opts.attachments,
    );
    const multimodal = buildMultimodalUserContent(prompt, turnAttachments, {
      visionCapable: isVisionCapableModel(cfg),
      runtimeLabel: cfg.model,
    });
    if (turnAttachments.length > 0 && turns.length > 0) {
      turns[turns.length - 1] = { role: 'user', content: multimodal.content };
    }
    const configured = bot.prompt_config && await compileBotPrompt(this.control, owner, bot.prompt_config);
    const messages: ChatMessageIn[] = [{ role: 'system', content: configured?.compiled_prompt || `你是 ${bot.display_name}。${bot.role_summary}` }, ...turns];
    const toolCtx: nativeToolsModule.NativeToolContext = {
      control: this.control,
      owner,
      botRef,
      threadKey,
      incognito: opts.incognito === true,
    };
    const maybeCombined = (
      nativeToolsModule as unknown as {
        getCombinedToolsForOwner?: (ctx: nativeToolsModule.NativeToolContext) => LlmToolDefinition[] | Promise<LlmToolDefinition[]>;
      }
    ).getCombinedToolsForOwner;
    const tools = maybeCombined ? await maybeCombined(toolCtx) : nativeToolsModule.toLlmToolDefinitions();
    const executor = (name: string, args: Record<string, unknown>) =>
      nativeToolsModule.executeNativeTool(toolCtx, name, args);
    const out = await chatWithTools(
      { base_url: cfg.base_url, api_key: cfg.api_key, model: cfg.model, ...(cfg.protocol ? { protocol: cfg.protocol } : {}) },
      messages,
      tools,
      executor,
      { max_tokens: CHAT_MAX_TOKENS, max_turns: 6, ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}) },
    );
    this.control.usage?.recordUsage(owner, {
      at: this.now().toISOString(),
      bot_ref: botRef,
      runtime_kind: 'pa_native',
      provider_ref: cfg.provider_id,
      model_ref: cfg.model,
      ...(out.kind === 'ok' && out.usage ? { input_tokens: out.usage.prompt_tokens, output_tokens: out.usage.completion_tokens } : {}),
      cost_state: 'unknown',
      ...(out.kind === 'ok' ? { latency_ms: out.latency_ms } : {}),
      outcome: out.kind === 'ok' ? 'ok' : out.kind === 'unknown' ? 'unknown' : out.code === 'timeout' ? 'timeout' : 'error',
      stream: false,
    });
    if (out.kind === 'ok') {
      return { kind: 'done', text: out.text || '（模型没有给出内容）', model: out.model, tool_trace: out.tool_trace };
    }
    if (out.kind === 'unknown') {
      return { kind: 'unknown', message: `${out.message}请先核对后再继续。` };
    }
    return { kind: 'failed', message: out.message };
  }

  private async executeReply(
    owner: string,
    botRef: string,
    prompt: string,
    opts: {
      stream: boolean;
      threadKey?: string;
      incognito?: boolean;
      isLeafDelegation?: boolean;
      canReadMemory?: boolean;
      attachments?: ResolvedMultimodalAttachment[];
      attachmentRefs?: string[];
      signal?: AbortSignal;
      onDelta?: (delta: string) => void;
      onToolStart?: (name: string, args: Record<string, unknown>, toolCallId: string) => void;
      onToolEnd?: (entry: ToolTraceEntry) => void;
      onToolStep?: (entry: ToolTraceEntry) => void;
    },
  ): Promise<ModelReply | null> {
    const s = this.raw(owner);
    const stewardCfg = this.llmConfig(s);
    const skipOllamaProbe = Boolean(this.fetchImpl) || process.env.LARES_SKIP_OLLAMA_PROBE === '1';
    const isTaskRun = Boolean(opts.threadKey?.startsWith('run:'));
    const bot = this.control.store.bots.get(botRef);
    if (!bot || bot.owner_ref !== owner) return null;
    const resolvedCfg = await this.resolvePrimaryLlmCfg(owner, bot, stewardCfg, isTaskRun, skipOllamaProbe);
    if (!resolvedCfg) return null;
    const isStewardPrimary = Boolean(stewardCfg && !bot.model_override?.model && resolvedCfg.base_url === stewardCfg.base_url && resolvedCfg.model === stewardCfg.model);
    const activeCfg = isStewardPrimary
      ? { ...resolvedCfg, provider_id: 'steward_openai_compat' as const }
      : resolvedCfg;
    if (this.control.store.killSwitches.runtime) {
      return { kind: 'failed', message: '运行时熔断开关已拉下。' };
    }
    const threadKey = opts.threadKey ?? `bot:${botRef}`;
    const history = this.control.recentBotTurns(owner, botRef, 12);
    const last = history[history.length - 1];
    const turns: ChatMessageIn[] = last?.role === 'user' && last.content === prompt ? [...history] : [...history, { role: 'user', content: prompt }];
    const turnAttachments = this.resolveTurnAttachments(
      owner,
      threadKey,
      botRef,
      prompt,
      opts.attachmentRefs,
      opts.attachments,
    );
    const multimodal = buildMultimodalUserContent(prompt, turnAttachments, {
      visionCapable: isVisionCapableModel(activeCfg),
      runtimeLabel: activeCfg.model,
    });
    if (turnAttachments.length > 0 && turns.length > 0) {
      turns[turns.length - 1] = { role: 'user', content: multimodal.content };
    }
    const isSteward = botRef === this.stewardBotRef(owner);
    // 主管家挂在别的运行时（Codex、Claude Code……）上时，对话交给那个运行时自己答
    if (isSteward && bot.runtime_ref && bot.runtime_ref !== 'rt_pa_native') return null;
    const dossier = this.control.lares.ensureDossier(owner, botRef, bot);
    const state = this.control.lares.getState(owner, botRef, this.now().getTime());
    const decision = classifyScene({
      chatType: 'dm',
      text: prompt,
      archetypeId: dossier.archetype_id,
      speakTrigger: dossier.mechanisms.group.speak_trigger,
      snipeKeywords: dossier.mechanisms.group.snipe_keywords,
    });
    const incognito = opts.incognito === true;
    const isLeafDelegation = opts.isLeafDelegation === true || isLeafDelegationThread(this.control, threadKey);
    const persona = buildPersonaSystemPrompt({
      dossier,
      state,
      scene: decision.scene,
      memories: incognito ? [] : this.control.lares.listMemories(owner, botRef, false).slice(0, 3).map((m) => m.text),
      now: this.now().getTime(),
    });
    const memSvc = memoryFor(this.control);
    const coreMemoryBlock = incognito ? '' : memSvc.buildCorePromptContext(owner, botRef, 2400);
    const matchingSkillsBlock = incognito ? '' : memSvc.injectMatchingSkills(owner, botRef, prompt);
    const taskRoutingHint =
      '工作流路由准则：当用户请求多步骤编码、重构、测试运行或长链路多工具工作流时，请优先调用 `draft_task` 工具提议一个干净隔离的任务草稿（可配 `use_worktree` 与 `blocked_by` 依赖），由用户确认后在独立任务会话中执行，不要在日常对话中消耗过多轮次与 Token。';
    const configured = bot.prompt_config && await compileBotPrompt(this.control, owner, bot.prompt_config);
    const day = this.localDay(s);
    const spendSnapshot = this.spendRaw(owner, day);
    const dailyTokenBudget = {
      limit: s.daily_token_budget,
      remaining: Math.max(
        0,
        s.daily_token_budget - spendSnapshot.used_tokens - spendSnapshot.reserved_tokens - spendSnapshot.unknown_tokens,
      ),
    };
    const swarmBrief = buildBotPromptSituationalBrief(this.control, owner, botRef, {
      incognito,
      threadKey,
      isLeafDelegation,
      canReadMemory: opts.canReadMemory,
      dailyTokenBudget,
    });
    const systemParts = [
      persona,
      configured?.compiled_prompt,
      taskRoutingHint,
      isSteward
        ? `当前时间：${this.localStamp(s)}。用户的现状（JSON，仅供参考，不要编造其他事项）：${JSON.stringify(this.facts(owner))}`
        : '',
      swarmBrief
        ? `全局编队态势简报（SwarmSituationalBrief，只读，遵循工作区与记忆 ACL；禁止编造未记录事实）：${JSON.stringify(swarmBrief)}`
        : '',
      coreMemoryBlock,
      matchingSkillsBlock,
    ].filter(Boolean);
    const system = systemParts.join('\n\n');
    const messages: ChatMessageIn[] = [{ role: 'system', content: system }, ...turns];

    // Check daily budget when Steward model settings are active
    const reserve = estimateTokens(messages) + CHAT_MAX_TOKENS;
    if (isStewardPrimary) {
      const before = this.spendRaw(owner, day);
      if (before.used_tokens + before.reserved_tokens + before.unknown_tokens + reserve > s.daily_token_budget) {
        return { kind: 'failed', message: '今天的模型额度用完了，明天再聊，或者在系统 → 模型与管家里调高额度。' };
      }
      this.store.put('spend', `${owner}|${day}`, owner, { ...before, reserved_tokens: before.reserved_tokens + reserve });
    }

    const toolCtx: nativeToolsModule.NativeToolContext = {
      control: this.control,
      owner,
      botRef,
      threadKey,
      incognito,
      isLeafDelegation,
    };
    const maybeCombined = (
      nativeToolsModule as unknown as {
        getCombinedToolsForOwner?: (ctx: nativeToolsModule.NativeToolContext) => LlmToolDefinition[] | Promise<LlmToolDefinition[]>;
      }
    ).getCombinedToolsForOwner;
    const tools = maybeCombined ? await maybeCombined(toolCtx) : nativeToolsModule.toLlmToolDefinitions();

    const llmCfg: LlmConfig = {
      base_url: activeCfg.base_url,
      api_key: activeCfg.api_key,
      model: activeCfg.model,
      ...(activeCfg.protocol ? { protocol: activeCfg.protocol } : {}),
    };
    const executor = (name: string, args: Record<string, unknown>) =>
      nativeToolsModule.executeNativeTool(toolCtx, name, args);

    const runAttempt = (cfg: LlmConfig) =>
      opts.stream
        ? chatStreamWithTools(cfg, messages, tools, executor, {
            max_tokens: CHAT_MAX_TOKENS,
            max_turns: 6,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
            ...(opts.signal ? { signal: opts.signal } : {}),
            ...(opts.onDelta ? { onDelta: opts.onDelta } : {}),
            ...(opts.onToolStart ? { onToolStart: opts.onToolStart } : {}),
            onToolEnd: (entry) => {
              opts.onToolEnd?.(entry);
              opts.onToolStep?.(entry);
            },
          })
        : chatWithTools(cfg, messages, tools, executor, {
            max_tokens: CHAT_MAX_TOKENS,
            max_turns: 6,
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
            ...(opts.onToolStep ? { onToolTrace: opts.onToolStep } : {}),
          });

    const out = await runAttempt(llmCfg);

    if (isStewardPrimary) {
      const sp = this.spendRaw(owner, day);
      sp.reserved_tokens = Math.max(0, sp.reserved_tokens - reserve);
      sp.calls += 1;
      if (out.kind === 'ok') {
        if (out.usage) sp.used_tokens += out.usage.total_tokens;
        else { sp.used_tokens += estimateTokens([...messages, { role: 'assistant', content: out.text }]); sp.estimated_calls += 1; }
      } else if (out.kind === 'unknown') {
        sp.unknown_tokens += reserve;
        sp.unknown_calls += 1;
      } else {
        sp.failed_calls += 1;
      }
      this.store.put('spend', `${owner}|${day}`, owner, sp);
    }

    this.control.usage?.recordUsage(owner, {
      at: this.now().toISOString(),
      bot_ref: botRef,
      runtime_kind: 'pa_native',
      provider_ref: activeCfg.provider_id,
      model_ref: activeCfg.model,
      ...(out.kind === 'ok' && out.usage
        ? { input_tokens: out.usage.prompt_tokens, output_tokens: out.usage.completion_tokens }
        : {}),
      cost_state: 'unknown',
      ...(out.kind === 'ok' ? { latency_ms: out.latency_ms } : {}),
      outcome: out.kind === 'ok' ? 'ok' : out.kind === 'unknown' ? 'unknown' : out.code === 'timeout' ? 'timeout' : 'error',
      stream: opts.stream,
    });

    if (out.kind === 'ok') {
      const baseText = out.text || '（模型没有给出内容）';
      const finalText =
        multimodal.vision_degraded && multimodal.degradation_notice && !baseText.includes('不支持原生视觉')
          ? `${multimodal.degradation_notice}\n\n${baseText}`
          : baseText;
      return {
        kind: 'done',
        text: finalText,
        model: out.model,
        tool_trace: out.tool_trace,
      };
    }

    // Iterate bot.fallback_chain (up to fallback_policy.max_hops ?? 3) for model steps
    const chain = bot.fallback_chain ?? [];
    if (out.code !== 'aborted' && chain.length > 0) {
      const maxHops = Math.max(0, Math.min(10, bot.fallback_policy?.max_hops ?? 3));
      const fallbackTrace: FallbackTraceEntry[] = [];
      let hops = 0;
      let lastLabel = `${activeCfg.provider_id}/${activeCfg.model}`;
      let lastKind: 'unknown' | 'failed' = out.kind;
      let lastCode = out.code;
      let lastMsg = out.message;
      let errKind = this.classifyLlmError(lastCode);

      for (const step of chain) {
        if (hops >= maxHops) break;
        if (step.kind !== 'model') continue;
        if (step.on_error?.length && !step.on_error.includes('any') && !step.on_error.includes(errKind)) {
          continue;
        }
        hops += 1;
        const t0 = Date.now();
        const stepCfg = await this.resolveFallbackModelCfg(owner, step, resolvedCfg, skipOllamaProbe);
        if (!stepCfg) {
          const targetLabel = `${step.provider_id ?? resolvedCfg.provider_id}/${step.model ?? step.model_tier ?? 'unconfigured'}`;
          fallbackTrace.push({
            from: lastLabel,
            to: targetLabel,
            reason: `${errKind}:step_unconfigured`,
            latency_ms: Date.now() - t0,
            ok: false,
          });
          lastLabel = targetLabel;
          errKind = 'unavailable';
          lastCode = 'step_unconfigured';
          lastMsg = `降级目标 ${targetLabel} 未就绪。`;
          lastKind = 'failed';
          continue;
        }
        const targetLabel = `${stepCfg.provider_id}/${stepCfg.model}`;
        const stepOut = await runAttempt({
          base_url: stepCfg.base_url,
          api_key: stepCfg.api_key,
          model: stepCfg.model,
          ...(stepCfg.protocol ? { protocol: stepCfg.protocol } : {}),
        });
        const latencyMs = Date.now() - t0;
        this.control.usage?.recordUsage(owner, {
          at: this.now().toISOString(),
          bot_ref: botRef,
          runtime_kind: 'pa_native',
          provider_ref: stepCfg.provider_id,
          model_ref: stepCfg.model,
          ...(stepOut.kind === 'ok' && stepOut.usage
            ? { input_tokens: stepOut.usage.prompt_tokens, output_tokens: stepOut.usage.completion_tokens }
            : {}),
          cost_state: 'unknown',
          ...(stepOut.kind === 'ok' ? { latency_ms: stepOut.latency_ms } : { latency_ms: latencyMs }),
          outcome: stepOut.kind === 'ok' ? 'ok' : stepOut.kind === 'unknown' ? 'unknown' : stepOut.code === 'timeout' ? 'timeout' : 'error',
          stream: opts.stream,
        });
        fallbackTrace.push({
          from: lastLabel,
          to: targetLabel,
          reason: `${errKind}:${lastCode}`,
          latency_ms: latencyMs,
          ok: stepOut.kind === 'ok',
        });
        if (stepOut.kind === 'ok') {
          return {
            kind: 'done',
            text: stepOut.text || '（模型没有给出内容）',
            model: stepOut.model,
            tool_trace: stepOut.tool_trace,
            fallback_trace: fallbackTrace,
          };
        }
        lastLabel = targetLabel;
        lastKind = stepOut.kind;
        lastCode = stepOut.code;
        lastMsg = stepOut.message;
        if (stepOut.code === 'aborted') break;
        errKind = this.classifyLlmError(lastCode);
      }

      if (fallbackTrace.length > 0) {
        return {
          kind: lastKind,
          message:
            lastKind === 'unknown'
              ? `${lastMsg}（已尝试 ${fallbackTrace.length} 次降级仍未成功，请先核对后再继续。）`
              : `${lastMsg}（已尝试 ${fallbackTrace.length} 次降级均失败，已 fail-closed 拦截。）`,
          fallback_trace: fallbackTrace,
        };
      }
    }

    if (out.kind === 'unknown') {
      return {
        kind: 'unknown',
        message: out.code === 'aborted' ? out.message : `${out.message}请先核对后再继续。`,
      };
    }
    return { kind: 'failed', message: out.message };
  }

  /** Social WorkOS V3 智核调用：注入 Genome 角色设定与 <=2048B ContextPack，复用同一套每日额度与 unknown 记账。 */
  async replyPersona(owner: string, system: string, prompt: string, maxTokens = CHAT_MAX_TOKENS): Promise<ModelReply | null> {
    if (!this.llmConfig(this.raw(owner))) return null;
    const out = await this.callModel(
      owner,
      [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
      maxTokens,
    );
    if (out.kind === 'ok') return { kind: 'done', text: out.text || '（模型没有给出内容）' };
    if (out.kind === 'unknown') return { kind: 'unknown', message: `${out.message}请先对账后再继续。` };
    return { kind: 'failed', message: out.message };
  }

  // ---------- 时间 ----------

  private parts(s: StoredSettings, at = this.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
  }
  localDay(s: StoredSettings, at = this.now()): string { return this.parts(s, at).day; }
  private localMinutes(s: StoredSettings): number { const p = this.parts(s); return p.hour * 60 + p.minute; }
  private localStamp(s: StoredSettings): string { const p = this.parts(s); return `${p.day} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`; }
}

const services = new WeakMap<ControlPlane, StewardService>();
export function stewardFor(control: ControlPlane): StewardService {
  let svc = services.get(control);
  if (!svc) { svc = new StewardService(control); services.set(control, svc); }
  return svc;
}

/** main.ts：每分钟看一次要不要发晨报、提醒；与调度器一样受运行时熔断约束 */
export function startSteward(control: ControlPlane, owner: string, intervalMs = Number(process.env.LARES_STEWARD_INTERVAL_MS ?? 60_000)): { stop(): void } {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    stewardFor(control).tick(owner).catch((err) => console.error('steward tick failed', err)).finally(() => { busy = false; });
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
  return { stop: () => clearInterval(timer) };
}

function env(primary: string, legacy: string): string | undefined {
  return process.env[primary]?.trim() || process.env[legacy]?.trim() || undefined;
}
const invalid = (msg: string) => new ControlPlaneApiError(400, 'invalid_argument', msg);
function str(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string') throw invalid(`${name} must be a string.`);
  const t = v.trim();
  if (t.length > max) throw invalid(`${name} is too long.`);
  return t;
}
function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw invalid(`${name} must be an integer between ${min} and ${max}.`);
  return v;
}
function validBaseUrl(v: unknown): string {
  const raw = str(v, 'base_url', 300);
  if (!raw) return '';
  let u: URL;
  try { u = new URL(raw); } catch { throw invalid('base_url must be a URL.'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid('base_url must be http(s).');
  if (u.username || u.password) throw invalid('Put the API key in api_key, not in the URL.');
  return u.toString().replace(/\/+$/, '');
}
function toMinutes(hhmm: string): number { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + m!; }
function byDue(a: { due_at?: string }, b: { due_at?: string }) { return Date.parse(a.due_at!) - Date.parse(b.due_at!); }
