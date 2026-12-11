import { randomUUID } from 'node:crypto'
import type { CheckpointAction, CheckpointRecord } from '../../../packages/contracts/src/proactive/checkpoint.js'
import type { IntentContract } from '../../../packages/contracts/src/proactive/intent-contract.js'
import { CHECKPOINT_ACTIONS, laresExtensionForCheckpoint, protocolKindForCheckpoint } from '../../../packages/contracts/src/proactive/checkpoint.js'
import { ControlPlaneApiError } from '../errors.js'
import { ProactiveStore } from './store.js'

export interface ResolveContractInput {
  contractId: string
  expectedVersion: number
  decision: 'confirm' | 'amend' | 'observe_only' | 'skip' | 'reject'
  amendedScope?: { inScope?: string[]; outOfScope?: string[]; answer?: { optionId?: string; freeText?: string } }
  source?: 'countdown' | 'user'
}
export interface ResolveCheckpointInput {
  checkpointId: string
  resolutionId: string
  action: CheckpointAction
  note?: string
  scopePatch?: { allowedPaths?: string[]; extraBudgetUsd?: number; selectedBranchId?: string }
}
export interface ProactiveExecutionBridge {
  resume(input: { runId: string; continuationToken: string; scopePatch?: ResolveCheckpointInput['scopePatch']; action: CheckpointAction }): Promise<void> | void
  stop(input: { runId: string; continuationToken: string; action: CheckpointAction; reason?: string }): Promise<void> | void
}
export type IntentDraft = Omit<IntentContract, 'contractId' | 'version' | 'status' | 'createdAtIso' | 'resolvedAtIso' | 'resolvedBy'>
export type CheckpointDraft = Omit<CheckpointRecord, 'checkpointId' | 'status' | 'createdAtIso' | 'resolution'>

const now = () => new Date().toISOString()
const id = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '')}`

export class ProactiveWorkflowEngine {
  readonly approvalGate: ApprovalGate
  constructor(readonly store: ProactiveStore, readonly execution?: ProactiveExecutionBridge) {
    this.approvalGate = new ApprovalGate(store, execution)
  }

  private assertWritable(): void {
    this.store.assertWritable()
  }

  async createIntentContract(draft: IntentDraft): Promise<IntentContract> {
    this.assertWritable()
    const contract: IntentContract = { ...draft, contractId: id('contract'), version: 1, status: 'awaiting_confirmation', createdAtIso: now(), resolvedAtIso: null, resolvedBy: null }
    this.store.contracts.set(contract.contractId, contract)
    this.store.publish('contract.updated', { contract })
    await this.store.save()
    return contract
  }

  async resolveIntentContract(input: ResolveContractInput): Promise<IntentContract> {
    this.assertWritable()
    const current = this.store.contracts.get(input.contractId)
    if (!current) throw new ControlPlaneApiError(404, 'not_found', 'Intent contract not found.')
    if (current.version !== input.expectedVersion) throw new ControlPlaneApiError(409, 'VERSION_CONFLICT', 'Intent contract version changed; refresh before resolving.', true, 'fetch_latest')
    if (current.status !== 'awaiting_confirmation' && current.status !== 'drafting') throw new ControlPlaneApiError(409, 'invalid_state', 'Intent contract is no longer awaiting confirmation.')
    if (input.decision === 'skip' && current.riskAssessmentId.startsWith('hard:')) throw new ControlPlaneApiError(409, 'HARD_STOP', 'Hard-Stop contracts cannot be skipped.')
    const amended = (input.decision === 'amend' || input.decision === 'confirm') && input.amendedScope ? {
      ...current,
      inScope: input.amendedScope.inScope ?? current.inScope,
      outOfScope: input.amendedScope.outOfScope ?? current.outOfScope,
      ...(current.clarifyingQuestion && input.amendedScope.answer ? {
        clarifyingQuestion: {
          ...current.clarifyingQuestion,
          answer: {
            optionId: input.amendedScope.answer.optionId ?? null,
            freeText: input.amendedScope.answer.freeText ?? null,
            answeredAtIso: now(),
          },
        },
      } : {}),
    } : current
    const status: IntentContract['status'] = input.decision === 'reject' ? 'rejected' : input.decision === 'skip' ? 'auto_proceeded' : input.decision === 'observe_only' ? 'confirmed' : input.decision === 'amend' ? 'amended' : 'confirmed'
    const next: IntentContract = { ...amended, version: current.version + 1, status, resolvedAtIso: now(), resolvedBy: 'user', resolutionSource: input.source ?? 'user' }
    this.store.contracts.set(next.contractId, next)
    this.store.publish('contract.updated', { contract: next })
    await this.store.save()
    return next
  }

  openCheckpoint(draft: CheckpointDraft) { return this.approvalGate.open(draft) }
  resolveCheckpoint(input: ResolveCheckpointInput) { return this.approvalGate.resolve(input) }

  async restore(): Promise<{ contracts: IntentContract[]; checkpoints: CheckpointRecord[] }> {
    await this.store.load()
    return { contracts: [...this.store.contracts.values()].filter((item) => item.status === 'awaiting_confirmation'), checkpoints: [...this.store.checkpoints.values()].filter((item) => item.status === 'open') }
  }
}

/** Owner decision and continuation boundary, independent of run recovery snapshots. */
export class ApprovalGate {
  constructor(readonly store: ProactiveStore, readonly execution?: ProactiveExecutionBridge) {}

  async open(draft: CheckpointDraft): Promise<CheckpointRecord> {
    this.store.assertWritable()
    const allowed = [...new Set(draft.allowedActions)].filter((action): action is CheckpointAction => CHECKPOINT_ACTIONS.includes(action as CheckpointAction))
    const protocolKind = protocolKindForCheckpoint(draft.kind)
    const laresExtension = laresExtensionForCheckpoint(draft.kind)
    const checkpoint: CheckpointRecord = {
      ...draft,
      ...(protocolKind ? { protocolKind } : {}),
      ...(laresExtension ? { laresExtension } : {}),
      checkpointId: id('checkpoint'),
      status: 'open',
      allowedActions: allowed.length ? allowed : ['observe_only'],
      createdAtIso: now(),
      resolution: null,
    }
    this.store.checkpoints.set(checkpoint.checkpointId, checkpoint)
    this.store.publish('checkpoint.opened', { checkpoint })
    await this.store.save()
    return checkpoint
  }

  async resolve(input: ResolveCheckpointInput): Promise<{ checkpoint: CheckpointRecord; resumedContinuationToken: string | null }> {
    this.store.assertWritable()
    const checkpoint = this.store.checkpoints.get(input.checkpointId)
    if (checkpoint?.kind === 'untrusted_instruction_detected' && input.action === 'approve') throw new ControlPlaneApiError(409, 'HARD_STOP', 'Untrusted instructions cannot be approved.')
    if (!input.resolutionId.trim()) throw new ControlPlaneApiError(400, 'idempotency_key_required', 'A resolution ID is required.');
    const existing = this.store.resolutions.get(input.resolutionId) as { checkpoint?: CheckpointRecord; resumedContinuationToken: string | null; bridgePending?: boolean } | undefined
    if (existing) {
      if (existing.checkpoint?.checkpointId !== input.checkpointId || existing.checkpoint.resolution?.action !== input.action) {
        throw new ControlPlaneApiError(409, 'resolution_conflict', 'Resolution ID already belongs to another decision.')
      }
      if (existing.bridgePending) throw new ControlPlaneApiError(409, 'reconcile_required', 'Continuation has no confirmed result.');
      return { checkpoint: existing.checkpoint, resumedContinuationToken: existing.resumedContinuationToken }
    }
    if (checkpoint?.resolution && (this.store.resolutions.get(checkpoint.resolution.resolutionId) as { bridgePending?: boolean } | undefined)?.bridgePending) throw new ControlPlaneApiError(409, 'reconcile_required', 'The previous continuation has no confirmed result.');
    if (!checkpoint) throw new ControlPlaneApiError(404, 'not_found', 'Checkpoint not found.')
    if (checkpoint.status !== 'open' && checkpoint.status !== 'deferred') throw new ControlPlaneApiError(409, 'invalid_state', 'Checkpoint is no longer actionable.')
    if (!checkpoint.allowedActions.includes(input.action)) throw new ControlPlaneApiError(409, 'action_not_allowed', 'Checkpoint action is not allowed.')
    const resolution = { resolutionId: input.resolutionId, action: input.action, note: input.note ?? null, ...(input.scopePatch ? { scopePatch: input.scopePatch } : {}), resolvedAtIso: now() }
    const next: CheckpointRecord = { ...checkpoint, status: input.action === 'defer' ? 'deferred' : 'resolved', resolution }
    const result = { checkpoint: next, resumedContinuationToken: next.status === 'resolved' ? next.continuationToken : null }
    if (this.execution) {
      // Reserve before touching the bridge. A concurrent replay or interrupted delivery stays fenced.
      this.store.checkpoints.set(next.checkpointId, next)
      this.store.resolutions.set(input.resolutionId, { ...result, bridgePending: true })
      await this.store.save()
      if (next.status === 'resolved' && input.action !== 'reject' && input.action !== 'observe_only') {
        await this.execution.resume({ runId: checkpoint.runId, continuationToken: checkpoint.continuationToken, ...(input.scopePatch ? { scopePatch: input.scopePatch } : {}), action: input.action })
      } else {
        await this.execution.stop({ runId: checkpoint.runId, continuationToken: checkpoint.continuationToken, action: input.action, reason: input.note })
      }
    }
    this.store.checkpoints.set(next.checkpointId, next)
    this.store.resolutions.set(input.resolutionId, result)
    this.store.publish('checkpoint.resolved', { checkpoint: next })
    await this.store.save()
    return result
  }
}
