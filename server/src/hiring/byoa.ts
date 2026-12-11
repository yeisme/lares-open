import {
  BYOA_ADAPTER_SCHEMA,
  ByoaAdapterViewSchema,
  ByoaProbeResultSchema,
  type ByoaAdapterCapabilities,
  type ByoaAdapterKind,
  type ByoaAdapterView,
  type ByoaProbeResult,
  type ByoaProbeStatus,
  type HiringListEnvelope,
} from '../../../packages/contracts/src/hiring.js';
import { ControlPlaneApiError } from '../errors.js';
import { escalateCancel, type CancelStep } from '../runtime/cancel.js';
import { scrubEnv, type ScrubEnvOptions } from '../runtime/env.js';

export interface ByoaAdapterDefinition {
  adapter_ref: string;
  kind: ByoaAdapterKind;
  display_name: string;
  command_hint?: string;
  binary?: string;
  endpoint_env?: string;
  default_endpoint?: string;
  env_allowlist: readonly string[];
  capabilities: ByoaAdapterCapabilities;
}

export interface ByoaProbeOutcome {
  status: ByoaProbeStatus;
  reason?: string;
  latency_ms?: number;
  version?: string;
}

export type ByoaProbeFn = (
  adapter: ByoaAdapterDefinition,
  env: NodeJS.ProcessEnv,
) => Promise<ByoaProbeOutcome> | ByoaProbeOutcome;

export interface ByoaBudgetSnapshot {
  utilization_ratio: number;
  exceeded?: boolean;
  reason?: string;
}

export interface ByoaBudgetAlert {
  kind: 'budget';
  owner_ref: string;
  bot_ref: string;
  adapter_ref: string;
  utilization_ratio: number;
  reason: string;
  created_at: string;
}

export interface ByoaExecutionInput {
  adapter: ByoaAdapterDefinition;
  owner_ref: string;
  bot_ref: string;
  run_ref: string;
  reservation_ref: string;
  prompt: string;
  scrubbed_env: Record<string, string>;
  readonly_sandbox?: boolean;
  timeout_ms?: number;
}

export interface ByoaExecutionOutput {
  state: 'completed' | 'failed' | 'disconnected' | 'heartbeat_timeout' | 'cancelled';
  output_summary?: string;
  tokens_known?: number;
  unknown_calls?: number;
  reason?: string;
}

export type ByoaExecutorFn = (input: ByoaExecutionInput) => Promise<ByoaExecutionOutput> | ByoaExecutionOutput;

export interface ByoaDispatchRequest {
  owner_ref: string;
  bot_ref: string;
  adapter_ref: string;
  run_ref?: string;
  reservation_ref?: string;
  prompt: string;
  env?: NodeJS.ProcessEnv;
  budget?: ByoaBudgetSnapshot;
  readonly_sandbox?: boolean;
  timeout_ms?: number;
}

export interface ByoaDispatchResult {
  run_ref: string;
  reservation_ref: string;
  adapter_ref: string;
  status: 'completed' | 'failed' | 'unknown' | 'cancelled';
  reconcile_required: boolean;
  reservation_preserved: boolean;
  retry_attempted: false;
  env_scrubbed: true;
  scrubbed_env_keys: string[];
  output_summary: string;
  reason?: string;
  tokens_known?: number;
  unknown_calls?: number;
}

export interface ByoaRegistryOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  probeFn?: ByoaProbeFn;
  executorFn?: ByoaExecutorFn;
  onBudgetAlert?: (alert: ByoaBudgetAlert) => void;
  definitions?: readonly ByoaAdapterDefinition[];
}

const DEFAULT_BYOA_DEFINITIONS: readonly ByoaAdapterDefinition[] = [
  {
    adapter_ref: 'byoa_claude_code',
    kind: 'claude_code',
    display_name: 'Claude Code CLI',
    command_hint: 'claude --print',
    binary: 'claude',
    env_allowlist: ['CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: true,
      supports_token_reporting: true,
    },
  },
  {
    adapter_ref: 'byoa_codex',
    kind: 'codex',
    display_name: 'OpenAI Codex CLI',
    command_hint: 'codex exec',
    binary: 'codex',
    env_allowlist: ['CODEX_HOME', 'XDG_CONFIG_HOME'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: true,
      supports_token_reporting: true,
    },
  },
  {
    adapter_ref: 'byoa_openclaw',
    kind: 'openclaw',
    display_name: 'OpenClaw Agent',
    command_hint: 'openclaw run --stdio',
    binary: 'openclaw',
    env_allowlist: ['OPENCLAW_HOME', 'XDG_CONFIG_HOME'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: true,
      supports_token_reporting: false,
    },
  },
  {
    adapter_ref: 'byoa_hermes',
    kind: 'hermes',
    display_name: 'Hermes Runtime',
    command_hint: 'hermes agent --stdio',
    binary: 'hermes',
    env_allowlist: ['HERMES_HOME', 'XDG_CONFIG_HOME'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: true,
      supports_token_reporting: false,
    },
  },
  {
    adapter_ref: 'byoa_ollama',
    kind: 'ollama',
    display_name: 'Ollama Local Runtime',
    command_hint: 'ollama run',
    binary: 'ollama',
    endpoint_env: 'OLLAMA_HOST',
    default_endpoint: 'http://127.0.0.1:11434',
    env_allowlist: ['OLLAMA_HOST', 'OLLAMA_MODELS'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: true,
      supports_token_reporting: true,
    },
  },
  {
    adapter_ref: 'byoa_custom_stdio',
    kind: 'custom_stdio',
    display_name: 'Custom Stdio Agent',
    command_hint: 'LARES_BYOA_CUSTOM_STDIO_CMD',
    env_allowlist: ['LARES_BYOA_CUSTOM_STDIO_CMD'],
    capabilities: {
      supports_cancel_escalation: true,
      supports_heartbeat: true,
      supports_readonly_sandbox: false,
      supports_token_reporting: false,
    },
  },
];

function defaultProbe(adapter: ByoaAdapterDefinition, env: NodeJS.ProcessEnv): ByoaProbeOutcome {
  const started = Date.now();
  if (adapter.kind === 'custom_stdio') {
    const cmd = env.LARES_BYOA_CUSTOM_STDIO_CMD?.trim();
    if (!cmd) {
      return {
        status: 'misconfigured',
        reason: 'LARES_BYOA_CUSTOM_STDIO_CMD is not configured.',
        latency_ms: Math.max(0, Date.now() - started),
      };
    }
    const bin = cmd.split(/\s+/)[0]!;
    const found = typeof Bun !== 'undefined' && typeof Bun.which === 'function' ? Bun.which(bin) : null;
    if (!found) {
      return {
        status: 'unreachable',
        reason: `Configured custom stdio binary "${bin}" was not found on PATH.`,
        latency_ms: Math.max(0, Date.now() - started),
      };
    }
    return {
      status: 'ready',
      latency_ms: Math.max(0, Date.now() - started),
    };
  }

  if (adapter.kind === 'ollama') {
    const host = env[adapter.endpoint_env ?? 'OLLAMA_HOST']?.trim() || adapter.default_endpoint || '';
    try {
      new URL(host);
    } catch {
      return {
        status: 'misconfigured',
        reason: `Invalid Ollama endpoint URL: "${host}".`,
        latency_ms: Math.max(0, Date.now() - started),
      };
    }
  }

  const bin = adapter.binary;
  if (!bin) {
    return {
      status: 'misconfigured',
      reason: `Adapter "${adapter.adapter_ref}" has no executable binary configured.`,
      latency_ms: Math.max(0, Date.now() - started),
    };
  }

  const found = typeof Bun !== 'undefined' && typeof Bun.which === 'function' ? Bun.which(bin) : null;
  if (!found) {
    return {
      status: 'unreachable',
      reason: `Binary "${bin}" is not installed or not found on PATH (fail-closed, no mock fallback).`,
      latency_ms: Math.max(0, Date.now() - started),
    };
  }

  return {
    status: 'ready',
    latency_ms: Math.max(0, Date.now() - started),
  };
}

interface StoredAdapterState {
  definition: ByoaAdapterDefinition;
  status: ByoaProbeStatus;
  last_probed_at?: string;
  status_reason?: string;
}

/**
 * Standardized BYOA external employee adapter registry.
 *
 * Invariants:
 * - Fail-closed probe (`ready | unreachable | misconfigured`), never silent mock fallback.
 * - `env_scrub_enforced` is always `true`, delegating to `scrubEnv`.
 * - Budget utilization >= 100% blocks dispatch before starting any external process and emits a `budget` inbox alert.
 * - Disconnect or heartbeat timeout maps to `status: 'unknown'` with `reconcile_required: true`, preserving reservation and never auto-retrying.
 */
export class ByoaAdapterRegistry {
  private readonly adapters = new Map<string, StoredAdapterState>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly probeFn: ByoaProbeFn;
  private readonly executorFn?: ByoaExecutorFn;
  private readonly onBudgetAlert?: (alert: ByoaBudgetAlert) => void;
  readonly budgetAlerts: ByoaBudgetAlert[] = [];

  constructor(opts: ByoaRegistryOptions = {}) {
    this.env = opts.env ?? process.env;
    this.now = opts.now ?? (() => new Date());
    this.probeFn = opts.probeFn ?? defaultProbe;
    this.executorFn = opts.executorFn;
    this.onBudgetAlert = opts.onBudgetAlert;

    const defs = opts.definitions ?? DEFAULT_BYOA_DEFINITIONS;
    for (const def of defs) {
      const initialStatus: ByoaProbeStatus = def.kind === 'custom_stdio' && !this.env.LARES_BYOA_CUSTOM_STDIO_CMD?.trim()
        ? 'misconfigured'
        : 'unreachable';
      this.adapters.set(def.adapter_ref, {
        definition: def,
        status: initialStatus,
        status_reason:
          initialStatus === 'misconfigured'
            ? 'LARES_BYOA_CUSTOM_STDIO_CMD is not configured.'
            : 'Adapter has not been probed yet (fail-closed).',
      });
    }
  }

  listAdapters(): HiringListEnvelope<ByoaAdapterView> {
    const items = [...this.adapters.values()].map((state) => this.toView(state));
    return { items, total: items.length };
  }

  getAdapter(adapterRef: string): ByoaAdapterView {
    const state = this.adapters.get(adapterRef);
    if (!state) {
      throw new ControlPlaneApiError(404, 'not_found', `BYOA adapter "${adapterRef}" was not found.`);
    }
    return this.toView(state);
  }

  hasAdapter(adapterRef: string): boolean {
    return this.adapters.has(adapterRef);
  }

  async probe(adapterRef: string): Promise<ByoaProbeResult> {
    const state = this.adapters.get(adapterRef);
    if (!state) {
      throw new ControlPlaneApiError(404, 'not_found', `BYOA adapter "${adapterRef}" was not found.`);
    }
    const started = Date.now();
    let outcome: ByoaProbeOutcome;
    try {
      outcome = await this.probeFn(state.definition, this.env);
    } catch (err) {
      outcome = {
        status: 'unreachable',
        reason: err instanceof Error ? err.message : 'Probe failed unexpectedly.',
        latency_ms: Math.max(0, Date.now() - started),
      };
    }

    const probedAt = this.now().toISOString();
    state.status = outcome.status;
    state.last_probed_at = probedAt;
    state.status_reason = outcome.reason;

    return ByoaProbeResultSchema.parse({
      adapter_ref: state.definition.adapter_ref,
      kind: state.definition.kind,
      status: outcome.status,
      ...(outcome.reason ? { reason: outcome.reason } : {}),
      latency_ms: Math.max(0, Math.round(outcome.latency_ms ?? Date.now() - started)),
      ...(outcome.version ? { version: outcome.version } : {}),
      probed_at: probedAt,
    });
  }

  scrubAdapterEnv(
    adapterRef: string,
    parentEnv: NodeJS.ProcessEnv = this.env,
    opts: Omit<ScrubEnvOptions, 'allowlist'> = {},
  ): Record<string, string> {
    const state = this.adapters.get(adapterRef);
    if (!state) {
      throw new ControlPlaneApiError(404, 'not_found', `BYOA adapter "${adapterRef}" was not found.`);
    }
    return scrubEnv(parentEnv, {
      ...opts,
      allowlist: state.definition.env_allowlist,
    });
  }

  async dispatch(req: ByoaDispatchRequest): Promise<ByoaDispatchResult> {
    const state = this.adapters.get(req.adapter_ref);
    if (!state) {
      throw new ControlPlaneApiError(404, 'not_found', `BYOA adapter "${req.adapter_ref}" was not found.`);
    }

    // 1. Fail-closed adapter readiness gate (never silently fall back to a mock executor).
    if (state.status === 'misconfigured') {
      throw new ControlPlaneApiError(
        422,
        'adapter_misconfigured',
        state.status_reason ?? `BYOA adapter "${req.adapter_ref}" is misconfigured.`,
      );
    }
    if (state.status !== 'ready') {
      throw new ControlPlaneApiError(
        503,
        'adapter_unreachable',
        state.status_reason ?? `BYOA adapter "${req.adapter_ref}" is unreachable; run probe first.`,
      );
    }

    // 2. Budget 100% pre-dispatch gate (blocks external process start + emits inbox budget alert).
    if (req.budget && (req.budget.exceeded || req.budget.utilization_ratio >= 1)) {
      const reason =
        req.budget.reason ??
        `Employee "${req.bot_ref}" budget reached ${Math.round(req.budget.utilization_ratio * 100)}%; external dispatch blocked.`;
      const alert: ByoaBudgetAlert = {
        kind: 'budget',
        owner_ref: req.owner_ref,
        bot_ref: req.bot_ref,
        adapter_ref: req.adapter_ref,
        utilization_ratio: req.budget.utilization_ratio,
        reason,
        created_at: this.now().toISOString(),
      };
      this.budgetAlerts.push(alert);
      this.onBudgetAlert?.(alert);
      throw new ControlPlaneApiError(429, 'budget_exceeded', reason, false, 'review_budget', undefined, {
        bot_ref: req.bot_ref,
        adapter_ref: req.adapter_ref,
        utilization_ratio: req.budget.utilization_ratio,
      });
    }

    const runRef = req.run_ref ?? `run_byoa_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const reservationRef = req.reservation_ref ?? `res_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;

    // 3. Enforce environment scrubbing before invoking external process.
    const scrubbedEnv = this.scrubAdapterEnv(req.adapter_ref, req.env ?? this.env);
    const scrubbedKeys = Object.keys(scrubbedEnv).sort();

    if (!this.executorFn) {
      throw new ControlPlaneApiError(
        503,
        'adapter_unreachable',
        `BYOA adapter "${req.adapter_ref}" has no live executor attached (fail-closed, no mock fallback).`,
      );
    }

    // 4. Execute once; on disconnect/heartbeat timeout/thrown transport error -> unknown + reconcile_required, NO auto-retry.
    let output: ByoaExecutionOutput;
    try {
      output = await this.executorFn({
        adapter: state.definition,
        owner_ref: req.owner_ref,
        bot_ref: req.bot_ref,
        run_ref: runRef,
        reservation_ref: reservationRef,
        prompt: req.prompt,
        scrubbed_env: scrubbedEnv,
        readonly_sandbox: req.readonly_sandbox,
        timeout_ms: req.timeout_ms,
      });
    } catch (err) {
      return {
        run_ref: runRef,
        reservation_ref: reservationRef,
        adapter_ref: req.adapter_ref,
        status: 'unknown',
        reconcile_required: true,
        reservation_preserved: true,
        retry_attempted: false,
        env_scrubbed: true,
        scrubbed_env_keys: scrubbedKeys,
        output_summary: '',
        reason: err instanceof Error ? err.message : 'External runtime connection interrupted.',
      };
    }

    if (output.state === 'disconnected' || output.state === 'heartbeat_timeout') {
      return {
        run_ref: runRef,
        reservation_ref: reservationRef,
        adapter_ref: req.adapter_ref,
        status: 'unknown',
        reconcile_required: true,
        reservation_preserved: true,
        retry_attempted: false,
        env_scrubbed: true,
        scrubbed_env_keys: scrubbedKeys,
        output_summary: output.output_summary ?? '',
        reason: output.reason ?? `External runtime ${output.state}; queued for reconciliation without retry.`,
        ...(output.tokens_known !== undefined ? { tokens_known: output.tokens_known } : {}),
        ...(output.unknown_calls !== undefined ? { unknown_calls: output.unknown_calls } : {}),
      };
    }

    return {
      run_ref: runRef,
      reservation_ref: reservationRef,
      adapter_ref: req.adapter_ref,
      status: output.state,
      reconcile_required: false,
      reservation_preserved: false,
      retry_attempted: false,
      env_scrubbed: true,
      scrubbed_env_keys: scrubbedKeys,
      output_summary: output.output_summary ?? '',
      ...(output.reason ? { reason: output.reason } : {}),
      ...(output.tokens_known !== undefined ? { tokens_known: output.tokens_known } : {}),
      ...(output.unknown_calls !== undefined ? { unknown_calls: output.unknown_calls } : {}),
    };
  }

  /**
   * Delegate external process cancellation to the control plane's standard cancel escalation chain
   * (`protocol -> SIGTERM -> SIGKILL`, mapping unconfirmed termination to `unknown`).
   */
  async cancelRun(opts: {
    protocolCancel?: () => void;
    settled: Promise<unknown>;
    terminate: (graceMs: number) => Promise<'term' | 'kill' | 'alive' | 'none'>;
    graceMs?: number;
    onStep?: (step: CancelStep) => void;
  }): Promise<'cancelled' | 'unknown'> {
    return escalateCancel(opts);
  }

  private toView(state: StoredAdapterState): ByoaAdapterView {
    return ByoaAdapterViewSchema.parse({
      schema: BYOA_ADAPTER_SCHEMA,
      adapter_ref: state.definition.adapter_ref,
      kind: state.definition.kind,
      display_name: state.definition.display_name,
      ...(state.definition.command_hint ? { command_hint: state.definition.command_hint } : {}),
      status: state.status,
      capabilities: state.definition.capabilities,
      env_scrub_enforced: true,
      ...(state.last_probed_at ? { last_probed_at: state.last_probed_at } : {}),
      ...(state.status_reason ? { status_reason: state.status_reason } : {}),
    });
  }
}
