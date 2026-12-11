/**
 * 通用 ACP (Agent Client Protocol) 运行时驱动（JSON-RPC 2.0 over stdio）。
 *
 * 适用于原生或通过桥接器支持 ACP 的 Agent（如 claude-agent-acp、opencode acp、
 * gemini --experimental-acp、以及配置了 PA_DSH_ACP_BRIDGE 的 dsh 等）。
 *
 * 会话续接合同（本驱动不实现 resume）：
 * - 会话生命周期 = 子进程生命周期。threadKey → sessionId 只存在进程内存 Map，
 *   不落盘，也不发 session/load。
 * - /new 对该线程发 session/new，丢弃旧 sessionId（旧会话仍在子进程里，但控制面不再引用）。
 * - 子进程退出、崩溃或控制面重启后 Map 清空；下一轮拉起新进程并 session/new，上下文不保留。
 * - executionProfile().resume 与 session_resume 固定为 false，直到某个适配器显式声明并实现续接。
 */
import { createHash } from 'node:crypto';
import { isSensitivePathDenied } from '../../../packages/contracts/src/assets-hub.js';
import { ControlPlaneApiError } from '../errors.js';
import { stripSecretText } from '../import/secrets.js';
import type { AcpSessionSnapshot } from './session-process-pool.js';
import type { AcpStepEvent, AcpStepMeta } from './event-map.js';
import type { AgentAdapterSpec } from './adapters.js';
import { escalateCancel } from './cancel.js';
import { assertSafeLaunchArgs } from './launch-guard.js';
import type {
  CommandOutcome,
  RuntimeCancelReason,
  RuntimeDriver,
  RuntimeExecutionProfile,
  RuntimeDriverCallbacks,
  RuntimeTurnMeta,
  RuntimeItem,
  RuntimeStepEvent,
  SlashCommand,
  TurnOutcome,
} from './registry.js';
import { pickAllowedEnv, StdioJsonRpcClient, type RuntimeGatewayLaunch, type StdioRpcMessage } from './stdio-rpc.js';

const DEFAULT_TURN_TIMEOUT_MS = 180_000;
const SESSION_RPC_TIMEOUT_MS = 15_000;
const AUTO_DISCOVER_ACP_KINDS = new Set<AgentAdapterSpec['kind']>(['claude_code', 'gemini', 'opencode']);
const now = () => new Date().toISOString();

function extractTextFromChunk(update: Record<string, unknown>): string {
  const content = update.content;
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') {
    const c = content as Record<string, unknown>;
    if (typeof c.text === 'string') return c.text;
  }
  if (typeof update.text === 'string') return update.text;
  return '';
}

const DETAIL_MAX = 2048;
const DIFF_MAX = 8192;
const MAX_DIFFS = 20;
const MAX_PLAN_ENTRIES = 50;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const asObj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const optStr = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

type LiveSession = { id: string; owner?: string; botRef?: string; createdAt: number; updatedAt: number; turns: number };

// Preserve ordinary identifiers. Represent secret-bearing or path-like identifiers by an opaque handle.
function publicRef(value: string): string {
  return /^[\w.:-]{1,160}$/.test(value) && !stripSecretText(value).dropped && !/(?:^|:)(?:lgw_|github_pat_|eyJ)/i.test(value)
    ? value : 'ref_' + createHash('sha256').update(value).digest('hex');
}

function safeText(value: string, limit: number): string {
  const redacted = stripSecretText(value).text.replace(/\b(?:lgw_|github_pat_)[\w-]+/g, '[redacted]')
    .replace(/\b(?:authorization|set-cookie|cookie)\s*:\s*[^\r\n]+/gi, '[redacted]')
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&]+)/gi, '$1[redacted]');
  return clip(redacted, limit);
}

function sessionCapabilities(raw: unknown): AcpSessionSnapshot['capabilities'] {
  const source = asObj(raw) ?? {};
  const caps: AcpSessionSnapshot['capabilities'] = {};
  if (typeof source.loadSession === 'boolean') caps.loadSession = source.loadSession;
  for (const [group, fields] of Object.entries({ promptCapabilities: ['audio', 'image', 'embeddedContext'], mcpCapabilities: ['http', 'sse'] })) {
    const values = asObj(source[group]);
    for (const key of fields) {
      if (typeof values?.[key] === 'boolean') caps[group + '.' + key] = values[key];
    }
  }
  return caps;
}

function rawToText(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw === 'string') return raw;
  try {
    return JSON.stringify(raw);
  } catch {
    return '';
  }
}

/**
 * 把 ACP session/update 映射为 RuntimeStepEvent。未知 / 畸形更新返回 undefined（忽略，绝不当作完成）。
 * 纯函数，便于用 JSON-RPC 转录夹具测试。
 */
/** 模型服务商的确定性拒绝（余额、鉴权、限额）；其它错误仍按结果不明处理。 */
export function classifyProviderError(message: string): string | undefined {
  if (/insufficient.?balance|余额不足|payment required|\b402\b/i.test(message)) return '模型账号余额不足，请充值后重试';
  if (/invalid.?api.?key|unauthori[sz]ed|authentication|\b401\b/i.test(message)) return '模型 API Key 无效或未配置';
  if (/rate.?limit|too many requests|quota|\b429\b/i.test(message)) return '模型服务限流或额度用尽，请稍后重试';
  return undefined;
}

export function mapAcpUpdate(update: Record<string, unknown>): RuntimeStepEvent | undefined {
  const kind = String(update.sessionUpdate ?? update.kind ?? '');
  if (kind === 'agent_thought_chunk') {
    const text = extractTextFromChunk(update);
    return text ? { type: 'thought', text } : undefined;
  }
  if (kind === 'plan') {
    if (!Array.isArray(update.entries)) return undefined;
    const entries: { content: string; status: string; priority?: string }[] = [];
    for (const raw of update.entries.slice(0, MAX_PLAN_ENTRIES)) {
      const e = asObj(raw);
      const content = e ? optStr(e.content) : undefined;
      if (!e || !content) continue;
      entries.push({
        content: clip(content, 300),
        status: optStr(e.status) ?? 'pending',
        ...(optStr(e.priority) ? { priority: String(e.priority) } : {}),
      });
    }
    return entries.length ? { type: 'plan', entries } : undefined;
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const toolCallId = optStr(update.toolCallId);
    if (!toolCallId) return undefined;
    const texts: string[] = [];
    const diff: { path: string; old_text?: string; new_text: string }[] = [];
    if (Array.isArray(update.content)) {
      for (const raw of update.content) {
        const item = asObj(raw);
        if (!item) continue;
        if (item.type === 'diff') {
          const path = optStr(item.path);
          if (!path || typeof item.newText !== 'string' || diff.length >= MAX_DIFFS) continue;
          const sensitive = isSensitivePathDenied(path);
          diff.push({
            path: sensitive ? '[redacted]' : safeText(path, 300),
            ...(typeof item.oldText === 'string' ? { old_text: sensitive ? '[redacted]' : safeText(item.oldText, DIFF_MAX) } : {}),
            new_text: sensitive ? '[redacted]' : safeText(item.newText, DIFF_MAX),
          });
        } else if (item.type === 'content') {
          const inner = asObj(item.content);
          if (inner?.type === 'text' && typeof inner.text === 'string') texts.push(inner.text);
        }
      }
    }
    let detail = texts.join('\n');
    if (!detail && kind === 'tool_call') detail = rawToText(update.rawInput);
    const locations = Array.isArray(update.locations)
      ? update.locations
          .map((l) => optStr(asObj(l)?.path))
          .filter((p): p is string => Boolean(p))
          .slice(0, 10).map(path => isSensitivePathDenied(path) ? '[redacted]' : safeText(path, 300))
      : [];
    return {
      type: kind,
      toolCallId,
      ...(optStr(update.title) ? { title: safeText(String(update.title), 300) } : {}),
      ...(optStr(update.kind) && update.sessionUpdate ? { kind: safeText(String(update.kind), 64) } : {}),
      ...(optStr(update.status) ? { status: String(update.status) } : {}),
      ...(detail ? { detail: safeText(detail, DETAIL_MAX) } : {}),
      ...(diff.length ? { diff } : {}),
      ...(locations.length ? { locations } : {}),
    };
  }
  return undefined;
}

export interface AcpHandshakeResult {
  ok: boolean;
  runtime_ref: string;
  state: RuntimeItem['state'];
  latency_ms: number;
  agent_info?: Record<string, unknown>;
  capabilities?: Record<string, unknown>;
  error?: string;
}

export class AcpRuntime implements RuntimeDriver {
  readonly runtime_ref: string;
  readonly kind: AgentAdapterSpec['kind'];
  readonly display_name: string;
  readonly chat = true;

  private readonly rpc: StdioJsonRpcClient;
  private ready?: Promise<void>;
  private sessions = new Map<string, LiveSession>();
  private readonly renewing = new Set<string>();
  private capabilities: AcpSessionSnapshot['capabilities'] = {};
  /** 正在跑的回合：threadKey → { sessionId, settled, cancelled } */
  private inflight = new Map<string, { sessionId: string; settled: Promise<unknown>; cancelled: boolean }>();
  private startingTurns = new Map<string, { cancelled: boolean }>();
  private dynamicCommands: SlashCommand[] = [];
  private state: RuntimeItem['state'];
  private detail: string;
  private updatedAt = now();
  private activeGatewayTokenRef?: string;

  constructor(
    private readonly spec: AgentAdapterSpec,
    private readonly options: {
      enabled?: boolean;
      bin?: string;
      args?: string[];
      cwd?: string;
      turnTimeoutMs?: number;
      callbacks?: RuntimeDriverCallbacks;
      /** Dynamic rollout guard; shadow adapters never spawn or send protocol requests. */
      shadow?: () => boolean;
    } = {},
  ) {
    this.runtime_ref = spec.runtime_ref;
    this.kind = spec.kind;
    this.display_name = spec.display_name;
    const bin = options.bin ?? spec.command;
    const installed = Boolean(Bun.which(bin));
    const autoDiscover =
      options.enabled === undefined &&
      AUTO_DISCOVER_ACP_KINDS.has(spec.kind) &&
      process.env[spec.enable_env] !== '0';
    const enabled = options.enabled ?? (process.env[spec.enable_env] === '1' || (autoDiscover && installed));
    this.state = !installed ? 'not_installed' : !enabled ? 'disabled' : autoDiscover ? 'ready' : 'unknown';
    this.detail = !installed
      ? `本机没有 ${bin} 命令`
      : !enabled
        ? `默认关闭：设置 ${spec.enable_env}=1 后启用`
        : autoDiscover
          ? `已自动发现本机 ${bin}，首次使用时拉起 ACP`
          : `ACP 已启用，首次使用时拉起 ${bin}`;
    this.rpc = new StdioJsonRpcClient({
      jsonrpc2: true,
      exitErrorMessage: (code) => `acp process exited (${code})`,
      onExit: (code) => {
        this.ready = undefined;
        this.sessions.clear();
        this.activeGatewayTokenRef = undefined;
        this.dynamicCommands = [];
        this.setState('error', `${this.bin} 已退出（${code}）；下次使用时重新拉起`);
      },
      onNotification: (msg) => {
        if (msg.method === 'session/update') {
          this.handleSessionUpdate(msg.params ?? {});
        }
      },
      onServerRequest: (msg) => this.handleServerRequest(msg),
    });
  }

  private get autoDiscoverable(): boolean {
    return (
      this.options.enabled === undefined &&
      AUTO_DISCOVER_ACP_KINDS.has(this.spec.kind) &&
      process.env[this.spec.enable_env] !== '0'
    );
  }

  private get enabled(): boolean {
    if (this.options.enabled !== undefined) return this.options.enabled;
    const envVal = process.env[this.spec.enable_env];
    if (envVal === '0') return false;
    if (envVal === '1') return true;
    return this.autoDiscoverable && Boolean(Bun.which(this.bin));
  }

  get approvalBridge(): boolean {
    return Boolean(this.options.callbacks?.onPermissionRequest);
  }

  executable(): string {
    return this.bin;
  }

  /**
   * ACP：session/update 原生事件；session/cancel 协议取消。
   * 不做 session/load：resume 与 session_resume 固定 false（见文件头会话合同）。
   * 即使规格误写 session_resume: true，本驱动仍不续接，对外能力位以此为准。
   */
  executionProfile(): RuntimeExecutionProfile {
    return {
      native_events: true,
      hook_events: false,
      transcript: false,
      gateway_wire: [...(this.spec.gateway_wire ?? [])],
      protocol_cancel: true,
      resume: false,
      session_resume: false,
    };
  }

  async cancel(threadKey: string, _reason: RuntimeCancelReason): Promise<'cancelled' | 'unknown'> {
    const turn = this.inflight.get(threadKey);
    if (!turn) {
      const starting = this.startingTurns.get(threadKey);
      if (starting) starting.cancelled = true;
      return 'cancelled';
    }
    turn.cancelled = true;
    return escalateCancel({
      protocolCancel: () => this.rpc.notify('session/cancel', { sessionId: turn.sessionId }),
      settled: turn.settled,
      terminate: (ms) => this.rpc.terminate(ms),
    });
  }

  private get bin(): string {
    return this.options.bin ?? this.spec.command;
  }

  private get args(): string[] {
    return this.options.args ?? this.spec.args;
  }

  probe(): RuntimeItem {
    const installed = Boolean(Bun.which(this.bin));
    if (!installed && this.state !== 'error') {
      this.state = 'not_installed';
      this.detail = `本机没有 ${this.bin} 命令`;
    } else if (installed && !this.enabled) {
      this.state = 'disabled';
      this.detail = `默认关闭：设置 ${this.spec.enable_env}=1 后启用`;
    } else if (installed && this.enabled && (this.state === 'disabled' || this.state === 'not_installed')) {
      this.state = this.autoDiscoverable ? 'ready' : 'unknown';
      this.detail = this.autoDiscoverable
        ? `已自动发现本机 ${this.bin}，首次使用时拉起 ACP`
        : `ACP 已启用，首次使用时拉起 ${this.bin}`;
    }

    return {
      schema: 'assistant.runtime.v1',
      runtime_ref: this.runtime_ref,
      kind: this.kind,
      display_name: this.display_name,
      state: this.state,
      detail: this.detail,
      transport: 'acp_stdio',
      capabilities: {
        chat: this.state === 'ready' && this.spec.capabilities.chat,
        streaming: this.state === 'ready' && this.spec.capabilities.streaming,
        approvals: this.state === 'ready' && this.spec.capabilities.approvals && this.approvalBridge,
        terminal_mirror: this.state === 'ready' && this.spec.capabilities.terminal_mirror,
        worktree: this.state === 'ready' && this.spec.capabilities.worktree,
        slash_commands: this.state === 'ready' && this.commands().length > 0,
      },
      herdr_supported: this.spec.herdr_compatible,
      available_commands: this.state === 'ready' ? this.commands() : [],
      updated_at: this.updatedAt,
    };
  }

  commands(): SlashCommand[] {
    const base: SlashCommand[] = [
      { name: 'new', description: `${this.display_name}：新建 ACP 会话（session/new）`, scope: 'runtime', runtime_ref: this.runtime_ref },
    ];
    const taken = new Set(base.map((c) => c.name));
    return [...base, ...this.dynamicCommands.filter((c) => !taken.has(c.name))];
  }

  private setState(state: RuntimeItem['state'], detail: string) {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.updatedAt = now();
    this.options.callbacks?.onState?.(this.probe());
  }

  private start(gatewayLaunch?: RuntimeGatewayLaunch): Promise<void> {
    if (!this.enabled) return Promise.reject(new Error(`${this.runtime_ref} runtime disabled`));
    if (this.ready && ((!gatewayLaunch && this.activeGatewayTokenRef) || (gatewayLaunch && gatewayLaunch.token_ref !== this.activeGatewayTokenRef))) {
      this.rpc.dispose('ACP gateway scope changed');
      this.ready = undefined;
      this.sessions.clear();
      this.activeGatewayTokenRef = undefined;
    }
    if (this.ready) return this.ready;
    if (gatewayLaunch) this.activeGatewayTokenRef = gatewayLaunch.token_ref;
    this.ready = (async () => {
      assertSafeLaunchArgs([this.bin, ...this.args]);
      this.rpc.spawn([this.bin, ...this.args], {
        env: pickAllowedEnv(this.spec.env_allowlist, process.env, gatewayLaunch ? { gateway: gatewayLaunch } : {}),
      });

      const handshake = await this.rpc.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: 'personal-assistant', version: '0.1.0' },
      }, SESSION_RPC_TIMEOUT_MS);
      if (asObj(handshake)?.protocolVersion !== 1) throw new Error('Unsupported ACP protocol version');
      this.capabilities = sessionCapabilities(asObj(handshake)?.agentCapabilities ?? asObj(handshake)?.capabilities);
      this.setState('ready', `${this.bin} ACP 已连接`);
    })().catch((err: unknown) => {
      this.rpc.dispose('ACP initialization failed');
      this.ready = undefined;
      this.setState('error', `拉起 ${this.bin} ACP 失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    });
    return this.ready;
  }

  private handleSessionUpdate(params: Record<string, unknown>) {
    const update = (params.update ?? params) as Record<string, unknown>;
    const kind = String(update.sessionUpdate ?? update.kind ?? '');
    if (kind === 'available_commands_update' && Array.isArray(update.availableCommands)) {
      const next: SlashCommand[] = [];
      for (const raw of update.availableCommands) {
        if (!raw || typeof raw !== 'object') continue;
        const c = raw as Record<string, unknown>;
        const name = typeof c.name === 'string' ? c.name.trim() : '';
        if (!name) continue;
        const hint =
          c.input && typeof c.input === 'object' && typeof (c.input as Record<string, unknown>).hint === 'string'
            ? String((c.input as Record<string, unknown>).hint)
            : undefined;
        next.push({
          name,
          description: typeof c.description === 'string' ? c.description : `${this.display_name} 命令`,
          ...(hint ? { input: { hint } } : {}),
          scope: 'runtime',
          runtime_ref: this.runtime_ref,
        });
      }
      this.dynamicCommands = next;
    }
  }

  private async handleServerRequest(msg: StdioRpcMessage) {
    if (msg.method === 'session/request_permission') {
      const params = msg.params ?? {};
      const sessionId = String(params.sessionId ?? '');
      const threadKey = [...this.sessions.entries()].find(([, session]) => session.id === sessionId)?.[0];
      const toolCall = (params.toolCall ?? {}) as Record<string, unknown>;
      const rawOptions = Array.isArray(params.options) ? params.options : [];
      const options = rawOptions
        .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
        .map((o) => ({
          optionId: String(o.optionId ?? ''),
          name: String(o.name ?? o.optionId ?? 'allow'),
          ...(typeof o.kind === 'string' ? { kind: o.kind } : {}),
        }))
        .filter((o) => o.optionId);

      const cb = this.options.callbacks?.onPermissionRequest;
      const turn = threadKey ? this.inflight.get(threadKey) : undefined;
      if (!cb || !threadKey || !turn || turn.cancelled) {
        this.rpc.respond(msg.id, { outcome: { outcome: 'cancelled' } });
        return;
      }

      const meta = this.sessions.get(threadKey);
      try {
        const res = await cb({
          threadKey,
          toolName: String(toolCall.title ?? toolCall.kind ?? 'acp_tool'),
          summary: String(toolCall.title ?? 'ACP 权限请求'),
          options,
          ...(meta?.owner ? { owner: meta.owner } : {}),
          ...(meta?.botRef ? { botRef: meta.botRef } : {}),
        });
        if (res.decision === 'approved' && !turn.cancelled && this.inflight.get(threadKey) === turn) {
          const selected =
            res.optionId ?? options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always')?.optionId;
          if (selected && options.some((o) => o.optionId === selected)) {
            this.rpc.respond(msg.id, { outcome: { outcome: 'selected', optionId: selected } });
          } else this.rpc.respond(msg.id, { outcome: { outcome: 'cancelled' } });
        } else {
          this.rpc.respond(msg.id, { outcome: { outcome: 'cancelled' } });
        }
      } catch {
        this.rpc.respond(msg.id, { outcome: { outcome: 'cancelled' } });
      }
      return;
    }

    this.rpc.respondError(msg.id, -32601, `Unsupported method: ${String(msg.method)}`);
  }

  snapshot(owner: string, ownsThread?: (thread: string) => boolean): AcpSessionSnapshot[] {
    const items: AcpSessionSnapshot[] = [];
    for (const [thread, session] of this.sessions) {
      if (session.owner ? session.owner !== owner : !ownsThread?.(thread)) continue;
      const busy = this.inflight.has(thread) || this.startingTurns.has(thread);
      items.push({
        runtime_ref: publicRef(this.runtime_ref), thread_key: publicRef(thread), session_id: publicRef(session.id),
        state: this.renewing.has(thread) ? 'restarting' : busy ? 'busy' : 'ready',
        protocol_version: '1', capabilities: { ...this.capabilities },
        uptime_ms: Math.max(0, Date.now() - session.createdAt), last_update_at: new Date(session.updatedAt).toISOString(),
        turn_count: session.turns, ephemeral: true,
      });
    }
    return items;
  }

  async restart(sessionId: string, owner: string, ownsThread?: (thread: string) => boolean): Promise<string> {
    const match = [...this.sessions].find(([thread, session]) => publicRef(session.id) === sessionId &&
      (session.owner ? session.owner === owner : ownsThread?.(thread)));
    if (!match) throw new ControlPlaneApiError(404, 'not_found', 'ACP session not found.');
    const [thread, session] = match;
    if (!this.enabled || this.options.shadow?.() || this.startingTurns.has(thread) || this.renewing.has(thread)) {
      throw new ControlPlaneApiError(409, 'session_unavailable', 'ACP session cannot be restarted now.');
    }
    this.renewing.add(thread);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const turn = this.inflight.get(thread);
      if (turn) {
        // Other sessions share this process. Cancel only the selected prompt.
        turn.cancelled = true;
        this.rpc.notify('session/cancel', { sessionId: session.id });
        await Promise.race([turn.settled, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('cancel timed out')), SESSION_RPC_TIMEOUT_MS);
        })]);
      }
      if (this.sessions.get(thread) !== session) throw new Error('Session changed during restart');
      return publicRef((await this.sessionFor(thread, true, { owner, botRef: session.botRef })).id);
    } catch {
      throw new ControlPlaneApiError(502, 'restart_unconfirmed', 'ACP session restart could not be confirmed.');
    } finally {
      clearTimeout(timeout);
      this.renewing.delete(thread);
    }
  }

  private async sessionFor(threadKey: string, fresh = false, meta?: RuntimeTurnMeta): Promise<LiveSession> {
    const existing = this.sessions.get(threadKey);
    if (existing && !fresh) {
      if (existing.owner && meta?.owner && existing.owner !== meta.owner) throw new Error('Session belongs to another owner');
      existing.owner ??= meta?.owner;
      existing.botRef ??= meta?.botRef;
      return existing;
    }
    const res = (await this.rpc.request('session/new', {
      cwd: this.options.cwd ?? process.cwd(), mcpServers: [],
    }, SESSION_RPC_TIMEOUT_MS)) as { sessionId?: string };
    const id = res?.sessionId;
    if (typeof id !== 'string' || !id || [...this.sessions.values()].some(s => s.id === id)) throw new Error('Invalid or duplicate ACP session ID');
    const at = Date.now();
    const session = { id, owner: meta?.owner ?? existing?.owner, botRef: meta?.botRef ?? existing?.botRef, createdAt: at, updatedAt: at, turns: 0 };
    this.sessions.set(threadKey, session);
    return session;
  }

  async sendTurn(threadKey: string, text: string, meta?: RuntimeTurnMeta): Promise<TurnOutcome> {
    const cb = this.options.callbacks;
    if (!cb?.onTurnStart && !cb?.onTurnEnd) return this.runTurn(threadKey, text, meta);
    try {
      cb.onTurnStart?.(threadKey, text, meta);
    } catch {
      // 旁路镜像失败不影响回合
    }
    const outcome = await this.runTurn(threadKey, text, meta);
    try {
      cb.onTurnEnd?.(threadKey, outcome, meta);
    } catch {
      // 同上
    }
    return outcome;
  }

  private async runTurn(threadKey: string, text: string, meta?: RuntimeTurnMeta): Promise<TurnOutcome> {
    if (this.options.shadow?.()) {
      this.options.callbacks?.onNativeMessage?.(threadKey, { shadow: true, runtime_ref: this.runtime_ref }, meta);
      return { status: 'unknown', message: `${this.display_name} shadow 模式：只观察/映射，不产生外部副作用。` };
    }
    if (!this.enabled) return { status: 'rejected', message: `${this.display_name} 运行时未启用。` };
    if (this.renewing.has(threadKey) || this.startingTurns.has(threadKey) || this.inflight.has(threadKey)) {
      return { status: 'rejected', message: 'ACP 线程已有运行中的回合。' };
    }
    const starting = { cancelled: false };
    this.startingTurns.set(threadKey, starting);
    let session: LiveSession;
    try {
      await this.start(meta?.gatewayLaunch);
      if (starting.cancelled) return { status: 'rejected', message: 'ACP 回合在投递前已取消。' };
      session = await this.sessionFor(threadKey, false, meta);
      if (starting.cancelled) return { status: 'rejected', message: 'ACP 回合在投递前已取消。' };
    } catch (err) {
      return { status: 'unknown', message: 'ACP 无法建立会话：' + (err instanceof Error ? err.message : String(err)) };
    } finally {
      this.startingTurns.delete(threadKey);
    }

    const sessionId = session.id;
    const toolMeta = new Map<string, AcpStepMeta>();
    let buf = '';
    const removeListener = this.rpc.addListener((msg) => {
      if (msg.method !== 'session/update') return;
      const p = msg.params ?? {};
      if (p.sessionId !== sessionId) return;
      session.updatedAt = Date.now();
      const update = (p.update ?? p) as Record<string, unknown>;
      const kind = String(update.sessionUpdate ?? update.kind ?? '');
      if (kind === 'agent_message_chunk') {
        const chunk = extractTextFromChunk(update);
        if (chunk) {
          buf += chunk;
          try { this.options.callbacks?.onDelta?.(threadKey, chunk, meta); } catch { /* Projection is independent of transport. */ }
        }
        return;
      }
      const step = mapAcpUpdate(update);
      if (step) {
        try {
          const acp_meta: AcpStepMeta = { runtime_ref: publicRef(this.runtime_ref) };
          if (step.type === 'tool_call' || step.type === 'tool_call_update') {
            Object.assign(acp_meta, toolMeta.get(step.toolCallId));
            if (step.kind !== undefined) acp_meta.tool_kind = step.kind;
            if (step.locations !== undefined) acp_meta.locations = step.locations;
            if (step.diff !== undefined) acp_meta.diff = step.diff;
            toolMeta.set(step.toolCallId, acp_meta);
          }
          const projected: AcpStepEvent = { ...step, acp_meta };
          this.options.callbacks?.onStep?.(threadKey, projected, meta);
        } catch {
          // 步骤投影失败不得影响回合本身
        }
      }
    });

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    session.turns++;
    session.updatedAt = Date.now();
    const prompt = this.rpc.request('session/prompt', {
      sessionId,
      prompt: [{ type: 'text', text }],
    }) as Promise<{ stopReason?: string }>;
    const turn = { sessionId, settled: prompt, cancelled: false };
    this.inflight.set(threadKey, turn);
    try {
      const timeoutMs = this.options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
      const res = await Promise.race([
        prompt,
        new Promise<'timeout'>((resolve) => {
          timeoutId = setTimeout(() => resolve('timeout'), timeoutMs);
          (timeoutId as { unref?: () => void }).unref?.();
        }),
      ]);
      if (res === 'timeout') {
        await this.cancel(threadKey, 'budget');
        return { status: 'unknown', message: `${this.display_name} 回合超时（结果不明，请对账）。` };
      }
      if (turn.cancelled || res?.stopReason === 'cancelled') {
        return { status: 'rejected', message: `${this.display_name} 本轮已取消。` };
      }
      const reply = buf.trim();
      return {
        status: 'done',
        reply: reply || `（${this.display_name} 回合已完成，stopReason=${res?.stopReason ?? 'end_turn'}）`,
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      if (turn.cancelled) return { status: 'unknown', message: `${this.display_name} 已被强制停止，副作用无法确认，请先对账。` };
      // 模型账号/鉴权类错误发生在任何工具执行之前：结果是确定的「没做」，直接告诉用户去处理账号
      const provider = classifyProviderError(detail);
      if (provider) return { status: 'rejected', message: `${this.display_name} 没有执行：${provider}（${detail}）` };
      return {
        status: 'unknown',
        message: `${this.display_name} 执行中断，结果不明，请先对账：${detail}`,
      };
    } finally {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (this.inflight.get(threadKey) === turn) this.inflight.delete(threadKey);
      session.updatedAt = Date.now();
      removeListener();
    }
  }

  async runCommand(threadKey: string, name: string, args: string): Promise<CommandOutcome> {
    if (this.options.shadow?.()) return { status: 'rejected', message: 'Shadow 模式已阻止执行器命令。' };
    if (!this.enabled) return { status: 'rejected', message: `${this.display_name} 运行时未启用。` };
    if (name === 'new') {
      if (this.renewing.has(threadKey) || this.startingTurns.has(threadKey) || this.inflight.has(threadKey)) return { status: 'rejected', message: 'ACP 线程已有运行中的回合。' };
      this.renewing.add(threadKey);
      try {
        await this.start();
        const { id: sid } = await this.sessionFor(threadKey, true);
        return { status: 'done', message: `已在 ${this.display_name} 开启新 ACP 会话（${sid.slice(0, 12)}）。` };
      } catch (err) {
        return { status: 'unknown', message: `新建会话失败：${err instanceof Error ? err.message : String(err)}` };
      } finally { this.renewing.delete(threadKey); }
    }
    const matched = this.dynamicCommands.find((c) => c.name === name);
    if (!matched) {
      return { status: 'rejected', message: `${this.display_name} 不支持 /${name}。` };
    }
    const outcome = await this.sendTurn(threadKey, args ? `/${name} ${args}` : `/${name}`);
    if (outcome.status === 'done') return { status: 'done', message: outcome.reply };
    return { status: outcome.status, message: outcome.message };
  }

  /**
   * Fail-closed ACP `initialize` handshake probe using a dedicated short-lived child process
   * with strict timeout and guaranteed teardown.
   */
  async handshake(timeoutMs = 5_000): Promise<AcpHandshakeResult> {
    const started = Date.now();
    const installed = Boolean(Bun.which(this.bin));
    if (!installed) {
      return {
        ok: false,
        runtime_ref: this.runtime_ref,
        state: 'not_installed',
        latency_ms: Date.now() - started,
        error: `Executable not found: ${this.bin}`,
      };
    }
    if (!this.enabled) {
      return {
        ok: false,
        runtime_ref: this.runtime_ref,
        state: 'disabled',
        latency_ms: Date.now() - started,
        error: `Runtime ${this.runtime_ref} is disabled.`,
      };
    }
    if (this.options.shadow?.()) {
      return {
        ok: false,
        runtime_ref: this.runtime_ref,
        state: 'unknown',
        latency_ms: Date.now() - started,
        error: 'Shadow mode active; handshake probe skipped.',
      };
    }

    const probeRpc = new StdioJsonRpcClient({
      jsonrpc2: true,
      exitErrorMessage: (code) => `acp handshake process exited (${code})`,
    });
    try {
      assertSafeLaunchArgs([this.bin, ...this.args]);
      probeRpc.spawn([this.bin, ...this.args], {
        env: pickAllowedEnv(this.spec.env_allowlist),
      });
      const res = await probeRpc.request(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
          clientInfo: { name: 'lares', version: '0.1.0' },
        },
        Math.max(200, Math.min(30_000, Math.floor(timeoutMs))),
      );
      const obj = asObj(res);
      if (!obj || obj.protocolVersion !== 1) {
        return {
          ok: false,
          runtime_ref: this.runtime_ref,
          state: 'error',
          latency_ms: Date.now() - started,
          error: 'Unsupported or missing ACP protocolVersion in initialize response.',
        };
      }
      const agentInfo = asObj(obj.agentInfo);
      const capabilities = asObj(obj.agentCapabilities) ?? asObj(obj.capabilities);
      this.setState('ready', `${this.bin} ACP 握手通过`);
      return {
        ok: true,
        runtime_ref: this.runtime_ref,
        state: 'ready',
        latency_ms: Date.now() - started,
        ...(agentInfo ? { agent_info: agentInfo } : {}),
        ...(capabilities ? { capabilities } : {}),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        runtime_ref: this.runtime_ref,
        state: 'error',
        latency_ms: Date.now() - started,
        error: message,
      };
    } finally {
      try {
        await probeRpc.terminate(500);
      } catch {
        // ignore terminate error
      }
      probeRpc.dispose('acp handshake teardown');
    }
  }

  dispose() {
    this.rpc.dispose('acp runtime disposed');
    this.ready = undefined;
    this.sessions.clear();
  }
}
