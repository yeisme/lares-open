import { defaultBaseUrl } from './orchestration-http'
import { getDevUserRef } from './dev-user'

/** 插件管理 / Skills 资产 / 连接器绑定。旧控制面 404，调用方按 unsupported 处理 */
export type ExtPluginTier = 'declarative' | 'mcp' | 'worker_sandbox' | 'ui_sandbox'
export const EXT_PLUGIN_TIERS: readonly ExtPluginTier[] = ['declarative', 'mcp', 'worker_sandbox', 'ui_sandbox']
export type PluginState = 'installed' | 'enabled' | 'disabled' | 'killed' | 'faulted' | 'rolled_back'

export interface PluginDiagnostic {
  code: string
  severity: 'info' | 'warning' | 'error'
  summary: string
  at?: string
  recovery?: 'enable' | 'rollback' | 'reinstall' | 'contact_owner' | 'none'
  slot_ref?: string
  correlation_id?: string
}

export interface PluginView {
  id: string
  name: string
  version: string
  tier: ExtPluginTier
  state: PluginState
  revision: number
  digest_sha256: string
  signature_status: string
  permissions: string[]
  network_allowlist: string[]
  ui_slots: string[]
  entry?: string
  fault_detail?: string
  diagnostics?: PluginDiagnostic[]
  installed_at: string
}
export interface PluginPermissions {
  permissions: string[]
  network_allowlist: string[]
  tier: ExtPluginTier
  signature_status: string
  sandboxed: boolean
}
export interface PluginManifestDraft {
  id: string
  name: string
  version: string
  tier: ExtPluginTier
  permissions?: string[]
  network_allowlist?: string[]
  ui_slots?: string[]
  entry?: string
  digest_sha256?: string
}
export type PluginAction = 'enable' | 'disable' | 'kill' | 'rollback'

export interface SkillAssetRow {
  skill_ref: string
  name: string
  description?: string
  source: string
  state: 'enabled' | 'disabled'
  revision: number
  tags: string[]
  version?: string
  version_count: number
  file_count: number
  total_bytes: number
  bound_bots: string[]
  bound_teams: string[]
}
export interface SkillAssetList {
  skills: SkillAssetRow[]
  tag_counts: Record<string, number>
}
export interface SkillAssetDetail {
  skill: SkillAssetRow
  versions: Array<{ version: string; imported_at?: string; digest_sha256?: string }>
  files: Array<{ path: string; size: number }>
  origin?: { source: string; location?: string }
}
export interface SkillImportDraft {
  source: 'url' | 'path'
  location: string
  name: string
  version?: string
  description?: string
  tags?: string[]
}
export type SkillBindTarget = { bot_ref: string } | { team_ref: string }

export type LinkDirection = 'inbound' | 'outbound' | 'both'
export interface ConnectorLink {
  link_id: string
  connector_ref: string
  bot_ref?: string
  team_ref?: string
  direction: LinkDirection
  enabled: boolean
  created_at?: string
}
export interface ConnectorLinkDraft {
  connector_ref: string
  bot_ref?: string
  team_ref?: string
  direction?: LinkDirection
  enabled?: boolean
}

const newIdempotencyKey = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** 稳定卸载幂等键：同一插件同一修订号复用同一键 */
export const uninstallIdempotencyKey = (id: string, expectedRevision?: number): string =>
  `uninstall_${id}_${expectedRevision ?? 'latest'}`

export class ExtensionsApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly correlationId?: string) {
    super(message)
  }
}
export const isExtensionsUnsupported = (e: unknown): boolean =>
  e instanceof ExtensionsApiError && (e.status === 404 || e.status === 405 || e.status === 501 || e.status === 0)

export interface ExtensionsTransport {
  listPlugins(q?: { state?: PluginState; tier?: ExtPluginTier }): Promise<PluginView[]>
  listPluginsWithDiagnostics?(q?: { state?: PluginState; tier?: ExtPluginTier }): Promise<{ plugins: PluginView[]; diagnostics?: PluginDiagnostic[] }>
  pluginPermissions(id: string): Promise<PluginPermissions>
  installPlugin(draft: PluginManifestDraft): Promise<{ plugin: PluginView; digest_verified: boolean }>
  pluginAction(id: string, action: PluginAction, expectedRevision?: number): Promise<PluginView>
  uninstallPlugin?(id: string, expectedRevision?: number, opts?: { idempotencyKey?: string }): Promise<{ ok: true }>
  listSkillAssets(q?: { tag?: string; source?: string; q?: string }): Promise<SkillAssetList>
  skillAsset(ref: string): Promise<SkillAssetDetail>
  setSkillTags(ref: string, tags: string[]): Promise<void>
  bindSkill(ref: string, target: SkillBindTarget): Promise<void>
  unbindSkill(ref: string, target: SkillBindTarget): Promise<void>
  importSkill(draft: SkillImportDraft): Promise<SkillAssetRow>
  listConnectorLinks(q?: { connectorRef?: string; targetRef?: string }): Promise<ConnectorLink[]>
  linkConnector(draft: ConnectorLinkDraft): Promise<{ link: ConnectorLink; replaced: boolean }>
  updateConnectorLink(linkId: string, patch: { direction?: LinkDirection; enabled?: boolean }): Promise<ConnectorLink>
  unlinkConnector(linkId: string): Promise<void>
}

const qs = (o: Record<string, string | number | boolean | undefined>) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

export class HttpExtensionsTransport implements ExtensionsTransport {
  constructor(private readonly baseUrl = '') {}
  private async call<T>(
    path: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<T> {
    let res: Response
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-User-Ref': getDevUserRef(),
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': newIdempotencyKey() } : {}),
        ...init.headers,
      }
      res = await fetch(`${this.baseUrl}${path}`, {
        method: init.method ?? 'GET',
        credentials: 'same-origin',
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      })
    } catch {
      throw new ExtensionsApiError(0, 'network_unavailable', '连不上服务器。')
    }
    const body = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string; correlation_id?: string }
    }
    if (!res.ok) {
      throw new ExtensionsApiError(
        res.status,
        body.error?.code ?? 'unknown',
        body.error?.message ?? res.statusText,
        body.error?.correlation_id,
      )
    }
    return body as T
  }
  private plugin = (id: string) => `/v1/plugins/${encodeURIComponent(id)}`
  private skill = (ref: string) => `/v1/skill-assets/${encodeURIComponent(ref)}`

  async listPlugins(q: { state?: PluginState; tier?: ExtPluginTier } = {}) {
    const r = await this.call<{ plugins?: PluginView[] }>(`/v1/plugins${qs(q)}`)
    return Array.isArray(r.plugins) ? r.plugins : []
  }
  async listPluginsWithDiagnostics(q: { state?: PluginState; tier?: ExtPluginTier } = {}) {
    const r = await this.call<{ plugins?: PluginView[]; diagnostics?: PluginDiagnostic[] }>(`/v1/plugins${qs(q)}`)
    return {
      plugins: Array.isArray(r.plugins) ? r.plugins : [],
      ...(Array.isArray(r.diagnostics) ? { diagnostics: r.diagnostics } : {}),
    }
  }
  pluginPermissions(id: string) {
    return this.call<PluginPermissions>(`${this.plugin(id)}/permissions`)
  }
  installPlugin(draft: PluginManifestDraft) {
    return this.call<{ plugin: PluginView; digest_verified: boolean }>('/v1/plugins', { method: 'POST', body: draft })
  }
  async pluginAction(id: string, action: PluginAction, expectedRevision?: number) {
    const r = await this.call<{ plugin: PluginView }>(`${this.plugin(id)}/${action}`, {
      method: 'POST',
      body: expectedRevision === undefined ? {} : { expected_revision: expectedRevision },
    })
    return r.plugin
  }
  async uninstallPlugin(id: string, expectedRevision?: number, opts?: { idempotencyKey?: string }) {
    await this.call(this.plugin(id), {
      method: 'DELETE',
      headers: {
        'Idempotency-Key': opts?.idempotencyKey ?? uninstallIdempotencyKey(id, expectedRevision),
        ...(expectedRevision === undefined ? {} : { 'If-Match': String(expectedRevision) }),
      },
    })
    return { ok: true as const }
  }
  async listSkillAssets(q: { tag?: string; source?: string; q?: string } = {}) {
    const r = await this.call<Partial<SkillAssetList>>(`/v1/skill-assets${qs(q)}`)
    return { skills: Array.isArray(r.skills) ? r.skills : [], tag_counts: r.tag_counts ?? {} }
  }
  skillAsset(ref: string) {
    return this.call<SkillAssetDetail>(this.skill(ref))
  }
  async setSkillTags(ref: string, tags: string[]) {
    await this.call(`${this.skill(ref)}/tags`, { method: 'PUT', body: { tags } })
  }
  async bindSkill(ref: string, target: SkillBindTarget) {
    await this.call(`${this.skill(ref)}/bind`, { method: 'POST', body: target })
  }
  async unbindSkill(ref: string, target: SkillBindTarget) {
    await this.call(`${this.skill(ref)}/unbind`, { method: 'POST', body: target })
  }
  async importSkill(draft: SkillImportDraft) {
    const r = await this.call<{ skill?: SkillAssetRow } & Partial<SkillAssetRow>>('/v1/skill-assets/import', { method: 'POST', body: draft })
    return (r.skill ?? r) as SkillAssetRow
  }
  async listConnectorLinks(q: { connectorRef?: string; targetRef?: string } = {}) {
    const r = await this.call<{ links?: ConnectorLink[] }>(`/v1/connector-links${qs({ connector_ref: q.connectorRef, target_ref: q.targetRef })}`)
    return Array.isArray(r.links) ? r.links : []
  }
  linkConnector(draft: ConnectorLinkDraft) {
    return this.call<{ link: ConnectorLink; replaced: boolean }>('/v1/connector-links', { method: 'POST', body: draft })
  }
  async updateConnectorLink(linkId: string, patch: { direction?: LinkDirection; enabled?: boolean }) {
    const r = await this.call<{ link?: ConnectorLink } & Partial<ConnectorLink>>(`/v1/connector-links/${encodeURIComponent(linkId)}`, { method: 'PATCH', body: patch })
    return (r.link ?? r) as ConnectorLink
  }
  async unlinkConnector(linkId: string) {
    await this.call(`/v1/connector-links/${encodeURIComponent(linkId)}`, { method: 'DELETE' })
  }
}

export function createExtensionsTransport(opts: { baseUrl?: string } = {}): ExtensionsTransport {
  const baseUrl = opts.baseUrl ?? defaultBaseUrl()
  return new HttpExtensionsTransport(baseUrl)
}
