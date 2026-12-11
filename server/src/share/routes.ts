import type { ControlPlane } from '../core.js'
import { executeGrowthAction } from '../commerce/growth-actions.js'
import { readDecisionBody } from '../decisions/mutation.js'
import { getShare, listShares } from './service.js'
import { shareCsp } from './html-renderer.js'

export function publicShare(method: string, slug: string, control: ControlPlane) {
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': shareCsp,
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cache-control': 'no-store',
  }
  if (method !== 'GET') return new Response(null, { status: 405, headers: { ...headers, allow: 'GET' } })
  const row = control.store.shareSnapshots.get('share_' + slug)
  if (!row?.publish_public_route) return new Response('Not found', { status: 404, headers })
  if (row.revoked_at || (row.expires_at && Date.parse(row.expires_at) <= Date.now())) {
    return new Response('Gone', { status: 410, headers })
  }
  return new Response(row.standalone_html, { headers: { ...headers, 'cache-control': 'private, max-age=300' } })
}

export async function dispatchShareRoutes(request: Request, path: string, owner: string, control: ControlPlane) {
  const key = request.headers.get('idempotency-key') ?? undefined
  if (path === '/v1/shares' && request.method === 'GET') return Response.json(listShares(control, owner))
  if (path === '/v1/shares' && request.method === 'POST') {
    return Response.json(
      await executeGrowthAction(control, owner, 'share.create', await readDecisionBody(request), key),
      { status: 201 },
    )
  }
  const ref = /^\/v1\/shares\/([^/]+)$/.exec(path)?.[1]
  if (ref && request.method === 'GET') return Response.json(getShare(control, owner, decodeURIComponent(ref)))
  if (ref && request.method === 'DELETE') {
    return Response.json(
      await executeGrowthAction(control, owner, 'share.revoke', { share_ref: decodeURIComponent(ref) }, key),
    )
  }
}
