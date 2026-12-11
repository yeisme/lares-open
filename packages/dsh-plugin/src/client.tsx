/**
 * Client half of `@yeisme/dsh-personal-assistant` (dsh 0.2.1-rc.2).
 *
 * Official surfaces only:
 * - global page: `sidebar.panellist` entry + keyed `main` slot (page-internal tabs are an ARIA
 *   tablist section navigation, NOT a dockable tab system);
 * - conversation right-pane Companion: `sidebarRightTabs.register` + keyed `sidebar.right.pane.tab`.
 *
 * No custom window / dock / draggable tabs. `selectPanel` is never called at startup (the host
 * has no URL route; reload returns to the native home by design). Every side effect is registered
 * through `ctx.effect` so hot reload disposes styles and slot registrations without duplicates.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  COMPANION_ID,
  LOCALE_NS,
  PANEL_ID,
  PLUGIN_NAME,
  RPC_PATH,
  type BridgeEnvelope,
  type BridgeTriageItem,
  type BridgeTriageList,
} from './protocol'

export const name = PLUGIN_NAME

/** `connection` is listed so a host reset event exists; data goes over the plugin's own fetch route. */
export const inject: readonly string[] = ['slots', 'locale', 'sidebarRightTabs']

// ============================================================================
// Dictionaries (zh + en are always registered together; the host requires both)
// ============================================================================

const zh = {
  panel: '我的助理',
  companion: '助理动态',
  tabDispatch: '调度',
  tabApprovals: '审批',
  tabApps: 'Prompt Apps',
  tabArtifacts: '成果',
  dispatchTitle: '今日调度',
  sessionsTotal: '会话总数',
  sessionsRunning: '正在运行',
  sessionsWaiting: '等待你',
  triageNeedsYou: '需要你',
  triageUnknown: '结果未知',
  approvalsTitle: '待审批动作',
  emptyApprovals: '当前没有等待审批的动作',
  emptyTriage: '暂时没有需要你处理的事项',
  emptyApps: '还没有可用的 Prompt App',
  emptyArtifacts: '还没有可展示的成果',
  artifactsHint: '成果视图只展示控制面声明过的快照内容，不会伪造数据。',
  loading: '正在读取…',
  unavailable: '控制面暂不可用',
  unavailableHint: '未连接 BFF 时保持只读，不显示演示数据。',
  refresh: '刷新',
  needsYouBadge: '需要你',
  reconcileOnly: '结果未知：只能对账，禁止重试',
  riskTier: '风险级别',
  status: '状态',
  question: '等待回答',
  approval: '等待审批',
  reconcile: '需要核对',
  kindUnknown: '未知类型',
  appsInputs: '输入项',
  noInputs: '无输入项',
  companionEmpty: '当前会话没有需要你处理的事项',
  companionSummary: '上报 {count} 项',
  companionRefresh: '刷新动态',
  companionError: '动态读取失败',
}

const en: Record<keyof typeof zh, string> = {
  panel: 'Lares',
  companion: 'Assistant Pulse',
  tabDispatch: 'Dispatch',
  tabApprovals: 'Approvals',
  tabApps: 'Prompt Apps',
  tabArtifacts: 'Artifacts',
  dispatchTitle: 'Today',
  sessionsTotal: 'Sessions',
  sessionsRunning: 'Running',
  sessionsWaiting: 'Waiting for you',
  triageNeedsYou: 'Needs you',
  triageUnknown: 'Unknown',
  approvalsTitle: 'Pending approvals',
  emptyApprovals: 'No action is waiting for approval',
  emptyTriage: 'Nothing needs you right now',
  emptyApps: 'No Prompt App is available yet',
  emptyArtifacts: 'No artifact to show yet',
  artifactsHint: 'Artifacts render only control-plane snapshots; no fixture data is invented.',
  loading: 'Loading…',
  unavailable: 'Control plane unavailable',
  unavailableHint: 'Read-only while the BFF is unreachable; no demo data is substituted.',
  refresh: 'Refresh',
  needsYouBadge: 'Needs you',
  reconcileOnly: 'Unknown result: reconcile only, never retry',
  riskTier: 'Risk tier',
  status: 'Status',
  question: 'Question',
  approval: 'Approval',
  reconcile: 'Reconcile',
  kindUnknown: 'Unknown kind',
  appsInputs: 'Inputs',
  noInputs: 'No inputs',
  companionEmpty: 'Nothing needs you in this conversation',
  companionSummary: 'Reported {count} item(s)',
  companionRefresh: 'Refresh pulse',
  companionError: 'Could not load the pulse',
}

export const BRIDGE_DICT: { zh: Record<string, string>; en: Record<string, string> } = { zh, en }

export type BridgeLabelKey = keyof typeof zh
export type Translator = (key: BridgeLabelKey) => string

export function createTranslator(dict: Record<string, string>): Translator {
  return (key) => dict[key] ?? zh[key]
}

// ============================================================================
// Data access
// ============================================================================

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export type BridgeActionName =
  | 'snapshot.get'
  | 'triage.list'
  | 'prompt_apps.list'
  | 'prompt_apps.run'
  | 'approval.decide'
  | 'todo.create'

export interface BridgeSnapshotView {
  captured_at: string
  sessions: { total: number; running: number; waiting: number }
  triage: { needs_you: number; unknown: number }
}

export interface BridgePromptAppView {
  app_id: string
  title: string
  description?: string
  inputs: string[]
}

export type BridgeCallResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } }

export type BridgeCall = <T = unknown>(action: BridgeActionName, payload?: unknown) => Promise<BridgeCallResult<T>>

/**
 * Same-origin POST to the plugin's exact fetch route. Any non-envelope answer is a fail-closed
 * error; credentials are never sent (the caller only passes non-secret action payloads).
 */
export function createBridgeCall(fetchImpl?: FetchLike): BridgeCall {
  return async <T,>(action: BridgeActionName, payload?: unknown): Promise<BridgeCallResult<T>> => {
    const base = typeof document !== 'undefined' ? document.baseURI : 'http://127.0.0.1/'
    const impl = fetchImpl ?? (globalThis.fetch as FetchLike | undefined)
    if (!impl) return { ok: false, error: { code: 'pa-bridge/no_fetch', message: 'fetch is unavailable' } }
    try {
      const response = await impl(new URL(RPC_PATH.replace(/^\//, ''), base), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, payload }),
      })
      const body = (await response.json()) as BridgeEnvelope<T> | undefined
      if (body && body.ok === true) return { ok: true, data: body.data }
      if (body && body.ok === false) return { ok: false, error: body.error }
      return { ok: false, error: { code: 'pa-bridge/invalid_response', message: 'bridge answered no envelope' } }
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'pa-bridge/unreachable', message: cause instanceof Error ? cause.message.slice(0, 160) : 'unreachable' },
      }
    }
  }
}

// ============================================================================
// Structural host context (matches the media-studio pattern; no DSH imports)
// ============================================================================

export type DshEffectDisposer = () => void | Promise<void>
export type DshEffectExecutor = () => void | DshEffectDisposer
/** A slot injection returns either nothing or a disposer (hosts differ on when they return it). */
export type DshSlotInjectResult = void | DshEffectDisposer

export interface DshSlotRegisterOptions {
  name: string
  [key: string]: unknown
}

export interface DshClientContext {
  effect(execute: DshEffectExecutor, label?: string): void
  on(event: string, listener: (...args: unknown[]) => void): DshEffectDisposer
  slots: {
    inject(key: string, callback: () => DshSlotInjectResult): DshSlotInjectResult
    register(options: DshSlotRegisterOptions, component: unknown): DshEffectDisposer
  }
  locale: {
    register(ns: string, dictionaries: { zh: Record<string, string>; en: Record<string, string> }): () => void
    bind(ns: string): Translator
    getLocale(): { active: string }
  }
  sidebarRightTabs?: {
    register(definition: { id: string; kind: string; title: () => string; guide?: unknown[] }): DshEffectDisposer
  }
  /** Present on the real host; the plugin must NOT call `selectPanel` at startup. */
  layout?: { selectPanel(panelId: string | null): void }
}

// ============================================================================
// Styles (semantic tokens only; attribute-scoped, removed on dispose)
// ============================================================================

export const BRIDGE_STYLE_ATTR = 'data-pa-bridge'

export const BRIDGE_STYLES = `
[${BRIDGE_STYLE_ATTR}] {
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
}
[${BRIDGE_STYLE_ATTR}] [role="tablist"] {
  display: flex;
  gap: 0.25rem;
  border-bottom: 1px solid var(--dsw-alias-separator-secondary);
}
[${BRIDGE_STYLE_ATTR}] [role="tab"] {
  padding: 0.5rem 0.75rem;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}
[${BRIDGE_STYLE_ATTR}] [role="tab"]:hover {
  background: var(--dsw-alias-bg-l2);
}
[${BRIDGE_STYLE_ATTR}] [role="tab"][aria-selected="true"] {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  box-shadow: inset 0 -2px 0 var(--dsw-alias-label-primary);
}
[${BRIDGE_STYLE_ATTR}] [data-pa-card] {
  border: 1px solid var(--dsw-alias-separator-secondary);
  border-radius: 0.75rem;
  padding: 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
[${BRIDGE_STYLE_ATTR}] [data-pa-muted] {
  color: var(--dsw-alias-label-secondary);
  font-size: 0.875rem;
}
[${BRIDGE_STYLE_ATTR}] [data-pa-warning] {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
[${BRIDGE_STYLE_ATTR}] [data-pa-grid] {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(8rem, 1fr));
  gap: 0.75rem;
}
`

/** Idempotent style injection: never leaves two nodes behind on hot reload. */
export function injectBridgeStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined
  for (const existing of document.querySelectorAll(`style[${BRIDGE_STYLE_ATTR}]`)) existing.remove()
  const el = document.createElement('style')
  el.setAttribute(BRIDGE_STYLE_ATTR, 'v1')
  el.textContent = BRIDGE_STYLES
  document.head.appendChild(el)
  return () => {
    el.remove()
  }
}

// ============================================================================
// Components
// ============================================================================

interface ComponentDeps {
  call: BridgeCall
  tRef: { current: Translator }
}

export function SidebarIcon({ size = 16, active = false }: { size?: number; active?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" data-active={active ? 'true' : 'false'}>
      <rect x="2" y="3" width="12" height="10" rx="3" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5 7h6M5 10h3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

const TABS = ['dispatch', 'approvals', 'apps', 'artifacts'] as const
type Tab = (typeof TABS)[number]

function tabLabelKey(tab: Tab): BridgeLabelKey {
  switch (tab) {
    case 'dispatch':
      return 'tabDispatch'
    case 'approvals':
      return 'tabApprovals'
    case 'apps':
      return 'tabApps'
    case 'artifacts':
      return 'tabArtifacts'
  }
}

function kindLabel(item: BridgeTriageItem, t: Translator): string {
  if (item.kind === 'question') return t('question')
  if (item.kind === 'approval') return t('approval')
  return t('reconcile')
}

export function TriageList({ items, t }: { items: readonly BridgeTriageItem[]; t: Translator }) {
  if (items.length === 0) return <p data-pa-muted="">{t('emptyTriage')}</p>
  return (
    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
      {items.map((item) => {
        const reconcileOnly = item.kind === 'reconcile_required' || item.status === 'unknown' || item.status === 'reconcile_required'
        return (
          <li key={item.item_id} data-pa-card="" data-kind={item.kind} data-status={item.status}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <strong>{kindLabel(item, t)}</strong>
              <span data-pa-muted="">{item.updated_at}</span>
            </div>
            <span>{item.title}</span>
            {item.risk_tier !== undefined ? (
              <span data-pa-muted="">
                {t('riskTier')} {item.risk_tier}
              </span>
            ) : null}
            {reconcileOnly ? <span data-pa-warning="">{t('reconcileOnly')}</span> : null}
          </li>
        )
      })}
    </ul>
  )
}

export function createMainPage(deps: ComponentDeps) {
  return function MainPage() {
    const [tab, setTab] = useState<Tab>('dispatch')
    const [snapshot, setSnapshot] = useState<BridgeSnapshotView | undefined>(undefined)
    const [triage, setTriage] = useState<BridgeTriageList | undefined>(undefined)
    const [apps, setApps] = useState<BridgePromptAppView[] | undefined>(undefined)
    const [error, setError] = useState<string | undefined>(undefined)
    const [loading, setLoading] = useState(true)

    const load = useCallback(async () => {
      setLoading(true)
      setError(undefined)
      const [snapshotResult, triageResult] = await Promise.all([
        deps.call<BridgeSnapshotView>('snapshot.get'),
        deps.call<BridgeTriageList>('triage.list'),
      ])
      if (snapshotResult.ok) setSnapshot(snapshotResult.data)
      if (triageResult.ok) setTriage(triageResult.data)
      if (!snapshotResult.ok || !triageResult.ok) setError(deps.tRef.current('unavailable'))
      setLoading(false)
    }, [])

    useEffect(() => {
      void load()
    }, [load])

    useEffect(() => {
      if (tab !== 'apps' || apps) return
      let cancelled = false
      void deps.call<{ apps: BridgePromptAppView[] }>('prompt_apps.list').then((result) => {
        if (cancelled) return
        if (result.ok) setApps(result.data.apps)
        else setError(deps.tRef.current('unavailable'))
      })
      return () => {
        cancelled = true
      }
    }, [tab, apps])

    const t = deps.tRef.current
    return (
      <div data-pa-bridge="" data-pa-root="main">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '1rem' }}>
          <h2 style={{ margin: 0, fontSize: '1.25rem' }}>{t('panel')}</h2>
          <button
            type="button"
            onClick={() => void load()}
            style={{ font: 'inherit', cursor: 'pointer', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)' }}
          >
            {t('refresh')}
          </button>
        </div>
        <div role="tablist" aria-label={t('panel')}>
          {TABS.map((entry) => (
            <button
              key={entry}
              role="tab"
              type="button"
              id={`pa-trail-tab-${entry}`}
              aria-selected={tab === entry}
              aria-controls={`pa-trail-panel-${entry}`}
              onClick={() => setTab(entry)}
            >
              {t(tabLabelKey(entry))}
            </button>
          ))}
        </div>
        {loading ? <p data-pa-muted="">{t('loading')}</p> : null}
        {error ? (
          <p data-pa-warning="" role="status">
            {error}
          </p>
        ) : null}

        <section role="tabpanel" id="pa-trail-panel-dispatch" aria-labelledby="pa-trail-tab-dispatch" hidden={tab !== 'dispatch'}>
          <h3 style={{ margin: '0 0 0.5rem' }}>{t('dispatchTitle')}</h3>
          <div data-pa-grid="">
            <div data-pa-card="">
              <span data-pa-muted="">{t('sessionsTotal')}</span>
              <strong>{snapshot?.sessions.total ?? 0}</strong>
            </div>
            <div data-pa-card="">
              <span data-pa-muted="">{t('sessionsRunning')}</span>
              <strong>{snapshot?.sessions.running ?? 0}</strong>
            </div>
            <div data-pa-card="">
              <span data-pa-muted="">{t('sessionsWaiting')}</span>
              <strong>{snapshot?.sessions.waiting ?? 0}</strong>
            </div>
            <div data-pa-card="">
              <span data-pa-muted="">{t('triageNeedsYou')}</span>
              <strong>{snapshot?.triage.needs_you ?? 0}</strong>
            </div>
            <div data-pa-card="">
              <span data-pa-muted="">{t('triageUnknown')}</span>
              <strong>{snapshot?.triage.unknown ?? 0}</strong>
            </div>
          </div>
        </section>

        <section role="tabpanel" id="pa-trail-panel-approvals" aria-labelledby="pa-trail-tab-approvals" hidden={tab !== 'approvals'}>
          <h3 style={{ margin: '0 0 0.5rem' }}>{t('approvalsTitle')}</h3>
          <TriageList items={(triage?.items ?? []).filter((item) => item.kind === 'approval')} t={t} />
        </section>

        <section role="tabpanel" id="pa-trail-panel-apps" aria-labelledby="pa-trail-tab-apps" hidden={tab !== 'apps'}>
          <h3 style={{ margin: '0 0 0.5rem' }}>{t('tabApps')}</h3>
          {apps === undefined ? (
            <p data-pa-muted="">{t('loading')}</p>
          ) : apps.length === 0 ? (
            <p data-pa-muted="">{t('emptyApps')}</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {apps.map((app) => (
                <li key={app.app_id} data-pa-card="">
                  <strong>{app.title}</strong>
                  {app.description ? <span data-pa-muted="">{app.description}</span> : null}
                  <span data-pa-muted="">
                    {t('appsInputs')}: {app.inputs.length === 0 ? t('noInputs') : app.inputs.join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section role="tabpanel" id="pa-trail-panel-artifacts" aria-labelledby="pa-trail-tab-artifacts" hidden={tab !== 'artifacts'}>
          <h3 style={{ margin: '0 0 0.5rem' }}>{t('tabArtifacts')}</h3>
          <p data-pa-muted="">{t('emptyArtifacts')}</p>
          <p data-pa-muted="">{t('artifactsHint')}</p>
        </section>
      </div>
    )
  }
}

export function createCompanionPane(deps: ComponentDeps) {
  return function CompanionPane() {
    const [items, setItems] = useState<BridgeTriageItem[] | undefined>(undefined)
    const [error, setError] = useState<string | undefined>(undefined)
    const t = deps.tRef.current

    const load = useCallback(async () => {
      const result = await deps.call<BridgeTriageList>('triage.list', { scope: 'session' })
      if (result.ok) {
        setItems(result.data.items)
        setError(undefined)
      } else {
        setError(deps.tRef.current('companionError'))
      }
    }, [])

    useEffect(() => {
      void load()
    }, [load])

    return (
      <div data-pa-bridge="" data-pa-root="companion">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{t('companion')}</h3>
          <button
            type="button"
            onClick={() => void load()}
            style={{ font: 'inherit', cursor: 'pointer', border: 0, background: 'transparent', color: 'var(--dsw-alias-label-secondary)' }}
          >
            {t('companionRefresh')}
          </button>
        </div>
        {error ? <p data-pa-warning="">{error}</p> : null}
        {items === undefined ? (
          <p data-pa-muted="">{t('loading')}</p>
        ) : items.length === 0 ? (
          <p data-pa-muted="">{t('companionEmpty')}</p>
        ) : (
          <TriageList items={items.slice(0, 5)} t={t} />
        )}
      </div>
    )
  }
}

// ============================================================================
// Registration
// ============================================================================

export interface ApplyClientOverrides {
  call?: BridgeCall
}

/**
 * Registers dictionaries, styles, the global page and the right-pane Companion. Never selects a
 * panel: the host returns to its native home on reload, and calling `selectPanel` at startup
 * would fight the user's own navigation.
 */
export function applyBridgeClient(ctx: DshClientContext, overrides: ApplyClientOverrides = {}): void {
  const call = overrides.call ?? createBridgeCall()
  const tRef = { current: ctx.locale.bind(LOCALE_NS) }

  ctx.effect(() => ctx.locale.register(LOCALE_NS, BRIDGE_DICT), 'pa-bridge: dictionaries')
  ctx.effect(() => injectBridgeStyles(), 'pa-bridge: styles')
  ctx.effect(
    () =>
      ctx.on('locale/change', () => {
        tRef.current = ctx.locale.bind(LOCALE_NS)
      }),
    'pa-bridge: locale/change',
  )

  const MainPage = createMainPage({ call, tRef })
  ctx.effect(
    () => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: LOCALE_NS }, MainPage)),
    'pa-bridge: main page',
  )
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 46, label: () => tRef.current('panel'), locale: LOCALE_NS },
          SidebarIcon,
        ),
      ),
    'pa-bridge: sidebar entry',
  )

  if (ctx.sidebarRightTabs) {
    const tabs = ctx.sidebarRightTabs
    ctx.effect(
      () => tabs.register({ id: COMPANION_ID, kind: COMPANION_ID, title: () => tRef.current('companion') }),
      'pa-bridge: right pane tab',
    )
  }
  const CompanionPane = createCompanionPane({ call, tRef })
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register({ name: 'sidebar.right.pane.tab', key: COMPANION_ID, locale: LOCALE_NS }, CompanionPane),
      ),
    'pa-bridge: right pane body',
  )

}
