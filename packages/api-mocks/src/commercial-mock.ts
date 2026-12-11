import {
  LARES_CLIENT_ARCHETYPES, LARES_CLIENT_PACKS, LaresPackSchema, sanitizePackValue, PACKS_API,
  OnboardingApplyInputSchema, type LaresPack, type PackImportResult,
} from '@pa/contracts'
import { ONBOARDING_ROUTES } from '@pa/api-client/onboarding-client'
import { MockOnboardingTransport } from './onboarding-client-mock'

const time = '2026-12-01T09:00:00.000Z'
const starter: LaresPack = {
  schema: 'lares.pack.v1', pack_id: 'pack_indie_saas_opc', name: 'Indie SaaS release team',
  description: 'Prepare a weekly release with a QA reviewer and a repeatable release checklist.',
  version: '1.0.0', author: 'Lares Official', source: 'official', installed: false, tags: ['saas', 'release'],
  roles: [{ role_id: 'role_qa_verifier', display_name: 'QA reviewer', title: 'Release QA', summary: 'Review release evidence.',
    job_description: 'Verify release gates and report unresolved regressions.', source: 'builtin' }],
  skills: [{ name: 'release-preflight', description: 'Review release readiness.', markdown: 'Check tests, changelog and rollback steps.' }],
  routines: [{ title: 'Weekly release review', cron: '0 9 * * 1', timezone: 'UTC', role_id: 'role_qa_verifier', prompt: 'Review pending release gates.' }],
}

function addNew<T>(entries: Map<string, T>, incoming: T[], keyOf: (item: T) => string) {
  let count = 0
  for (const item of incoming) {
    const key = keyOf(item)
    if (!entries.has(key)) {
      entries.set(key, item)
      count++
    }
  }
  return count
}

class CommercialMockState {
  readonly onboarding = new MockOnboardingTransport(() => time)
  readonly packs = new Map([[starter.pack_id, structuredClone(starter)]])
  private readonly roles = new Map<string, LaresPack['roles'][number]>()
  private readonly skills = new Map<string, LaresPack['skills'][number]>()
  private readonly routines = new Map<string, LaresPack['routines'][number]>()
  private readonly assetRules: Record<string, unknown> = Object.create(null)

  import(pack: LaresPack): PackImportResult {
    const roles = addNew(this.roles, pack.roles, r => r.role_id)
    const skills = addNew(this.skills, pack.skills, s => s.name.trim().toLowerCase())
    const routines = addNew(this.routines, pack.routines, r => r.title.trim().toLowerCase() + '::' + r.cron.trim().replace(/\s+/g, ' '))
    const isOfficial = pack.pack_id === starter.pack_id
    this.packs.set(pack.pack_id, { ...(isOfficial ? starter : pack), installed: true,
      source: isOfficial ? 'official' : pack.source === 'official' ? 'imported' : pack.source ?? 'imported' })
    if (pack.asset_rules) {
      const rules = Array.isArray(pack.asset_rules) ? pack.asset_rules : [pack.asset_rules]
      Object.assign(this.assetRules, ...rules)
    }
    return {
      schema: 'lares.pack_import_result.v1', pack_id: pack.pack_id, name: pack.name, version: pack.version,
      roles_imported: roles, roles_skipped: pack.roles.length - roles,
      skills_imported: skills, skills_skipped: pack.skills.length - skills,
      routines_imported: routines, routines_skipped: pack.routines.length - routines, idempotent: true, imported_at: time,
    }
  }

  export(): LaresPack {
    return LaresPackSchema.parse(sanitizePackValue({
      schema: 'lares.pack.v1', pack_id: 'pack_export_mock', name: 'Workspace export', description: 'Installed workspace roles, skills and schedules.',
      version: '1.0.0', author: 'Mock workspace', tags: ['workspace'], roles: [...this.roles.values()],
      skills: [...this.skills.values()], routines: [...this.routines.values()], source: 'exported', asset_rules: this.assetRules,
    }))
  }
}

const methods: ReadonlyMap<string, string> = new Map([
  [PACKS_API.list, 'GET'], [PACKS_API.import, 'POST'], [PACKS_API.export, 'GET'],
  [ONBOARDING_ROUTES.probes, 'GET'], [ONBOARDING_ROUTES.apply, 'POST'], [ONBOARDING_ROUTES.aigoraAuthStatus, 'GET'],
  ['/v1/lares/catalog', 'GET'],
])

/** Instantiate inside the explicitly selected mock bundle. Each bundle owns its imported data. */
export function createCommercialMock() {
  return createCommercialMockBundle().handle
}

export function createCommercialMockBundle() {
  const initial = new CommercialMockState()
  const owners = new Map<string, CommercialMockState>([['mock', initial]])
  const handle = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | undefined> => {
    const url = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost')
    const path = url.pathname
    if (!methods.has(path)) return undefined
    const request = new Request(input instanceof Request ? input : url, init)
    if (methods.get(path) !== request.method) {
      return Response.json({ error: { code: 'method_not_allowed', message: 'Unsupported method.' } }, { status: 405 })
    }
    const owner = request.headers.get('X-User-Ref') ?? 'mock'
    let state = owners.get(owner)
    if (!state) {
      state = new CommercialMockState()
      owners.set(owner, state)
    }
    switch (path) {
      case PACKS_API.list:
        return Response.json({ items: [...state.packs.values()], total: state.packs.size })
      case PACKS_API.export:
        return Response.json(state.export())
      case PACKS_API.import: {
        const raw = await request.json().catch(() => null)
        const parsed = LaresPackSchema.safeParse(raw?.schema === undefined ? raw?.pack : raw)
        if (parsed.success) {
          const result = state.import(parsed.data)
          return Response.json(result, { status: result.roles_imported + result.skills_imported + result.routines_imported > 0 ? 201 : 200 })
        }
        break
      }
      case ONBOARDING_ROUTES.apply: {
        const parsed = OnboardingApplyInputSchema.safeParse(await request.json().catch(() => null))
        if (parsed.success) return Response.json(await state.onboarding.applyOnboarding(parsed.data))
        break
      }
      case ONBOARDING_ROUTES.probes:
        return Response.json(await state.onboarding.getOnboardingProbes())
      case ONBOARDING_ROUTES.aigoraAuthStatus:
        return Response.json(await state.onboarding.getAigoraAuthStatus())
      case '/v1/lares/catalog': {
        const domain = url.searchParams.get('domain')
        const filtered = LARES_CLIENT_ARCHETYPES.filter(a => a.domain === domain)
        return Response.json({ schema: 'lares.catalog.v1', archetypes: filtered.length ? filtered : LARES_CLIENT_ARCHETYPES, packs: LARES_CLIENT_PACKS })
      }
    }
    return Response.json({ error: { code: 'invalid_argument', message: 'Invalid commercial request body.' } }, { status: 400 })
  }
  return { handle, onboardingProbes: initial.onboarding.probeSnapshot() }
}
