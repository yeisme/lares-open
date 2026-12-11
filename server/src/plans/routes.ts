import { AGENT_PLAN_ROUTES } from '../../../packages/contracts/src/agent-plan.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { errorResponse, jsonWithCors } from '../http/responses.js'

export async function dispatchPlanRoutes(request: Request, url: URL, owner: string, control: ControlPlane): Promise<Response | undefined> {
  const body = async () => await request.json().catch(() => ({}))
  try {
    if (request.method === 'GET' && url.pathname === AGENT_PLAN_ROUTES.list) return jsonWithCors({ plans: await control.plans.list(owner, url.searchParams.get('thread_key') ?? undefined) })
    if (request.method === 'POST' && url.pathname === AGENT_PLAN_ROUTES.create) return jsonWithCors(await control.plans.create(owner, await body(), request.headers.get('idempotency-key') ?? undefined), { status: 201 })
    const stepApprovalMatch = url.pathname.match(/^\/v1\/plans\/([^/]+)\/steps\/([^/]+)\/approval$/)
    if (stepApprovalMatch && request.method === 'POST') {
      const ref = decodeURIComponent(stepApprovalMatch[1]!)
      const stepId = decodeURIComponent(stepApprovalMatch[2]!)
      const raw = (await body()) as Record<string, unknown>
      const decision =
        raw.decision === 'approved' || raw.decision === 'denied'
          ? raw.decision
          : typeof raw.approved === 'boolean'
            ? (raw.approved ? 'approved' : 'denied')
            : null
      if (!decision) {
        throw new ControlPlaneApiError(400, 'invalid_argument', "decision must be 'approved' or 'denied'.")
      }
      const plan = await control.plans.resolveStepApproval(owner, ref, stepId, decision)
      return jsonWithCors(plan, { headers: { ETag: plan.etag } })
    }
    const match = url.pathname.match(/^\/v1\/plans\/([^/]+)(?:\/(decisions|approve|revise|cancel))?$/)
    if (!match) return undefined
    const ref = decodeURIComponent(match[1]!)
    if (request.method === 'GET' && !match[2]) { const plan = await control.plans.get(owner, ref); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    const ifMatch = request.headers.get('if-match') ?? undefined
    if (request.method === 'POST' && match[2] === 'decisions') { const plan = await control.plans.submitDecisions(owner, ref, await body(), ifMatch); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    if (request.method === 'POST' && match[2] === 'approve') { const plan = await control.plans.approve(owner, ref, await body(), ifMatch); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    if (request.method === 'POST' && match[2] === 'revise') { const plan = await control.plans.revise(owner, ref, await body(), ifMatch); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    if (request.method === 'POST' && match[2] === 'cancel') { const plan = await control.plans.cancel(owner, ref, ifMatch); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    if (request.method === 'POST' && !match[2]) { const plan = await control.plans.propose(owner, ref, await body()); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    if (request.method === 'DELETE' && !match[2]) { const plan = await control.plans.cancel(owner, ref, ifMatch); return jsonWithCors(plan, { headers: { ETag: plan.etag } }) }
    return undefined
  } catch (err) { return err instanceof ControlPlaneApiError ? errorResponse(err) : errorResponse(new ControlPlaneApiError(400, 'invalid_argument', err instanceof Error ? err.message : 'Invalid plan request.')) }
}
