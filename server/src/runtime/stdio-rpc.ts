/**
 * Shared stdio NDJSON JSON-RPC transport and allowlist environment filtering
 * for external agent runtime drivers (ACP, Codex app-server, CLI/PTY).
 */
import { scrubEnv, type ScrubEnvOptions } from './env.js';
import type { GatewayWire } from '../gateway/model-gateway.js';

/** A single Run's short-lived gateway capability. The raw token is only ever
 * held in the adapter launch context and is never projected by the runtime registry. */
export type RuntimeGatewayLaunch = {
  token: string;
  token_ref: string;
  base_url: string;
  wire: GatewayWire;
};

export type StdioRpcPending = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
};

export type StdioRpcMessage = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
};

export type StdioJsonRpcOptions = {
  jsonrpc2?: boolean;
  onExit?: (code: number) => void;
  onNotification?: (msg: StdioRpcMessage) => void;
  onServerRequest?: (msg: StdioRpcMessage) => void | Promise<void>;
  exitErrorMessage?: (code: number) => string;
};

/** 兼容旧调用点：委托给 scrubEnv()，secret 类变量即使在白名单里也会被丢弃。 */
export function pickAllowedEnv(
  allowlist: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  opts: Omit<ScrubEnvOptions, 'allowlist'> = {},
): Record<string, string> {
  return scrubEnv(env, { ...opts, allowlist });
}

export class StdioJsonRpcClient {
  private proc?: ReturnType<typeof Bun.spawn>;
  private gen = 0;
  private nextId = 1;
  private pending = new Map<number, StdioRpcPending>();
  private listeners = new Set<(msg: StdioRpcMessage) => void>();

  constructor(private readonly options: StdioJsonRpcOptions = {}) {}

  get isRunning(): boolean {
    return Boolean(this.proc);
  }

  spawn(
    argv: string[],
    opts: { env?: Record<string, string>; cwd?: string } = {},
  ): void {
    const gen = ++this.gen;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore if already exited
      }
      this.proc = undefined;
    }
    const proc = Bun.spawn(argv, {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'ignore',
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.cwd ? { cwd: opts.cwd } : {}),
    });
    this.proc = proc;
    void this.readLoop(proc.stdout as ReadableStream<Uint8Array>, gen);
    void proc.exited.then((code) => {
      if (gen !== this.gen || this.proc !== proc) return;
      this.proc = undefined;
      const errMsg = this.options.exitErrorMessage?.(code) ?? `stdio rpc process exited (${code})`;
      for (const p of this.pending.values()) p.reject(new Error(errMsg));
      this.pending.clear();
      this.options.onExit?.(code);
    });
  }

  addListener(fn: (msg: StdioRpcMessage) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  write(obj: unknown): void {
    const sink = this.proc?.stdin;
    if (!sink || typeof sink === 'number') throw new Error('stdio rpc stdin unavailable');
    sink.write(`${JSON.stringify(obj)}\n`);
    if ('flush' in sink && typeof sink.flush === 'function') {
      sink.flush();
    }
  }

  safeWrite(obj: unknown): void {
    try {
      this.write(obj);
    } catch {
      // Child process may exit while an async inbound request is being answered.
    }
  }

  notify(method: string, params?: unknown): void {
    const base: Record<string, unknown> = this.options.jsonrpc2 ? { jsonrpc: '2.0', method } : { method };
    if (params !== undefined) base.params = params;
    this.write(base);
  }

  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timeout = timeoutMs === undefined ? undefined : setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('stdio RPC timeout: ' + method));
      }, timeoutMs);
      const pending = {
        resolve: (value: unknown) => { clearTimeout(timeout); resolve(value); },
        reject: (error: Error) => { clearTimeout(timeout); reject(error); },
      };
      this.pending.set(id, pending);
      try {
        const payload = this.options.jsonrpc2
          ? { jsonrpc: '2.0', id, method, params }
          : { id, method, params };
        this.write(payload);
      } catch (err) {
        this.pending.delete(id);
        pending.reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  respond(id: number | string | undefined, result: unknown): void {
    this.safeWrite({
      ...(this.options.jsonrpc2 ? { jsonrpc: '2.0' } : {}),
      id,
      result,
    });
  }

  respondError(id: number | string | undefined, code: number, message: string): void {
    this.safeWrite({
      ...(this.options.jsonrpc2 ? { jsonrpc: '2.0' } : {}),
      id,
      error: { code, message },
    });
  }

  /**
   * SIGTERM → 等 graceMs → SIGKILL → 再等 graceMs。
   * 返回 'term'（TERM 后退出）、'kill'（必须 KILL）、'alive'（仍未确认退出）、'none'（没有进程）。
   */
  async terminate(graceMs: number): Promise<'term' | 'kill' | 'alive' | 'none'> {
    const proc = this.proc;
    if (!proc) return 'none';
    const exited = (ms: number) => Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => {
      const t = setTimeout(() => r(false), ms);
      (t as { unref?: () => void }).unref?.();
    })]);
    try { proc.kill('SIGTERM'); } catch { /* already gone */ }
    if (await exited(graceMs)) return 'term';
    try { proc.kill('SIGKILL'); } catch { /* already gone */ }
    return (await exited(graceMs)) ? 'kill' : 'alive';
  }

  get pid(): number | undefined {
    return this.proc?.pid;
  }

  dispose(reason = 'stdio rpc client disposed'): void {
    this.gen++;
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
    try {
      this.proc?.kill();
    } catch {
      // ignore if already exited
    }
    this.proc = undefined;
  }

  private async readLoop(stream: ReadableStream<Uint8Array>, gen: number): Promise<void> {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of stream) {
        if (gen !== this.gen) break;
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: StdioRpcMessage;
          try {
            msg = JSON.parse(line) as StdioRpcMessage;
          } catch {
            continue;
          }
          // Response to our outbound request
          if (msg.id !== undefined && !msg.method) {
            const numId = typeof msg.id === 'number' ? msg.id : Number(msg.id);
            const p = this.pending.get(numId);
            if (!p) continue;
            this.pending.delete(numId);
            if (msg.error) p.reject(new Error(msg.error.message ?? 'stdio rpc error'));
            else p.resolve(msg.result);
            continue;
          }
          // Inbound server request (e.g., ACP session/request_permission)
          if (msg.id !== undefined && msg.method && this.options.onServerRequest) {
            void this.options.onServerRequest(msg);
            continue;
          }
          if (msg.method) {
            this.options.onNotification?.(msg);
            for (const fn of this.listeners) fn(msg);
          }
        }
      }
    } catch {
      // Stream closed or aborted when child process exited or client disposed.
    }
  }
}
