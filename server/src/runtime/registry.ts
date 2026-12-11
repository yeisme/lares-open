/**
 * assistant.runtime.v1：底层运行时注册表。
 *
 * 每个运行时只投影「能不能用、有哪些斜杠命令」；凭据、提示词与原始协议负载不出这一层。
 * SlashCommand 与 ACP 的 AvailableCommand 同形（name / description / input.hint），
 * 另加 scope 说明命令由谁执行：client 只在客户端生效，control_plane 由控制面执行，runtime 转给运行时。
 */

import { type ProbeOptions, type RuntimeProbe, probeExecutor } from './probe.js';
import type { RuntimeGatewayLaunch } from './stdio-rpc.js';

export const RUNTIME_KINDS = [
  'pa_native',
  'herdr_core',
  'codex',
  'claude_code',
  'opencode',
  'gemini',
  'dsh',
  'acp_custom',
  'cli_custom',
  'fake',
] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];
export const RUNTIME_STATES = ['ready', 'disabled', 'not_installed', 'error', 'unknown'] as const;
export type RuntimeState = (typeof RUNTIME_STATES)[number];
export type RuntimeTransport =
  | 'native_sdk'
  | 'acp_stdio'
  | 'herdr_core'
  | 'cli_pty'
  | 'jsonrpc_stdio'
  | 'http_bridge'
  | 'fake';

export type RuntimeCancelMode = 'graceful' | 'kill_only' | 'none';
export type RuntimeTrustTier = 'T0' | 'T1' | 'T2';
export type RuntimeGatewayWire = 'openai-responses' | 'anthropic-messages' | 'openai-chat';

export type RuntimeCapabilities = {
  chat: boolean;
  streaming: boolean;
  approvals: boolean;
  terminal_mirror: boolean;
  worktree: boolean;
  slash_commands: boolean;
  /** execution-spine §4.2：由 probeExecutor() 按证据填写，驱动自己不写 */
  native_events?: boolean;
  hook_events?: boolean;
  transcript?: boolean;
  gateway_wire?: RuntimeGatewayWire[];
  cancel?: RuntimeCancelMode;
  resume?: boolean;
  /**
   * 适配器是否声明跨进程续接。缺省 false：会话只活在子进程内，退出或重启后下一轮是新会话。
   * 与 resume 同源（executionProfile + AgentAdapterSpec.session_resume），未声明者不得对外声称可续接。
   */
  session_resume?: boolean;
  max_line_bytes?: number;
  trust_tier?: RuntimeTrustTier;
  /** Bot/Team interaction turns use FairQueue through InteractionLane. */
  fair_queue?: boolean;
};

/**
 * 驱动声明的协议事实（不是能力结论）：协议本身能产出哪些事件、能否经网关改写 base URL、
 * 是否有协议级取消。probeExecutor() 再结合安装/启用/供应链证据决定最终能力。
 */
export type RuntimeExecutionProfile = {
  native_events: boolean;
  hook_events: boolean;
  transcript: boolean;
  gateway_wire: RuntimeGatewayWire[];
  protocol_cancel: boolean;
  resume: boolean;
  /** 跨进程续接声明；缺省 false，与 AgentAdapterSpec.session_resume 同义 */
  session_resume?: boolean;
};

export type SlashCommand = {
  name: string;
  description: string;
  input?: { hint: string };
  scope: 'client'|'control_plane'|'runtime';
  runtime_ref?: string;
  danger?: boolean;
};

export type RuntimeItem = {
  schema: 'assistant.runtime.v1';
  runtime_ref: string;
  kind: RuntimeKind;
  display_name: string;
  state: RuntimeState;
  detail?: string;
  transport?: RuntimeTransport;
  capabilities?: RuntimeCapabilities;
  herdr_supported?: boolean;
  available_commands: SlashCommand[];
  /** 能否用于真实模型 Run：gateway_wire 为空 → gateway_unsupported；供应链不过 → 对应错误码 */
  model_runs?: { available: boolean; detail: string };
  version?: string;
  updated_at: string;
};

export type CommandOutcome = {
  status: 'accepted'|'done'|'rejected'|'unknown';
  message: string;
  run_ref?: string;
};

/** 一轮对话的结果：done 带回复正文；unknown 表示进程中断、结果不明，只能对账 */
export type TurnOutcome = { status: 'done'; reply: string } | { status: 'unknown'|'rejected'; message: string };

export type RuntimePermissionRequest = {
  threadKey: string;
  toolName: string;
  summary: string;
  options: { optionId: string; name: string; kind?: string }[];
  owner?: string;
  botRef?: string;
};

export type RuntimeTurnMeta = {
  owner?: string;
  botRef?: string;
  runRef?: string;
  gatewayLaunch?: RuntimeGatewayLaunch;
};

/** ACP session/update 的结构化投影（tool_call / tool_call_update / plan / agent_thought_chunk）。 */
export type RuntimeStepEvent =
  | {
      type: 'tool_call' | 'tool_call_update';
      toolCallId: string;
      title?: string;
      kind?: string;
      /** pending | in_progress | completed | failed（原样透传，未知值也保留） */
      status?: string;
      /** 工具输入/输出的文本摘要，已按长度截断 */
      detail?: string;
      diff?: { path: string; old_text?: string; new_text: string }[];
      locations?: string[];
    }
  | { type: 'plan'; entries: { content: string; status: string; priority?: string }[] }
  | { type: 'thought'; text: string };

export type RuntimeDriverCallbacks = {
  onState?: (item: RuntimeItem) => void;
  onStep?: (threadKey: string, step: RuntimeStepEvent, meta?: RuntimeTurnMeta) => void;
  onDelta?: (threadKey: string, chunk: string, meta?: RuntimeTurnMeta) => void;
  /** 原生执行器消息；控制面必须通过 event-map 后才进入 Event Spine。 */
  onNativeMessage?: (threadKey: string, message: Record<string, unknown>, meta?: RuntimeTurnMeta) => void;
  /** 一回合开始 / 结束（给旁路镜像用，不参与回合结果） */
  onTurnStart?: (threadKey: string, text: string, meta?: RuntimeTurnMeta) => void;
  onTurnEnd?: (threadKey: string, outcome: TurnOutcome, meta?: RuntimeTurnMeta) => void;
  onPermissionRequest?: (
    req: RuntimePermissionRequest,
  ) => Promise<{ decision: 'approved' | 'denied'; optionId?: string; feedback?: string }>;
};

export interface RuntimeDriver {
  readonly runtime_ref: string;
  readonly kind: RuntimeKind;
  readonly display_name: string;
  probe(): RuntimeItem;
  /** 运行时自己的命令；控制面命令另由 ControlPlane 合并 */
  commands(): SlashCommand[];
  /** 只有声明 chat 的运行时才会被分发对话；未实现时消息停在 queued，诚实标注 */
  readonly chat: boolean;
  sendTurn?(threadKey: string, text: string, meta?: RuntimeTurnMeta): Promise<TurnOutcome>;
  runCommand?(threadKey: string, name: string, args: string): Promise<CommandOutcome>;
  onApprovalDecided?(approvalRef: string, decision: 'approved' | 'denied', feedback?: string): void;
  /** 执行器审批请求已接到控制面（onPermissionRequest 已注入）；没有桥时 approvals 一律 false */
  readonly approvalBridge?: boolean;
  /** 协议事实；未实现时所有执行能力为 false / [] / 'none' */
  executionProfile?(): RuntimeExecutionProfile;
  /** 可执行文件名（用于供应链摘要与 --version 探测） */
  executable?(): string | undefined;
  /** 取消某线程正在跑的回合：协议取消 → TERM → KILL；无法确认副作用时返回 unknown */
  cancel?(threadKey: string, reason: RuntimeCancelReason): Promise<'cancelled' | 'unknown'>;
  dispose?(): void;
}

export type RuntimeCancelReason = 'user' | 'budget' | 'kill_switch' | 'lease_lost';

/** 所有线程共有的命令（ACP 常见集合里与控制面相关的部分） */
export const CONTROL_PLANE_COMMANDS: SlashCommand[] = [
  { name: 'help', description: '列出这里能用的命令', scope: 'client' },
  { name: 'clear', description: '清空输入框与本地草稿（不删除记录）', scope: 'client' },
  { name: 'status', description: '查看 Bot、运行时与当前任务的状态', scope: 'control_plane' },
  { name: 'todo', description: '新建一条待办，指派给当前对象', input: { hint: '待办标题' }, scope: 'control_plane' },
  { name: 'goal', description: '新建一个目标', input: { hint: '目标标题' }, scope: 'control_plane' },
  { name: 'dispatch', description: '把一件事派给编队开工', input: { hint: '要做的事' }, scope: 'control_plane' },
  { name: 'artifacts', description: '列出最近的成果', scope: 'control_plane' },
  { name: 'stop', description: '停止当前对象正在跑的任务', scope: 'control_plane' },
  { name: 'stop-all', description: '停止你名下所有正在跑的任务', scope: 'control_plane', danger: true },
];

export class RuntimeRegistry {
  private readonly drivers = new Map<string, RuntimeDriver>();

  constructor(drivers: RuntimeDriver[]) {
    for (const d of drivers) this.drivers.set(d.runtime_ref, d);
  }

  get(ref: string | undefined) {
    return ref ? this.drivers.get(ref) : undefined;
  }

  /** 投影一律经 probeExecutor()：能力按证据给出，不可用的运行时不声称任何能力 */
  list(): RuntimeItem[] {
    return [...this.drivers.values()].map((d) => probeExecutor(d, { fairQueue: true }));
  }

  probe(ref: string, opts: ProbeOptions = { version: true }): RuntimeProbe | undefined {
    const d = this.get(ref);
    return d ? probeExecutor(d, { ...opts, fairQueue: true }) : undefined;
  }

  /** 线程可用命令 = 控制面命令 + 该线程运行时的命令（运行时不可用时不列出，不伪造） */
  commandsFor(runtimeRef: string | undefined): SlashCommand[] {
    const driver = this.get(runtimeRef);
    const own = driver ? probeExecutor(driver).available_commands : [];
    const taken = new Set(CONTROL_PLANE_COMMANDS.map((c) => c.name));
    return [...CONTROL_PLANE_COMMANDS, ...own.filter((c) => !taken.has(c.name))];
  }

  dispose() {
    for (const d of this.drivers.values()) d.dispose?.();
  }
}
