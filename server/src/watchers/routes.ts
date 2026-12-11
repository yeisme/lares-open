import type { ControlPlane } from '../core.js'
import { assertDecisionWrite, decisionMutation, readDecisionBody } from '../decisions/mutation.js'
import { watchersFor } from './service.js'

export function watchAction(
  control: ControlPlane,
  owner: string,
  action: 'create' | 'check' | 'toggle' | 'delete',
  input: Record<string, unknown>,
  key?: string,
) {
  const svc = watchersFor(control), ref = String(input.watch_ref ?? '')
  return decisionMutation(control, owner, 'watch.' + action, key, input, async () => {
    switch (action) {
      case 'create':
        return svc.create(owner, input)
      case 'check':
        return svc.checkNow(owner, ref)
      case 'toggle':
        return svc.toggle(owner, ref, input.state)
      case 'delete':
        return svc.remove(owner, ref)
    }
  })
}
export async function dispatchWatcherRoutes(req: Request, url: URL, owner: string, control: ControlPlane) {
  const match = url.pathname.match(/^\/v1\/watchers(?:\/([^/]+)(?:\/(check|toggle|receipts))?)?$/)
  if (!match) return
  const ref = match[1] && decodeURIComponent(match[1]), op = match[2], svc = watchersFor(control)
  if (req.method === 'GET') {
    if (ref && !op) return Response.json(svc.get(owner, ref))
    if (!op || op === 'receipts') {
      const items = ref ? svc.receipts(owner, ref) : svc.list(owner)
      return Response.json({ items, total: items.length })
    }
  }
  if (req.method === 'PATCH' && ref && !op) {
    assertDecisionWrite(control, owner)
    const patch = await readDecisionBody(req)
    return Response.json(
      await decisionMutation(
        control,
        owner,
        'watch.update',
        req.headers.get('idempotency-key'),
        { ref, patch },
        async () => svc.update(owner, ref, patch),
      ),
    )
  }
  const action = req.method === 'POST'
    ? (!ref ? 'create' : op === 'check' || op === 'toggle' ? op : null)
    : req.method === 'DELETE' && ref && !op
    ? 'delete'
    : null
  if (action) {
    assertDecisionWrite(control, owner)
    const params = action === 'create' || (action === 'toggle' && req.body) ? await readDecisionBody(req) : {}
    return Response.json(
      await watchAction(
        control,
        owner,
        action,
        ref ? { ...params, watch_ref: ref } : params,
        req.headers.get('idempotency-key') ?? undefined,
      ),
    )
  }
}
