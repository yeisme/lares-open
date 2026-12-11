import { transportFailure } from '@pa/api-client/transport-result'
import type { AssetGovernanceTransport, SkillDraftInput } from '@pa/api-client/asset-governance-api'
import {
  ASSET_REF_RE, projectGovernanceVersion, digestOf, assetAccessLevels, formatLaresAssetUri, parseLaresAssetUri, type GovernanceGrant, type GovernanceGrantInput,
  type GovernanceVersion, type MemoryProposal, type StudioMemoryEntry, type StudioMemoryPatch, type StudioSkill,
} from '@pa/contracts'

type Fixtures = {
  workspace?: string; owner?: string; approvalMode?: boolean; deviceLocked?: boolean; untrusted?: boolean
  memory?: StudioMemoryEntry[]; skills?: StudioSkill[]; proposals?: MemoryProposal[]; versions?: GovernanceVersion[]; grants?: GovernanceGrant[]
}
const success = <T>(data: T) => ({ ok: true as const, data: structuredClone(data) })
const fail = (http_status: number, code: string) => transportFailure({ http_status, code, message: code, tone: 'error' })
const denied = () => fail(403, 'permission_denied')
const missing = () => fail(404, 'not_found')
const locked = () => fail(423, 'device_locked')
const now = () => new Date().toISOString()
const id = (prefix: string) => prefix + '_' + crypto.randomUUID()
const uriOf = (raw: string) => parseLaresAssetUri(ASSET_REF_RE.test(raw) ? 'lares://asset/' + raw : raw)

export class AssetGovernanceMock implements AssetGovernanceTransport {
  private enabled: boolean
  private readonly workspace: string
  private readonly owner: string
  private readonly memory: StudioMemoryEntry[]
  private readonly skills: StudioSkill[]
  private readonly proposals: MemoryProposal[]
  private readonly versions: GovernanceVersion[]
  private readonly grants: GovernanceGrant[]
  private readonly candidates = new Map<string, { entry: StudioMemoryEntry; revision?: number; remove: boolean }>()
  constructor(private readonly fixtures: Fixtures = {}) {
    this.enabled = fixtures.approvalMode ?? false
    this.workspace = fixtures.workspace ?? 'ws_personal'
    this.owner = fixtures.owner ?? 'yeisme'
    this.memory = structuredClone(fixtures.memory ?? [])
    this.skills = structuredClone(fixtures.skills ?? [])
    this.proposals = structuredClone(fixtures.proposals ?? [])
    this.versions = structuredClone(fixtures.versions ?? [])
    this.grants = structuredClone(fixtures.grants ?? [])
  }
  private manage() { return this.fixtures.untrusted ? denied() : this.fixtures.deviceLocked ? locked() : undefined }
  async getMemoryApprovalMode() { return this.manage() ?? success({ workspace_ref: this.workspace, owner_ref: this.owner, enabled: this.enabled }) }
  async setMemoryApprovalMode(enabled: boolean) {
    const err = this.manage()
    if (err) return err
    this.enabled = enabled
    return this.getMemoryApprovalMode()
  }
  async listMemoryProposals() { return this.manage() ?? success({ items: this.proposals.filter(p => p.workspace_ref === this.workspace && p.owner_ref === this.owner) }) }
  private async decide(ref: string, approve: boolean) {
    const err = this.manage()
    if (err) return err
    const p = this.proposals.find(p => p.proposal_ref === ref && p.owner_ref === this.owner && p.workspace_ref === this.workspace)
    if (!p) return missing()
    const status = approve ? 'approved' : 'rejected'
    if (p.status === status) return success(p)
    if (p.status !== 'pending_memory_proposal') return fail(409, 'already_decided')
    if (approve) {
      const before = this.memory.find(m => m.entry_ref === p.memory_key)
      const candidate = this.candidates.get(ref)
      if (candidate ? before?.revision !== candidate.revision : (before?.content ?? null) !== p.before_content) return fail(409, 'revision_conflict')
      const entry = candidate?.entry ?? this.entry({ ...before, bot_ref: p.bot_ref, content: p.proposed_content }, p.memory_key, before)
      await this.commit(entry, candidate?.remove ?? false, ref)
    }
    Object.assign(p, { status, decided_by: this.owner, decided_at: now() })
    return success(p)
  }
  approveMemoryProposal(ref: string) { return this.decide(ref, true) }
  rejectMemoryProposal(ref: string) { return this.decide(ref, false) }

  private access(uri: string, level: GovernanceGrant['access_level']) {
    return this.grants.some(g => g.workspace_ref === this.workspace && g.asset_uri === uri && !g.revoked_at &&
      ((g.subject_kind === 'user' && g.subject_ref === this.owner) || (g.subject_kind === 'workspace' && g.subject_ref === this.workspace)) &&
      assetAccessLevels.indexOf(g.access_level) >= assetAccessLevels.indexOf(level))
  }
  private history(uri: string) { return this.versions.filter(v => v.asset_uri === uri).sort((a, b) => a.version_number - b.version_number) }
  async resolveAsset(raw: string) {
    const p = uriOf(raw)
    if (!p.ok) return fail(400, 'invalid_argument')
    const uri = formatLaresAssetUri(p.value.ref)
    if (!this.access(uri, 'read')) return denied()
    const rows = this.history(uri)
    const v = p.value.version_id ? rows.find(v => v.version_id === p.value.version_id) : rows.at(-1)
    if (this.fixtures.deviceLocked && (v?.sensitive || rows.at(-1)?.sensitive)) return locked()
    if (!v || v.content_json.deleted === true || v.content_json.state === 'forgotten') return missing()
    return success(projectGovernanceVersion(v))
  }
  async listAssetVersions(uri: string) {
    const parsed = uriOf(uri)
    if (!parsed.ok || parsed.value.version_id || parsed.value.anchor) return fail(400, 'invalid_argument')
    uri = formatLaresAssetUri(parsed.value.ref)
    if (!this.access(uri, 'read')) return denied()
    const items = this.history(uri)
    return this.fixtures.deviceLocked && items.some(v => v.sensitive) ? locked() : success({ items: items.map(projectGovernanceVersion) })
  }
  async rollbackAssetVersion(uri: string, version: string) {
    const parsed = uriOf(uri)
    if (!parsed.ok || parsed.value.version_id || parsed.value.anchor) return fail(400, 'invalid_argument')
    uri = formatLaresAssetUri(parsed.value.ref)
    if (this.fixtures.untrusted || !this.access(uri, 'write')) return denied()
    if (this.fixtures.deviceLocked) return locked()
    const rows = this.history(uri)
    const old = rows.find(v => v.version_id === version)
    if (!old) return missing()
    if (old.kind === 'memory' && typeof old.content_json.entry_ref === 'string') {
      const existing = this.memory.find(m => m.entry_ref === old.content_json.entry_ref)
      if (existing) {
        await this.commit({ ...structuredClone(old.content_json) as StudioMemoryEntry, revision: existing.revision + 1, updated_at: now() }, false)
        const restored = this.history(uri).at(-1)!
        restored.content_json = structuredClone(old.content_json)
        restored.content_digest = old.content_digest
        return success(projectGovernanceVersion(restored))
      }
    }
    const v = { ...old, version_id: id('ver'), version_number: rows.at(-1)!.version_number + 1, created_at: now(), created_by: this.owner, approval_receipt_ref: null }
    this.versions.push(v)
    return success(projectGovernanceVersion(v))
  }
  async listAssetAcl(uri: string) {
    const parsed = uriOf(uri)
    if (!parsed.ok || parsed.value.version_id || parsed.value.anchor) return fail(400, 'invalid_argument')
    uri = formatLaresAssetUri(parsed.value.ref)
    return this.access(uri, 'admin') ? success({ items: this.grants.filter(g => g.asset_uri === uri && g.workspace_ref === this.workspace) }) : denied()
  }
  async grantAssetAcl(uri: string, input: GovernanceGrantInput) {
    const parsed = uriOf(uri)
    if (!parsed.ok || parsed.value.version_id || parsed.value.anchor) return fail(400, 'invalid_argument')
    uri = formatLaresAssetUri(parsed.value.ref)
    if (!this.access(uri, 'admin') || this.fixtures.untrusted || (input.subject_kind === 'workspace' && input.subject_ref !== this.workspace)) return denied()
    if (this.fixtures.deviceLocked) return locked()
    const grant = { ...input, workspace_ref: this.workspace, asset_uri: uri, granted_by: this.owner, revoked_at: null }
    const i = this.grants.findIndex(g => g.workspace_ref === this.workspace && g.asset_uri === uri && g.subject_kind === input.subject_kind && g.subject_ref === input.subject_ref)
    if (i < 0) this.grants.push(grant)
    else this.grants[i] = grant
    return success(grant)
  }
  async revokeAssetAcl(uri: string, input: Pick<GovernanceGrantInput, 'subject_kind' | 'subject_ref'>) {
    const parsed = uriOf(uri)
    if (!parsed.ok || parsed.value.version_id || parsed.value.anchor) return fail(400, 'invalid_argument')
    uri = formatLaresAssetUri(parsed.value.ref)
    if (!this.access(uri, 'admin') || this.fixtures.untrusted) return denied()
    if (this.fixtures.deviceLocked) return locked()
    const grant = this.grants.find(g => g.workspace_ref === this.workspace && g.asset_uri === uri && g.subject_ref === input.subject_ref && g.subject_kind === input.subject_kind)
    if (!grant) return missing()
    grant.revoked_at = now()
    return success(grant)
  }

  async listBotMemory(bot?: string, filter: { scope?: string; q?: string; limit?: number } = {}) {
    const items = this.memory.filter(m => m.owner_ref === this.owner && (!bot || !m.bot_ref || m.bot_ref === bot)
      && (!filter.scope || filter.scope === 'all' || m.scope_kind === filter.scope)
      && (!filter.q || (m.title + ' ' + m.content + ' ' + m.tags.join(' ')).toLowerCase().includes(filter.q.toLowerCase()))).slice(0, filter.limit ?? 100)
    return success({ items, total: items.length })
  }
  async listBotSkills(bot?: string) {
    const items = this.skills.filter(s => s.owner_ref === this.owner && (!bot || !s.bot_ref || s.bot_ref === bot || s.used_by.includes(bot)))
    const drafts = (await this.listBotMemory(bot, { scope: 'skill_draft' })).data.items
    return success({ items, total: items.length, drafts })
  }
  private entry(input: StudioMemoryPatch, ref: string, old?: StudioMemoryEntry): StudioMemoryEntry {
    return { entry_ref: ref, owner_ref: this.owner, title: input.title ?? old?.title ?? input.content?.slice(0, 80) ?? '',
      content: input.content?.trim() ?? old?.content ?? '', scope_kind: input.scope_kind ?? old?.scope_kind ?? 'episodic',
      bot_ref: input.bot_ref === undefined ? old?.bot_ref ?? null : input.bot_ref, tags: input.tags ?? old?.tags ?? [],
      source_ref: input.source_ref === undefined ? old?.source_ref ?? null : input.source_ref, locked: input.locked ?? old?.locked ?? false,
      revision: (old?.revision ?? 0) + 1, created_at: old?.created_at ?? now(), updated_at: now() }
  }
  private async commit(entry: StudioMemoryEntry, remove: boolean, receipt?: string) {
    const i = this.memory.findIndex(m => m.entry_ref === entry.entry_ref)
    if (i >= 0) this.memory.splice(i, 1)
    if (!remove) this.memory.push(entry)
    const uri = formatLaresAssetUri(entry.entry_ref)
    const version = this.history(uri).length + 1
    const content = remove ? { deleted: true } : { ...entry }
    this.versions.push({ asset_uri: uri, kind: 'memory', title: entry.title, sensitive: true, content_json: content,
      content_digest: digestOf(content),
      version_id: id('ver'), version_number: version, created_at: now(), created_by: this.owner, approval_receipt_ref: receipt ?? null })
    if (version === 1) this.grants.push({ workspace_ref: this.workspace, asset_uri: uri, subject_kind: 'user', subject_ref: this.owner, access_level: 'admin', granted_by: this.owner, revoked_at: null })
  }
  private propose(entry: StudioMemoryEntry, old?: StudioMemoryEntry, remove = false) {
    const p: MemoryProposal = { proposal_ref: id('mp'), workspace_ref: this.workspace, owner_ref: this.owner, bot_ref: entry.bot_ref, memory_key: entry.entry_ref,
      before_content: old?.content ?? null, proposed_content: remove ? '' : entry.content, diff_summary: { before: old?.content ?? null, proposed: remove ? '' : entry.content },
      source_actor: this.owner, status: 'pending_memory_proposal', approval_required: true, decided_by: null, decided_at: null, created_at: now() }
    this.proposals.push(p)
    this.candidates.set(p.proposal_ref, { entry, revision: old?.revision, remove })
    return success(p)
  }
  async createBotMemory(input: StudioMemoryPatch & { content: string }) {
    if (!input.content.trim() || input.content.trim().length > 20000) return fail(400, 'invalid_argument')
    const entry = this.entry(input, id('mem'))
    if (this.enabled && this.fixtures.untrusted) return this.propose(entry)
    await this.commit(entry, false)
    return success(entry)
  }
  async updateBotMemory(ref: string, input: StudioMemoryPatch) {
    const old = this.memory.find(m => m.entry_ref === ref && m.owner_ref === this.owner)
    if (!old) return missing()
    if (input.expected_revision !== undefined && input.expected_revision !== old.revision) return fail(409, 'revision_conflict')
    if (old.locked && input.locked !== false) return fail(409, 'entry_locked')
    const entry = this.entry(input, ref, old)
    if (this.enabled && this.fixtures.untrusted) return this.propose(entry, old)
    await this.commit(entry, false)
    return success(entry)
  }
  async deleteBotMemory(ref: string) {
    const old = this.memory.find(m => m.entry_ref === ref && m.owner_ref === this.owner)
    if (!old) return missing()
    if (old.locked) return fail(409, 'entry_locked')
    if (this.enabled && this.fixtures.untrusted) return this.propose(old, old, true)
    await this.commit(old, true)
    return success({ deleted: true as const, entry_ref: ref })
  }
  proposeBotSkill(input: SkillDraftInput) {
    return this.createBotMemory({ ...input, content: input.skill_markdown, source_ref: input.source_run_ref, scope_kind: 'skill_draft' })
  }
  async approveBotSkill(ref: string) {
    const i = this.memory.findIndex(m => m.entry_ref === ref && m.owner_ref === this.owner && m.scope_kind === 'skill_draft')
    if (i < 0) return missing()
    const draft = this.memory.splice(i, 1)[0]!
    const skill: StudioSkill = { skill_ref: id('skill'), owner_ref: this.owner, bot_ref: draft.bot_ref, name: draft.title, display_name: draft.title, title: draft.title,
      description: draft.trigger_hint ?? '', trigger_hint: draft.trigger_hint ?? '', skill_markdown: draft.content, source: 'agent_made', state: 'enabled',
      used_by: draft.bot_ref ? [draft.bot_ref] : [], source_run_ref: draft.source_ref, source_entry_ref: draft.entry_ref, revision: 1, updated_at: now() }
    this.skills.push(skill)
    return success(skill)
  }
}
