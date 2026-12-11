/**
 * assistant.herdr_core.v1：Herdr Core (`hc`) 全量生态运行时与协议桥接。
 *
 * 设计要点：
 * 1. 支持受控 Herdr Templates（pa-lead / pa-researcher / pa-implementer / pa-reviewer / pa-verifier）；
 * 2. 支持父子终端委托树（--parent）、运行中动态引导（steer / hc send）、子任务等待（wait self|children_any|children_all）与标签同步（hc label）；
 * 3. 接收 OSC 7501 状态（working / blocked / done / idle / error）、turn 递增、labels 变更与 missed 快照重置；
 * 4. 严格故障隔离：Herdr Socket 不可达或断开只标记 observability_disconnected，绝不将 ProductRun 标为 failed 或盲目重派；
 *    进程在 settled 前非正常丢失标记为 unknown（遵循 hc --keep 不自动重跑原命令原则），只允许走控制面 reconcile。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  diagnoseLocalHub,
  probeLocalHerdr,
  type LocalHerdrProbe,
  type LocalHubDiagnosis,
} from './herdr-workspace.js';
export { diagnoseLocalHub, probeLocalHerdr, type LocalHerdrProbe, type LocalHubDiagnosis };
import type { CommandOutcome, RuntimeDriver, RuntimeItem, SlashCommand, TurnOutcome } from './registry.js';

export type HerdrOscState = 'working' | 'blocked' | 'done' | 'idle' | 'error';
export type HerdrObservabilityState = 'connected' | 'observability_disconnected' | 'events_lost';

export type HerdrTemplateItem = {
  schema: 'assistant.herdr_template.v1';
  name: string;
  description: string;
  command: string;
  ready: 'osc7501' | 'quiet';
  submit: string;
  stop: string;
  role: 'lead' | 'researcher' | 'implementer' | 'reviewer' | 'verifier';
  prompt_preview: string;
};

export type HerdrTerminalRecord = {
  terminal_id: string;
  name?: string;
  parent_terminal_id?: string;
  template_name?: string;
  cwd?: string;
  machine_ref: string;
  state: 'live' | 'lost' | 'finished';
  osc_state: HerdrOscState;
  turn_seq: number;
  labels: Record<string, string>;
  last_output_summary?: string;
  pane_id?: string;
  workspace_id?: string;
  completion_seq?: number;
  agent_status?: HerdrOscState | 'unknown';
  updated_at: string;
};

export type HerdrLifecycleEvent = {
  seq: number;
  type: 'created' | 'status' | 'turn' | 'labels' | 'lost' | 'restarted' | 'finished' | 'removed' | 'missed';
  terminal_id?: string;
  pane_ref?: string;
  workspace_ref?: string;
  agent_ref?: string;
  session_ref?: string;
  osc_state?: HerdrOscState;
  turn_seq?: number;
  labels?: Record<string, string>;
  message?: string;
  reason?: string;
  terminals_snapshot?: HerdrTerminalRecord[];
};

export type HerdrSpawnInput = {
  name?: string;
  template_name: string;
  task_brief: string;
  cwd?: string;
  parent_terminal_id?: string;
  keep?: boolean;
  labels?: Record<string, string>;
  /** Fleet machine; defaults to 'local'. */
  machine_ref?: string;
};

export type HerdrWaitMode = 'self' | 'children_any' | 'children_all';

export interface HerdrCoreClient {
  readonly mode: 'fake' | 'cli';
  isConnected(): boolean;
  listTemplates(): HerdrTemplateItem[];
  spawnTerminal(input: HerdrSpawnInput): Promise<
    | { ok: true; terminal: HerdrTerminalRecord }
    | { ok: false; reason: 'observability_disconnected' | 'spawn_failed'; detail: string }
  >;
  sendToTerminal(
    terminalId: string,
    text: string,
    options?: { force?: boolean; onlyIf?: 'idle' | 'working' },
  ): Promise<{ ok: boolean; turn_seq?: number; detail: string }>;
  setLabels(terminalId: string, labels: Record<string, string | null>): Promise<{ ok: boolean; labels?: Record<string, string> }>;
  interruptTerminal(terminalId: string): Promise<{ ok: boolean; status: 'stopped' | 'unknown' }>;
  waitTerminal(
    terminalId: string,
    mode: HerdrWaitMode,
  ): Promise<{
    settled: boolean;
    terminal_id: string;
    osc_state: HerdrOscState;
    turn_seq: number;
    children: { terminal_id: string; osc_state: HerdrOscState; turn_seq: number }[];
    summary: string;
  }>;
  getTerminal(terminalId: string): HerdrTerminalRecord | undefined;
  listTerminals(): HerdrTerminalRecord[];
  dispose?(): void;
  /** Refresh the authoritative terminal snapshot when supported by the client. */
  refresh?(): Promise<void>;
}

const now = () => new Date().toISOString();

export const DEFAULT_HERDR_TEMPLATES: HerdrTemplateItem[] = [
  {
    schema: 'assistant.herdr_template.v1',
    name: 'pa-lead',
    description: 'Read-and-coordinate team lead. Splits tasks into subagents and synthesizes evidence.',
    command: 'pi',
    ready: 'quiet',
    submit: 'enter',
    stop: 'ctrl+c',
    role: 'lead',
    prompt_preview: 'You are the Personal Assistant Team Lead agent running in Herdr Core.',
  },
  {
    schema: 'assistant.herdr_template.v1',
    name: 'pa-researcher',
    description: 'Read-only researcher subagent. Inspects sources and notes without mutating files.',
    command: 'pi',
    ready: 'quiet',
    submit: 'enter',
    stop: 'ctrl+c',
    role: 'researcher',
    prompt_preview: 'You are a read-only Researcher subagent in Herdr Core.',
  },
  {
    schema: 'assistant.herdr_template.v1',
    name: 'pa-implementer',
    description: 'Worktree-isolated implementer subagent. Modifies files only inside its leased worktree.',
    command: 'pi',
    ready: 'quiet',
    submit: 'enter',
    stop: 'ctrl+c',
    role: 'implementer',
    prompt_preview: 'You are a worktree-isolated Implementer subagent in Herdr Core.',
  },
  {
    schema: 'assistant.herdr_template.v1',
    name: 'pa-reviewer',
    description: 'Independent read-only code and artifact reviewer subagent.',
    command: 'pi',
    ready: 'quiet',
    submit: 'enter',
    stop: 'ctrl+c',
    role: 'reviewer',
    prompt_preview: 'You are an independent Reviewer subagent in Herdr Core.',
  },
  {
    schema: 'assistant.herdr_template.v1',
    name: 'pa-verifier',
    description: 'Verification subagent. Executes focused non-race checks and reports evidence.',
    command: 'pi',
    ready: 'quiet',
    submit: 'enter',
    stop: 'ctrl+c',
    role: 'verifier',
    prompt_preview: 'You are a Verifier subagent in Herdr Core.',
  },
];

export function parseHerdrTemplateFile(name: string, raw: string): HerdrTemplateItem | undefined {
  const lines = raw.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return undefined;
  let endIdx = -1;
  const meta: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
    const colon = lines[i].indexOf(':');
    if (colon > 0) {
      const k = lines[i].slice(0, colon).trim();
      const v = lines[i].slice(colon + 1).trim();
      if (k) meta[k] = v;
    }
  }
  if (endIdx < 0 || !meta.command) return undefined;
  const body = lines.slice(endIdx + 1).join('\n').trim();
  const roleMap: Record<string, HerdrTemplateItem['role']> = {
    'pa-lead': 'lead',
    'pa-researcher': 'researcher',
    'pa-implementer': 'implementer',
    'pa-reviewer': 'reviewer',
    'pa-verifier': 'verifier',
  };
  return {
    schema: 'assistant.herdr_template.v1',
    name,
    description: meta.description || 'Herdr agent template',
    command: meta.command,
    ready: meta.ready === 'quiet' ? 'quiet' : 'osc7501',
    submit: meta.submit || 'enter',
    stop: meta.stop || 'ctrl+c',
    role: roleMap[name] ?? (name.includes('review') ? 'reviewer' : name.includes('impl') ? 'implementer' : name.includes('lead') ? 'lead' : 'researcher'),
    prompt_preview: body.slice(0, 160),
  };
}

export function loadControlledHerdrTemplates(customDir?: string): HerdrTemplateItem[] {
  const dir = customDir ?? resolve(import.meta.dir, '../../scripts/herdr-templates');
  if (!existsSync(dir)) return [...DEFAULT_HERDR_TEMPLATES];
  const byName = new Map<string, HerdrTemplateItem>(DEFAULT_HERDR_TEMPLATES.map((t) => [t.name, t]));
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith('.md')) continue;
      const name = file.slice(0, -3);
      const parsed = parseHerdrTemplateFile(name, readFileSync(join(dir, file), 'utf8'));
      if (parsed) byName.set(name, parsed);
    }
  } catch {
    // fallback to built-in defaults
  }
  return [...byName.values()];
}

export function defaultTemplateForRole(role: string): string {
  switch (role) {
    case 'lead':
      return 'pa-lead';
    case 'implementer':
      return 'pa-implementer';
    case 'reviewer':
      return 'pa-reviewer';
    case 'verifier':
      return 'pa-verifier';
    default:
      return 'pa-researcher';
  }
}

export class FakeHerdrCoreClient implements HerdrCoreClient {
  readonly mode = 'fake' as const;
  connected = true;
  private nextNum = 1;
  private terminals = new Map<string, HerdrTerminalRecord>();
  private templates: HerdrTemplateItem[];

  constructor(templatesDir?: string) {
    this.templates = loadControlledHerdrTemplates(templatesDir);
  }

  isConnected(): boolean {
    return this.connected;
  }

  async refresh(): Promise<void> {
    // The fake client is already an in-memory authoritative snapshot.
  }

  listTemplates(): HerdrTemplateItem[] {
    return [...this.templates];
  }

  async spawnTerminal(input: HerdrSpawnInput) {
    if (!this.connected) {
      return {
        ok: false as const,
        reason: 'observability_disconnected' as const,
        detail: 'Herdr Core socket is disconnected; observability is degraded.',
      };
    }
    const terminal_id = `t${this.nextNum++}`;
    const record: HerdrTerminalRecord = {
      terminal_id,
      ...(input.name ? { name: input.name } : {}),
      ...(input.parent_terminal_id ? { parent_terminal_id: input.parent_terminal_id } : {}),
      template_name: input.template_name,
      ...(input.cwd ? { cwd: input.cwd } : {}),
      // Lares Fleet: with herdr 0.9.5 the real terminal path goes through lares-node (src/fleet); this client stays the fake/CLI bridge.
      machine_ref: input.machine_ref ?? 'local',
      state: 'live',
      osc_state: 'working',
      turn_seq: 1,
      labels: { ...(input.labels ?? {}) },
      last_output_summary: `[${input.template_name}] started: ${input.task_brief.slice(0, 100)}`,
      updated_at: now(),
    };
    this.terminals.set(terminal_id, record);
    return { ok: true as const, terminal: { ...record, labels: { ...record.labels } } };
  }

  async sendToTerminal(
    terminalId: string,
    text: string,
    options?: { force?: boolean; onlyIf?: 'idle' | 'working' },
  ): Promise<{ ok: boolean; turn_seq?: number; detail: string }> {
    if (!this.connected) {
      return { ok: false, detail: 'Herdr Core socket disconnected.' };
    }
    const term = this.terminals.get(terminalId);
    if (!term || term.state !== 'live') {
      return { ok: false, detail: `Terminal ${terminalId} is not live.` };
    }
    if (term.osc_state === 'blocked' && !options?.force) {
      return { ok: false, detail: `Terminal ${terminalId} is blocked; pass force to answer dialog or steer.` };
    }
    if (options?.onlyIf && term.osc_state !== options.onlyIf) {
      return { ok: false, detail: `Terminal ${terminalId} state is ${term.osc_state}, expected ${options.onlyIf}.` };
    }
    term.turn_seq += 1;
    term.osc_state = 'working';
    // 新一轮输入自动清理旧的 settled 标记（对齐 herdr-t3 / T3 Code 行为）
    delete term.labels.settled;
    term.last_output_summary = `steered (#${term.turn_seq}): ${text.slice(0, 100)}`;
    term.updated_at = now();
    return { ok: true, turn_seq: term.turn_seq, detail: `Delivered to ${terminalId} (turn ${term.turn_seq}).` };
  }

  async setLabels(terminalId: string, labels: Record<string, string | null>): Promise<{ ok: boolean; labels?: Record<string, string> }> {
    if (!this.connected) return { ok: false };
    const term = this.terminals.get(terminalId);
    if (!term) return { ok: false };
    for (const [k, v] of Object.entries(labels)) {
      if (v === null || v === '') delete term.labels[k];
      else term.labels[k] = v;
    }
    term.updated_at = now();
    return { ok: true, labels: { ...term.labels } };
  }

  async interruptTerminal(terminalId: string): Promise<{ ok: boolean; status: 'stopped' | 'unknown' }> {
    if (!this.connected) return { ok: false, status: 'unknown' };
    const term = this.terminals.get(terminalId);
    if (!term) return { ok: false, status: 'unknown' };
    term.state = 'finished';
    term.osc_state = 'idle';
    term.updated_at = now();
    // 默认连带停止未声明 outlive-parent 的子终端
    for (const child of this.terminals.values()) {
      if (child.parent_terminal_id === terminalId && child.state === 'live') {
        child.state = 'finished';
        child.osc_state = 'idle';
        child.updated_at = now();
      }
    }
    return { ok: true, status: 'stopped' };
  }

  async waitTerminal(terminalId: string, mode: HerdrWaitMode) {
    const term = this.terminals.get(terminalId);
    const children = [...this.terminals.values()]
      .filter((t) => t.parent_terminal_id === terminalId)
      .map((c) => ({ terminal_id: c.terminal_id, osc_state: c.osc_state, turn_seq: c.turn_seq }));
    if (!term) {
      return {
        settled: false,
        terminal_id: terminalId,
        osc_state: 'idle' as HerdrOscState,
        turn_seq: 0,
        children,
        summary: `Terminal ${terminalId} not found.`,
      };
    }
    let settled = false;
    if (mode === 'self') {
      settled = term.osc_state !== 'working';
    } else if (mode === 'children_all') {
      settled = children.every((c) => c.osc_state !== 'working');
    } else {
      settled = term.osc_state !== 'working' || children.some((c) => c.osc_state !== 'working');
    }
    return {
      settled,
      terminal_id: term.terminal_id,
      osc_state: term.osc_state,
      turn_seq: term.turn_seq,
      children,
      summary: settled
        ? `Wait (${mode}) converged for ${terminalId}.`
        : `Wait (${mode}) checked in: ${terminalId} or children still working.`,
    };
  }

  getTerminal(terminalId: string): HerdrTerminalRecord | undefined {
    const t = this.terminals.get(terminalId);
    return t ? { ...t, labels: { ...t.labels } } : undefined;
  }

  listTerminals(): HerdrTerminalRecord[] {
    return [...this.terminals.values()].map((t) => ({ ...t, labels: { ...t.labels } }));
  }

  /** 测试与模拟辅助：模拟 hc 快照中终端消失。 */
  removeTerminal(terminalId: string): boolean {
    return this.terminals.delete(terminalId);
  }

  /** 测试与模拟辅助：推进终端状态 */
  setTerminalOscState(terminalId: string, oscState: HerdrOscState, advanceTurn = false) {
    const t = this.terminals.get(terminalId);
    if (!t) return undefined;
    t.osc_state = oscState;
    if (advanceTurn) t.turn_seq += 1;
    t.updated_at = now();
    return t;
  }
}

export function resolveHerdrSocketPath(): string {
  const explicit = process.env.PA_HERDR_CORE_SOCKET?.trim() || process.env.HERDR_SOCKET?.trim();
  if (explicit) return explicit;
  // herdr 工作区管理器会给每个面板注入 HERDR_SOCKET_PATH（指向 ~/.config/herdr/herdr.sock，协议不同）。
  // 在面板里启动的服务会继承它，只有显式 HERDR_PROTOCOL=legacy 时才沿用，否则 hc 客户端会拿错 socket。
  const inherited = process.env.HERDR_SOCKET_PATH?.trim();
  if (inherited && process.env.HERDR_PROTOCOL === 'legacy') return inherited;
  // herdr-core (`hc`) 的真实 socket 在 XDG runtime dir；`~/.config/herdr/herdr.sock`
  // 属于 herdr 工作区管理器（OpenRPC 不同），只能作为最后的兼容回退。
  const runtimeDir = process.env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`;
  const hcSocket = join(runtimeDir, 'herdr-core', 'default.sock');
  if (existsSync(hcSocket)) return hcSocket;
  return join(homedir(), '.config', 'herdr', 'herdr.sock');
}

/**
 * 真实 Herdr Core (`hc`) OpenRPC 客户端。
 *
 * hc 0.1.x 的 socket 协议是 JSON-RPC 2.0（一行一条消息），方法名与
 * `assistant.herdr_core.v1` 的语义不同，必须显式映射：
 *   spawn     -> terminal.run (+ terminal.send 任务简述)
 *   send      -> terminal.send
 *   interrupt -> terminal.kill
 *   setLabels -> terminal.label
 *   observe   -> terminal.list / terminal.get
 * OSC 7501 记录原样从 hc 读取（status.state ∈ idle|working|done|blocked|error），
 * 控制面据此推进 turn 与 observability；socket 断开只降级为 observability_disconnected。
 */
export class HcHerdrCoreClient implements HerdrCoreClient {
  readonly mode = 'cli' as const;
  private readonly socketPath: string;
  private readonly templates: HerdrTemplateItem[];
  private readonly cache = new Map<string, HerdrTerminalRecord>();
  private readonly timeoutMs: number;
  private readonly refreshMs: number;
  private readonly refreshTimer: ReturnType<typeof setInterval>;
  private connected = false;
  private lastRefreshAt = 0;
  private refreshInFlight?: Promise<void>;
  private disposed = false;
  private seq = 1;

  constructor(options: { socketPath?: string; templatesDir?: string; timeoutMs?: number; refreshMs?: number } = {}) {
    this.socketPath = options.socketPath ?? resolveHerdrSocketPath();
    this.templates = loadControlledHerdrTemplates(options.templatesDir);
    this.timeoutMs = options.timeoutMs ?? 5000;
    const configuredRefreshMs = options.refreshMs ?? Number(process.env.PA_HERDR_REFRESH_MS ?? 15_000);
    this.refreshMs = Number.isFinite(configuredRefreshMs) && configuredRefreshMs > 0 ? configuredRefreshMs : 15_000;
    this.refreshTimer = setInterval(() => void this.refresh(), this.refreshMs);
    (this.refreshTimer as { unref?: () => void }).unref?.();
    // Probe once at startup; isConnected() remains false until this real probe succeeds.
    void this.refresh();
  }

  isConnected(): boolean {
    return !this.disposed && this.connected && Date.now() - this.lastRefreshAt <= this.refreshMs;
  }

  /** Stop the periodic probe. The socket client can then be discarded safely. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.refreshTimer);
    this.connected = false;
  }

  listTemplates(): HerdrTemplateItem[] {
    return this.templates;
  }

  getTerminal(terminalId: string): HerdrTerminalRecord | undefined {
    const t = this.cache.get(terminalId);
    return t ? { ...t, labels: { ...t.labels } } : undefined;
  }

  listTerminals(): HerdrTerminalRecord[] {
    return [...this.cache.values()].map((t) => ({ ...t, labels: { ...t.labels } }));
  }

  /** 从 hc 重新拉一次终端快照（只读）；失败只标记断连，不动 turn。 */
  async refresh(): Promise<void> {
    if (this.disposed) return;
    if (this.refreshInFlight) return this.refreshInFlight;
    this.refreshInFlight = (async () => {
      try {
        const res = await this.call('terminal.list', {});
        const terminals = Array.isArray(res.terminals) ? (res.terminals as Record<string, unknown>[]) : [];
        const seen = new Set<string>();
        for (const raw of terminals) {
          const terminal = this.remember(raw);
          if (terminal) seen.add(terminal.terminal_id);
        }
        // A successful snapshot is authoritative. Remove cache entries no longer
        // reported by hc; retaining them would turn stale memory into evidence.
        for (const terminalId of this.cache.keys()) {
          if (!seen.has(terminalId)) this.cache.delete(terminalId);
        }
        this.connected = true;
        this.lastRefreshAt = Date.now();
      } catch {
        this.connected = false;
        this.lastRefreshAt = 0;
      } finally {
        this.refreshInFlight = undefined;
      }
    })();
    return this.refreshInFlight;
  }

  private remember(raw: Record<string, unknown>, fallback: Partial<HerdrTerminalRecord> = {}): HerdrTerminalRecord | undefined {
    const id = String(raw.address ?? fallback.terminal_id ?? '');
    if (!id) return undefined;
    const prev = this.cache.get(id);
    const status = raw.status && typeof raw.status === 'object' ? (raw.status as { state?: unknown }).state : undefined;
    const osc =
      typeof status === 'string' && ['working', 'blocked', 'done', 'idle', 'error'].includes(status)
        ? (status as HerdrOscState)
        : undefined;
    const rawState = String(raw.state ?? 'live');
    const parent = prev?.parent_terminal_id ?? fallback.parent_terminal_id ?? (raw.parent as string | null | undefined);
    const record: HerdrTerminalRecord = {
      terminal_id: id,
      name: String(raw.name ?? prev?.name ?? fallback.name ?? id),
      template_name: String(fallback.template_name ?? prev?.template_name ?? 'pa-lead'),
      cwd: typeof raw.cwd === 'string' ? raw.cwd : (prev?.cwd ?? fallback.cwd ?? process.cwd()),
      machine_ref: prev?.machine_ref ?? fallback.machine_ref ?? 'local',
      ...(parent ? { parent_terminal_id: String(parent) } : {}),
      osc_state: osc ?? (rawState === 'live' ? (prev?.osc_state ?? 'working') : 'idle'),
      state: rawState === 'live' ? 'live' : rawState === 'finished' ? 'finished' : 'lost',
      turn_seq: typeof raw.turn === 'number' ? raw.turn : (prev?.turn_seq ?? 0),
      labels: { ...(prev?.labels ?? {}), ...(fallback.labels ?? {}), ...((raw.labels as Record<string, string>) ?? {}) },
      updated_at: now(),
    };
    this.cache.set(id, record);
    return record;
  }

  private call(method: string, params: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<Record<string, unknown>> {
    return new Promise((resolveCall, rejectCall) => {
      const sock = createConnection({ path: this.socketPath });
      const reqId = this.seq++;
      let buf = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.connected = false;
        sock.destroy();
        rejectCall(new Error(`herdr-core socket timeout (${method})`));
      }, timeoutMs);
      (timer as { unref?: () => void }).unref?.();

      const finishErr = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.connected = false;
        sock.destroy();
        rejectCall(err);
      };

      sock.on('error', (err) => finishErr(err instanceof Error ? err : new Error(String(err))));
      sock.on('connect', () => {
        this.connected = true;
        sock.write(`${JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params })}\n`);
      });
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: { id?: number; result?: Record<string, unknown>; error?: { code?: number | string; message?: string; data?: unknown } };
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.id !== reqId) continue;
          settled = true;
          clearTimeout(timer);
          sock.end();
          if (msg.error) {
            const kind = (msg.error.data as { kind?: string } | undefined)?.kind;
            rejectCall(new Error(kind ? `${msg.error.message ?? 'herdr-core error'} (${kind})` : (msg.error.message ?? String(msg.error.code ?? 'herdr-core rpc error'))));
          } else {
            resolveCall(msg.result ?? {});
          }
          return;
        }
      });
    });
  }

  async spawnTerminal(
    input: HerdrSpawnInput,
  ): Promise<
    | { ok: true; terminal: HerdrTerminalRecord }
    | { ok: false; reason: 'observability_disconnected' | 'spawn_failed'; detail: string }
  > {
    const agentName = input.name || `pa-${this.seq}`;
    const template = this.templates.find((t) => t.name === input.template_name);
    // 受控模板自带 command（例如 pi）；HERDR_AGENT_CMD 可覆盖。没有命令就开一台裸 shell。
    const argv = splitCommand(process.env.HERDR_AGENT_CMD?.trim() || template?.command || '');
    try {
      const run = await this.call('terminal.run', {
        argv,
        cwd: input.cwd ?? process.cwd(),
        name: agentName,
        keep: input.keep ?? true,
        ...(input.parent_terminal_id ? { parent: input.parent_terminal_id } : {}),
        labels: { ...(input.labels ?? {}), 'pa.template': input.template_name },
      });
      const record = this.remember(run, {
        terminal_id: String(run.address ?? agentName),
        name: agentName,
        template_name: input.template_name,
        ...(input.cwd ? { cwd: input.cwd } : {}),
        ...(input.parent_terminal_id ? { parent_terminal_id: input.parent_terminal_id } : {}),
        labels: { ...(input.labels ?? {}) },
      });
      if (!record) {
        return { ok: false, reason: 'spawn_failed', detail: 'herdr-core terminal.run returned no address.' };
      }
      if (input.task_brief && argv.length > 0 && process.env.HERDR_SEND_BRIEF === '1') {
        // 默认不自动打字：把任意 brief 打进终端等于执行一段文本（裸 shell 会当命令跑，
        // 真实 agent 会消耗模型额度）。只有显式 HERDR_SEND_BRIEF=1 才自动投递。
        await this.call('terminal.send', { terminal: record.terminal_id, text: input.task_brief }).catch(() => undefined);
      }
      return { ok: true, terminal: { ...record, labels: { ...record.labels } } };
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Herdr Core socket disconnected.';
      const disconnected = !this.isConnected() || /timeout|ECONN|ENOENT|socket/i.test(detail);
      return { ok: false, reason: disconnected ? 'observability_disconnected' : 'spawn_failed', detail };
    }
  }

  async sendToTerminal(
    terminalId: string,
    text: string,
    options?: { force?: boolean; onlyIf?: 'idle' | 'working' },
  ): Promise<{ ok: boolean; turn_seq?: number; detail: string }> {
    try {
      const res = await this.call('terminal.send', {
        terminal: terminalId,
        text,
        ...(options?.force ? { force: true } : {}),
        ...(options?.onlyIf ? { if: options.onlyIf } : {}),
      });
      const cached = this.cache.get(terminalId);
      const turn = typeof res.turn === 'number' ? res.turn : (cached?.turn_seq ?? 0) + 1;
      if (cached) {
        cached.turn_seq = turn;
        cached.osc_state = 'working';
        delete cached.labels.settled;
        cached.updated_at = now();
      }
      return { ok: true, turn_seq: turn, detail: `Delivered to ${terminalId} (hc turn ${turn}).` };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : 'Herdr Core socket disconnected.' };
    }
  }

  async setLabels(
    terminalId: string,
    labels: Record<string, string | null>,
  ): Promise<{ ok: boolean; labels?: Record<string, string> }> {
    try {
      // hc 用 `key=` 删除一个 label，null 要转成空串。
      const wire: Record<string, string> = {};
      for (const [k, v] of Object.entries(labels)) wire[k] = v === null ? '' : v;
      const res = await this.call('terminal.label', { terminal: terminalId, labels: wire });
      const record = this.remember(res, { terminal_id: terminalId });
      return { ok: true, labels: record ? { ...record.labels } : undefined };
    } catch {
      return { ok: false };
    }
  }

  async interruptTerminal(terminalId: string): Promise<{ ok: boolean; status: 'stopped' | 'unknown' }> {
    try {
      const res = await this.call('terminal.kill', { terminal: terminalId });
      this.remember(res, { terminal_id: terminalId });
      return { ok: true, status: 'stopped' };
    } catch {
      return { ok: false, status: 'unknown' };
    }
  }

  async waitTerminal(terminalId: string, mode: HerdrWaitMode) {
    const fallbackChildren = () =>
      [...this.cache.values()]
        .filter((t) => t.parent_terminal_id === terminalId)
        .map((c) => ({ terminal_id: c.terminal_id, osc_state: c.osc_state, turn_seq: c.turn_seq }));
    try {
      const res = await this.call(
        'terminal.wait',
        {
          terminal: terminalId,
          ...(mode === 'children_any' ? { children: 'any' } : mode === 'children_all' ? { children: 'all' } : {}),
        },
        120_000,
      );
      const record = this.remember(res, { terminal_id: terminalId });
      return {
        settled: record ? record.osc_state !== 'working' : false,
        terminal_id: terminalId,
        osc_state: record?.osc_state ?? ('idle' as HerdrOscState),
        turn_seq: record?.turn_seq ?? 0,
        children: fallbackChildren(),
        summary: `Wait (${mode}) resolved by herdr-core for ${terminalId}.`,
      };
    } catch {
      const term = this.cache.get(terminalId);
      return {
        settled: term ? term.osc_state !== 'working' : false,
        terminal_id: terminalId,
        osc_state: term?.osc_state ?? ('idle' as HerdrOscState),
        turn_seq: term?.turn_seq ?? 0,
        children: fallbackChildren(),
        summary: `Wait (${mode}) timed out; observability degraded for ${terminalId}.`,
      };
    }
  }
}

function splitCommand(command: string): string[] {
  return command
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export class HerdrCoreRuntime implements RuntimeDriver {
  readonly runtime_ref = 'rt_herdr_core';
  readonly kind = 'herdr_core' as const;
  readonly display_name = 'Herdr';
  readonly chat = true;

  constructor(
    public readonly client: HerdrCoreClient = new FakeHerdrCoreClient(),
    private readonly enabled = process.env.PA_RUNTIME_HERDR?.trim().toLowerCase() !== 'false',
  ) {}

  probe(): RuntimeItem {
    const connected = this.enabled && this.client.isConnected();
    const localProbe = !connected && this.enabled ? probeLocalHerdr() : undefined;
    const state: RuntimeItem['state'] = !this.enabled
      ? 'disabled'
      : connected
        ? 'ready'
        : 'error';
    const templates = this.client.listTemplates().length;
    const detail = !this.enabled
      ? 'Herdr Core 运行时已禁用'
      : connected
        ? `Herdr socket 已就绪 · ${templates} 个受控角色模板`
        : localProbe?.socket_detected
          ? `检测到本机 Herdr socket（${localProbe.socket_path}），等待握手复用；当前保持故障隔离`
          : 'herdr-core socket 连接断开（observability_disconnected），已启用故障隔离';
    return {
      schema: 'assistant.runtime.v1',
      runtime_ref: this.runtime_ref,
      kind: this.kind,
      display_name: this.display_name,
      state,
      detail,
      transport: 'herdr_core',
      capabilities: {
        chat: connected,
        streaming: false,
        approvals: false,
        terminal_mirror: connected,
        worktree: false,
        slash_commands: connected,
      },
      herdr_supported: true,
      available_commands: state === 'ready' ? this.commands() : [],
      updated_at: now(),
    };
  }

  commands(): SlashCommand[] {
    const r = { scope: 'runtime' as const, runtime_ref: this.runtime_ref };
    return [
      { name: 'new', description: 'Herdr：在当前 Space 开一个新 Agent 终端', ...r },
      { name: 'attach', description: 'Herdr：获取终端接管命令', ...r },
      { name: 'steer', description: 'Herdr：向正在运行的终端提交引导指令', input: { hint: '引导内容' }, ...r },
      { name: 'wait', description: 'Herdr：检查终端及其子任务的收敛状态', ...r },
      { name: 'worktree', description: 'Herdr：为当前会话分配独立 Git Worktree', input: { hint: '分支名' }, ...r },
      { name: 'checkpoint', description: 'Herdr：捕获当前 Worktree 的无污染 Git Checkpoint', ...r },
      { name: 'settle', description: 'Herdr-T3：将当前对象标记为已处理（Settle）并归档出 Inbox', ...r },
      { name: 'snooze', description: 'Herdr-T3：将当前对象推迟提醒（Snooze）', input: { hint: '分钟数，如 30' }, ...r },
    ];
  }

  async cancel(threadKey: string): Promise<'cancelled' | 'unknown'> {
    if (!this.enabled || !this.client.isConnected()) return 'unknown';
    const terminal = this.client.listTerminals().find((t) => t.labels.pa_thread === threadKey && t.state === 'live');
    if (!terminal) return 'unknown';
    return (await this.client.interruptTerminal(terminal.terminal_id)).status === 'stopped' ? 'cancelled' : 'unknown';
  }

  async sendTurn(threadKey: string, text: string): Promise<TurnOutcome> {
    if (this.enabled) await this.client.refresh?.();
    if (!this.enabled || !this.client.isConnected()) {
      return { status: 'unknown', message: 'Herdr Core 连接不可用，无法确认回合结果，请先对账。' };
    }
    const existing = this.client.listTerminals().find((t) => t.labels.pa_thread === threadKey && t.state === 'live');
    if (existing) {
      const sent = await this.client.sendToTerminal(existing.terminal_id, text, { force: true });
      if (!sent.ok) return { status: 'unknown', message: sent.detail };
      return {
        status: 'done',
        reply: `[Herdr ${existing.terminal_id}] 已提交任务。`,
      };
    }
    const spawned = await this.client.spawnTerminal({
      template_name: 'pa-lead',
      task_brief: text,
      keep: true,
      labels: { pa_thread: threadKey },
    });
    if (!spawned.ok) {
      return { status: 'unknown', message: spawned.detail };
    }
    return {
      status: 'done',
      reply: `[Herdr ${spawned.terminal.terminal_id} · pa-lead] 已在持久终端提交任务。`,
    };
  }

  async runCommand(threadKey: string, name: string, args: string): Promise<CommandOutcome> {
    if (!this.enabled) return { status: 'rejected', message: 'Herdr Core 运行时未启用。' };
    if (!this.client.isConnected()) {
      return { status: 'unknown', message: 'Herdr Core socket 断开（observability_disconnected），请恢复后重试。' };
    }
    const term = this.client.listTerminals().find((t) => t.labels.pa_thread === threadKey && t.state === 'live');
    switch (name) {
      case 'new': {
        const spawned = await this.client.spawnTerminal({
          template_name: 'pa-lead',
          task_brief: args || '开启新会话',
          keep: true,
          labels: { pa_thread: threadKey },
        });
        if (!spawned.ok) return { status: 'unknown', message: spawned.detail };
        return { status: 'done', message: `已在 Herdr Core 启动新终端 ${spawned.terminal.terminal_id}（模板 pa-lead）。` };
      }
      case 'attach': {
        if (!term) return { status: 'rejected', message: '当前线程没有 Herdr 终端。' };
        if (term.pane_id) return { status: 'done', message: 'herdr pane focus ' + term.pane_id };
        const target = term.terminal_id;
        return { status: 'done', message: `在本地终端执行以接管会话（Ctrl+\\ 脱离）：hc attach ${target}` };
      }
      case 'steer': {
        if (!args.trim()) return { status: 'rejected', message: '/steer 需要提供引导文本。' };
        if (!term) return { status: 'rejected', message: '当前线程尚无活跃的 Herdr 终端。' };
        const res = await this.client.sendToTerminal(term.terminal_id, args.trim(), { force: true });
        return res.ok
          ? { status: 'done', message: `已向终端 ${term.terminal_id} 发送引导（turn #${res.turn_seq}）。` }
          : { status: 'rejected', message: res.detail };
      }
      case 'wait': {
        if (!term) return { status: 'done', message: '当前线程没有正在运行的 Herdr 终端。' };
        const waited = await this.client.waitTerminal(term.terminal_id, 'children_all');
        return { status: waited.settled ? 'done' : 'unknown', message: waited.summary };
      }
      default:
        return { status: 'rejected', message: `Herdr Core 不直接处理 /${name}。` };
    }
  }
}
