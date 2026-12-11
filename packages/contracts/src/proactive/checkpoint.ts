import { z } from 'zod'
import type { ProactiveParseResult, ValidationIssue } from './intent-contract.js'
import { riskAssessmentSchema, type RiskAssessment } from './risk-engine.js'
export const CHECKPOINT_KINDS = ['branch_divergence', 'first_external_write', 'assumption_conflict', 'blast_radius_expansion', 'untrusted_instruction_detected', 'cost_budget_exceeded', 'verification_unprovable'] as const
export type CheckpointKind = (typeof CHECKPOINT_KINDS)[number]
export const PROTOCOL_CHECKPOINT_KINDS = ['CP-SCOPE', 'CP-FORK', 'CP-COST', 'CP-EXTERNAL'] as const
export type ProtocolCheckpointKind = (typeof PROTOCOL_CHECKPOINT_KINDS)[number]
export type LaresCheckpointExtension = 'lares.untrusted_instruction_detected' | 'lares.verification_unprovable'

export function protocolKindForCheckpoint(kind: string): ProtocolCheckpointKind | undefined {
  if (kind === 'branch_divergence') return 'CP-FORK'
  if (kind === 'first_external_write') return 'CP-EXTERNAL'
  if (kind === 'assumption_conflict' || kind === 'blast_radius_expansion') return 'CP-SCOPE'
  if (kind === 'cost_budget_exceeded') return 'CP-COST'
  return undefined
}

export function laresExtensionForCheckpoint(kind: string): LaresCheckpointExtension | undefined {
  if (kind === 'untrusted_instruction_detected') return 'lares.untrusted_instruction_detected'
  if (kind === 'verification_unprovable') return 'lares.verification_unprovable'
  return undefined
}

export const CHECKPOINT_ACTIONS = ['approve', 'reject', 'redirect', 'restrict_scope', 'rollback_step', 'defer', 'observe_only'] as const
export type CheckpointAction = (typeof CHECKPOINT_ACTIONS)[number]
export const CHECKPOINT_STATUSES = ['open', 'resolved', 'deferred', 'expired'] as const
export type CheckpointStatus = (typeof CHECKPOINT_STATUSES)[number]
export interface CheckpointResolution { resolutionId: string; action: CheckpointAction; note: string | null; scopePatch?: { allowedPaths?: string[]; extraBudgetUsd?: number; selectedBranchId?: string }; resolvedAtIso: string }
export interface CheckpointRecord { checkpointId: string; runId: string; stationId: string; kind: CheckpointKind; protocolKind?: ProtocolCheckpointKind; laresExtension?: LaresCheckpointExtension; status: CheckpointStatus; continuationToken: string; rollbackSnapshotId: string | null; riskAssessment: RiskAssessment; summary: string; evidencePayload: Record<string, unknown>; allowedActions: CheckpointAction[]; recommendedAction: CheckpointAction; createdAtIso: string; resolution: CheckpointResolution | null }
const text = z.string().trim().min(1)
const resolutionSchema = z.object({ resolutionId: text, action: z.enum(CHECKPOINT_ACTIONS), note: z.string().nullable(), scopePatch: z.object({ allowedPaths: z.array(text).optional(), extraBudgetUsd: z.number().nonnegative().optional(), selectedBranchId: text.optional() }).passthrough().optional(), resolvedAtIso: text }).passthrough()
export const checkpointSchema = z.object({ checkpointId: text, runId: text, stationId: text, kind: z.enum(CHECKPOINT_KINDS), protocolKind: z.enum(PROTOCOL_CHECKPOINT_KINDS).optional(), laresExtension: z.enum(['lares.untrusted_instruction_detected', 'lares.verification_unprovable']).optional(), status: z.enum(CHECKPOINT_STATUSES), continuationToken: text, rollbackSnapshotId: text.nullable(), riskAssessment: riskAssessmentSchema, summary: text, evidencePayload: z.record(z.string(), z.unknown()), allowedActions: z.array(z.enum(CHECKPOINT_ACTIONS)).min(1), recommendedAction: z.enum(CHECKPOINT_ACTIONS), createdAtIso: text, resolution: resolutionSchema.nullable() }).passthrough()
function result<T>(schema: z.ZodTypeAny, raw: unknown): ProactiveParseResult<T> { const parsed = schema.safeParse(raw); if (parsed.success) return { ok: true, value: parsed.data as T }; const issues: ValidationIssue[] = parsed.error.issues.map((issue) => ({ fieldPath: issue.path.join('.') || '$', message: issue.message })); return { ok: false, code: 'invalid_argument', reason: issues.map((issue) => issue.fieldPath + ': ' + issue.message).join('; '), issues } }
export function parseCheckpointResolution(raw: unknown): ProactiveParseResult<CheckpointResolution> { return result(resolutionSchema, raw) }
export function parseCheckpointRecord(raw: unknown): ProactiveParseResult<CheckpointRecord> { return result<CheckpointRecord>(checkpointSchema, raw) }
