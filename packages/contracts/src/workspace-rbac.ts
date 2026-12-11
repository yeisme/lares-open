import { z } from 'zod'

export const WorkspaceRoleSchema = z.enum(['owner', 'admin', 'operator', 'member', 'viewer'])
export type WorkspaceRole = z.infer<typeof WorkspaceRoleSchema>
export const ActorKindSchema = z.enum(['human', 'bot_actor'])
export type ActorKind = z.infer<typeof ActorKindSchema>

export interface ResolvedActorContext {
  workspace_ref: string
  /** Partition used by the existing owner-scoped services. */
  owner_ref: string
  user_ref: string
  actor_ref: string
  actor_id: string
  actor_kind: ActorKind
  role: WorkspaceRole
  workspace_role: WorkspaceRole
  caller_depth: number
  caller_source: 'session' | 'herdr_plugin'
  device_locked: boolean
}

const ref = z.string().trim().min(1).max(128)
export const WorkspaceCreateSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict()
export const WorkspaceInfoSchema = z.object({
  workspace_ref: ref, name: z.string(), slug: z.string(), mode: z.enum(['personal', 'team']),
  owner_user_ref: ref, role: WorkspaceRoleSchema,
})
export type WorkspaceInfo = z.infer<typeof WorkspaceInfoSchema>
export const WorkspaceMemberInputSchema = z.object({
  user_ref: ref, role: WorkspaceRoleSchema.exclude(['owner']),
  actor_kind: ActorKindSchema.optional(),
  provenance: z.object({
    caller_depth: z.number().int().min(0).max(2147483647),
    caller_source: z.enum(['session', 'herdr_plugin']),
  }).strict().optional(),
}).strict()
export type WorkspaceMemberInput = z.infer<typeof WorkspaceMemberInputSchema>
export const WorkspaceMemberSchema = z.object({ workspace_ref: ref, user_ref: ref, role: WorkspaceRoleSchema })

export const GrantCapabilityScopeSchema = z.enum(['command', 'tool', 'connector_egress', 'memory_write'])
export const GrantAskModeSchema = z.enum(['off', 'on_miss', 'always'])
export type GrantCapabilityScope = z.infer<typeof GrantCapabilityScopeSchema>
export type GrantAskMode = z.infer<typeof GrantAskModeSchema>
export const ApprovalGrantInputSchema = z.object({
  subject_kind: z.enum(['bot', 'team']),
  subject_ref: ref,
  capability_scope: GrantCapabilityScopeSchema,
  /** Exact action name, or "*" for all actions of this capability. */
  pattern: z.string().min(1).max(512),
  security_mode: z.enum(['deny', 'allowlist', 'full']),
  ask_mode: GrantAskModeSchema,
  max_uses: z.number().int().min(1).max(2147483647).nullable().optional(),
  expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
}).strict()
export const ApprovalGrantPatchSchema = ApprovalGrantInputSchema.partial().refine(p => Object.keys(p).length > 0)
export type ApprovalGrantInput = z.infer<typeof ApprovalGrantInputSchema>
export const ApprovalGrantSchema = ApprovalGrantInputSchema.extend({
  grant_ref: ref, workspace_ref: ref, owner_ref: z.string(), granted_by_user_ref: ref,
  max_uses: z.number().int().positive().nullable(), used_count: z.number().int().nonnegative(),
  remaining_uses: z.number().int().nonnegative().nullable(), expires_at: z.iso.datetime().nullable(),
  revoked_at: z.iso.datetime().nullable(), top_level_only: z.literal(true),
  configured_ask_mode: GrantAskModeSchema,
})
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>

export const WorkspacesResponseSchema = z.object({ workspaces: WorkspaceInfoSchema.array() })
export const WorkspaceMembersResponseSchema = z.object({ members: WorkspaceMemberSchema.array() })
export const ApprovalGrantsResponseSchema = z.object({ grants: ApprovalGrantSchema.array() })
