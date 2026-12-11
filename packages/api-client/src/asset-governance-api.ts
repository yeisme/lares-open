import {
  governanceGrantSchema, governanceVersionSchema, memoryApprovalModeSchema, memoryProposalSchema, studioSkillSchema,
  studioMemoryWriteSchema, studioMemoryDeleteSchema, memoryProposalListSchema, governanceVersionListSchema, governanceGrantListSchema, studioMemoryListSchema, studioSkillListSchema,
  type GovernanceGrantInput, type StudioMemoryPatch,
} from '@pa/contracts'
import { ResultHttpTransport } from './transport-result'

const memory = '/v1/memory'
const asset = (uri: string, action: string) => '/v1/assets/' + encodeURIComponent(uri) + '/' + action
const proposal = (ref: string, decision: string) => memory + '/proposals/' + encodeURIComponent(ref) + '/' + decision
type MemoryQuery = { scope?: string; q?: string; limit?: number }
export type SkillDraftInput = { bot_ref?: string | null; title: string; trigger_hint?: string; skill_markdown: string; source_run_ref?: string }
export class AssetGovernanceApi extends ResultHttpTransport {
  constructor(baseUrl?: string, fetchImpl?: typeof fetch, readonly workspaceRef?: string) { super(baseUrl, fetchImpl) }
  private get query() { return { workspace_ref: this.workspaceRef } }
  getMemoryApprovalMode() { return this.request(memory + '/approval-mode', memoryApprovalModeSchema, { query: this.query }) }
  setMemoryApprovalMode(enabled: boolean) {
    return this.request(memory + '/approval-mode', memoryApprovalModeSchema, { method: 'PUT', query: this.query, body: { enabled } })
  }
  listMemoryProposals() { return this.request(memory + '/proposals', memoryProposalListSchema, { query: this.query }) }
  approveMemoryProposal(ref: string) { return this.request(proposal(ref, 'approve'), memoryProposalSchema, { method: 'POST', query: this.query }) }
  rejectMemoryProposal(ref: string) { return this.request(proposal(ref, 'reject'), memoryProposalSchema, { method: 'POST', query: this.query }) }
  resolveAsset(uri: string) { return this.request('/v1/assets/resolve', governanceVersionSchema, { method: 'POST', query: this.query, body: { uri } }) }
  listAssetVersions(uri: string) { return this.request(asset(uri, 'versions'), governanceVersionListSchema, { query: this.query }) }
  rollbackAssetVersion(uri: string, versionId: string) {
    return this.request(asset(uri, 'rollback'), governanceVersionSchema, { method: 'POST', query: this.query, body: { version_id: versionId } })
  }
  listAssetAcl(uri: string) { return this.request(asset(uri, 'acl'), governanceGrantListSchema, { query: this.query }) }
  grantAssetAcl(uri: string, input: GovernanceGrantInput) {
    return this.request(asset(uri, 'acl'), governanceGrantSchema, { method: 'POST', query: this.query, body: input })
  }
  revokeAssetAcl(uri: string, subject: Pick<GovernanceGrantInput, 'subject_kind' | 'subject_ref'>) {
    return this.request(asset(uri, 'acl'), governanceGrantSchema, { method: 'DELETE', query: this.query, body: subject })
  }
  listBotMemory(botRef?: string, filter: MemoryQuery = {}) {
    return this.request(memory + '/entries', studioMemoryListSchema,
      { query: { ...this.query, bot_ref: botRef, ...filter } })
  }
  listBotSkills(botRef?: string) {
    return this.request(memory + '/skills', studioSkillListSchema,
      { query: { ...this.query, bot_ref: botRef } })
  }
  createBotMemory(input: StudioMemoryPatch & { content: string }) {
    return this.request(memory + '/entries', studioMemoryWriteSchema, { method: 'POST', query: this.query, body: input })
  }
  updateBotMemory(ref: string, input: StudioMemoryPatch) {
    return this.request(memory + '/entries/' + encodeURIComponent(ref), studioMemoryWriteSchema, { method: 'PATCH', query: this.query, body: input })
  }
  deleteBotMemory(ref: string) {
    return this.request(memory + '/entries/' + encodeURIComponent(ref), studioMemoryDeleteSchema, { method: 'DELETE', query: this.query })
  }
  proposeBotSkill(input: SkillDraftInput) {
    return this.request(memory + '/skills/propose', studioMemoryWriteSchema, { method: 'POST', query: this.query, body: input })
  }
  approveBotSkill(ref: string) {
    return this.request(memory + '/skills/' + encodeURIComponent(ref) + '/approve', studioSkillSchema, { method: 'POST', query: this.query })
  }
}
export type AssetGovernanceTransport = Pick<AssetGovernanceApi, Exclude<keyof AssetGovernanceApi, 'workspaceRef'>>
export type MemoryProposalsTransport = Pick<AssetGovernanceTransport, 'getMemoryApprovalMode' | 'setMemoryApprovalMode' | 'listMemoryProposals' | 'approveMemoryProposal' | 'rejectMemoryProposal'>
