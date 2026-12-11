import { join } from 'node:path';
import type { Hello } from './types.js';

/** lares.node.v1 over child-process stdio (NDJSON). Never goes through a shell. */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;
export const SSH_TARGET_RE = /^[A-Za-z0-9._@:-]+$/;

export type LinkSpec =
  | { transport: 'local'; bin: string; args?: string[] }
  | { transport: 'ssh'; target: string; remoteBin: string; fleetDir: string };

export class NodeError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'NodeError'; }
}

/** Throws a string reason when the target is unusable; ssh config aliases only (no -p / host:port / option-looking values). */
export function sshTargetProblem(target: unknown): string | undefined {
  if (typeof target !== 'string' || target.length === 0 || target.length > 255) return 'ssh_target must be 1-255 characters.';
  if (!SSH_TARGET_RE.test(target)) return 'ssh_target may only contain letters, digits and . _ @ : -';
  if (target.startsWith('-')) return 'ssh_target must not start with "-".';
  const host = target.includes('@') ? target.slice(target.lastIndexOf('@') + 1) : target;
  if (!host || host.startsWith('-')) return 'ssh_target host is empty or invalid.';
  if (/^[^:]*:\d*$/.test(host)) return 'host:port is not allowed; define a Host alias in ssh config instead.';
  return undefined;
}

/** Overridable for non-standard installs (and tests): LARES_SSH_BIN / LARES_SSH_KEYSCAN_BIN. */
export const sshBin = (): string => process.env.LARES_SSH_BIN?.trim() || 'ssh';
export const keyscanBin = (): string => process.env.LARES_SSH_KEYSCAN_BIN?.trim() || 'ssh-keyscan';

export function sshBaseArgs(fleetDir: string): string[] {
  return [
    '-T', '-o', 'BatchMode=yes', '-o', 'PasswordAuthentication=no', '-o', 'StrictHostKeyChecking=yes',
    '-o', `UserKnownHostsFile=${join(fleetDir, 'known_hosts')}`,
    '-o', 'ControlMaster=auto', '-o', `ControlPath=${join(fleetDir, 'cm-%C')}`, '-o', 'ControlPersist=60',
    '-o', 'ServerAliveInterval=15',
  ];
}

export function buildArgv(spec: LinkSpec): string[] {
  if (spec.transport === 'local') return [spec.bin, ...(spec.args ?? ['serve', '--stdio'])];
  const problem = sshTargetProblem(spec.target);
  if (problem) throw new NodeError('invalid_argument', problem);
  return [sshBin(), ...sshBaseArgs(spec.fleetDir), '--', spec.target, spec.remoteBin, 'serve', '--stdio'];
}

export function validateHello(data: unknown): Hello | string {
  const h = data as Partial<Hello> | null;
  if (!h || typeof h !== 'object') return 'hello is not an object';
  if (h.protocol !== 'lares.node.v1') return `unsupported protocol ${String(h.protocol)}`;
  if (typeof h.node_version !== 'string' || !h.node_version) return 'hello.node_version missing';
  if (typeof h.machine_id !== 'string' || !h.machine_id) return 'hello.machine_id missing';
  return {
    ...(h as Hello),
    hostname: typeof h.hostname === 'string' ? h.hostname : '',
    runtimes: Array.isArray(h.runtimes) ? h.runtimes : [],
    capabilities: Array.isArray(h.capabilities) ? h.capabilities : [],
    herdr: h.herdr && typeof h.herdr === 'object' ? h.herdr : { available: false },
    executor: h.executor === 'herdr' || h.executor === 'hybrid' ? h.executor : 'native',
    kind_hint: h.kind_hint ?? 'unknown',
  };
}

export type LinkEvent =
  | { type: 'connected'; hello: Hello }
  | { type: 'disconnected'; reason: string; retry_in_ms?: number }
  | { type: 'incompatible'; reason: string }
  | { type: 'event'; event: string; data: any };

export type LinkOptions = { backoffMs?: [number, number]; helloTimeoutMs?: number; requestTimeoutMs?: number };
type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };

export class NodeLink {
  hello?: Hello;
  state: 'idle' | 'connecting' | 'connected' | 'backoff' | 'stopped' | 'incompatible' = 'idle';
  stderrTail = '';
  private proc?: ReturnType<typeof Bun.spawn>;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private listeners = new Set<(e: LinkEvent) => void>();
  private gen = 0;
  private wake?: () => void;

  constructor(readonly spec: LinkSpec, private readonly opts: LinkOptions = {}) {}

  on(fn: (e: LinkEvent) => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit(e: LinkEvent): void { for (const fn of [...this.listeners]) { try { fn(e); } catch { /* listener bugs must not break the link */ } } }

  /** Starts the supervised connect/reconnect loop (idempotent). */
  start(): void {
    if (this.state !== 'idle' && this.state !== 'stopped' && this.state !== 'incompatible') return;
    this.state = 'connecting';
    const gen = ++this.gen;
    void this.supervise(gen);
  }

  async stop(): Promise<void> {
    this.gen++;
    this.state = 'stopped';
    this.wake?.();
    const proc = this.proc;
    this.failAll(new NodeError('disconnected', 'link stopped'));
    if (proc) { try { proc.kill(); } catch { /* already gone */ } await proc.exited.catch(() => undefined); }
  }

  async restart(): Promise<void> { await this.stop(); this.start(); }

  request<T = any>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.opts.requestTimeoutMs ?? 20_000): Promise<T> {
    const proc = this.proc;
    if (this.state !== 'connected' || !proc?.stdin) return Promise.reject(new NodeError('disconnected', 'node link is not connected'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new NodeError('timeout', `${method} timed out after ${timeoutMs}ms`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        const stdin = proc.stdin as { write(s: string): unknown; flush(): unknown };
        stdin.write(`${JSON.stringify({ t: 'req', id, method, params })}\n`);
        stdin.flush();
      } catch (err) {
        clearTimeout(timer); this.pending.delete(id);
        reject(new NodeError('disconnected', err instanceof Error ? err.message : 'write failed'));
      }
    });
  }

  private failAll(err: Error): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(err); this.pending.delete(id); }
  }

  private async supervise(gen: number): Promise<void> {
    const [min, max] = this.opts.backoffMs ?? [1000, 60_000];
    let attempt = 0;
    while (gen === this.gen) {
      this.state = 'connecting';
      const out = await this.session(gen);
      if (gen !== this.gen) return;
      if (out.incompatible) { this.state = 'incompatible'; this.emit({ type: 'incompatible', reason: out.reason }); return; }
      attempt = out.hadHello ? 0 : attempt + 1;
      const delay = Math.min(max, min * 2 ** Math.max(0, attempt - 1));
      this.state = 'backoff';
      this.emit({ type: 'disconnected', reason: out.reason, retry_in_ms: delay });
      await new Promise<void>((r) => { const t = setTimeout(r, delay); this.wake = () => { clearTimeout(t); r(); }; });
      this.wake = undefined;
    }
  }

  private async session(gen: number): Promise<{ reason: string; hadHello: boolean; incompatible?: boolean }> {
    let argv: string[];
    try { argv = buildArgv(this.spec); } catch (err) { return { reason: err instanceof Error ? err.message : 'bad spec', hadHello: false }; }
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(argv, { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', });
    } catch (err) { return { reason: `spawn_failed: ${err instanceof Error ? err.message : String(err)}`, hadHello: false }; }
    this.proc = proc;
    this.stderrTail = '';
    void (async () => {
      try { for await (const c of proc.stderr as ReadableStream<Uint8Array>) this.stderrTail = (this.stderrTail + new TextDecoder().decode(c)).slice(-2048); } catch { /* ignore */ }
    })();
    let hadHello = false;
    let incompatible = false;
    let reason = 'process_exited';
    const killProc = () => {
      try {
        proc.kill();
      } catch (err) {
        void err;
      }
    };
    const helloTimer = setTimeout(() => { if (!hadHello) { reason = 'hello_timeout'; killProc(); } }, this.opts.helloTimeoutMs ?? 15_000);
    try {
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let frame: any;
          try { frame = JSON.parse(line); } catch { continue; }
          if (frame?.t === 'res' && typeof frame.id === 'number') {
            const p = this.pending.get(frame.id);
            if (!p) continue;
            this.pending.delete(frame.id); clearTimeout(p.timer);
            if (frame.error) p.reject(new NodeError(String(frame.error.code ?? 'internal'), String(frame.error.message ?? 'node error')));
            else p.resolve(frame.result);
          } else if (frame?.t === 'evt') {
            if (frame.event === 'hello') {
              if (hadHello) continue;
              const h = validateHello(frame.data);
              if (typeof h === 'string') { incompatible = true; reason = h; killProc(); break; }
              hadHello = true; clearTimeout(helloTimer);
              if (gen !== this.gen) break;
              this.hello = h; this.state = 'connected';
              this.emit({ type: 'connected', hello: h });
            } else if (hadHello) this.emit({ type: 'event', event: String(frame.event), data: frame.data });
          }
        }
        if (buf.length > MAX_FRAME_BYTES) { reason = 'frame_too_large'; killProc(); break; }
        if (incompatible) break;
      }
    } catch (err) { reason = err instanceof Error ? err.message : 'read_failed'; }
    clearTimeout(helloTimer);
    killProc();
    const code = await proc.exited.catch(() => -1);
    if (this.proc === proc) this.proc = undefined;
    this.failAll(new NodeError('disconnected', 'node link closed'));
    if (reason === 'process_exited') reason = `process_exited code=${code}${this.stderrTail ? ` ${this.stderrTail.trim().slice(-200)}` : ''}`;
    return { reason, hadHello, incompatible };
  }
}
