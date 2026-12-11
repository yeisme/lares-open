import { useEffect } from 'react'
import { appStore, EXT_IDS, NAV_IDS, TOOL_IDS, type ExtId, type NavId, type ToolId } from './app-store'

export type ParsedRoute =
  | { kind: 'nav'; nav: NavId }
  | { kind: 'tool'; tool: ToolId }
  | { kind: 'ext'; ext: ExtId }
  | { kind: 'fleet' }

const NAV_SET = new Set<string>(NAV_IDS)
const TOOL_SET = new Set<string>(TOOL_IDS)
const EXT_SET = new Set<string>(EXT_IDS)

export function parseRoutePath(rawPath: string): ParsedRoute {
  const clean = rawPath.replace(/^#/, '').split('?')[0] ?? '/'
  const segments = clean.split('/').filter(Boolean)

  if (segments.length === 0) {
    return { kind: 'tool', tool: 'herdr' }
  }

  const head = segments[0] ?? ''
  if (head === 'fleet') {
    return { kind: 'fleet' }
  }

  if (head === 'studio') {
    const tool = segments[1] ?? 'herdr'
    if (TOOL_SET.has(tool)) {
      return { kind: 'tool', tool: tool as ToolId }
    }
    return { kind: 'tool', tool: 'herdr' }
  }

  if (EXT_SET.has(head)) {
    return { kind: 'ext', ext: head as ExtId }
  }

  if (NAV_SET.has(head)) {
    return { kind: 'nav', nav: head as NavId }
  }

  return { kind: 'tool', tool: 'herdr' }
}

export function routeToPath(route: ParsedRoute): string {
  if (route.kind === 'fleet') return '/fleet'
  if (route.kind === 'tool') return `/studio/${route.tool}`
  if (route.kind === 'ext') return `/${route.ext}`
  return `/${route.nav}`
}

export function navigateTo(route: ParsedRoute): void {
  const path = routeToPath(route)
  if (typeof window !== 'undefined') {
    const search = window.location.search
    const target = `${path}${search}`
    if (`${window.location.pathname}${window.location.search}` !== target) {
      try {
        window.history.pushState(null, '', target)
      } catch {
        window.location.hash = `#${path}`
      }
    }
  }
  syncRouteToStore(route)
}

export function syncRouteToStore(route: ParsedRoute): void {
  if (route.kind === 'fleet') {
    appStore.selectFleet()
  } else if (route.kind === 'tool') {
    appStore.selectTool(route.tool)
  } else if (route.kind === 'ext') {
    appStore.selectExt(route.ext)
  } else {
    appStore.selectNav(route.nav)
  }
}

export function readCurrentRoute(): ParsedRoute {
  if (typeof window === 'undefined') return { kind: 'tool', tool: 'herdr' }
  const hashPath = window.location.hash.startsWith('#/') ? window.location.hash.slice(1) : ''
  return parseRoutePath(hashPath || window.location.pathname)
}

/**
 * Lightweight path/hash router synced to appStore.
 * Never tears down ControlPlaneStream when routes change.
 */
export function useRouteSync(): void {
  useEffect(() => {
    syncRouteToStore(readCurrentRoute())

    const onPopOrHash = () => {
      syncRouteToStore(readCurrentRoute())
    }

    window.addEventListener('popstate', onPopOrHash)
    window.addEventListener('hashchange', onPopOrHash)
    return () => {
      window.removeEventListener('popstate', onPopOrHash)
      window.removeEventListener('hashchange', onPopOrHash)
    }
  }, [])
}
