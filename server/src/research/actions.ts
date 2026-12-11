import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
export { isResearchAction, researchActions } from './action-defs.js'

export async function executeResearchAction(
  control: ControlPlane,
  owner: string,
  action: string,
  params: Record<string, unknown>,
  key?: string,
) {
  switch (action) {
    case 'research.batch_ingest':
    case 'research.opportunity_matrix':
      return (await import('./routes.js')).researchAction(
        control,
        owner,
        action === 'research.batch_ingest' ? 'ingest' : 'rank',
        params,
        key,
      )
    case 'watch.list': {
      const items = (await import('../watchers/service.js')).watchersFor(control).list(owner)
      return { items, total: items.length }
    }
    case 'watch.create':
    case 'watch.check':
    case 'watch.toggle':
      return (await import('../watchers/routes.js')).watchAction(
        control,
        owner,
        action === 'watch.create' ? 'create' : action === 'watch.check' ? 'check' : 'toggle',
        params,
        key,
      )
    case 'venture.launch':
      return (await import('../ventures/launcher.js')).launchVenture(control, owner, params, key)
    case 'venture.preview':
      return (await import('../ventures/launcher.js')).previewVenture(control, owner, params)
    default:
      throw new ControlPlaneApiError(400, 'unknown_action', 'Unknown research, watch or venture action.')
  }
}
