import type { ControlPlane } from '../core.js'
import { assertDecisionWrite, decisionMutation, readDecisionBody } from '../decisions/mutation.js'
import { runBatchIngest } from './batch-ingest.js'
import { getMatrix, runOpportunityMatrix } from './opportunity-matrix.js'

export async function researchAction(
  control: ControlPlane,
  owner: string,
  action: 'ingest' | 'rank',
  input: unknown,
  key?: string,
) {
  return decisionMutation(
    control,
    owner,
    'research.' + action,
    key,
    input,
    async () =>
      action === 'ingest' ? runBatchIngest(control, owner, input) : runOpportunityMatrix(control, owner, input),
  )
}
export async function dispatchResearchRoutes(req: Request, url: URL, owner: string, control: ControlPlane) {
  const path = url.pathname
  if (req.method === 'POST' && ['/v1/research/batch-ingest', '/v1/research/opportunity-matrix'].includes(path)) {
    assertDecisionWrite(control, owner)
    return Response.json(
      await researchAction(
        control,
        owner,
        path.endsWith('/batch-ingest') ? 'ingest' : 'rank',
        await readDecisionBody(req),
        req.headers.get('idempotency-key') ?? undefined,
      ),
    )
  }
  if (req.method === 'GET' && path === '/v1/research/matrices') {
    const items = [...control.store.opportunityMatrices.values()].filter((m) => m.owner_ref === owner).reverse()
    return Response.json({ items, total: items.length })
  }
  const match = path.match(/^\/v1\/research\/matrices\/([^/]+)$/)
  if (req.method === 'GET' && match) return Response.json(getMatrix(control, owner, decodeURIComponent(match[1]!)))
}
