/**
 * probeExecutor()（execution-spine design §4.2 / §4.7）：按证据给出执行器能力。
 *
 * 证据 = 驱动当前状态（安装 / 启用 / 握手）+ 驱动声明的协议事实 + 供应链清单。
 * 不可用（not_installed / disabled / error）时所有能力一律 false / [] / 'none'；
 * gateway_wire 为空时 model_runs 不可用（gateway_unsupported），执行器不得回退去读自己的 key。
 */
import type { RuntimeCapabilities, RuntimeDriver, RuntimeItem } from './registry.js';
import { type RuntimeManifestEntry, type SupplyVerdict, loadRuntimeManifest, verifyRuntimeSupply } from './supply-chain.js';

/** stdio 单行上限（与 StdioJsonRpcClient 约定一致） */
export const MAX_LINE_BYTES = 16 * 1024 * 1024;
const VERSION_TIMEOUT_MS = 3_000;
const versionCache = new Map<string, string | null>();

export const usableState = (state: RuntimeItem['state']) => state === 'ready' || state === 'unknown';

/** `<bin> --version`，带超时并缓存；失败返回 undefined（不当作证据） */
export function probeVersion(bin: string): string | undefined {
  if (versionCache.has(bin)) return versionCache.get(bin) ?? undefined;
  let version: string | null = null;
  try {
    if (Bun.which(bin)) {
      const r = Bun.spawnSync([bin, '--version'], { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', timeout: VERSION_TIMEOUT_MS, env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' } });
      const text = new TextDecoder().decode(r.stdout).trim().split('\n')[0]?.trim();
      if (r.exitCode === 0 && text) version = text.slice(0, 120);
    }
  } catch {
    version = null;
  }
  versionCache.set(bin, version);
  return version ?? undefined;
}

export type ProbeOptions = { manifest?: RuntimeManifestEntry[]; version?: boolean; fairQueue?: boolean };

export type RuntimeProbe = RuntimeItem & {
  capabilities: Required<RuntimeCapabilities>;
  model_runs: { available: boolean; detail: string };
  supply: SupplyVerdict;
};

export function probeExecutor(driver: RuntimeDriver, opts: ProbeOptions = {}): RuntimeProbe {
  let base: RuntimeItem;
  try {
    base = driver.probe();
  } catch {
    base = {
      schema: 'assistant.runtime.v1', runtime_ref: driver.runtime_ref, kind: driver.kind,
      display_name: driver.display_name, state: 'error', detail: 'Runtime readiness probe failed.',
      available_commands: [], updated_at: new Date().toISOString(),
    };
  }
  const awaitingHandshake = base.transport === 'acp_stdio' && base.state === 'unknown';
  const usable = usableState(base.state) && !awaitingHandshake;
  const declared = base.capabilities ?? { chat: false, streaming: false, approvals: false, terminal_mirror: false, worktree: false, slash_commands: false };
  const profile = driver.executionProfile?.();
  const bin = driver.executable?.();
  const supply = verifyRuntimeSupply(driver.runtime_ref, bin, opts.manifest ?? loadRuntimeManifest(), {
    fresh: usableState(base.state) && opts.version === true, matchExecutable: Boolean(bin),
  });
  const on = (v: boolean | undefined) => usable && v === true;
  const gatewayWire = usable && profile ? [...profile.gateway_wire] : [];
  const capabilities: Required<RuntimeCapabilities> = {
    chat: on(declared.chat) && driver.chat,
    streaming: on(declared.streaming),
    approvals: on(declared.approvals) && (Boolean(driver.onApprovalDecided) || driver.approvalBridge === true),
    terminal_mirror: on(declared.terminal_mirror),
    worktree: on(declared.worktree),
    slash_commands: usable && base.available_commands.length > 0,
    native_events: on(profile?.native_events),
    hook_events: on(profile?.hook_events),
    transcript: on(profile?.transcript),
    gateway_wire: gatewayWire,
    cancel: !usable || !driver.cancel ? 'none' : profile?.protocol_cancel ? 'graceful' : 'kill_only',
    resume: on(profile?.resume),
    // 缺省不续接：未在协议事实里声明 session_resume 的适配器一律 false（不可用时同样为 false）。
    session_resume: on(profile?.session_resume),
    max_line_bytes: usable && profile ? MAX_LINE_BYTES : 0,
    trust_tier: supply.ok ? supply.tier : supply.tier ?? 'T2',
    fair_queue: opts.fairQueue === true && on(declared.chat) && driver.chat,
  };
  const model_runs = awaitingHandshake && !supply.ok
    ? { available: false, detail: supply.code }
    : !usable
    ? { available: false, detail: `runtime_${base.state}` }
    : gatewayWire.length === 0
      ? { available: false, detail: 'gateway_unsupported' }
      : !supply.ok
        ? { available: false, detail: supply.code }
        : { available: true, detail: `gateway:${gatewayWire.join(',')}` };
  const version = opts.version && bin && usable && supply.ok ? probeVersion(bin) : undefined;
  return { ...base, available_commands: usable ? base.available_commands : [], capabilities, model_runs, supply, ...(version ? { version } : {}) };
}
