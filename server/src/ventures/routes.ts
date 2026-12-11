import type { ControlPlane } from '../core.js'
import { assertDecisionWrite, readDecisionBody } from '../decisions/mutation.js'
import { launchVenture, previewVenture } from './launcher.js'

export async function dispatchVentureRoutes(req: Request, url: URL, owner: string, control: ControlPlane) {
  if (url.pathname === '/v1/ventures' && req.method === 'GET') {
    const items = [...control.store.ventures.values()].filter((v) => v.owner_ref === owner).reverse()
    return Response.json({ items, total: items.length })
  }
  if (req.method === 'POST' && url.pathname === '/v1/ventures/preview') {
    return Response.json(previewVenture(control, owner, await readDecisionBody(req)))
  }
  if (req.method === 'POST' && url.pathname === '/v1/ventures/launch') {
    assertDecisionWrite(control, owner)
    return Response.json(
      await launchVenture(control, owner, await readDecisionBody(req), req.headers.get('idempotency-key') ?? undefined),
    )
  }
}
