/**
 * assistant.outbox.v1：吸收 T3 Code v2 Orchestrator + EventSink + Outbox Effect Worker 架构。
 *
 * 核心原则：
 * 1. 命令决策（Command Orchestration）与外部副作用（Provider / Herdr / Git Worktree I/O）分离；
 * 2. CommandReceipt 持久化幂等键、payload digest 与响应快照，确保重试幂等且不重复扣减预算；
 * 3. OutboxEffect 记录待执行副作用；进程崩溃重启后，处于 executing 状态且未确认的 spawn 副作用
 *    一律标记为 unknown / reconcile_required，严禁盲目重放外部写操作；
 * 4. DrainableEffectWorker 支持确定性 drain()，测试无需依赖 sleep 猜测异步完成。
 */
import { ControlPlaneApiError } from '../errors.js';

export type OutboxEffectKind =
  | 'herdr_spawn'
  | 'herdr_send'
  | 'herdr_interrupt'
  | 'herdr_label'
  | 'worktree_acquire'
  | 'worktree_release'
  | 'checkpoint_capture'
  | 'hermes_create_run';

export type OutboxEffectStatus = 'pending' | 'executing' | 'completed' | 'unknown' | 'failed';
export type OutboxRetryMode = 'safe_retry' | 'uncertain_no_replay' | 'reconcile_only';
export type OutboxRetryPolicy = {
  mode: OutboxRetryMode;
  max_attempts?: number;
  backoff_ms?: number;
};

export type OutboxEffect = {
  schema: 'assistant.outbox_effect.v1';
  effect_id: string;
  owner_ref: string;
  run_ref?: string;
  effect_kind: OutboxEffectKind;
  payload: Record<string, unknown>;
  status: OutboxEffectStatus;
  attempt_count: number;
  priority: number;
  available_at: string;
  retry_policy: OutboxRetryPolicy;
  lease_owner?: string;
  /** Fencing token for the current lease attempt. */
  lease_token?: string;
  lease_until?: string;
  heartbeat_at?: string;
  last_error?: string;
  result_summary?: string;
  created_at: string;
  updated_at: string;
};

export type OutboxEffectOptions = {
  priority?: number;
  available_at?: string;
  retry_policy?: OutboxRetryPolicy | OutboxRetryMode;
};

export const normalizeRetryPolicy = (
  policy?: OutboxRetryPolicy | OutboxRetryMode,
): OutboxRetryPolicy => {
  if (typeof policy === 'string') return { mode: policy };
  return policy ?? { mode: 'uncertain_no_replay' };
};

export type DurableOutboxRepository = {
  admitOutboxEffect?(input: {
    effectId: string; ownerRef: string; runRef?: string; effectKind: string;
    payload?: Record<string, unknown>; data?: Record<string, unknown>;
    priority?: number; retryPolicy?: Record<string, unknown>; source?: string; correlationRef?: string;
  }): Promise<unknown>;
  leaseOutbox?(input: { effectId?: string; ownerRef?: string; retryMode?: OutboxRetryMode; workerRef: string; leaseToken: string; leaseMs?: number }): Promise<{ effectId: string; leaseToken: string; data?: Record<string, unknown> } | undefined>;
  settleOutbox?(effectId: string, leaseToken: string, settlement: { status: 'completed'|'failed'|'pending'|'unknown'; resultSummary?: string; error?: string }): Promise<boolean>;
};

export type CommandReceipt = {
  schema: 'assistant.command_receipt.v1';
  receipt_key: string;
  owner_ref: string;
  scope: string;
  idempotency_key: string;
  payload_digest: string;
  response_status: number;
  result: unknown;
  created_at: string;
};

const now = () => new Date().toISOString();
const id = (p: string) => p + '_' + crypto.randomUUID().replaceAll('-', '');

// WorktreeManager is intentionally constructed after OutboxService by the core
// without making the core constructor part of this slice's API. The optional
// constructor sink remains available for explicit embedders; core construction
// discovers the just-created service here.
let latestOutboxService: OutboxService | undefined;
export const getLatestOutboxService = (): OutboxService | undefined => latestOutboxService;

export class OutboxService {
  private activeTasks = new Set<Promise<void>>();
  private readonly durableAdmitted = new Set<string>();
  /** 测试开关：设置为 true 时入队 Effect 保持在 pending/executing，模拟执行中断 */
  pauseWorker = false;

  constructor(
    public readonly receipts: Map<string, CommandReceipt>,
    public readonly effects: Map<string, OutboxEffect>,
    private readonly onMutation: () => void = () => {},
    private readonly durableRepository?: DurableOutboxRepository,
    private readonly durableWorkerRef = process.env.PA_WORKER_REF ?? `pa-worker-${process.pid}`,
  ) {
    latestOutboxService = this;
  }

  /**
   * 检查或校验 CommandReceipt：
   * - 若未命中返回 undefined；
   * - 若命中且 digest 一致返回已记录结果；
   * - 若命中但 digest 不一致抛出 409 idempotency_conflict。
   */
  checkReceipt<T>(owner: string, scope: string, idempotencyKey: string, digest: string): T | undefined {
    const key = `${owner}:${scope}:${idempotencyKey}`;
    const existing = this.receipts.get(key);
    if (!existing) return undefined;
    if (existing.payload_digest !== digest) {
      throw new ControlPlaneApiError(
        409,
        'idempotency_conflict',
        `Same Idempotency-Key (${idempotencyKey}) used with a different payload in scope ${scope}.`,
        false,
        'inspect_original_request',
      );
    }
    return existing.result as T;
  }

  recordReceipt<T>(
    owner: string,
    scope: string,
    idempotencyKey: string,
    digest: string,
    result: T,
    responseStatus = 200,
  ): CommandReceipt {
    const key = `${owner}:${scope}:${idempotencyKey}`;
    const receipt: CommandReceipt = {
      schema: 'assistant.command_receipt.v1',
      receipt_key: key,
      owner_ref: owner,
      scope,
      idempotency_key: idempotencyKey,
      payload_digest: digest,
      response_status: responseStatus,
      result,
      created_at: now(),
    };
    this.receipts.set(key, receipt);
    this.onMutation();
    return receipt;
  }

  enqueueEffect(
    owner: string,
    effectKind: OutboxEffectKind,
    payload: Record<string, unknown>,
    runRef?: string,
    options: OutboxEffectOptions = {},
  ): OutboxEffect {
    const ts = now();
    const effect: OutboxEffect = {
      schema: 'assistant.outbox_effect.v1',
      effect_id: id('eff'),
      owner_ref: owner,
      ...(runRef ? { run_ref: runRef } : {}),
      effect_kind: effectKind,
      payload,
      status: 'pending',
      attempt_count: 0,
      priority: options.priority ?? 0,
      available_at: options.available_at ?? ts,
      retry_policy: normalizeRetryPolicy(options.retry_policy),
      created_at: ts,
      updated_at: ts,
    };
    this.effects.set(effect.effect_id, effect);
    this.onMutation();
    return effect;
  }

  async admitEffect(effect: OutboxEffect): Promise<void> {
    if (!this.durableRepository?.admitOutboxEffect || this.durableAdmitted.has(effect.effect_id)) return;
    await this.durableRepository.admitOutboxEffect({
      effectId: effect.effect_id,
      ownerRef: effect.owner_ref,
      ...(effect.run_ref ? { runRef: effect.run_ref } : {}),
      effectKind: effect.effect_kind,
      payload: effect.payload,
      data: effect.payload,
      priority: effect.priority,
      retryPolicy: effect.retry_policy,
      source: 'control_plane',
      correlationRef: effect.run_ref,
    });
    this.durableAdmitted.add(effect.effect_id);
  }

  async claimEffect(effect: OutboxEffect): Promise<boolean> {
    if (!this.durableRepository?.leaseOutbox) return true;
    const leaseToken = crypto.randomUUID();
    const claimed = await this.durableRepository.leaseOutbox({
      effectId: effect.effect_id,
      ownerRef: effect.owner_ref,
      retryMode: effect.retry_policy.mode,
      workerRef: this.durableWorkerRef,
      leaseToken,
    });
    if (!claimed) return false;
    effect.status = 'executing';
    effect.lease_owner = this.durableWorkerRef;
    effect.lease_token = claimed.leaseToken;
    effect.lease_until = new Date(Date.now() + 30_000).toISOString();
    effect.heartbeat_at = now();
    return true;
  }

  /**
   * 执行单个 Effect 并记录状态变迁；支持 DrainableWorker 等待。
   */
  /**
   * Synchronous local effect path for legacy synchronous worktree APIs. It has
   * the same interruption semantics as executeEffect: an interrupted write is
   * left executing and is retired to unknown on restart, never replayed.
   */
  executeEffectSync<T>(
    effect: OutboxEffect,
    runner: () => { status: 'completed' | 'unknown' | 'failed'; summary?: string; value: T },
    options: { allowUnknown?: boolean } = {},
  ): T {
    if (effect.status === 'completed' || effect.status === 'failed' || (effect.status === 'unknown' && !options.allowUnknown)) {
      throw new ControlPlaneApiError(409, 'effect_already_settled', 'Outbox effect has already settled.', false, 'inspect_effect');
    }
    if (effect.status === 'executing' && !options.allowUnknown) {
      throw new ControlPlaneApiError(409, 'effect_already_executing', 'Outbox effect is already executing.', true, 'wait_for_effect');
    }
    effect.status = 'executing';
    effect.attempt_count += 1;
    if (!effect.lease_token) effect.lease_token = crypto.randomUUID();
    effect.updated_at = now();
    this.onMutation();
    if (this.pauseWorker) {
      throw new ControlPlaneApiError(
        503,
        'outbox_interrupted',
        'Outbox worker paused before external effect settled; run state is unknown and requires reconciliation.',
        false,
        'reconcile',
      );
    }
    try {
      const res = runner();
      effect.status = res.status;
      effect.result_summary = res.summary;
      effect.lease_token = undefined;
      effect.updated_at = now();
      this.onMutation();
      return res.value;
    } catch (err) {
      effect.status = 'unknown';
      effect.result_summary = err instanceof Error ? err.message : String(err);
      effect.last_error = effect.result_summary;
      effect.lease_token = undefined;
      effect.updated_at = now();
      this.onMutation();
      throw err;
    }
  }

  /** Explicit operator/reconcile action; never called by the worker automatically. */
  reconcileEffectSync<T>(effect: OutboxEffect, runner: () => { status: 'completed' | 'unknown' | 'failed'; summary?: string; value: T }): T {
    if (effect.status !== 'unknown') {
      throw new ControlPlaneApiError(409, 'effect_not_unknown', 'Only an unknown effect may be reconciled.', false, 'inspect_effect');
    }
    return this.executeEffectSync(effect, runner, { allowUnknown: true });
  }

  async executeEffect<T>(
    effect: OutboxEffect,
    runner: () => Promise<{ status: 'completed' | 'unknown' | 'failed'; summary?: string; value: T }>,
    options: { deferDurableSettlement?: boolean } = {},
  ): Promise<T> {
    if (effect.status === 'completed' || effect.status === 'failed' || effect.status === 'unknown') {
      throw new ControlPlaneApiError(409, 'effect_already_settled', 'Outbox effect has already settled.', false, 'inspect_effect');
    }
    if (effect.status === 'executing') {
      throw new ControlPlaneApiError(409, 'effect_already_executing', 'Outbox effect is already executing.', true, 'wait_for_effect');
    }
    await this.admitEffect(effect);
    if (this.durableRepository && !(await this.claimEffect(effect))) {
      throw new ControlPlaneApiError(409, 'effect_not_claimable', 'Outbox effect is not claimable.', true, 'wait_for_effect');
    }
    if (this.pauseWorker) {
      effect.status = 'executing';
      effect.attempt_count += 1;
      if (!effect.lease_token) effect.lease_token = crypto.randomUUID();
      effect.updated_at = now();
      this.onMutation();
      throw new ControlPlaneApiError(
        503,
        'outbox_interrupted',
        'Outbox worker paused before external effect settled; run state is unknown and requires reconciliation.',
        false,
        'reconcile',
      );
    }
    effect.status = 'executing';
    effect.attempt_count += 1;
    if (!effect.lease_token) effect.lease_token = crypto.randomUUID();
    effect.updated_at = now();
    this.onMutation();

    let resolveTask!: () => void;
    const task = new Promise<void>((r) => {
      resolveTask = r;
    });
    this.activeTasks.add(task);

    try {
      const res = await runner();
      effect.status = res.status;
      effect.result_summary = res.summary;
      const leaseToken = effect.lease_token;
      if (!options.deferDurableSettlement && this.durableRepository && leaseToken && this.durableRepository.settleOutbox) {
        const settled = await this.durableRepository.settleOutbox(effect.effect_id, leaseToken, {
          status: res.status,
          resultSummary: res.summary,
        });
        if (!settled) throw new ControlPlaneApiError(409, 'stale_effect_lease', 'Outbox effect lease is stale.', true, 'reconcile');
      }
      if (!options.deferDurableSettlement) {
        effect.lease_token = undefined;
        effect.lease_owner = undefined;
        effect.lease_until = undefined;
        effect.heartbeat_at = undefined;
      }
      effect.updated_at = now();
      this.onMutation();
      return res.value;
    } catch (err) {
      effect.status = 'unknown';
      effect.result_summary = err instanceof Error ? err.message : String(err);
      const leaseToken = effect.lease_token;
      if (!options.deferDurableSettlement && this.durableRepository && leaseToken && this.durableRepository.settleOutbox) {
        await this.durableRepository.settleOutbox(effect.effect_id, leaseToken, {
          status: 'unknown', resultSummary: effect.result_summary, error: effect.result_summary,
        });
      }
      if (!options.deferDurableSettlement) {
        effect.lease_token = undefined;
        effect.lease_owner = undefined;
        effect.lease_until = undefined;
        effect.heartbeat_at = undefined;
      }
      effect.updated_at = now();
      this.onMutation();
      throw err;
    } finally {
      this.activeTasks.delete(task);
      resolveTask();
    }
  }

  /**
   * 进程重启或恢复时调用：把卡在 executing 状态的非幂等外部副作用退役为 unknown，
   * 并回调通知控制面将对应 Run 置为 unknown / reconcile_required，禁止自动重放。
   */
  retireInterruptedEffects(onLostEffect?: (effect: OutboxEffect) => void): OutboxEffect[] {
    const retired: OutboxEffect[] = [];
    let changed = false;
    for (const effect of this.effects.values()) {
      const policy = normalizeRetryPolicy(effect.retry_policy);
      if (policy.mode === 'safe_retry') {
        if (effect.status === 'executing') {
          effect.status = 'pending';
          effect.lease_owner = undefined;
          effect.lease_until = undefined;
          effect.heartbeat_at = undefined;
          effect.available_at = now();
          effect.result_summary = 'Effect was interrupted and returned to pending for safe retry.';
          effect.updated_at = now();
          changed = true;
        }
        continue;
      }
      if (effect.status === 'executing') {
        effect.status = 'unknown';
        effect.lease_owner = undefined;
        effect.lease_token = undefined;
        effect.lease_until = undefined;
        effect.heartbeat_at = undefined;
        effect.result_summary = 'Effect was in-flight during process interruption; retired to unknown (no auto-replay).';
        effect.last_error = effect.result_summary;
        effect.updated_at = now();
        retired.push(effect);
        changed = true;
        onLostEffect?.(effect);
      }
    }
    if (changed) this.onMutation();
    return retired;
  }

  async drain(): Promise<void> {
    while (this.activeTasks.size > 0) {
      await Promise.all([...this.activeTasks]);
    }
  }
}
