import {
  COMMERCIAL_GROWTH_API as api,
  PolarCheckoutRequestSchema,
  WhiteLabelBrandUpdateSchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import type { ControlPlane } from '../core.js'
import { assertDecisionWrite, decisionMutation, readDecisionBody } from '../decisions/mutation.js'
import { ControlPlaneApiError } from '../errors.js'
import { errorResponse } from '../http/responses.js'
import { executeGrowthAction, parseGrowthInput } from './growth-actions.js'
import { licenseStatus, revokeLicense, updateBrand } from './license.js'
import { createCheckout, handlePolarWebhook } from './polar.js'

export async function polarWebhookRoute(request: Request, control: ControlPlane) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  try {
    const result = await handlePolarWebhook(control, request)
    const store = control.store
    if ('flushPersistence' in store && typeof store.flushPersistence === 'function') await store.flushPersistence()
    return Response.json(result)
  } catch (err) {
    if (err instanceof ControlPlaneApiError) return errorResponse(err)
    throw err
  }
}

export async function dispatchGrowthRoutes(request: Request, path: string, owner: string, control: ControlPlane) {
  const key = request.headers.get('idempotency-key') ?? undefined
  if (path === api.license && request.method === 'GET') return Response.json(licenseStatus(control, owner))
  if (path === api.license && request.method === 'DELETE') {
    const revoke = async () => revokeLicense(control, owner)
    return Response.json(
      await (key ? decisionMutation(control, owner, 'commercial.license.revoke', key, {}, revoke) : revoke()),
    )
  }
  if (path === api.licenseActivate && request.method === 'POST') {
    return Response.json(
      await executeGrowthAction(
        control,
        owner,
        'commercial.license.activate',
        await readDecisionBody(request),
        key,
      ),
    )
  }
  if (path === api.whitelabel && request.method === 'PATCH') {
    const input = parseGrowthInput(WhiteLabelBrandUpdateSchema, await readDecisionBody(request))
    const update = async () => updateBrand(control, owner, input)
    return Response.json(
      await (key ? decisionMutation(control, owner, 'commercial.whitelabel', key, input, update) : update()),
    )
  }
  if (path === api.checkout && request.method === 'POST') {
    assertDecisionWrite(control, owner)
    const input = parseGrowthInput(PolarCheckoutRequestSchema, await readDecisionBody(request))
    const work = () => {
      assertDecisionWrite(control, owner)
      return createCheckout(owner, input)
    }
    return Response.json(
      await (key ? decisionMutation(control, owner, 'commercial.checkout', key, input, work) : work()),
    )
  }
}
