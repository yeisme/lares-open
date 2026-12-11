/**
 * 声明式 Agent 适配器目录（assistant.runtime_adapter.v1）。
 *
 * 统一描述外部 Agent 的传输协议、命令模板、环境白名单（仅名不落值）、
 * 是否可由 Herdr Core 直接管理，以及提示词投递方式。
 */
import type { RuntimeCapabilities, RuntimeGatewayWire, RuntimeKind, RuntimeTransport } from './registry.js';

/** 实际会被读取的投递方式：ACP JSON-RPC，或 CLI 持久会话的 stdin 行。 */
export type PromptDeliveryMode = 'rpc' | 'stdin_line';

export type AgentAdapterSpec = {
  schema: 'assistant.runtime_adapter.v1';
  adapter_ref: string;
  runtime_ref: string;
  kind: RuntimeKind;
  display_name: string;
  transport: RuntimeTransport;
  command: string;
  args: string[];
  env_allowlist: string[];
  herdr_compatible: boolean;
  prompt_delivery: PromptDeliveryMode;
  /**
   * 是否声明跨进程续接。缺省（falsy）= 不支持：会话上下文只活在子进程内，
   * 进程退出、崩溃或控制面重启后下一轮是新会话。只有显式为 true 的适配器才可对外声称 resume。
   */
  session_resume?: boolean;
  enable_env: string;
  /** 协议声明的能力上限；最终能力由 probeExecutor() 结合安装 / 启用 / 审批桥证据得出 */
  capabilities: RuntimeCapabilities;
  /** 能经 ModelGateway 改写 base URL 的线协议；为空时不能用于真实模型 Run（gateway_unsupported） */
  gateway_wire?: RuntimeGatewayWire[];
  /** 可选：如 dsh 若配置了 ACP 包装脚本，可自动升级为 acp_stdio */
  acp_bridge_env?: string;
  /** CLI/PTY 模式下的静默收敛阈值（毫秒） */
  idle_after_ms?: number;
};

export type RedactedAdapterView = Omit<AgentAdapterSpec, 'env_allowlist'> & {
  env_allowlist_count: number;
  enabled: boolean;
  bin_found: boolean;
};

export function resolveAdapterCommand(spec: AgentAdapterSpec, env: NodeJS.ProcessEnv = process.env): {
  transport: RuntimeTransport;
  command: string;
  args: string[];
  capabilities: RuntimeCapabilities;
} {
  const acpCapabilities = {
    ...spec.capabilities,
    // A bridge provides the ACP protocol features even when the base CLI does not.
    approvals: true,
    slash_commands: true,
  };
  if (spec.acp_bridge_env) {
    const bridge = env[spec.acp_bridge_env]?.trim();
    if (bridge === '1' || bridge?.toLowerCase() === 'true') {
      // 约定：=1 表示直接使用 `<command> --profile acp`（dsh 原生 ACP stdio）
      return { transport: 'acp_stdio', command: spec.command, args: ['--profile', 'acp'], capabilities: acpCapabilities };
    }
    if (bridge) {
      const parts = bridge.split(/\s+/).filter(Boolean);
      if (parts.length > 0) {
        return {
          transport: 'acp_stdio',
          command: parts[0]!,
          args: parts.slice(1),
          capabilities: acpCapabilities,
        };
      }
    }
  }
  return {
    transport: spec.transport,
    command: spec.command,
    args: spec.args,
    capabilities: spec.capabilities,
  };
}

export function buildBuiltinAdapterSpecs(env: NodeJS.ProcessEnv = process.env): AgentAdapterSpec[] {
  const claudeBin = env.PA_CLAUDE_ACP_BIN?.trim() || 'claude-agent-acp';
  const opencodeBin = env.PA_OPENCODE_BIN?.trim() || 'opencode';
  const geminiBin = env.PA_GEMINI_BIN?.trim() || 'gemini';
  const dshBin = env.PA_DSH_BIN?.trim() || 'dsh';

  const specs: AgentAdapterSpec[] = [
    {
      schema: 'assistant.runtime_adapter.v1',
      adapter_ref: 'adp_claude_code_acp',
      runtime_ref: 'rt_claude_code',
      kind: 'claude_code',
      display_name: 'Claude Code (ACP)',
      transport: 'acp_stdio',
      command: claudeBin,
      args: [],
      env_allowlist: ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'PATH', 'HOME'],
      herdr_compatible: true,
      prompt_delivery: 'rpc',
      session_resume: false,
      enable_env: 'PA_RUNTIME_CLAUDE',
      gateway_wire: ['anthropic-messages'],
      capabilities: {
        chat: true,
        streaming: true,
        approvals: true,
        terminal_mirror: true,
        worktree: true,
        slash_commands: true,
      },
    },
    {
      schema: 'assistant.runtime_adapter.v1',
      adapter_ref: 'adp_opencode_acp',
      runtime_ref: 'rt_opencode',
      kind: 'opencode',
      display_name: 'OpenCode (ACP)',
      transport: 'acp_stdio',
      command: opencodeBin,
      args: ['acp'],
      env_allowlist: ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'PATH', 'HOME'],
      herdr_compatible: true,
      prompt_delivery: 'rpc',
      session_resume: false,
      enable_env: 'PA_RUNTIME_OPENCODE',
      gateway_wire: ['openai-chat', 'anthropic-messages'],
      capabilities: {
        chat: true,
        streaming: true,
        approvals: true,
        terminal_mirror: true,
        worktree: true,
        slash_commands: true,
      },
    },
    {
      schema: 'assistant.runtime_adapter.v1',
      adapter_ref: 'adp_gemini_acp',
      runtime_ref: 'rt_gemini',
      kind: 'gemini',
      display_name: 'Gemini CLI (ACP)',
      transport: 'acp_stdio',
      command: geminiBin,
      args: ['--experimental-acp'],
      env_allowlist: ['GEMINI_CLI_HOME', 'XDG_CONFIG_HOME', 'PATH', 'HOME'],
      herdr_compatible: true,
      prompt_delivery: 'rpc',
      session_resume: false,
      enable_env: 'PA_RUNTIME_GEMINI',
      capabilities: {
        chat: true,
        streaming: true,
        approvals: true,
        terminal_mirror: true,
        worktree: true,
        slash_commands: true,
      },
    },
    {
      schema: 'assistant.runtime_adapter.v1',
      adapter_ref: 'adp_dsh_pty',
      runtime_ref: 'rt_dsh',
      kind: 'dsh',
      display_name: 'DSH Agent',
      transport: 'cli_pty',
      command: dshBin,
      args: [],
      env_allowlist: ['PATH', 'HOME', 'DSH_HOME', 'DSH_CONFIG'],
      herdr_compatible: false,
      prompt_delivery: 'stdin_line',
      session_resume: false,
      enable_env: 'PA_RUNTIME_DSH',
      acp_bridge_env: 'PA_DSH_ACP_BRIDGE',
      idle_after_ms: 1500,
      capabilities: {
        chat: true,
        streaming: true,
        approvals: false,
        terminal_mirror: true,
        worktree: true,
        slash_commands: false,
      },
    },
  ];

  // Optional custom ACP / CLI adapters via PA_CUSTOM_ADAPTERS_JSON (array of partial specs).
  // They are executable commands, so require an explicit opt-in even when configured.
  const rawCustom = env.PA_CUSTOM_ADAPTERS_JSON?.trim();
  let parsedCustom: unknown;
  if (rawCustom) {
    try {
      parsedCustom = JSON.parse(rawCustom);
    } catch {
      // Ignore malformed custom adapter JSON to avoid blocking runtime startup.
    }
  }
  if (Array.isArray(parsedCustom) && env.PA_CUSTOM_ADAPTERS_ALLOW !== '1') {
    console.warn('PA_CUSTOM_ADAPTERS_JSON is configured but ignored; set PA_CUSTOM_ADAPTERS_ALLOW=1 to enable custom adapters');
  } else if (Array.isArray(parsedCustom)) {
    for (const item of parsedCustom) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const runtime_ref = typeof r.runtime_ref === 'string' ? r.runtime_ref.trim() : '';
          const command = typeof r.command === 'string' ? r.command.trim() : '';
          if (!runtime_ref || !command) continue;
          const transport: RuntimeTransport = r.transport === 'acp_stdio' ? 'acp_stdio' : 'cli_pty';
          specs.push({
            schema: 'assistant.runtime_adapter.v1',
            adapter_ref: typeof r.adapter_ref === 'string' ? r.adapter_ref : `adp_${runtime_ref}`,
            runtime_ref,
            kind: transport === 'acp_stdio' ? 'acp_custom' : 'cli_custom',
            display_name: typeof r.display_name === 'string' ? r.display_name : runtime_ref,
            transport,
            command,
            args: Array.isArray(r.args) ? r.args.filter((x): x is string => typeof x === 'string') : [],
            env_allowlist: Array.isArray(r.env_allowlist)
              ? r.env_allowlist.filter((x): x is string => typeof x === 'string')
              : ['PATH', 'HOME'],
            herdr_compatible: Boolean(r.herdr_compatible),
            prompt_delivery: transport === 'acp_stdio' ? 'rpc' : 'stdin_line',
            session_resume: r.session_resume === true,
            enable_env: typeof r.enable_env === 'string' ? r.enable_env : 'PA_RUNTIME_CUSTOM',
            idle_after_ms: typeof r.idle_after_ms === 'number' ? r.idle_after_ms : 1500,
            capabilities: {
              chat: true,
              streaming: true,
              approvals: transport === 'acp_stdio',
              terminal_mirror: true,
              worktree: true,
              slash_commands: transport === 'acp_stdio',
            },
          });
    }
  }

  return specs;
}

export function redactAdapterSpec(
  spec: AgentAdapterSpec,
  env: NodeJS.ProcessEnv = process.env,
): RedactedAdapterView {
  const resolved = resolveAdapterCommand(spec, env);
  const { env_allowlist, ...rest } = spec;
  const enabled = env[spec.enable_env] === '1';
  const bin_found = Boolean(Bun.which(resolved.command));
  return {
    ...rest,
    transport: resolved.transport,
    command: resolved.command,
    args: resolved.args,
    capabilities: resolved.capabilities,
    env_allowlist_count: env_allowlist.length,
    enabled,
    bin_found,
  };
}
