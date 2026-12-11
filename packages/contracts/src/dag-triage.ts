import { z } from 'zod'
import { laresAssetUriSchema } from './asset-uri.js'

const ref = z.string().trim().min(1).max(160)
export const CapabilityTagsSchema = z.array(z.string().trim().min(1).max(80)).max(32)
export const DagRuntimeKindSchema = z.enum(['bot_llm', 'byoa_acp', 'herdr_terminal'])
export const TeamRunGraphSchema = z.object({
  nodes: z.array(z.object({
    node_ref: ref,
    runtime_kind: DagRuntimeKindSchema,
    capability_tags: CapabilityTagsSchema,
    depends_on: z.array(ref).max(64),
    can_delegate: z.boolean().default(false),
  }).strict()).min(1).max(64),
}).strict()
export type TeamRunGraph = z.infer<typeof TeamRunGraphSchema>
export type DagRuntimeKind = z.infer<typeof DagRuntimeKindSchema>

export const DelegationPacketSchema = z.object({
  goal_ref: ref,
  task_summary: z.string().trim().min(1).max(4000),
  allowed_asset_uris: z.array(laresAssetUriSchema).max(32),
  constraints: z.array(z.string().trim().min(1).max(512)).max(32),
  can_delegate: z.boolean(),
  max_depth: z.number().int().nonnegative(),
  depth: z.number().int().nonnegative(),
}).strict()
export type DelegationPacket = z.infer<typeof DelegationPacketSchema>

export const TriageStateSchema = z.enum(['pending_triage', 'accepted', 'snoozed', 'declined', 'duplicate'])
export const TriageCreateSchema = z.object({ title: z.string().trim().min(1).max(512) }).strict()
export const TriageTransitionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('snooze'), snoozed_until: z.iso.datetime({ offset: true }) }).strict(),
  z.object({ action: z.enum(['wake', 'accept', 'decline', 'duplicate']) }).strict(),
])
export const TriageIntakeSchema = TriageCreateSchema.extend({
  intake_ref: ref, workspace_ref: ref, owner_ref: ref, state: TriageStateSchema,
  snoozed_until: z.iso.datetime().nullable(), created_at: z.iso.datetime(), updated_at: z.iso.datetime(),
})
export const TriageListSchema = z.object({ intakes: TriageIntakeSchema.array() })
export type TriageIntake = z.infer<typeof TriageIntakeSchema>
export type TriageTransition = z.infer<typeof TriageTransitionSchema>
export type TriageCreate = z.infer<typeof TriageCreateSchema>
