import { z } from 'zod'
import { normalizeCollectionPath } from './asset-library'
import { ASSET_REF_RE, ASSET_VERSION_ID_RE, hasForbiddenHostPathDeep, parseLaresAssetUri } from './asset-uri'
import { isoDateTimeSchema } from './assets-hub'

export const ASSET_REGISTRY_SCHEMA = 'lares.asset_registry.v1' as const
export const UNIFIED_ASSET_KINDS = [
  'artifact', 'workspace_file', 'skill', 'memory', 'prompt_app', 'blueprint', 'bot_preset', 'context_pack',
] as const
export type UnifiedAssetKind = (typeof UNIFIED_ASSET_KINDS)[number]
export const ASSET_LIFECYCLE_STATES = ['draft', 'active', 'deprecated', 'archived'] as const
export type AssetLifecycleState = (typeof ASSET_LIFECYCLE_STATES)[number]
export const ASSET_VISIBILITY_SCOPES = ['private', 'team', 'workspace', 'public'] as const
export type AssetVisibilityScope = (typeof ASSET_VISIBILITY_SCOPES)[number]
export const ASSET_ACL_PERMISSIONS = ['read', 'use', 'edit', 'publish', 'admin'] as const
export type AssetAclPermission = (typeof ASSET_ACL_PERMISSIONS)[number]

const text = z.string().min(1)
const versionId = z.string().regex(ASSET_VERSION_ID_RE)
export const assetAclGrantSchema = z.object({
  grant_id: text,
  principal_kind: z.enum(['user', 'bot', 'team', 'role']),
  principal_ref: text,
  permissions: z.array(z.enum(ASSET_ACL_PERMISSIONS)),
  granted_by: text,
  granted_at: isoDateTimeSchema,
  expires_at: isoDateTimeSchema.optional(),
})
export type AssetAclGrant = z.infer<typeof assetAclGrantSchema>

export const assetVersionSnapshotSchema = z.object({
  version_id: versionId,
  version_number: z.number().int().positive(),
  parent_version_id: versionId.optional(),
  content_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/i),
  created_by: text,
  created_at: isoDateTimeSchema,
  change_summary: z.string(),
  payload_ref: text,
  approval_receipt_ref: text.optional(),
}).readonly()
export type AssetVersionSnapshot = z.infer<typeof assetVersionSnapshotSchema>

const kindPrefix: Record<UnifiedAssetKind, string> = {
  artifact: 'art_', workspace_file: 'ast_', skill: 'skl_', memory: 'mem_',
  prompt_app: 'app_', blueprint: 'tpl_', bot_preset: 'preset_', context_pack: 'cpk_',
}
export function assetKindOf(ref: string): UnifiedAssetKind {
  const kind = UNIFIED_ASSET_KINDS.find(kind => ref.startsWith(kindPrefix[kind]))
  if (!kind) throw new Error('Unknown asset prefix')
  return kind
}
export const assetRegistryEntrySchema = z.object({
  schema: z.literal(ASSET_REGISTRY_SCHEMA),
  asset_ref: z.string().regex(ASSET_REF_RE),
  agent_uri: z.string(),
  asset_kind: z.enum(UNIFIED_ASSET_KINDS),
  title: text,
  summary: z.string().optional(),
  lifecycle: z.enum(ASSET_LIFECYCLE_STATES),
  visibility: z.enum(ASSET_VISIBILITY_SCOPES),
  owner_ref: text,
  team_ref: text.optional(),
  bot_ref: text.optional(),
  run_ref: text.optional(),
  collection: text.refine((path) => normalizeCollectionPath(path) === path).optional(),
  tags: z.array(text),
  starred: z.boolean(),
  rating: z.literal([1, 2, 3, 4, 5]).optional(),
  current_version_id: versionId,
  revision: z.number().int().nonnegative(),
  acl_grants: z.array(assetAclGrantSchema),
  write_gate_required: z.boolean(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
  trashed_at: isoDateTimeSchema.optional(),
}).refine((entry) => {
  const uri = parseLaresAssetUri(entry.agent_uri)
  return uri.ok && uri.value.ref === entry.asset_ref
}, { path: ['agent_uri'], message: 'Expected an opaque URI for this asset_ref' })
  .refine(entry => entry.asset_ref.startsWith(kindPrefix[entry.asset_kind]), { path: ['asset_kind'], message: 'Kind does not match asset_ref prefix' })
export type AssetRegistryEntry = z.infer<typeof assetRegistryEntrySchema>

export const assetSubjectKinds = ['workspace', 'team', 'bot', 'user'] as const
export const assetAccessLevels = ['read', 'write', 'admin'] as const
export const governanceGrantInputSchema = z.object({
  subject_kind: z.enum(assetSubjectKinds), subject_ref: text.max(256), access_level: z.enum(assetAccessLevels),
})
export const governanceGrantSchema = governanceGrantInputSchema.extend({
  workspace_ref: text, asset_uri: text, granted_by: text, revoked_at: isoDateTimeSchema.nullable(),
})
export type GovernanceGrantInput = z.infer<typeof governanceGrantInputSchema>
export type GovernanceGrant = z.infer<typeof governanceGrantSchema>
export const governanceVersionSchema = z.object({
  asset_uri: text, version_id: versionId, version_number: z.number().int().positive(),
  kind: z.enum(UNIFIED_ASSET_KINDS), title: z.string(), content_digest: text,
  content_json: z.record(z.string(), z.unknown()), sensitive: z.boolean(), created_by: text,
  created_at: isoDateTimeSchema, approval_receipt_ref: text.nullable(),
})
export type GovernanceVersion = z.infer<typeof governanceVersionSchema>
export const memoryApprovalModeSchema = z.object({ workspace_ref: text, owner_ref: text, enabled: z.boolean() })
export const memoryProposalSchema = z.object({
  proposal_ref: text, workspace_ref: text, owner_ref: text, bot_ref: text.nullable(), memory_key: text,
  before_content: z.string().nullable(), proposed_content: z.string(),
  diff_summary: z.object({ before: z.string().nullable(), proposed: z.string() }).readonly(),
  source_actor: text, status: z.enum(['pending_memory_proposal', 'approved', 'rejected']),
  approval_required: z.boolean(), decided_by: text.nullable(), decided_at: isoDateTimeSchema.nullable(),
  created_at: isoDateTimeSchema,
})
export type MemoryProposal = z.infer<typeof memoryProposalSchema>

export const studioMemorySchema = z.object({
  entry_ref: text, owner_ref: text, scope_kind: z.enum(['user_core', 'bot_core', 'episodic', 'skill_draft']),
  bot_ref: text.nullable(), title: z.string(), content: z.string(), tags: z.array(z.string()), source_ref: text.nullable(),
  locked: z.boolean(), revision: z.number(), created_at: isoDateTimeSchema, updated_at: isoDateTimeSchema,
  trigger_hint: z.string().optional(),
})
export const studioSkillSchema = z.object({
  skill_ref: text, owner_ref: text, bot_ref: text.nullable(), name: text, display_name: text, title: text,
  description: z.string(), trigger_hint: z.string(), skill_markdown: z.string(), source: z.enum(['agent_made', 'imported', 'local', 'yeisme']),
  state: z.enum(['enabled', 'disabled', 'invalid']), used_by: z.array(text), revision: z.number(),
  source_run_ref: text.nullable(), source_entry_ref: text.nullable(), updated_at: isoDateTimeSchema,
})
export type StudioMemoryEntry = z.infer<typeof studioMemorySchema>
export type StudioSkill = z.infer<typeof studioSkillSchema>
export type StudioMemoryPatch = Partial<Pick<StudioMemoryEntry, 'scope_kind' | 'bot_ref' | 'content' | 'title' | 'tags' | 'locked' | 'source_ref'>> & { expected_revision?: number }
export const studioMemoryWriteSchema = z.union([studioMemorySchema, memoryProposalSchema])
export const studioMemoryDeleteSchema = z.union([z.object({ deleted: z.literal(true), entry_ref: z.string() }), memoryProposalSchema])
export const memoryProposalListSchema = z.object({ items: memoryProposalSchema.array() })
export const governanceVersionListSchema = z.object({ items: governanceVersionSchema.array() })
export const governanceGrantListSchema = z.object({ items: governanceGrantSchema.array() })
export const studioMemoryListSchema = z.object({ items: studioMemorySchema.array(), total: z.number() })
export const studioSkillListSchema = z.object({ items: studioSkillSchema.array(), drafts: studioMemorySchema.array(), total: z.number() })

function unsafeText(text: string) {
  // The shared URI guard covers host path fields and known platform roots. Also catch
  // arbitrary absolute POSIX locations embedded in prose, quoted keys or diffs.
  return hasForbiddenHostPathDeep(text) || /(?:^|[\s"'(=,:])\/(?![\s/])[^\s]*/.test(text);
}
function hasUnsafeKeyOrText(value: unknown): boolean {
  if (typeof value === 'string') return unsafeText(value);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([k, v]) => unsafeText(k) || hasUnsafeKeyOrText(v));
}
function safeContent(data: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(data).filter(([key, value]) =>
    !unsafeText(key) && !hasForbiddenHostPathDeep({ [key]: value }) && !hasUnsafeKeyOrText(value)));
}

/** Safe wire projection for both the live transport and explicit demo fixtures. */
export function projectGovernanceVersion(version: GovernanceVersion): GovernanceVersion {
  return { ...version, title: unsafeText(version.title) ? '[redacted]' : version.title,
    created_by: unsafeText(version.created_by) ? '[redacted]' : version.created_by, content_json: safeContent(version.content_json) }
}
