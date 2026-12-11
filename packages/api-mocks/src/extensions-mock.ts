import {
  ExtensionsApiError,
  type ConnectorLink,
  type ConnectorLinkDraft,
  type ExtensionsTransport,
  type LinkDirection,
  type PluginAction,
  type PluginManifestDraft,
  type PluginPermissions,
  type PluginState,
  type ExtPluginTier,
  type PluginView,
  type SkillAssetDetail,
  type SkillAssetList,
  type SkillAssetRow,
  type SkillBindTarget,
  type SkillImportDraft,
} from '@pa/api-client/extensions-api'

const AGO = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
const hex = (n: number) => `sha256:${String(n).repeat(8).padEnd(64, 'a')}`

const TEAM_MEMBERS: Record<string, string[]> = {
  team_drama_studio: ['bot_drama_writer', 'bot_media_producer', 'bot_pinax_archivist'],
  team_daily_steward: ['bot_hermes_steward', 'bot_pinax_archivist'],
  team_research_cell: ['bot_research_lead', 'bot_external_cli_guard'],
}

const skill = (skill_ref: string, name: string, description: string, source: string, state: 'enabled' | 'disabled', tags: string[], bots: string[], files: number, bytes: number, version = '1.0.0'): SkillAssetRow => ({
  skill_ref, name, description, source, state, revision: 1, tags, version, version_count: 1, file_count: files, total_bytes: bytes, bound_bots: bots, bound_teams: [],
})

/** 演示：插件 / Skills 资产 / 连接器绑定都在内存里；写操作只改内存 */
export class MockExtensionsTransport implements ExtensionsTransport {
  private plugins: PluginView[] = [
    { id: 'pl_weekly_digest', name: '周报摘要', version: '1.2.0', tier: 'declarative', state: 'enabled', revision: 2, digest_sha256: hex(1), signature_status: 'verified', permissions: ['todo.read', 'artifact.read'], network_allowlist: [], ui_slots: [], installed_at: AGO(240) },
    { id: 'pl_notion_sync', name: 'Notion 同步', version: '0.8.1', tier: 'mcp', state: 'enabled', revision: 3, digest_sha256: hex(2), signature_status: 'verified', permissions: ['todo.read', 'todo.write', 'network.fetch'], network_allowlist: ['api.notion.com'], ui_slots: [], installed_at: AGO(120) },
    { id: 'pl_shot_board', name: '分镜看板', version: '0.3.0', tier: 'ui_sandbox', state: 'disabled', revision: 1, digest_sha256: hex(3), signature_status: 'unsigned', permissions: ['artifact.read'], network_allowlist: [], ui_slots: ['bots.inspector', 'assets.preview'], entry: 'index.html', installed_at: AGO(48) },
    { id: 'pl_ocr_worker', name: 'OCR 工人', version: '0.1.4', tier: 'worker_sandbox', state: 'faulted', revision: 4, digest_sha256: hex(4), signature_status: 'verified', permissions: ['artifact.read', 'artifact.write'], network_allowlist: [], ui_slots: [], fault_detail: '工人进程连续 3 次超时退出', installed_at: AGO(72) },
  ]
  private skills: SkillAssetRow[] = [
    skill('sk_internet_access', 'internet-access', '搜索、抓取网页、核对来源。', 'yeisme', 'enabled', ['research'], ['bot_research_lead', 'bot_hermes_steward'], 6, 18_400, '1.4.0'),
    skill('sk_storyboard', 'storyboard', '把剧本拆成分镜与镜头表。', 'local', 'enabled', ['drama', 'video'], ['bot_drama_writer'], 4, 9_200, '0.9.0'),
    skill('sk_pdf', 'pdf', '提取 PDF 文字与表格。', 'imported', 'enabled', ['docs'], ['bot_pinax_archivist'], 12, 64_800, '1.0.3'),
    skill('sk_weekly_report', 'weekly-report', '汇总一周完成的待办与成果。', 'agent_made', 'disabled', ['report'], [], 2, 1_800, '0.2.0'),
  ]
  private links: ConnectorLink[] = [
    { link_id: 'cl_1', connector_ref: 'cn_fake_feishu', bot_ref: 'bot_hermes_steward', direction: 'both', enabled: true, created_at: AGO(60) },
    { link_id: 'cl_2', connector_ref: 'cn_hermes_feishu', team_ref: 'team_drama_studio', direction: 'inbound', enabled: false, created_at: AGO(30) },
  ]
  private seq = 10

  private plugin(id: string) {
    const p = this.plugins.find((x) => x.id === id)
    if (!p) throw new ExtensionsApiError(404, 'not_found', '插件不存在。')
    return p
  }
  private skillRow(ref: string) {
    const s = this.skills.find((x) => x.skill_ref === ref)
    if (!s) throw new ExtensionsApiError(404, 'not_found', 'Skill 不存在。')
    return s
  }
  private targetBots(t: SkillBindTarget) {
    if ('bot_ref' in t) return { bots: [t.bot_ref], team: null as string | null }
    return { bots: TEAM_MEMBERS[t.team_ref] ?? [], team: t.team_ref }
  }

  async listPlugins(q: { state?: PluginState; tier?: ExtPluginTier } = {}) {
    return this.plugins.filter((p) => (!q.state || p.state === q.state) && (!q.tier || p.tier === q.tier)).map((p) => ({ ...p }))
  }
  async listPluginsWithDiagnostics(q: { state?: PluginState; tier?: ExtPluginTier } = {}) {
    return { plugins: await this.listPlugins(q) }
  }
  async uninstallPlugin(_id: string, _expectedRevision?: number): Promise<{ ok: true }> {
    throw new ExtensionsApiError(501, 'unsupported', 'mock 控制面不执行卸载，插件没有被改动。')
  }
  async pluginPermissions(id: string): Promise<PluginPermissions> {
    const p = this.plugin(id)
    return { permissions: [...p.permissions], network_allowlist: [...p.network_allowlist], tier: p.tier, signature_status: p.signature_status, sandboxed: p.tier !== 'declarative' }
  }
  async installPlugin(draft: PluginManifestDraft) {
    if (this.plugins.some((p) => p.id === draft.id)) throw new ExtensionsApiError(409, 'conflict', '这个插件已经装过了。')
    if (!draft.id.trim() || !draft.name.trim() || !draft.version.trim()) throw new ExtensionsApiError(400, 'invalid_argument', 'id、名称、版本都要填。')
    const digest = draft.digest_sha256 ?? ''
    const plugin: PluginView = {
      id: draft.id, name: draft.name, version: draft.version, tier: draft.tier, state: 'installed', revision: 1,
      digest_sha256: digest || hex(9), signature_status: digest ? 'verified' : 'unsigned', permissions: draft.permissions ?? [],
      network_allowlist: draft.network_allowlist ?? [], ui_slots: draft.ui_slots ?? [], ...(draft.entry ? { entry: draft.entry } : {}), installed_at: new Date().toISOString(),
    }
    this.plugins.push(plugin)
    return { plugin: { ...plugin }, digest_verified: Boolean(digest) }
  }
  async pluginAction(id: string, action: PluginAction, expectedRevision?: number) {
    const p = this.plugin(id)
    if (expectedRevision !== undefined && expectedRevision !== p.revision) throw new ExtensionsApiError(409, 'revision_conflict', '插件刚被改过，请刷新后重试。')
    if (p.state === 'killed' && action !== 'rollback') throw new ExtensionsApiError(409, 'invalid_state', '已被强制停用，只能回滚。')
    p.state = action === 'enable' ? 'enabled' : action === 'disable' ? 'disabled' : action === 'kill' ? 'killed' : 'disabled'
    if (action === 'rollback') delete p.fault_detail
    p.revision += 1
    return { ...p }
  }
  async listSkillAssets(q: { tag?: string; source?: string; q?: string } = {}): Promise<SkillAssetList> {
    const needle = q.q?.toLowerCase()
    const skills = this.skills.filter((s) => (!q.tag || s.tags.includes(q.tag)) && (!q.source || s.source === q.source) && (!needle || `${s.name} ${s.description ?? ''}`.toLowerCase().includes(needle)))
    const tag_counts: Record<string, number> = {}
    for (const s of this.skills) for (const t of s.tags) tag_counts[t] = (tag_counts[t] ?? 0) + 1
    return { skills: skills.map((s) => ({ ...s })), tag_counts }
  }
  async skillAsset(ref: string): Promise<SkillAssetDetail> {
    const s = this.skillRow(ref)
    return {
      skill: { ...s },
      versions: [{ version: s.version ?? '1.0.0', imported_at: AGO(100), digest_sha256: hex(5) }],
      files: [{ path: 'SKILL.md', size: 1_240 }, ...Array.from({ length: Math.max(0, s.file_count - 1) }, (_, i) => ({ path: `references/part-${i + 1}.md`, size: Math.round(s.total_bytes / Math.max(1, s.file_count)) }))],
      origin: { source: s.source },
    }
  }
  async setSkillTags(ref: string, tags: string[]) {
    if (tags.length > 8 || tags.some((t) => t.length > 24)) throw new ExtensionsApiError(400, 'invalid_argument', '标签最多 8 个，每个不超过 24 个字符。')
    this.skillRow(ref).tags = tags
  }
  async bindSkill(ref: string, target: SkillBindTarget) {
    const s = this.skillRow(ref)
    const { bots, team } = this.targetBots(target)
    s.bound_bots = [...new Set([...s.bound_bots, ...bots])]
    if (team) s.bound_teams = [...new Set([...s.bound_teams, team])]
  }
  async unbindSkill(ref: string, target: SkillBindTarget) {
    const s = this.skillRow(ref)
    const { bots, team } = this.targetBots(target)
    s.bound_bots = s.bound_bots.filter((b) => !bots.includes(b))
    if (team) s.bound_teams = s.bound_teams.filter((t) => t !== team)
  }
  async importSkill(draft: SkillImportDraft) {
    if (draft.source === 'url' && !/^https:\/\//i.test(draft.location)) throw new ExtensionsApiError(400, 'invalid_argument', '只支持 https 地址。')
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(draft.name)) throw new ExtensionsApiError(400, 'invalid_argument', '名称只能用小写字母、数字和连字符。')
    const ref = `imported-${draft.name}`
    if (this.skills.some((s) => s.skill_ref === ref && s.version === (draft.version ?? '1.0.0'))) throw new ExtensionsApiError(409, 'conflict', '这个版本已经导入过了。')
    const row = skill(ref, draft.name, draft.description ?? '', 'imported', 'disabled', draft.tags ?? [], [], 1, 0, draft.version ?? '1.0.0')
    this.skills.push(row)
    return { ...row }
  }
  async listConnectorLinks(q: { connectorRef?: string; targetRef?: string } = {}) {
    return this.links.filter((l) => (!q.connectorRef || l.connector_ref === q.connectorRef) && (!q.targetRef || l.bot_ref === q.targetRef || l.team_ref === q.targetRef)).map((l) => ({ ...l }))
  }
  async linkConnector(draft: ConnectorLinkDraft) {
    if (Boolean(draft.bot_ref) === Boolean(draft.team_ref)) throw new ExtensionsApiError(400, 'invalid_argument', '要选一个 Bot 或一个团队。')
    const old = this.links.find((l) => l.connector_ref === draft.connector_ref && l.bot_ref === draft.bot_ref && l.team_ref === draft.team_ref)
    const direction: LinkDirection = draft.direction ?? 'both'
    if (old) {
      Object.assign(old, { direction, enabled: draft.enabled ?? old.enabled })
      return { link: { ...old }, replaced: true }
    }
    const link: ConnectorLink = { link_id: `cl_${(this.seq += 1)}`, connector_ref: draft.connector_ref, direction, enabled: draft.enabled ?? true, created_at: new Date().toISOString(), ...(draft.bot_ref ? { bot_ref: draft.bot_ref } : { team_ref: draft.team_ref! }) }
    this.links.push(link)
    return { link: { ...link }, replaced: false }
  }
  async updateConnectorLink(linkId: string, patch: { direction?: LinkDirection; enabled?: boolean }) {
    const l = this.links.find((x) => x.link_id === linkId)
    if (!l) throw new ExtensionsApiError(404, 'not_found', '绑定不存在。')
    Object.assign(l, patch)
    return { ...l }
  }
  async unlinkConnector(linkId: string) {
    if (!this.links.some((x) => x.link_id === linkId)) throw new ExtensionsApiError(404, 'not_found', '绑定不存在。')
    this.links = this.links.filter((x) => x.link_id !== linkId)
  }
}
