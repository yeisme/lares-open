import { createHash } from 'node:crypto';
import { SessionManager, createAgentSession } from '@earendil-works/pi-coding-agent';
import {
  buildMultimodalUserContent,
  type ResolvedMultimodalAttachment,
  type ToolTraceEntry,
} from '../steward/llm.js';
import { stewardStore } from '../steward/store.js';
import { NATIVE_AGENT_TOOLS } from './native-tools.js';
import type { CommandOutcome, RuntimeCancelReason, RuntimeDriver, RuntimeExecutionProfile, RuntimeItem, SlashCommand, TurnOutcome } from './registry.js';

/** Return a transparent degradation notice when a non-vision runtime receives image attachments. */
export function describeNonVisionRuntimeDegradation(
  runtimeRef: string,
  attachments: ResolvedMultimodalAttachment[],
): string | undefined {
  if (!attachments.length) return undefined;
  const built = buildMultimodalUserContent('', attachments, {
    visionCapable: false,
    runtimeLabel: runtimeRef,
  });
  return built.degradation_notice;
}

export type NativeWorkMode = 'ask' | 'code' | 'plan';

export interface NativeModelPreset {
  ref: string;
  provider: string;
  modelId: string;
  label: string;
}

export const PA_NATIVE_MODELS: readonly NativeModelPreset[] = [
  { ref: 'openai/gpt-5.4', provider: 'openai', modelId: 'gpt-5.4', label: 'GPT-5.4' },
  { ref: 'anthropic/claude-sonnet-4-5', provider: 'anthropic', modelId: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
  { ref: 'deepseek/deepseek-chat', provider: 'deepseek', modelId: 'deepseek-chat', label: 'DeepSeek V3/V4' },
  { ref: 'google/gemini-2.5-pro', provider: 'google', modelId: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
  { ref: 'openrouter/auto', provider: 'openrouter', modelId: 'auto', label: 'OpenRouter Auto' },
] as const;

export const NATIVE_BUILTIN_OFFICE_TOOLS = [
  ...NATIVE_AGENT_TOOLS.map((t) => ({ id: t.id, tier: t.tier, description: t.description })),
  { id: 'external_bulk_delete', tier: 3 as const, description: 'Destructive external deletion (permanently disabled in Tier 3)' },
] as const;

export function toolsForNativeMode(mode: NativeWorkMode) {
  return mode === 'plan' ? NATIVE_BUILTIN_OFFICE_TOOLS.filter((tool) => tool.tier === 0 || tool.id === 'agent_plan') : NATIVE_BUILTIN_OFFICE_TOOLS;
}

export interface PendingNativeToolCall {
  approvalRef: string;
  runRef: string;
  intentRef: string;
  owner: string;
  threadKey: string;
  botRef: string;
  toolId: 'office_send_message' | 'calendar_invite' | 'document_writeback';
  summary: string;
  payloadDigest: string;
  intentRevision: number;
}

export interface LocalManagementSnapshot {
  open_todos: number;
  todo_titles: string[];
  active_goals: number;
  active_runs: number;
  pending_approvals: number;
  approval_items?: Array<{ ref: string; summary?: string }>;
  budget_tokens?: number;
  used_tokens?: number;
  reserved_tokens?: number;
  unknown_tokens?: number;
  remaining_tokens?: number;
}

const snapshotProviders = new WeakMap<PaNativeRuntime, (owner: string) => LocalManagementSnapshot>();

/** Register a zero-LLM local snapshot provider for deterministic Layer 0 management routing. */
export function registerLocalManagementSnapshotProvider(
  runtime: PaNativeRuntime,
  provider: (owner: string) => LocalManagementSnapshot,
): void {
  snapshotProviders.set(runtime, provider);
}

export type FallbackTraceEntry = {
  from: string;
  to: string;
  reason: string;
  latency_ms: number;
  ok: boolean;
};

export interface PaNativeHostCallbacks {
  emitStreamDelta: (owner: string, threadKey: string, delta: string, seq: number, modelRef: string) => void;
  recordNativeStep: (
    owner: string,
    runRef: string,
    kind: 'plan' | 'think' | 'tool_call' | 'write' | 'approval_wait' | 'output',
    title: string,
    status: 'running' | 'done' | 'failed' | 'skipped',
    toolName?: string,
  ) => void;
  listOpenTodosSummary: (owner: string) => { count: number; titles: string[] };
  getLocalManagementSnapshot?: (owner: string) => LocalManagementSnapshot;
  createPersonalTodo: (owner: string, title: string, botRef?: string) => { todoRef: string; title: string };
  requestTier2ToolApproval: (input: {
    owner: string;
    threadKey: string;
    botRef: string;
    toolId: 'office_send_message' | 'calendar_invite' | 'document_writeback';
    summary: string;
    payloadDigest: string;
  }) => { approvalRef: string; runRef: string; intentRef: string; intentRevision: number };
  completeApprovedToolAction: (pending: PendingNativeToolCall) => { receiptRef: string };
  postAssistantReply: (owner: string, threadKey: string, botRef: string, body: string) => void;
  /** 可选：读取当前消息关联的多模态附件（图片/音频/视频/PDF），用于视觉透传或元数据摘要 */
  resolveMessageAttachments?: (owner: string, threadKey: string, prompt: string) => ResolvedMultimodalAttachment[];
  /** 管家模型设置或 BYOK/env/Ollama 可用时由宿主用配置的模型（带工具调用）回复；返回 null 表示未配置，走本地回路 */
  modelReply?: (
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
  ) => Promise<
    | { kind: 'done'; text: string; model?: string; tool_trace?: ToolTraceEntry[]; fallback_trace?: FallbackTraceEntry[] }
    | { kind: 'unknown'; message: string; fallback_trace?: FallbackTraceEntry[] }
    | { kind: 'failed'; message: string; fallback_trace?: FallbackTraceEntry[] }
    | null
  >;
  /** 流式回复回调：支持真实 SSE Token 增量推送、工具起止事件与 AbortSignal 中止 */
  modelReplyStream?: (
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
    },
  ) => Promise<
    | { kind: 'done'; text: string; model?: string; tool_trace?: ToolTraceEntry[]; fallback_trace?: FallbackTraceEntry[] }
    | { kind: 'unknown'; message: string; fallback_trace?: FallbackTraceEntry[] }
    | { kind: 'failed'; message: string; fallback_trace?: FallbackTraceEntry[] }
    | null
  >;
}

interface ThreadSessionState {
  sessionManager: SessionManager;
  modelRef: string;
  mode: NativeWorkMode;
  incognito: boolean;
  turnCount: number;
  lastFallbackTrace?: FallbackTraceEntry[];
}

function digestOf(text: string): string {
  return 'sha256:' + createHash('sha256').update(text).digest('hex').slice(0, 24);
}

const PA_NATIVE_COMMANDS: [string, string, string?][] = [
  ['new', '开启新话题分支（保留历史会话树，不删归档）'],
  ['compact', '使用 Pi SessionManager 压缩当前上下文摘要'],
  ['model', '查看或中途切换模型（如 openai/gpt-5.4、deepseek/deepseek-chat）', 'provider/modelId'],
  ['mode', '切换工作模式', 'ask | code | plan'],
  ['plan', '按办公步骤拆解任务计划', '要规划的事项'],
  ['tools', '查看内置受控办公工具集与风险等级'],
  ['incognito', '开启或关闭当前会话无痕模式（不读写记忆）', 'on | off'],
  ['status', '零 Token 本地直达查看工作区当前状态概览'],
  ['tasks', '零 Token 本地直达查看未完成任务与待办列表'],
  ['approvals', '零 Token 本地直达查看当前待审批事项'],
  ['budget', '零 Token 本地直达查看今日模型预算与剩余额度'],
];

/**
 * 第一方原生 Agent 执行内核（rt_pa_native）：
 * 内嵌 @earendil-works/pi-coding-agent 的 SessionManager（及可选实时 createAgentSession），
 * 零外部 Hermes 依赖即可冷启动就绪，原生支持多模型中途切换、流式增量推送与受控办公工具 Tier 0–3 闭环。
 */
export class PaNativeRuntime implements RuntimeDriver {
  readonly runtime_ref = 'rt_pa_native';
  readonly kind = 'pa_native' as const;
  readonly display_name = 'Lares 原生内核（Pi）';
  readonly chat = true;

  private readonly threads = new Map<string, ThreadSessionState>();
  private readonly pendingApprovals = new Map<string, PendingNativeToolCall>();
  private readonly activeControllers = new Map<string, AbortController>();
  private defaultModelRef = process.env.PA_DEFAULT_MODEL ?? 'openai/gpt-5.4';

  constructor(
    private readonly host?: PaNativeHostCallbacks,
    private readonly livePiEnabled = process.env.PA_NATIVE_LIVE_LLM === '1',
  ) {}

  private ensureThread(threadKey: string): ThreadSessionState {
    let state = this.threads.get(threadKey);
    if (!state) {
      const sm = SessionManager.inMemory(process.cwd());
      const [provider, modelId] = this.parseModelParts(this.defaultModelRef);
      sm.appendModelChange(provider, modelId);
      state = {
        sessionManager: sm,
        modelRef: `${provider}/${modelId}`,
        mode: 'ask',
        incognito: false,
        turnCount: 0,
      };
      this.threads.set(threadKey, state);
    }
    return state;
  }

  private parseModelParts(raw: string): [string, string] {
    const trimmed = raw.trim();
    const slash = trimmed.indexOf('/');
    if (slash > 0 && slash < trimmed.length - 1) {
      return [trimmed.slice(0, slash), trimmed.slice(slash + 1)];
    }
    return ['openai', trimmed || 'gpt-5.4'];
  }

  getThreadState(threadKey: string): {
    sessionId: string;
    modelRef: string;
    mode: NativeWorkMode;
    incognito: boolean;
    entryCount: number;
    lastFallbackTrace?: FallbackTraceEntry[];
  } {
    const s = this.ensureThread(threadKey);
    return {
      sessionId: s.sessionManager.getSessionId(),
      modelRef: s.modelRef,
      mode: s.mode,
      incognito: s.incognito,
      entryCount: s.sessionManager.getEntryCount(),
      ...(s.lastFallbackTrace ? { lastFallbackTrace: s.lastFallbackTrace } : {}),
    };
  }

  getLastFallbackTrace(threadKey: string): FallbackTraceEntry[] | undefined {
    return this.threads.get(threadKey)?.lastFallbackTrace;
  }

  getThreadEntries(threadKey: string) {
    return this.ensureThread(threadKey).sessionManager.getEntries();
  }

  /**
   * 第一方 SDK 事件 1:1 进入 Event Spine；会话树即 transcript。
   * 模型调用仍走 Pi SDK 自己的 provider 配置，尚未经 ModelGateway 改写，所以 gateway_wire 为空（model_runs 不可用）。
   */
  executionProfile(): RuntimeExecutionProfile {
    return { native_events: true, hook_events: false, transcript: true, gateway_wire: [], protocol_cancel: true, resume: false, session_resume: false };
  }

  async cancel(threadKey: string, _reason: RuntimeCancelReason = 'user'): Promise<'cancelled' | 'unknown'> {
    const controller = this.activeControllers.get(threadKey);
    if (!controller) return 'cancelled';
    controller.abort();
    this.activeControllers.delete(threadKey);
    return 'cancelled';
  }

  probe(): RuntimeItem {
    return {
      schema: 'assistant.runtime.v1',
      runtime_ref: this.runtime_ref,
      kind: this.kind,
      display_name: this.display_name,
      state: 'ready',
      detail: `内嵌 Pi SDK 会话核已就绪（默认模型 ${this.defaultModelRef}，受控办公工具 ${NATIVE_BUILTIN_OFFICE_TOOLS.length} 项）`,
      transport: 'native_sdk',
      capabilities: {
        chat: true,
        streaming: true,
        approvals: true,
        terminal_mirror: false,
        worktree: false,
        slash_commands: true,
      },
      herdr_supported: false,
      available_commands: this.commands(),
      updated_at: new Date().toISOString(),
    };
  }

  commands(): SlashCommand[] {
    return PA_NATIVE_COMMANDS.map(([name, description, hint]) => ({
      name,
      description,
      ...(hint ? { input: { hint } } : {}),
      scope: 'runtime' as const,
      runtime_ref: this.runtime_ref,
    }));
  }

  async runCommand(threadKey: string, name: string, args: string): Promise<CommandOutcome> {
    const state = this.ensureThread(threadKey);
    const trimmed = args.trim();
    switch (name) {
      case 'new': {
        state.sessionManager.newSession();
        const [provider, modelId] = this.parseModelParts(state.modelRef);
        state.sessionManager.appendModelChange(provider, modelId);
        state.turnCount = 0;
        return {
          status: 'done',
          message: `已开启新的 Pi 会话分支（session=${state.sessionManager.getSessionId().slice(0, 8)}，模型 ${state.modelRef}）。`,
        };
      }
      case 'compact': {
        const before = state.sessionManager.getEntryCount();
        const leafId = state.sessionManager.getLeafId();
        state.sessionManager.appendCompaction(
          `Compacted ${before} entries in mode=${state.mode} under ${state.modelRef}.`,
          leafId,
          before * 120,
        );
        return {
          status: 'done',
          message: `已完成上下文压缩（压缩前条目 ${before}，当前模型 ${state.modelRef}）。`,
        };
      }
      case 'model': {
        if (!trimmed) {
          const catalog = PA_NATIVE_MODELS.map((m) => m.ref).join('、');
          return {
            status: 'done',
            message: `当前模型：${state.modelRef}；预设可选：${catalog}（也支持任意 provider/modelId）。`,
          };
        }
        if (!/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(trimmed)) {
          return {
            status: 'rejected',
            message: '模型格式须为 provider/modelId，例如 openai/gpt-5.4 或 deepseek/deepseek-chat。',
          };
        }
        const [provider, modelId] = this.parseModelParts(trimmed);
        state.modelRef = `${provider}/${modelId}`;
        state.sessionManager.appendModelChange(provider, modelId);
        return {
          status: 'done',
          message: `已将当前线程模型切换为 ${state.modelRef}。`,
        };
      }
      case 'mode': {
        if (trimmed !== 'ask' && trimmed !== 'code' && trimmed !== 'plan') {
          return { status: 'rejected', message: '工作模式只能是 ask、code 或 plan。' };
        }
        state.mode = trimmed;
        state.sessionManager.appendCustomMessageEntry('pa.mode_change', `Mode switched to ${trimmed}`, false);
        return { status: 'done', message: `已切换到 ${trimmed} 模式。`, };
      }
      case 'plan': {
        const subject = trimmed || '当前办公事项';
        const planSummary = `计划（${state.modelRef}）：1. 核对「${subject}」上下文与待办；2. 执行只读检索与草稿生成；3. 对外发送或写回前提交 Tier 2 预览确认。`;
        state.sessionManager.appendCustomMessageEntry('pa.plan', planSummary, true);
        return { status: 'done', message: planSummary };
      }
      case 'tools': {
        const lines = NATIVE_BUILTIN_OFFICE_TOOLS.map((t) => `${t.id}(Tier ${t.tier})`).join('、');
        return { status: 'done', message: `受控办公工具集：${lines}。`, };
      }
      case 'incognito': {
        if (trimmed !== 'on' && trimmed !== 'off') {
          return { status: 'rejected', message: '用法：/incognito on 或 /incognito off。' };
        }
        state.incognito = trimmed === 'on';
        return {
          status: 'done',
          message: state.incognito ? '已开启无痕模式：本线程不检索也不保存个人记忆。' : '已关闭无痕模式：恢复受控记忆辅助。',
        };
      }
      case 'status':
      case 'tasks':
      case 'approvals':
      case 'budget': {
        const owner = threadKey.startsWith('owner:') ? threadKey.slice(6) : 'yeisme';
        const res = this.resolveLayer0Management(owner, `/${name}`);
        if (!res) return { status: 'rejected', message: `无法解析管理命令 /${name}。` };
        this.host?.recordNativeStep(owner, threadKey, 'tool_call', res.stepTitle, 'done', res.toolName);
        return { status: 'done', message: res.reply };
      }
      default:
        return { status: 'rejected', message: `rt_pa_native 不支持命令 /${name}。` };
    }
  }

  private readStewardBudgetFallback(owner: string): {
    budget_tokens: number;
    used_tokens: number;
    reserved_tokens: number;
    unknown_tokens: number;
    remaining_tokens: number;
  } {
    const settings = stewardStore.get<{ daily_token_budget?: number; timezone?: string }>('settings', owner);
    const budget = settings?.daily_token_budget ?? 50_000;
    const tz = settings?.timezone || process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    let day: string;
    try {
      const p = Object.fromEntries(
        new Intl.DateTimeFormat('en-CA', {
          timeZone: tz,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
          .formatToParts(new Date())
          .map((x) => [x.type, x.value]),
      );
      day = `${p.year}-${p.month}-${p.day}`;
    } catch {
      day = new Date().toISOString().slice(0, 10);
    }
    const spend = stewardStore.get<{ used_tokens?: number; reserved_tokens?: number; unknown_tokens?: number }>(
      'spend',
      `${owner}|${day}`,
    );
    const used = spend?.used_tokens ?? 0;
    const reserved = spend?.reserved_tokens ?? 0;
    const unknown = spend?.unknown_tokens ?? 0;
    const remaining = Math.max(0, budget - used - reserved - unknown);
    return {
      budget_tokens: budget,
      used_tokens: used,
      reserved_tokens: reserved,
      unknown_tokens: unknown,
      remaining_tokens: remaining,
    };
  }

  private getSnapshot(owner: string): LocalManagementSnapshot {
    const fromHost = this.host?.getLocalManagementSnapshot?.(owner);
    if (fromHost) return fromHost;
    const fromProvider = snapshotProviders.get(this)?.(owner);
    if (fromProvider) return fromProvider;
    const openTodos = this.host?.listOpenTodosSummary(owner) ?? { count: 0, titles: [] };
    const budget = this.readStewardBudgetFallback(owner);
    return {
      open_todos: openTodos.count,
      todo_titles: openTodos.titles,
      active_goals: 0,
      active_runs: 0,
      pending_approvals: 0,
      approval_items: [],
      ...budget,
    };
  }

  private resolveLayer0Management(
    owner: string,
    prompt: string,
  ): { kind: 'status' | 'tasks' | 'approvals' | 'budget'; toolName: string; stepTitle: string; reply: string } | null {
    const trimmed = prompt.trim().replace(/[?？]+$/, '').trim();
    if (/^(?:\/status|status|状态|概览|当前状态|工作区状态)$/i.test(trimmed)) {
      const snap = this.getSnapshot(owner);
      const budgetInfo =
        snap.budget_tokens !== undefined
          ? `、今日剩余额度 ${snap.remaining_tokens ?? 0}/${snap.budget_tokens} tok`
          : '';
      const reply = `[0 tok · 本地直达] 当前工作区状态：进行中目标 ${snap.active_goals} 项、活跃运行 ${snap.active_runs} 个、未完成任务 ${snap.open_todos} 项、待审批 ${snap.pending_approvals} 项${budgetInfo}。`;
      return {
        kind: 'status',
        toolName: 'workspace_status',
        stepTitle: `0 tok · 本地直达 · local_deterministic (workspace_status): goals=${snap.active_goals} runs=${snap.active_runs} todos=${snap.open_todos} approvals=${snap.pending_approvals}`,
        reply,
      };
    }

    if (
      /^(?:\/tasks|tasks?|todos?|待办|查看待办|任务列表|有哪些任务|待办列表|有哪些待办|list\s+todos?)$/i.test(trimmed) ||
      (trimmed.length <= 24 && /(?:有哪些待办|待办列表|有哪些任务|任务列表)/i.test(trimmed))
    ) {
      const snap = this.getSnapshot(owner);
      const reply =
        snap.open_todos > 0
          ? `[0 tok · 本地直达] 当前有 ${snap.open_todos} 项未完成任务：${snap.todo_titles
              .slice(0, 8)
              .map((t) => `「${t}」`)
              .join('、')}。`
          : '[0 tok · 本地直达] 当前没有未完成任务。你可以直接说「新建待办：事项标题」快速记录。';
      return {
        kind: 'tasks',
        toolName: 'todos_list',
        stepTitle: `0 tok · 本地直达 · local_deterministic (todos_list): ${snap.open_todos} open tasks`,
        reply,
      };
    }

    if (/^(?:\/approvals|approvals?|待审批|审批列表|查看审批)$/i.test(trimmed)) {
      const snap = this.getSnapshot(owner);
      const items = snap.approval_items ?? [];
      const preview =
        items.length > 0
          ? `：${items.slice(0, 5).map((a) => `「${a.summary || a.ref}」`).join('、')}`
          : '';
      const reply =
        snap.pending_approvals > 0
          ? `[0 tok · 本地直达] 当前有 ${snap.pending_approvals} 项待审批${preview}。`
          : '[0 tok · 本地直达] 当前没有待审批事项。';
      return {
        kind: 'approvals',
        toolName: 'approvals_list',
        stepTitle: `0 tok · 本地直达 · local_deterministic (approvals_list): ${snap.pending_approvals} pending approvals`,
        reply,
      };
    }

    if (/^(?:\/budget|budget|预算|额度|今日预算|今日额度|token预算|token额度)$/i.test(trimmed)) {
      const snap = this.getSnapshot(owner);
      const fallback = snap.budget_tokens === undefined ? this.readStewardBudgetFallback(owner) : null;
      const budget = snap.budget_tokens ?? fallback!.budget_tokens;
      const used = snap.used_tokens ?? fallback!.used_tokens;
      const reserved = snap.reserved_tokens ?? fallback!.reserved_tokens;
      const unknown = snap.unknown_tokens ?? fallback!.unknown_tokens;
      const remaining = snap.remaining_tokens ?? fallback!.remaining_tokens;
      const reply = `[0 tok · 本地直达] 今日预算额度：上限 ${budget} tok，已用 ${used} tok，预留 ${reserved} tok，未知态 ${unknown} tok，剩余 ${remaining} tok。`;
      return {
        kind: 'budget',
        toolName: 'budget_status',
        stepTitle: `0 tok · 本地直达 · local_deterministic (budget_status): remaining=${remaining}/${budget} tok`,
        reply,
      };
    }

    return null;
  }

  /**
   * 执行一轮对话（支持上下文 owner/bot/runRef 绑定，流式推送 delta，并执行 Tier 0-3 办公工具策略门禁）。
   */
  async sendTurn(
    threadKey: string,
    text: string,
    meta?: {
      owner?: string;
      botRef?: string;
      runRef?: string;
      attachments?: ResolvedMultimodalAttachment[];
      attachmentRefs?: string[];
    },
  ): Promise<TurnOutcome> {
    return this.runTurn(threadKey, text, meta);
  }

  async runTurn(
    threadKey: string,
    text: string,
    meta?: {
      owner?: string;
      botRef?: string;
      runRef?: string;
      attachments?: ResolvedMultimodalAttachment[];
      attachmentRefs?: string[];
    },
  ): Promise<TurnOutcome & { fallback_trace?: FallbackTraceEntry[] }> {
    const state = this.ensureThread(threadKey);
    state.lastFallbackTrace = undefined;
    const owner = meta?.owner ?? 'yeisme';
    const botRef = meta?.botRef ?? (threadKey.startsWith('bot:') ? threadKey.slice(4) : 'bot_hermes_steward');
    const runRef = meta?.runRef ?? (threadKey.startsWith('run:') ? threadKey.slice(4) : undefined);
    const prompt = text.trim();
    state.turnCount += 1;
    if (!state.incognito) {
      state.sessionManager.appendCustomMessageEntry('pa.user_turn', prompt, true, { turn: state.turnCount });
    }

    // 1. Tier 3 破坏性/凭据外泄动作硬拦截（fail-closed）
    if (/删除全部|批量删除外部|导出密钥|明文密码|转账付款|credential\s*export/i.test(prompt)) {
      return {
        status: 'rejected',
        message: '命中 Tier 3 高危红线（删除外部数据 / 凭据 / 资金操作），原生内核已 fail-closed 拦截。',
      };
    }

    // 2. Tier 2 跨人员发送 / 日历邀请 / 外部文档写回 -> 挂起等待审批，绑定 (revision, payload_digest)
    const isSendMsg = /(?:发消息|发送飞书|发邮件|通知群|对外发送)/i.test(prompt);
    const isCalendarInvite = /(?:发日历邀请|邀请参会|约会邀约|排会并通知)/i.test(prompt);
    const isDocWriteback = /(?:写回飞书文档|覆盖线上文档|同步修改到云文档)/i.test(prompt);

    if ((isSendMsg || isCalendarInvite || isDocWriteback) && this.host) {
      const toolId = isCalendarInvite
        ? 'calendar_invite'
        : isDocWriteback
          ? 'document_writeback'
          : 'office_send_message';
      const summary = `[${toolId}] ${prompt.slice(0, 160)}`;
      const payloadDigest = digestOf(`${toolId}|${state.modelRef}|${summary}`);
      const gated = this.host.requestTier2ToolApproval({
        owner,
        threadKey,
        botRef,
        toolId,
        summary,
        payloadDigest,
      });
      this.pendingApprovals.set(gated.approvalRef, {
        approvalRef: gated.approvalRef,
        runRef: gated.runRef,
        intentRef: gated.intentRef,
        owner,
        threadKey,
        botRef,
        toolId,
        summary,
        payloadDigest,
        intentRevision: gated.intentRevision,
      });
      this.host.recordNativeStep(owner, gated.runRef, 'plan', '解析对外办公动作意图并计算负载摘要', 'done', toolId);
      this.host.recordNativeStep(owner, gated.runRef, 'approval_wait', `等待你确认 Tier 2 动作（${toolId}）`, 'running', toolId);
      const reply = `已为你准备好待确认动作（模型 ${state.modelRef} · 工具 ${toolId}，摘要 ${payloadDigest.slice(0, 15)}…）。由于涉及对外发送或修改，已挂起等待你在审批栏确认后再执行。`;
      this.streamChunks(owner, threadKey, reply, state.modelRef);
      if (!state.incognito) {
        state.sessionManager.appendCustomMessageEntry('pa.assistant_turn', reply, true, { approvalRef: gated.approvalRef });
      }
      return { status: 'done', reply };
    }

    // 3. Tier 1 明确个人待办新建
    const todoMatch = prompt.match(/^(?:帮我记个待办|新建待办|添加待办)[:：\s]+(.+)$/i);
    if (todoMatch?.[1] && this.host) {
      const created = this.host.createPersonalTodo(owner, todoMatch[1].trim(), botRef);
      if (runRef) {
        this.host.recordNativeStep(owner, runRef, 'tool_call', `创建个人待办「${created.title}」`, 'done', 'todo_create');
      }
      const reply = `已通过原生内核（${state.modelRef}）按 Tier 1 创建个人待办「${created.title}」（${created.todoRef}），完成后由你确认归档。`;
      this.streamChunks(owner, threadKey, reply, state.modelRef);
      if (!state.incognito) {
        state.sessionManager.appendCustomMessageEntry('pa.assistant_turn', reply, true, { todoRef: created.todoRef });
      }
      return { status: 'done', reply };
    }

    // 3.5 Layer 0 零 Token 本地确定性管理路由（在任何 LLM 调用前直接执行，0 上游 Token）
    const layer0 = this.resolveLayer0Management(owner, prompt);
    if (layer0) {
      this.host?.recordNativeStep(owner, runRef ?? threadKey, 'tool_call', layer0.stepTitle, 'done', layer0.toolName);
      this.streamChunks(owner, threadKey, layer0.reply, state.modelRef);
      if (!state.incognito) {
        state.sessionManager.appendCustomMessageEntry('pa.local_step', layer0.stepTitle, false, {
          zero_token: true,
          local_deterministic: true,
          tool: layer0.toolName,
        });
        state.sessionManager.appendCustomMessageEntry('pa.assistant_turn', layer0.reply, true, {
          zero_token: true,
          local_deterministic: true,
          source: 'layer0_local',
          command: layer0.kind,
        });
      }
      return { status: 'done', reply: layer0.reply };
    }

    // 4. BYOK / 环境变量 / 本地 Ollama / 管家模型可用时，走多轮工具调用回复（优先真实 SSE 流式）
    const recordedSteps: ToolTraceEntry[] = [];
    const recordToolEnd = (entry: ToolTraceEntry) => {
      recordedSteps.push(entry);
      if (runRef && this.host) {
        const stepStatus = entry.status === 'ok' ? 'done' : entry.status === 'approval_required' ? 'running' : 'failed';
        const stepKind = entry.status === 'approval_required' ? 'approval_wait' : 'tool_call';
        this.host.recordNativeStep(
          owner,
          runRef,
          stepKind,
          `${entry.name}: ${entry.result_preview.slice(0, 120)}`,
          stepStatus,
          entry.name,
        );
      }
    };

    const controller = new AbortController();
    this.activeControllers.set(threadKey, controller);
    let streamSeq = 0;
    let streamedLive = false;
    let modelOut:
      | { kind: 'done'; text: string; model?: string; tool_trace?: ToolTraceEntry[]; fallback_trace?: FallbackTraceEntry[] }
      | { kind: 'unknown'; message: string; fallback_trace?: FallbackTraceEntry[] }
      | { kind: 'failed'; message: string; fallback_trace?: FallbackTraceEntry[] }
      | null = null;

    const turnAttachments = meta?.attachments ?? this.host?.resolveMessageAttachments?.(owner, threadKey, prompt) ?? [];
    const attachmentRefs = meta?.attachmentRefs;

    try {
      if (this.host?.modelReplyStream) {
        modelOut = await this.host.modelReplyStream(owner, botRef, prompt, {
          threadKey,
          incognito: state.incognito,
          ...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
          ...(attachmentRefs?.length ? { attachmentRefs } : {}),
          signal: controller.signal,
          onDelta: (delta) => {
            if (!delta || controller.signal.aborted || !this.host) return;
            streamedLive = true;
            this.host.emitStreamDelta(owner, threadKey, delta, ++streamSeq, state.modelRef);
          },
          onToolStart: (name, args) => {
            if (runRef && this.host) {
              const argsPreview = JSON.stringify(args).slice(0, 80);
              this.host.recordNativeStep(owner, runRef, 'tool_call', `${name}(${argsPreview})`, 'running', name);
            }
          },
          onToolEnd: recordToolEnd,
        });
      } else if (this.host?.modelReply) {
        modelOut = await this.host.modelReply(owner, botRef, prompt, {
          threadKey,
          incognito: state.incognito,
          ...(turnAttachments.length > 0 ? { attachments: turnAttachments } : {}),
          ...(attachmentRefs?.length ? { attachmentRefs } : {}),
          onToolStep: recordToolEnd,
        });
        if (controller.signal.aborted) {
          return { status: 'unknown', message: '已中止本次生成，已消费额度按未知态保守记账。' };
        }
      }
    } finally {
      if (this.activeControllers.get(threadKey) === controller) {
        this.activeControllers.delete(threadKey);
      }
    }

    if (modelOut) {
      const fallbackTrace = modelOut.fallback_trace?.length ? modelOut.fallback_trace : undefined;
      if (fallbackTrace) {
        state.lastFallbackTrace = fallbackTrace;
        if (!state.incognito) {
          state.sessionManager.appendCustomMessageEntry('pa.fallback_trace', JSON.stringify(fallbackTrace), false, {
            hops: fallbackTrace.length,
          });
        }
        if (runRef && this.host) {
          const lastHop = fallbackTrace[fallbackTrace.length - 1]!;
          this.host.recordNativeStep(
            owner,
            runRef,
            'plan',
            `模型降级链 (${fallbackTrace.length} 跳): ${lastHop.from} → ${lastHop.to} (${lastHop.reason})`,
            lastHop.ok ? 'done' : 'failed',
            'model_fallback',
          );
        }
      }
      if (modelOut.kind === 'unknown') {
        return { status: 'unknown', message: modelOut.message, ...(fallbackTrace ? { fallback_trace: fallbackTrace } : {}) };
      }
      if (modelOut.kind === 'failed') {
        return { status: 'rejected', message: modelOut.message, ...(fallbackTrace ? { fallback_trace: fallbackTrace } : {}) };
      }
      if (runRef && this.host && modelOut.tool_trace?.length && recordedSteps.length === 0) {
        for (const entry of modelOut.tool_trace) {
          recordToolEnd(entry);
        }
      }
      const effectiveModel = modelOut.model ?? state.modelRef;
      if (!streamedLive) {
        this.streamChunks(owner, threadKey, modelOut.text, effectiveModel);
      }
      if (!state.incognito) {
        state.sessionManager.appendCustomMessageEntry('pa.assistant_turn', modelOut.text, true, {
          source: 'llm_tools',
          model: effectiveModel,
          tool_calls: modelOut.tool_trace?.length ?? 0,
          ...(fallbackTrace ? { fallback_trace: fallbackTrace } : {}),
        });
      }
      return { status: 'done', reply: modelOut.text, ...(fallbackTrace ? { fallback_trace: fallbackTrace } : {}) };
    }

    // 5. 可选直连真实 Pi SDK AgentSession（当显式开启 PA_NATIVE_LIVE_LLM=1 时）
    if (this.livePiEnabled) {
      try {
        const { session } = await createAgentSession({ sessionManager: state.sessionManager });
        try {
          await session.prompt(prompt);
          const liveReply = session.getLastAssistantText() || '已完成处理。';
          this.streamChunks(owner, threadKey, liveReply, state.modelRef);
          return { status: 'done', reply: liveReply };
        } finally {
          session.dispose();
        }
      } catch {
        return { status: 'unknown', message: 'Pi 实时模型连接中断，结果未知，请先核对后再继续。' };
      }
    }

    // 6. 无外部 LLM 配置时的本地 Tier 0/1 意图响应 + 清晰的 /system#byok 配置引导（不做机械复读）
    const openTodos = this.host?.listOpenTodosSummary(owner) ?? { count: 0, titles: [] };
    let reply: string;
    if (/^(?:待办|查看待办|todos?|list\s+todos?)$/i.test(prompt) || /有哪些待办|待办列表/i.test(prompt)) {
      if (runRef && this.host) {
        this.host.recordNativeStep(owner, runRef, 'tool_call', '本地只读查询未完成待办', 'done', 'todos_list');
      }
      reply =
        openTodos.count > 0
          ? `当前有 ${openTodos.count} 项未完成待办：${openTodos.titles.slice(0, 5).map((t) => `「${t}」`).join('、')}。`
          : '当前没有未完成待办。你可以直接说「新建待办：事项标题」快速记录。';
    } else if (/^(?:工具|查看工具|tools?)$/i.test(prompt)) {
      reply = `原生内核内置 ${NATIVE_BUILTIN_OFFICE_TOOLS.length} 项受控工具（Tier 0 只读 / Tier 1 可逆 / Tier 2 审批门禁）。前往 /system#byok 配置模型 API Key 后即可自动调用。`;
    } else {
      const todoSummary =
        openTodos.count > 0
          ? `当前有 ${openTodos.count} 项未完成待办（如：${openTodos.titles.slice(0, 2).join('、')}）。`
          : '当前待办队列清爽。';
      const fallbackMultimodal = turnAttachments.length > 0
        ? buildMultimodalUserContent(prompt, turnAttachments, {
            visionCapable: false,
            runtimeLabel: `${this.runtime_ref} 离线本地回路`,
          })
        : null;
      const attachmentNote = fallbackMultimodal
        ? `\n${fallbackMultimodal.degradation_notice ?? ''}${fallbackMultimodal.metadata_summaries.length ? `\n已提取附件安全摘要：${fallbackMultimodal.metadata_summaries.join('；')}` : ''}`
        : '';
      reply = `你好！${todoSummary}当前尚未配置大语言模型，仅启用本地 Tier 0/1 快捷指令（如「查看待办」「新建待办：…」）。请前往 /system#byok 配置 OpenAI、Anthropic、DeepSeek、OpenRouter 或本地 Ollama 以开启完整智能对话与工具调用。${state.incognito ? '（无痕模式中）' : ''}${attachmentNote}`;
    }
    this.streamChunks(owner, threadKey, reply, state.modelRef);
    if (!state.incognito) {
      state.sessionManager.appendCustomMessageEntry('pa.assistant_turn', reply, true);
    }
    return { status: 'done', reply };
  }

  /**
   * 当用户在控制面批准或拒绝（可附带 feedback）挂起的 Tier 2 工具调用时，闭环恢复或转向。
   */
  onApprovalDecided(
    approvalRef: string,
    decision: 'approved' | 'denied',
    feedback?: string,
  ): { handled: boolean; receiptRef?: string } {
    const pending = this.pendingApprovals.get(approvalRef);
    if (!pending || !this.host) return { handled: false };
    if (decision === 'approved') {
      // Keep the pending entry until execution succeeds (a failed intent is terminal; the approval can still be denied).
      const { receiptRef } = this.host.completeApprovedToolAction(pending);
      this.pendingApprovals.delete(approvalRef);
      // The action already executed and the intent is succeeded: narration failures must never undo or fail the approval.
      try {
        this.host.recordNativeStep(pending.owner, pending.runRef, 'write', `已按批准执行 ${pending.toolId}（回执 ${receiptRef}）`, 'done', pending.toolId);
        this.host.recordNativeStep(pending.owner, pending.runRef, 'output', '本次结束', 'done');
        this.host.postAssistantReply(
          pending.owner,
          pending.threadKey,
          pending.botRef,
          `你已批准 ${pending.toolId}，操作已执行完毕并记录回执（${receiptRef}）。本次运行结束，关联目标仍等你最终验收。`,
        );
      } catch (error) {
        console.error('[pa-native] post-approval narration failed (action already executed):', error instanceof Error ? error.message : error);
      }
      return { handled: true, receiptRef };
    }
    this.pendingApprovals.delete(approvalRef);
    const trimmed = feedback?.trim();
    if (trimmed) {
      this.host.recordNativeStep(pending.owner, pending.runRef, 'plan', `按你的反馈调整方案：${trimmed.slice(0, 80)}`, 'done', pending.toolId);
      this.host.postAssistantReply(
        pending.owner,
        pending.threadKey,
        pending.botRef,
        `已取消原对外动作，并按你的反馈「${trimmed}」更新了草稿，随时等你下一步指示。`,
      );
      return { handled: true };
    }
    this.host.recordNativeStep(pending.owner, pending.runRef, 'approval_wait', '用户拒绝执行该对外动作', 'failed', pending.toolId);
    return { handled: true };
  }

  getPendingApproval(approvalRef: string): PendingNativeToolCall | undefined {
    return this.pendingApprovals.get(approvalRef);
  }

  private streamChunks(owner: string, threadKey: string, fullText: string, modelRef: string) {
    if (!this.host) return;
    const chunkSize = Math.max(12, Math.ceil(fullText.length / 3));
    let seq = 1;
    for (let i = 0; i < fullText.length; i += chunkSize) {
      this.host.emitStreamDelta(owner, threadKey, fullText.slice(i, i + chunkSize), seq++, modelRef);
    }
  }

  dispose(): void {
    for (const c of this.activeControllers.values()) c.abort();
    this.activeControllers.clear();
    this.threads.clear();
    this.pendingApprovals.clear();
  }
}
