/**
 * fake / claude_code 两类兼容运行时驱动。
 *
 * - fake：只在 HERMES_MODE=fake 时可用，对话沿用控制面的合成回复，命令给出确定的演示结果；
 * - claude_code：只探测是否安装，需要 ACP 适配器才可用，不列命令。
 */
import type { CommandOutcome, RuntimeDriver, RuntimeItem, SlashCommand } from './registry.js';

const now = () => new Date().toISOString();
const item = (
  d: RuntimeDriver,
  state: RuntimeItem['state'],
  detail: string,
  cmds: SlashCommand[],
  transport: RuntimeItem['transport'],
  herdrSupported: boolean,
): RuntimeItem => ({
  schema: 'assistant.runtime.v1',
  runtime_ref: d.runtime_ref,
  kind: d.kind,
  display_name: d.display_name,
  state,
  detail,
  transport,
  capabilities: {
    chat: d.chat,
    streaming: false,
    approvals: false,
    terminal_mirror: false,
    worktree: false,
    slash_commands: cmds.length > 0,
    fair_queue: false,
  },
  herdr_supported: herdrSupported,
  available_commands: state === 'ready' ? cmds : [],
  updated_at: now(),
});

const FAKE_COMMANDS: [string, string, string?][] = [
  ['new', '开一个新话题（不删除旧记录）'],
  ['compact', '把前面的对话压缩成摘要'],
  ['model', '查看或切换模型', '模型名'],
  ['mode', '切换工作模式', 'ask | code | plan'],
  ['plan', '先列计划再动手', '要做的事'],
  ['review', '请 Bot 复查最近的成果'],
  ['init', '为当前对象写一份工作说明'],
];

const FAKE_RESULTS: Record<string, (args: string) => string> = {
  new: () => '（模拟）已开新话题，之前的记录还在。',
  compact: () => '（模拟）已把前面的对话压缩成 3 行摘要。',
  model: (a) => (a ? `（模拟）已切到模型「${a}」。` : '（模拟）可用模型：fake-small、fake-large；当前 fake-small。'),
  mode: (a) => (/^(ask|code|plan)$/.test(a) ? `（模拟）已切到 ${a} 模式。` : '（模拟）模式只能是 ask、code 或 plan。'),
  plan: (a) => `（模拟）计划：1. 弄清「${a || '这件事'}」的范围 2. 找资料 3. 出初稿 4. 等你确认。`,
  review: () => '（模拟）复查完了：最近的成果没有发现明显问题。',
  init: () => '（模拟）已写好工作说明：先确认目标，再动手，结束时只报「本次结束」。',
};

export class FakeRuntime implements RuntimeDriver {
  readonly runtime_ref = 'rt_fake';
  readonly kind = 'fake' as const;
  readonly display_name = '模拟运行时';
  readonly chat = true;
  constructor(private readonly enabled = process.env.HERMES_MODE === 'fake') {}

  probe() {
    return this.enabled
      ? item(this, 'ready', '本地演示：回复与步骤都是合成的', this.commands(), 'fake', false)
      : item(this, 'disabled', '只在 HERMES_MODE=fake 时可用', [], 'fake', false);
  }

  commands(): SlashCommand[] {
    return FAKE_COMMANDS.map(([name, description, hint]) => ({
      name,
      description,
      ...(hint ? { input: { hint } } : {}),
      scope: 'runtime' as const,
      runtime_ref: this.runtime_ref,
    }));
  }

  async runCommand(_thread: string, name: string, args: string): Promise<CommandOutcome> {
    const fn = this.enabled ? FAKE_RESULTS[name] : undefined;
    if (!fn) return { status: 'rejected', message: `模拟运行时不支持 /${name}。` };
    if (name === 'mode' && !/^(ask|code|plan)$/.test(args)) return { status: 'rejected', message: fn(args) };
    return { status: 'done', message: fn(args) };
  }
}

export class ClaudeCodeRuntime implements RuntimeDriver {
  readonly runtime_ref = 'rt_claude_code';
  readonly kind = 'claude_code' as const;
  readonly display_name = 'Claude Code';
  readonly chat = false;

  constructor(
    private readonly bin = process.env.PA_CLAUDE_BIN ?? 'claude',
    private readonly which: (cmd: string) => string | null = (cmd) => Bun.which(cmd),
  ) {}

  executable(): string {
    return this.bin;
  }

  probe() {
    const installed = Boolean(this.which(this.bin));
    if (!installed) {
      return item(this, 'not_installed', `本机没有 ${this.bin} 命令`, [], 'acp_stdio', true);
    }
    if (process.env.PA_RUNTIME_CLAUDE === '0') {
      return item(this, 'disabled', '已通过 PA_RUNTIME_CLAUDE=0 显式关闭', [], 'acp_stdio', true);
    }
    return item(this, 'ready', `已自动发现本机 ${this.bin} CLI`, [], 'acp_stdio', true);
  }

  commands(): SlashCommand[] {
    return [];
  }
}

export type LocalOllamaProbeResult = {
  state: 'ready' | 'unreachable';
  endpoint: string;
  detail: string;
  models_count?: number;
};

/**
 * 探测本机 Ollama 连通性：可达直接返回 `ready`，不可达严格 fail-closed 返回 `unreachable`。
 */
export async function probeLocalOllama(
  endpoint = process.env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434',
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 1500,
): Promise<LocalOllamaProbeResult> {
  const normalized = endpoint.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  (timer as { unref?: () => void }).unref?.();
  try {
    const res = await fetchImpl(`${normalized}/api/tags`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        state: 'unreachable',
        endpoint: normalized,
        detail: `Ollama 探活返回 HTTP ${res.status}`,
      };
    }
    let modelsCount: number | undefined;
    try {
      const data = (await res.json()) as { models?: unknown[] };
      if (Array.isArray(data?.models)) modelsCount = data.models.length;
    } catch {
      // 仅用于补充模型数量，不影响连通性判定
    }
    return {
      state: 'ready',
      endpoint: normalized,
      detail:
        modelsCount !== undefined
          ? `本地 Ollama 已就绪（${modelsCount} 个本地模型）`
          : '本地 Ollama 服务已就绪',
      ...(modelsCount !== undefined ? { models_count: modelsCount } : {}),
    };
  } catch (err) {
    return {
      state: 'unreachable',
      endpoint: normalized,
      detail: `本地 Ollama 不可达：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
