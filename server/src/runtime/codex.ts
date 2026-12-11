/**
 * Codex 运行时：经 `codex app-server`（stdio，换行分隔 JSON-RPC）对接。
 *
 * 只有 PA_RUNTIME_CODEX=1 时才会拉起进程（会消耗模型额度）。协议方法已用
 * `codex app-server generate-json-schema` 核对：initialize → initialized、thread/start、
 * turn/start（input: [{type:'text', text}]）、item/agentMessage/delta、turn/completed、
 * model/list、thread/compact/start。协议里没有的命令不列出。
 *
 * 审批：thread/start 用 approvalPolicy 'on-request'（禁止 never），app-server 发来的
 * `item/…/requestApproval` 服务端请求经 onPermissionRequest 落成控制面 Approval；取消走 turn/interrupt → TERM → KILL。
 */
import { codexApprovalResponse, codexApprovalToPermission, isCodexApprovalMethod } from './approval-bridge.js';
import { escalateCancel } from './cancel.js';
import { assertSafeLaunchArgs } from './launch-guard.js';
import type {
  CommandOutcome,
  RuntimeCancelReason,
  RuntimeDriver,
  RuntimeDriverCallbacks,
  RuntimeTurnMeta,
  RuntimeExecutionProfile,
  RuntimeItem,
  SlashCommand,
  TurnOutcome,
} from './registry.js';
import { SessionProcessPool } from './session-process-pool.js';
import { pickAllowedEnv, StdioJsonRpcClient, type RuntimeGatewayLaunch, type StdioRpcMessage } from './stdio-rpc.js';

/** 审批策略：只允许让执行器发审批请求的取值 */
export const CODEX_APPROVAL_POLICY = 'on-request';

const CODEX_ENV_ALLOWLIST = ['CODEX_HOME', 'XDG_CONFIG_HOME', 'PATH', 'HOME'] as const;

const TURN_TIMEOUT_MS = 180_000;
const now = () => new Date().toISOString();

type CodexScopeHandle = {
  scopeKey: string;
  rpc: StdioJsonRpcClient;
  ready?: Promise<void>;
  /** 控制面线程 → Codex threadId；进程重启后失效 */
  threads: Map<string, string>;
  turnAbortRejectors: Set<(err: Error) => void>;
  dispose(reason?: string): void;
};

export class CodexRuntime implements RuntimeDriver {
  readonly runtime_ref = 'rt_codex';
  readonly kind = 'codex' as const;
  readonly display_name = 'Codex';
  readonly chat = true;
  /** 按 gatewayLaunch.token_ref（缺省 'default'）隔离的 codex app-server 进程池 */
  private readonly pool = new SessionProcessPool<CodexScopeHandle>();
  /** 控制面线程 → 最近使用的 scopeKey（供 /new、/compact 命令定位对应进程） */
  private readonly threadScope = new Map<string, string>();
  /** 正在跑的回合：threadKey → { handle, threadId, turnId, settled, cancelled } */
  private inflight = new Map<
    string,
    { handle: CodexScopeHandle; threadId: string; turnId?: string; settled: Promise<unknown>; cancelled: boolean }
  >();
  private readonly threadMeta = new Map<string, { owner?: string; botRef?: string }>();
  private models: string[] = [];
  private state: RuntimeItem['state'];
  private detail: string;
  private updatedAt = now();

  private readonly enabled: boolean;

  constructor(
    enabled?: boolean,
    private readonly bin = process.env.PA_CODEX_BIN ?? 'codex',
    private readonly onState: (item: RuntimeItem) => void = () => {},
    private readonly onPermissionRequest?: RuntimeDriverCallbacks['onPermissionRequest'],
    private readonly callbacks?: RuntimeDriverCallbacks,
    private readonly shadow?: () => boolean,
  ) {
    const installed = Boolean(Bun.which(this.bin));
    const explicitlyDisabled = enabled === false || (enabled === undefined && process.env.PA_RUNTIME_CODEX === '0');
    this.enabled = explicitlyDisabled ? false : enabled === true ? true : installed;
    this.state = !installed ? 'not_installed' : this.enabled ? 'ready' : 'disabled';
    this.detail = !installed
      ? '本机没有 codex 命令'
      : this.enabled
        ? '已自动发现本机 codex，首次使用时拉起 codex app-server'
        : '已关闭：设置 PA_RUNTIME_CODEX=1 后启用（会消耗模型额度）';
  }

  get approvalBridge(): boolean {
    return Boolean(this.onPermissionRequest);
  }

  executable(): string {
    return this.bin;
  }

  /** app-server：item/* 原生事件；turn/interrupt 协议取消；OPENAI_BASE_URL 可改写到网关 responses wire */
  executionProfile(): RuntimeExecutionProfile {
    return { native_events: true, hook_events: false, transcript: false, gateway_wire: ['openai-responses'], protocol_cancel: true, resume: false, session_resume: false };
  }

  private scopeKeyFor(gatewayLaunch?: RuntimeGatewayLaunch): string {
    return gatewayLaunch?.token_ref ?? 'default';
  }

  private getOrCreateScope(scopeKey: string): CodexScopeHandle {
    const existing = this.pool.get(scopeKey);
    if (existing) return existing;
    const threads = new Map<string, string>();
    const turnAbortRejectors = new Set<(err: Error) => void>();
    const handle: CodexScopeHandle = {
      scopeKey,
      rpc: undefined as unknown as StdioJsonRpcClient,
      threads,
      turnAbortRejectors,
      dispose: (reason = 'Codex scope disposed') => {
        for (const rejectTurn of turnAbortRejectors) {
          rejectTurn(new Error(reason));
        }
        turnAbortRejectors.clear();
        handle.rpc.dispose(reason);
        handle.ready = undefined;
        threads.clear();
      },
    };
    handle.rpc = new StdioJsonRpcClient({
      jsonrpc2: false,
      exitErrorMessage: () => 'codex app-server exited',
      onExit: (code) => {
        handle.ready = undefined;
        threads.clear();
        for (const rejectTurn of turnAbortRejectors) {
          rejectTurn(new Error(`codex app-server exited (${code})`));
        }
        turnAbortRejectors.clear();
        this.setState('error', `codex app-server 已退出（${code}）；下次使用时重新拉起`);
      },
      onServerRequest: (msg) => this.handleServerRequest(handle, msg),
    });
    this.pool.set(scopeKey, handle);
    return handle;
  }

  private threadKeyOf(handle: CodexScopeHandle, threadId: string): string {
    return [...handle.threads.entries()].find(([, id]) => id === threadId)?.[0] ?? threadId;
  }

  private async handleServerRequest(handle: CodexScopeHandle, msg: StdioRpcMessage) {
    const method = msg.method;
    if (!isCodexApprovalMethod(method)) {
      handle.rpc.respondError(msg.id, -32601, `Unsupported method: ${String(method)}`);
      return;
    }
    const params = msg.params ?? {};
    const deny = () => handle.rpc.respond(msg.id, codexApprovalResponse(method, 'denied', params));
    if (!this.onPermissionRequest) return deny();
    const threadKey = this.threadKeyOf(handle, String(params.threadId ?? params.conversationId ?? ''));
    try {
      const res = await this.onPermissionRequest(codexApprovalToPermission(method, params, threadKey));
      handle.rpc.respond(msg.id, codexApprovalResponse(method, res.decision, params));
    } catch {
      deny();
    }
  }

  async cancel(threadKey: string, _reason: RuntimeCancelReason): Promise<'cancelled' | 'unknown'> {
    const turn = this.inflight.get(threadKey);
    if (!turn) return 'cancelled';
    turn.cancelled = true;
    return escalateCancel({
      protocolCancel: turn.turnId
        ? () => void turn.handle.rpc.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }).catch(() => undefined)
        : undefined,
      settled: turn.settled,
      terminate: (ms) => turn.handle.rpc.terminate(ms),
    });
  }

  probe(): RuntimeItem {
    return {
      schema: 'assistant.runtime.v1',
      runtime_ref: this.runtime_ref,
      kind: this.kind,
      display_name: this.display_name,
      state: this.state,
      detail: this.detail,
      transport: 'jsonrpc_stdio',
      capabilities: {
        chat: true,
        streaming: true,
        approvals: true,
        terminal_mirror: true,
        worktree: true,
        slash_commands: true,
      },
      herdr_supported: true,
      available_commands: this.state === 'ready' || this.state === 'unknown' ? this.commands() : [],
      updated_at: this.updatedAt,
    };
  }

  commands(): SlashCommand[] {
    const r = { scope: 'runtime' as const, runtime_ref: this.runtime_ref };
    return [
      { name: 'new', description: 'Codex：开一个新线程（thread/start）', ...r },
      { name: 'model', description: 'Codex：列出可用模型（model/list）', ...r },
      { name: 'compact', description: 'Codex：压缩当前线程上下文（thread/compact/start）', ...r },
    ];
  }

  private setState(state: RuntimeItem['state'], detail: string) {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.updatedAt = now();
    this.onState(this.probe());
  }

  private async start(gatewayLaunch?: RuntimeGatewayLaunch): Promise<CodexScopeHandle> {
    if (!this.enabled) throw new Error('codex runtime disabled');
    const scopeKey = this.scopeKeyFor(gatewayLaunch);
    const handle = this.getOrCreateScope(scopeKey);
    if (handle.ready) {
      await handle.ready;
      return handle;
    }
    handle.ready = (async () => {
      assertSafeLaunchArgs([this.bin, 'app-server', `approvalPolicy=${CODEX_APPROVAL_POLICY}`]);
      handle.rpc.spawn([this.bin, 'app-server'], {
        env: pickAllowedEnv(CODEX_ENV_ALLOWLIST, process.env, gatewayLaunch ? { gateway: gatewayLaunch } : {}),
      });
      await handle.rpc.request('initialize', { clientInfo: { name: 'personal-assistant', version: '0.1.0' } });
      handle.rpc.notify('initialized');
      const list = (await handle.rpc.request('model/list', {})) as { data?: { id?: string }[] };
      this.models = (list.data ?? []).map((m) => m.id ?? '').filter(Boolean);
      this.setState('ready', `codex app-server 已连接 · ${this.models.length} 个模型`);
    })().catch((err: unknown) => {
      handle.ready = undefined;
      this.setState('error', `拉起 codex app-server 失败：${err instanceof Error ? err.message : String(err)}`);
      throw err;
    });
    await handle.ready;
    return handle;
  }

  private async threadFor(
    threadKey: string,
    fresh = false,
    gatewayLaunch?: RuntimeGatewayLaunch,
  ): Promise<{ handle: CodexScopeHandle; threadId: string }> {
    const handle = await this.start(gatewayLaunch);
    this.threadScope.set(threadKey, handle.scopeKey);
    const existing = handle.threads.get(threadKey);
    if (existing && !fresh) return { handle, threadId: existing };
    const res = (await handle.rpc.request('thread/start', {
      ephemeral: true,
      approvalPolicy: CODEX_APPROVAL_POLICY,
      sandbox: 'read-only',
    })) as {
      thread?: { id?: string };
    };
    const id = res.thread?.id;
    if (!id) throw new Error('thread/start returned no thread id');
    handle.threads.set(threadKey, id);
    return { handle, threadId: id };
  }

  async sendTurn(threadKey: string, text: string, meta?: RuntimeTurnMeta): Promise<TurnOutcome> {
    if (this.shadow?.()) {
      this.callbacks?.onNativeMessage?.(threadKey, { shadow: true, runtime_ref: this.runtime_ref }, meta);
      const outcome = { status: 'unknown', message: 'Codex shadow 模式：只观察/映射，不产生外部副作用。' } as const;
      this.callbacks?.onTurnEnd?.(threadKey, outcome, meta);
      return outcome;
    }
    if (meta) this.threadMeta.set(threadKey, meta);
    if (!this.enabled) return { status: 'rejected', message: 'Codex 运行时未启用。' };
    let handle: CodexScopeHandle;
    let threadId: string;
    try {
      const resolved = await this.threadFor(threadKey, false, meta?.gatewayLaunch);
      handle = resolved.handle;
      threadId = resolved.threadId;
    } catch (err) {
      return { status: 'rejected', message: `Codex 不可用：${err instanceof Error ? err.message : String(err)}` };
    }
    let reply = '';
    let removeListener: (() => void) | undefined;
    let rejectOnAbort: ((err: Error) => void) | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let callbackOutcome: TurnOutcome | undefined;
    const finished = new Promise<'done'|'failed'>((resolve, reject) => {
      rejectOnAbort = reject;
      handle.turnAbortRejectors.add(reject);
      removeListener = handle.rpc.addListener((m: StdioRpcMessage) => {
        if (m.params?.threadId !== threadId) return;
        this.callbacks?.onNativeMessage?.(threadKey, m as unknown as Record<string, unknown>, this.threadMeta.get(threadKey));
        if (m.method === 'item/agentMessage/delta') reply += String(m.params.delta ?? '');
        if (m.method === 'turn/completed') {
          const turn = m.params.turn as { status?: string } | undefined;
          resolve(turn?.status === 'failed' ? 'failed' : 'done');
        }
      });
    });
    // Prevent UnhandledRejection if child exits while `turn/start` is still in flight.
    void finished.catch(() => undefined);
    const turn: { handle: CodexScopeHandle; threadId: string; turnId?: string; settled: Promise<unknown>; cancelled: boolean } = {
      handle,
      threadId,
      settled: finished.catch(() => undefined),
      cancelled: false,
    };
    this.inflight.set(threadKey, turn);
    try {
      const started = (await handle.rpc.request('turn/start', { threadId, input: [{ type: 'text', text }] })) as { turn?: { id?: string } } | undefined;
      if (started?.turn?.id) turn.turnId = started.turn.id;
      const timeout = new Promise<'timeout'>((r) => {
        timeoutId = setTimeout(() => r('timeout'), TURN_TIMEOUT_MS);
        (timeoutId as { unref?: () => void }).unref?.();
      });
      const end = await Promise.race([finished, timeout]);
      if (end === 'timeout') return (callbackOutcome = { status: 'unknown', message: 'Codex 本轮超时，结果不明，请对账后再决定。' });
      if (turn.cancelled) return (callbackOutcome = { status: 'rejected', message: 'Codex 本轮已取消。' });
      if (end === 'failed') return (callbackOutcome = { status: 'rejected', message: 'Codex 本轮失败。' });
      return (callbackOutcome = { status: 'done', reply: reply.trim() || '（Codex 本轮没有文字回复）' });
    } catch (err) {
      if (turn.cancelled) return (callbackOutcome = { status: 'unknown', message: 'Codex 已被强制停止，副作用无法确认，请先对账。' });
      // 请求已发出后进程断开：结果不明，不能当失败重试
      return (callbackOutcome = { status: 'unknown', message: `Codex 连接中断：${err instanceof Error ? err.message : String(err)}` });
    } finally {
      if (callbackOutcome) this.callbacks?.onTurnEnd?.(threadKey, callbackOutcome, meta);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (rejectOnAbort) handle.turnAbortRejectors.delete(rejectOnAbort);
      if (this.inflight.get(threadKey) === turn) this.inflight.delete(threadKey);
      removeListener?.();
    }
  }

  async runCommand(threadKey: string, name: string): Promise<CommandOutcome> {
    if (this.shadow?.()) return { status: 'rejected', message: 'Shadow 模式已阻止执行器命令。' };
    if (!this.enabled) return { status: 'rejected', message: 'Codex 运行时未启用。' };
    try {
      if (name === 'new') {
        await this.threadFor(threadKey, true);
        return { status: 'done', message: '已为这个会话开了新的 Codex 线程。' };
      }
      if (name === 'model') {
        await this.start(undefined);
        return { status: 'done', message: this.models.length ? `可用模型：${this.models.join('、')}` : 'Codex 没有返回模型列表。' };
      }
      if (name === 'compact') {
        const scopeKey = this.threadScope.get(threadKey) ?? 'default';
        const handle = this.pool.get(scopeKey);
        const id = handle?.threads.get(threadKey);
        if (!handle || !id) return { status: 'rejected', message: '这个会话还没有 Codex 线程，先发一条消息。' };
        await handle.rpc.request('thread/compact/start', { threadId: id });
        return { status: 'accepted', message: '已请求 Codex 压缩上下文。' };
      }
    } catch (err) {
      return { status: 'unknown', message: `Codex 命令中断：${err instanceof Error ? err.message : String(err)}` };
    }
    return { status: 'rejected', message: `Codex 不支持 /${name}。` };
  }

  dispose() {
    this.pool.disposeAll('Codex runtime disposed');
    this.threadScope.clear();
  }
}
