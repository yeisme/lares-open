import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localNodeBinary } from '../fleet/ssh-manager.js';

/**
 * herdr 工作区管理器（`herdr server`，~/.config/herdr/herdr.sock）的只读观察 + 受控按键客户端。
 *
 * 与 herdr-core（`hc`，JSON-RPC 2.0）不同：这里是 herdr 自己的 socket API，
 * 一行一条 `{id: string, method, params}`，id 必须是字符串。
 * 控制面用它把用户正在用的 herdr 面板（pi / claude / codex …）投影进 Lares，
 * 并给「终端」视图提供真实屏幕与按键。
 */

export type HerdrWorkspaceAgent = {
  pane_id: string;
  terminal_id: string;
  workspace_id: string;
  tab_id?: string;
  agent?: string;
  display_agent?: string;
  agent_status?: string;
  terminal_title_stripped?: string;
  cwd?: string;
  foreground_cwd?: string;
  focused?: boolean;
  state_change_seq?: number;
  revision?: number;
};

export type HerdrWorkspaceInfo = { workspace_id: string; label: string; number?: number; agent_status?: string };

export type HerdrWorkspaceStatus = {
  socket_path?: string;
  connected: boolean;
  version?: string;
  protocol?: number;
  attempt: number;
  last_error?: string;
  last_ok_at?: string;
};

/** 允许经控制面发送的按键：与 web 端 HerdrKeyBar 一致，不放行任意组合键。 */
export const HERDR_ALLOWED_KEYS = new Set(['esc', 'ctrl+c', 'tab', 'up', 'down', 'left', 'right', 'enter']);

export type LocalHerdrProbe = {
  available: boolean;
  socket_detected: boolean;
  protocol: 'herdr_workspace' | 'herdr_core_hc' | 'none';
  socket_path?: string;
  detail: string;
};

export type LocalHubDiagnosis = {
  ready: boolean;
  reason?: string;
  fix_hint?: string;
};

export function resolveHerdrWorkspaceSocket(
  env: Record<string, string | undefined> = process.env,
  exists: (p: string) => boolean = existsSync,
  homeDir: string = homedir(),
): string | undefined {
  const explicit = env.PA_HERDR_WORKSPACE_SOCKET?.trim();
  if (explicit) return explicit;
  // herdr 会把自己的 socket 写进每个面板的 HERDR_SOCKET_PATH；在面板里启动的服务直接沿用
  const inherited = env.HERDR_SOCKET_PATH?.trim();
  if (inherited && exists(inherited)) return inherited;
  const fallback = join(homeDir, '.config', 'herdr', 'herdr.sock');
  return exists(fallback) ? fallback : undefined;
}

/**
 * 统一探测本机 Herdr socket（`~/.config/herdr/herdr.sock`、`HERDR_SOCKET_PATH` 与 `herdr-core` socket）。
 * 只要检测到本机 `herdr.sock` 存在即清晰报告 `available: true` 并允许直接复用。
 */
export function probeLocalHerdr(opts: {
  env?: Record<string, string | undefined>;
  exists?: (p: string) => boolean;
  homeDir?: string;
} = {}): LocalHerdrProbe {
  const env = opts.env ?? process.env;
  const exists = opts.exists ?? existsSync;
  const homeDir = opts.homeDir ?? homedir();

  const workspaceSock = resolveHerdrWorkspaceSocket(env, exists, homeDir);
  if (workspaceSock && exists(workspaceSock)) {
    return {
      available: true,
      socket_detected: true,
      protocol: 'herdr_workspace',
      socket_path: workspaceSock,
      detail: `已检测到本机 Herdr socket（${workspaceSock}），可直接复用现有工作区与终端。`,
    };
  }

  const explicitCore = env.PA_HERDR_CORE_SOCKET?.trim() || env.HERDR_SOCKET?.trim();
  if (explicitCore && exists(explicitCore)) {
    return {
      available: true,
      socket_detected: true,
      protocol: 'herdr_core_hc',
      socket_path: explicitCore,
      detail: `已检测到本机 herdr-core socket（${explicitCore}），可直接复用。`,
    };
  }

  const runtimeDir = env.XDG_RUNTIME_DIR?.trim() || `/run/user/${process.getuid?.() ?? 0}`;
  const hcSocket = join(runtimeDir, 'herdr-core', 'default.sock');
  if (exists(hcSocket)) {
    return {
      available: true,
      socket_detected: true,
      protocol: 'herdr_core_hc',
      socket_path: hcSocket,
      detail: `已检测到本机 herdr-core socket（${hcSocket}），可直接复用。`,
    };
  }

  return {
    available: false,
    socket_detected: false,
    protocol: 'none',
    detail: '未检测到本机 Herdr socket（~/.config/herdr/herdr.sock），如需终端托管请先启动 herdr server。',
  };
}

/**
 * 本机 Hub 就绪度诊断：明确给出 `lares-node` 缺失或 socket 不通的中文原因与修复命令，避免模糊报错。
 */
export function diagnoseLocalHub(opts: {
  nodeBinary?: string | undefined;
  socketReachable?: boolean;
  socketError?: string;
} = {}): LocalHubDiagnosis {
  const bin = 'nodeBinary' in opts ? opts.nodeBinary : localNodeBinary();
  if (!bin) {
    return {
      ready: false,
      reason: '未找到本机 lares-node 二进制文件，本机 Hub 终端与端口转发能力暂不可用。',
      fix_hint: '在仓库根目录执行构建：cd node && ./build.sh（或设置 LARES_NODE_BIN 指向已构建二进制）',
    };
  }
  if (opts.socketReachable === false) {
    return {
      ready: false,
      reason: opts.socketError
        ? `本机 Hub 通信通道不可达：${opts.socketError}`
        : '本机 Hub 通信 socket 不可达，无法建立本地执行通道。',
      fix_hint: '请确认本机控制面或 Herdr 已启动（herdr server），并检查 HERDR_SOCKET_PATH 权限。',
    };
  }
  return { ready: true };
}

export class HerdrWorkspaceClient {
  private seq = 1;
  constructor(readonly socketPath: string, private readonly timeoutMs = 3000) {}

  call<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    return new Promise((resolve, reject) => {
      const sock = createConnection({ path: this.socketPath });
      const id = `lares:${this.seq++}`;
      let buf = '';
      let settled = false;
      const done = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        sock.destroy();
        fn();
      };
      const timer = setTimeout(() => done(() => reject(new Error(`herdr socket timeout (${method})`))), timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      sock.on('error', (err) => done(() => reject(err)));
      sock.on('connect', () => sock.write(`${JSON.stringify({ id, method, params })}\n`));
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let msg: { id?: string; result?: T; error?: { code?: string; message?: string } };
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.id !== id) continue;
          if (msg.error) {
            const err = msg.error;
            done(() => reject(new Error(`${err.code ?? 'herdr_error'}: ${err.message ?? method}`)));
          } else {
            done(() => resolve((msg.result ?? {}) as T));
          }
          return;
        }
      });
    });
  }

  async ping(): Promise<{ version?: string; protocol?: number }> {
    return this.call('ping');
  }

  async listAgents(): Promise<HerdrWorkspaceAgent[]> {
    const r = await this.call<{ agents?: HerdrWorkspaceAgent[] }>('agent.list');
    return Array.isArray(r.agents) ? r.agents : [];
  }

  async listWorkspaces(): Promise<HerdrWorkspaceInfo[]> {
    const r = await this.call<{ workspaces?: HerdrWorkspaceInfo[] }>('workspace.list');
    return Array.isArray(r.workspaces) ? r.workspaces : [];
  }

  async readPane(paneId: string, lines = 60): Promise<{ text: string; truncated: boolean }> {
    const r = await this.call<{ read?: { text?: string; truncated?: boolean } }>('pane.read', { pane_id: paneId, source: 'recent', lines });
    return { text: r.read?.text ?? '', truncated: Boolean(r.read?.truncated) };
  }

  async sendKeys(paneId: string, keys: string[]): Promise<void> {
    const bad = keys.find((k) => !HERDR_ALLOWED_KEYS.has(k));
    if (bad) throw new Error(`key_not_allowed: ${bad}`);
    await this.call('pane.send_keys', { pane_id: paneId, keys });
  }
}
