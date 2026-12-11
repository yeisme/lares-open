import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripSecretText } from '../import/secrets.js';
import { LOCAL_REF, type FleetHub } from '../fleet/service.js';
import type { HerdrWorkspaceClient } from './herdr-workspace.js';
import type { RuntimeStepEvent, TurnOutcome } from './registry.js';

/** 镜像标签页都放进这一个 herdr 工作区，不往用户自己的工作区里塞 */
export const ACP_MIRROR_WORKSPACE_LABEL = 'lares 镜像';

export type AcpMirrorOptions = {
  /** 每个线程一份转录文件的目录 */
  dir: string;
  /** herdr 工作区连接；没有或未连上时只写文件，不开标签页 */
  herdr: () => { client: Pick<HerdrWorkspaceClient, 'call'>; connected: boolean } | undefined;
  cwd?: string;
  /**
   * 本机回写入口（如 http://127.0.0.1:28878/v1/acp-mirror/input）。给了就开可交互标签页：
   * 标签页里输入一行即作为同一 Bot 线程的新消息投递；不给则只读 tail。
   */
  inputUrl?: string;
};

export type AcpMirrorBinding = { owner: string; botRef: string; threadKey: string };

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const TTY_SCRIPT = join(import.meta.dir, 'acp-mirror-tty.ts');

/**
 * ACP 线程的 herdr 镜像：结构化事件照常走控制面，另把同一回合写成纯文本转录，
 * 在 herdr「lares 镜像」工作区为每个线程开一个标签页跟随它。
 * 配了 inputUrl 时标签页可交互：输入的一行经本机入口按普通 Bot 消息投递（同样排队、审批、对账），
 * 凭据是每线程一枚令牌，明文只在 0600 的 .token 文件里，内存只存哈希；关掉标签页不影响会话。
 */
export class AcpHerdrMirror {
  private tabs = new Map<string, Promise<string | undefined>>();
  private workspace?: Promise<string | undefined>;
  /** 新建工作区自带的第一个标签页：留给第一个镜像，不留空壳 */
  private spare?: { tab_id: string; pane_id: string };
  /** 令牌哈希 → 绑定的 Bot 线程 */
  private binds = new Map<string, AcpMirrorBinding>();
  private boundThreads = new Set<string>();

  private unsubscribe?: () => void;
  private requestedTabs = new Map<string, string>();

  static fromFleet(hub: FleetHub, owner: string, opts: Omit<AcpMirrorOptions, 'herdr'>): AcpHerdrMirror {
    // Transcripts, token files and the input URL are local to the Hub host.
    const ready = () => {
      const machine = hub.machines(owner).find((m) => m.machine_ref === LOCAL_REF && m.is_local);
      return machine?.state === 'connected' && !!machine.herdr?.available;
    };
    const client = {
      async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        if (!ready()) throw new Error('Local Herdr node is unavailable');
        hub.assertLaunchAllowed(owner);
        const link = hub.testRt(LOCAL_REF)?.link;
        if (link?.state !== 'connected' || link.spec.transport !== 'local') throw new Error('Local node disconnected');
        return link.request<T>('acp.mirror', { method, params });
      },
    };
    let subscribed = true;
    const mirror = new AcpHerdrMirror({ ...opts, herdr: () => ({ client, connected: subscribed && ready() }) });
    let connected = ready();
    const unsubscribe = hub.events.subscribe(({ owner: eventOwner, evt }) => {
      if (eventOwner !== owner && eventOwner !== '*') return;
      if (evt.type === 'thread.updated' && evt.thread?.machine_ref === LOCAL_REF && evt.thread.bot_ref) {
        const key = `bot:${evt.thread.bot_ref}`;
        const label = mirror.requestedTabs.get(key);
        if (label) void mirror.ensureTab(key, label);
      }
      if (evt.machine_ref !== LOCAL_REF || (evt.type !== 'machine.updated' && evt.type !== 'machine.removed')) return;
      const online = ready();
      if (online === connected) return;
      connected = online;
      mirror.workspace = undefined;
      mirror.spare = undefined;
      mirror.tabs.clear();
      if (online) for (const [key, label] of mirror.requestedTabs) void mirror.ensureTab(key, label);
    });
    mirror.unsubscribe = () => { subscribed = false; unsubscribe(); };
    return mirror;
  }

  disconnectFleet(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  constructor(private readonly opts: AcpMirrorOptions) {
    mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
    try {
      // 旧版本建的目录是 0775：令牌文件同目录，收紧到只有本人可读
      chmodSync(opts.dir, 0o700);
    } catch {
      // 只读挂载等：令牌文件本身仍是 0600
    }
    if (opts.inputUrl) this.loadTokens();
  }

  get interactive(): boolean {
    return Boolean(this.opts.inputUrl);
  }

  tokenFileFor(threadKey: string): string {
    return this.fileFor(threadKey).replace(/\.log$/, '.token');
  }

  /** 重启后沿用旧令牌：已开着的标签页不用重开也能继续输入 */
  private loadTokens() {
    let names: string[] = [];
    try {
      names = readdirSync(this.opts.dir).filter((n) => n.endsWith('.token'));
    } catch {
      return;
    }
    for (const name of names) {
      try {
        const rec = JSON.parse(readFileSync(join(this.opts.dir, name), 'utf8')) as Partial<AcpMirrorBinding & { token: string }>;
        if (!rec.token || !rec.owner || !rec.botRef || !rec.threadKey) continue;
        this.binds.set(sha256(rec.token), { owner: rec.owner, botRef: rec.botRef, threadKey: rec.threadKey });
        this.boundThreads.add(rec.threadKey);
      } catch {
        // 坏文件跳过：下次回合会重新签发
      }
    }
  }

  /** 只给 Bot 线程签发；团队线程没有单一投递目标，保持只读 */
  bind(threadKey: string, owner: string | undefined, botRef: string | undefined) {
    if (!this.opts.inputUrl || !owner || !botRef || threadKey !== `bot:${botRef}` || this.boundThreads.has(threadKey)) return;
    const token = randomBytes(24).toString('base64url');
    try {
      writeFileSync(this.tokenFileFor(threadKey), JSON.stringify({ token, owner, botRef, threadKey }), { mode: 0o600 });
    } catch {
      return;
    }
    this.binds.set(sha256(token), { owner, botRef, threadKey });
    this.boundThreads.add(threadKey);
  }

  resolveInput(token: string | null | undefined): AcpMirrorBinding | undefined {
    return token ? this.binds.get(sha256(token)) : undefined;
  }

  /** Revoke a thread's input token and close the interactive mirror tab. */
  async remove(threadKey: string): Promise<void> {
    for (const [hash, binding] of this.binds) {
      if (binding.threadKey === threadKey) this.binds.delete(hash);
    }
    this.requestedTabs.delete(threadKey);
    this.boundThreads.delete(threadKey);
    try {
      unlinkSync(this.tokenFileFor(threadKey));
    } catch {
      // Missing token files are already revoked.
    }
    const tab = this.tabs.get(threadKey);
    this.tabs.delete(threadKey);
    if (!tab) return;
    const tabId = await tab.catch(() => undefined);
    if (!tabId) return;
    const herdr = this.opts.herdr();
    if (herdr?.connected) await herdr.client.call('tab.close', { tab_id: tabId }).catch(() => undefined);
  }

  /** Alias used by lifecycle owners when disposing a thread mirror. */
  revoke(threadKey: string): Promise<void> {
    return this.remove(threadKey);
  }

  async dispose(): Promise<void> {
    const threadKeys = new Set([...this.boundThreads, ...this.tabs.keys()]);
    await Promise.all([...threadKeys].map((threadKey) => this.remove(threadKey)));
    this.tabs.clear();
    this.disconnectFleet();
  }

  private followCommand(threadKey: string): string {
    const log = shellQuote(this.fileFor(threadKey));
    if (!this.opts.inputUrl || !this.boundThreads.has(threadKey)) return `clear; tail -n +1 -F ${log}`;
    return `clear; ${shellQuote(process.execPath)} ${shellQuote(TTY_SCRIPT)} ${log} ${shellQuote(this.tokenFileFor(threadKey))} ${shellQuote(this.opts.inputUrl)}`;
  }

  fileFor(threadKey: string): string {
    return join(this.opts.dir, `${threadKey.replace(/[^A-Za-z0-9_.-]/g, '_')}.log`);
  }

  private write(threadKey: string, text: string) {
    try {
      appendFileSync(this.fileFor(threadKey), stripSecretText(text).text);
    } catch {
      // 镜像是旁路：写不进去不影响回合
    }
  }

  turnStart(threadKey: string, text: string, label: string, meta?: { owner?: string; botRef?: string }) {
    this.bind(threadKey, meta?.owner, meta?.botRef);
    this.write(threadKey, `\n\x1b[1m› 你\x1b[0m  ${new Date().toLocaleTimeString()}\n${text}\n\n\x1b[1m‹ ${label}\x1b[0m\n`);
    this.requestedTabs.set(threadKey, label);
    void this.ensureTab(threadKey, label);
  }

  delta(threadKey: string, chunk: string) {
    this.write(threadKey, chunk);
  }

  step(threadKey: string, step: RuntimeStepEvent) {
    if (step.type === 'thought') return;
    if (step.type === 'plan') {
      const lines = step.entries.map((e) => `  ${e.status === 'completed' ? '☑' : '☐'} ${e.content}`).join('\n');
      this.write(threadKey, `\n\x1b[2m计划\n${lines}\x1b[0m\n`);
      return;
    }
    const status = step.status ? ` [${step.status}]` : '';
    this.write(threadKey, `\n\x1b[2m⚙ ${step.title ?? step.kind ?? step.toolCallId}${status}\x1b[0m\n`);
  }

  turnEnd(threadKey: string, outcome: TurnOutcome) {
    this.write(threadKey, outcome.status === 'done' ? '\n' : `\n\x1b[33m${outcome.message}\x1b[0m\n`);
  }

  private ensureWorkspace(client: Pick<HerdrWorkspaceClient, 'call'>): Promise<string | undefined> {
    this.workspace ??= (async () => {
      const list = await client.call<{ workspaces?: { workspace_id: string; label?: string }[] }>('workspace.list');
      const found = list.workspaces?.find((w) => w.label === ACP_MIRROR_WORKSPACE_LABEL || w.label?.endsWith(` ${ACP_MIRROR_WORKSPACE_LABEL}`));
      if (found) return found.workspace_id;
      const made = await client.call<{ workspace?: { workspace_id?: string } }>('workspace.create', {
        label: ACP_MIRROR_WORKSPACE_LABEL,
        focus: false,
        ...(this.opts.cwd ? { cwd: this.opts.cwd } : {}),
      });
      const id = made.workspace?.workspace_id;
      if (id) {
        const panes = await client.call<{ panes?: { pane_id: string; tab_id?: string }[] }>('pane.list', { workspace_id: id });
        const first = panes.panes?.find((x) => x.tab_id);
        if (first?.tab_id) this.spare = { tab_id: first.tab_id, pane_id: first.pane_id };
      }
      return id;
    })().catch(() => {
      this.workspace = undefined;
      return undefined;
    });
    return this.workspace;
  }

  /** 每个线程只开一次；herdr 不在线时下一回合再试 */
  ensureTab(threadKey: string, label: string): Promise<string | undefined> {
    const herdr = this.opts.herdr();
    if (!herdr?.connected) return Promise.resolve(undefined);
    const existing = this.tabs.get(threadKey);
    if (existing) return existing;
    const { client } = herdr;
    const p = (async () => {
      const workspaceId = await this.ensureWorkspace(client);
      if (!workspaceId) return undefined;
      const plain = label.slice(0, 40);
      const writable = this.interactive && this.boundThreads.has(threadKey);
      const name = writable ? `⌨ ${plain}` : plain;
      // 重启后内存表是空的：同名标签页已在跟随这份转录，直接沿用
      const tabs = await client.call<{ tabs?: { tab_id: string; label?: string }[] }>('tab.list', { workspace_id: workspaceId });
      const same = tabs.tabs?.find((t) => t.label === name);
      if (same) return same.tab_id;
      // 升级到可交互：本工作区里旧的只读同名页由 lares 自己开的，关掉换新
      const legacy = writable ? tabs.tabs?.find((t) => t.label === plain) : undefined;
      if (legacy) await client.call('tab.close', { tab_id: legacy.tab_id }).catch(() => undefined);
      const tail = this.followCommand(threadKey);
      const spare = this.spare;
      if (spare) {
        this.spare = undefined;
        await client.call('tab.rename', { tab_id: spare.tab_id, label: name });
        await client.call('pane.send_input', { pane_id: spare.pane_id, text: tail, keys: ['enter'] });
        return spare.tab_id;
      }
      const made = await client.call<{ tab?: { tab_id?: string } }>('tab.create', {
        workspace_id: workspaceId,
        label: name,
        focus: false,
        ...(this.opts.cwd ? { cwd: this.opts.cwd } : {}),
      });
      const tabId = made.tab?.tab_id;
      if (!tabId) return undefined;
      const panes = await client.call<{ panes?: { pane_id: string; tab_id?: string }[] }>('pane.list', { workspace_id: workspaceId });
      const pane = panes.panes?.find((x) => x.tab_id === tabId);
      if (!pane) return tabId;
      await client.call('pane.send_input', { pane_id: pane.pane_id, text: tail, keys: ['enter'] });
      return tabId;
    })().catch(() => {
      return undefined;
    });
    void p.then((tab) => {
      if (!tab && this.tabs.get(threadKey) === p) this.tabs.delete(threadKey);
    });
    this.tabs.set(threadKey, p);
    return p;
  }
}

export function acpMirrorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PA_ACP_HERDR_MIRROR === '1';
}
