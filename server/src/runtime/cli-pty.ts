/**
 * CLI/PTY 与包装桥运行时驱动（适用于 dsh 等无 ACP 协议且 Herdr 无法直接接管的 CLI Agent）。
 *
 * - 控制面对话固定为 stdin 行（持久会话）；剥离 ANSI 控制符并按静默窗口收敛回合。
 * - 若同时需要完整交互式终端镜像（screen/keys/resize），可配合 FleetHub + lares-node Hybrid/Native PTY 执行器使用。
 */
import type { AgentAdapterSpec } from './adapters.js';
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
import { escalateCancel } from './cancel.js';
import { assertSafeLaunchArgs } from './launch-guard.js';
import { pickAllowedEnv, type RuntimeGatewayLaunch } from './stdio-rpc.js';

const DEFAULT_IDLE_AFTER_MS = 1500;
const DEFAULT_TURN_TIMEOUT_MS = 120_000;
const now = () => new Date().toISOString();

function stripAnsi(raw: string): string {
  // Strip CSI, OSC, and single-char ESC sequences without leaving control noise
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r/g, '');
}

type ThreadSession = {
  proc: ReturnType<typeof Bun.spawn>;
  buffer: string;
  lastChunkAt: number;
  exited: boolean;
  exitCode: number | null;
  gatewayTokenRef?: string;
  onChunk?: (text: string) => void;
};

export class CliPtyRuntime implements RuntimeDriver {
  readonly runtime_ref: string;
  readonly kind: AgentAdapterSpec['kind'];
  readonly display_name: string;
  readonly chat = true;

  private sessions = new Map<string, ThreadSession>();
  private state: RuntimeItem['state'];
  private detail: string;
  private updatedAt = now();

  constructor(
    private readonly spec: AgentAdapterSpec,
    private readonly options: {
      enabled?: boolean;
      bin?: string;
      args?: string[];
      idleAfterMs?: number;
      turnTimeoutMs?: number;
      callbacks?: RuntimeDriverCallbacks;
      /** Dynamic rollout guard; shadow adapters never spawn or write stdin. */
      shadow?: () => boolean;
    } = {},
  ) {
    this.runtime_ref = spec.runtime_ref;
    this.kind = spec.kind;
    this.display_name = spec.display_name;
    const enabled = options.enabled ?? process.env[spec.enable_env] === '1';
    const bin = options.bin ?? spec.command;
    const installed = Boolean(Bun.which(bin));
    this.state = !installed ? 'not_installed' : enabled ? 'unknown' : 'disabled';
    this.detail = !installed
      ? `本机没有 ${bin} 命令`
      : enabled
        ? `CLI/PTY 桥已启用，首次使用时拉起 ${bin}`
        : `默认关闭：设置 ${spec.enable_env}=1 后启用`;
  }

  private get enabled(): boolean {
    return this.options.enabled ?? process.env[this.spec.enable_env] === '1';
  }

  private get bin(): string {
    return this.options.bin ?? this.spec.command;
  }

  private get args(): string[] {
    return this.options.args ?? this.spec.args;
  }

  executable(): string {
    return this.bin;
  }

  /** CLI/PTY：只有屏幕文本，没有结构化事件，也没有协议级取消（只能 TERM → KILL） */
  executionProfile(): RuntimeExecutionProfile {
    return { native_events: false, hook_events: false, transcript: false, gateway_wire: [...(this.spec.gateway_wire ?? [])], protocol_cancel: false, resume: false, session_resume: this.spec.session_resume === true };
  }

  async cancel(threadKey: string, _reason: RuntimeCancelReason): Promise<'cancelled' | 'unknown'> {
    const sess = this.sessions.get(threadKey);
    if (!sess || sess.exited) return 'cancelled';
    const proc = sess.proc;
    return escalateCancel({
      settled: proc.exited,
      terminate: async (ms) => {
        const exited = (wait: number) => Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => {
          const t = setTimeout(() => r(false), wait);
          (t as { unref?: () => void }).unref?.();
        })]);
        try { proc.kill('SIGTERM'); } catch { /* gone */ }
        if (await exited(ms)) return 'term';
        try { proc.kill('SIGKILL'); } catch { /* gone */ }
        return (await exited(ms)) ? 'kill' : 'alive';
      },
    });
  }

  probe(): RuntimeItem {
    const installed = Boolean(Bun.which(this.bin));
    if (!installed && this.state !== 'error') {
      this.state = 'not_installed';
      this.detail = `本机没有 ${this.bin} 命令`;
    } else if (installed && !this.enabled && this.state !== 'ready') {
      this.state = 'disabled';
      this.detail = `默认关闭：设置 ${this.spec.enable_env}=1 后启用`;
    } else if (installed && this.enabled && this.state === 'disabled') {
      this.state = 'unknown';
      this.detail = `CLI/PTY 桥已启用，首次使用时拉起 ${this.bin}`;
    }

    return {
      schema: 'assistant.runtime.v1',
      runtime_ref: this.runtime_ref,
      kind: this.kind,
      display_name: this.display_name,
      state: this.state,
      detail: this.detail,
      transport: 'cli_pty',
      capabilities: this.spec.capabilities,
      herdr_supported: this.spec.herdr_compatible,
      available_commands: this.state === 'ready' || this.state === 'unknown' ? this.commands() : [],
      updated_at: this.updatedAt,
    };
  }

  commands(): SlashCommand[] {
    return [
      {
        name: 'new',
        description: `${this.display_name}：重置当前 CLI 会话进程`,
        scope: 'runtime',
        runtime_ref: this.runtime_ref,
      },
    ];
  }

  private setState(state: RuntimeItem['state'], detail: string) {
    if (state === this.state && detail === this.detail) return;
    this.state = state;
    this.detail = detail;
    this.updatedAt = now();
    this.options.callbacks?.onState?.(this.probe());
  }

  private ensureSession(threadKey: string, gatewayLaunch?: RuntimeGatewayLaunch): ThreadSession {
    const existing = this.sessions.get(threadKey);
    if (existing && !existing.exited && existing.gatewayTokenRef === gatewayLaunch?.token_ref) return existing;
    if (existing && !existing.exited) {
      try { existing.proc.kill(); } catch { /* already exited */ }
      this.sessions.delete(threadKey);
    }

    assertSafeLaunchArgs([this.bin, ...this.args]);
    const proc = Bun.spawn([this.bin, ...this.args], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: pickAllowedEnv(this.spec.env_allowlist, process.env, gatewayLaunch ? { gateway: gatewayLaunch } : {}),
    });

    const sess: ThreadSession = {
      proc,
      buffer: '',
      lastChunkAt: Date.now(),
      exited: false,
      exitCode: null,
      gatewayTokenRef: gatewayLaunch?.token_ref,
    };
    this.sessions.set(threadKey, sess);
    this.setState('ready', `${this.bin} CLI/PTY 会话已连接`);

    const pump = async (stream: ReadableStream<Uint8Array> | number | undefined) => {
      if (!stream || typeof stream === 'number') return;
      const decoder = new TextDecoder();
      try {
        for await (const chunk of stream) {
          const text = stripAnsi(decoder.decode(chunk, { stream: true }));
          if (!text) continue;
          sess.buffer += text;
          sess.lastChunkAt = Date.now();
          sess.onChunk?.(text);
        }
      } catch (err) {
        void err;
      }
    };

    void pump(proc.stdout);
    void pump(proc.stderr);
    void proc.exited.then((code) => {
      sess.exited = true;
      sess.exitCode = code;
      if (this.sessions.get(threadKey) === sess) {
        this.sessions.delete(threadKey);
      }
      if (code !== 0) {
        this.setState('error', `${this.bin} 进程退出（${code}）；下次使用时重新拉起`);
      }
    });

    return sess;
  }

  async sendTurn(threadKey: string, text: string, meta?: RuntimeTurnMeta): Promise<TurnOutcome> {
    if (this.options.shadow?.()) {
      this.options.callbacks?.onNativeMessage?.(threadKey, { shadow: true, runtime_ref: this.runtime_ref }, meta);
      return { status: 'unknown', message: `${this.display_name} shadow 模式：只观察/映射，不产生外部副作用。` };
    }
    if (!this.enabled) return { status: 'rejected', message: `${this.display_name} 运行时未启用。` };
    if (!Bun.which(this.bin)) {
      return { status: 'rejected', message: `本机未找到 ${this.bin} 命令。` };
    }

    let sess: ThreadSession;
    try {
      sess = this.ensureSession(threadKey, meta?.gatewayLaunch);
    } catch (err) {
      return {
        status: 'unknown',
        message: `拉起 ${this.display_name} 失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const stdin = sess.proc.stdin;
    if (!stdin || typeof stdin === 'number') {
      return { status: 'unknown', message: `${this.display_name} 标准输入不可用，请先对账。` };
    }

    sess.buffer = '';
    sess.lastChunkAt = Date.now();
    sess.onChunk = (chunk) => this.options.callbacks?.onDelta?.(threadKey, chunk, meta);

    try {
      stdin.write(`${text.replace(/\r?\n$/, '')}\n`);
    } catch (err) {
      sess.onChunk = undefined;
      return {
        status: 'unknown',
        message: `向 ${this.display_name} 写入失败，结果不明：${err instanceof Error ? err.message : String(err)}`,
      };
    }

    const idleAfterMs = this.options.idleAfterMs ?? this.spec.idle_after_ms ?? DEFAULT_IDLE_AFTER_MS;
    const timeoutMs = this.options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
    const startedAt = Date.now();

    return new Promise<TurnOutcome>((resolve) => {
      const timer = setInterval(() => {
        const nowMs = Date.now();
        if (sess.exited) {
          clearInterval(timer);
          sess.onChunk = undefined;
          const out = sess.buffer.trim();
          if (sess.exitCode === 0 && out) {
            resolve({ status: 'done', reply: out });
          } else {
            resolve({
              status: 'unknown',
              message: `${this.display_name} 会话在回合中退出（code=${sess.exitCode ?? 'unknown'}），请先对账。`,
            });
          }
          return;
        }
        if (sess.buffer.length > 0 && nowMs - sess.lastChunkAt >= idleAfterMs) {
          clearInterval(timer);
          sess.onChunk = undefined;
          resolve({ status: 'done', reply: sess.buffer.trim() });
          return;
        }
        if (nowMs - startedAt >= timeoutMs) {
          clearInterval(timer);
          sess.onChunk = undefined;
          resolve({
            status: 'unknown',
            message: `${this.display_name} 回合等待超时（结果不明，请对账）。`,
          });
        }
      }, 40);
      (timer as { unref?: () => void }).unref?.();
    });
  }

  async runCommand(threadKey: string, name: string): Promise<CommandOutcome> {
    if (this.options.shadow?.()) return { status: 'rejected', message: 'Shadow 模式已阻止执行器命令。' };
    if (!this.enabled) return { status: 'rejected', message: `${this.display_name} 运行时未启用。` };
    if (name === 'new') {
      const old = this.sessions.get(threadKey);
      if (old) {
        try {
          old.proc.kill();
        } catch (err) {
          void err;
        }
        this.sessions.delete(threadKey);
      }
      return { status: 'done', message: `已重置 ${this.display_name} 会话，下次对话将重新拉起。` };
    }
    return { status: 'rejected', message: `${this.display_name} 不支持 /${name}。` };
  }

  dispose() {
    for (const sess of this.sessions.values()) {
      try {
        sess.proc.kill();
      } catch (err) {
        void err;
      }
    }
    this.sessions.clear();
  }
}
