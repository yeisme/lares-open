import {
  ActivateLicenseRequestSchema,
  PackTrialRequestSchema,
  ShareSnapshotCreateRequestSchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'
import { procurementKit } from '../audit/procurement-kit.js'
import { decisionMutation } from '../decisions/mutation.js'
import { runTrial } from '../packs/trial.js'
import { createShare, listShares, revokeShare } from '../share/service.js'
import { roiLedger } from '../stats/roi-ledger.js'
import { activateLicense, licenseStatus } from './license.js'

export function parseGrowthInput<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'Invalid commercial growth request.')
  }
  return parsed.data
}
export async function executeGrowthAction(
  control: ControlPlane,
  owner: string,
  action: string,
  params: Record<string, unknown>,
  key?: string,
) {
  const mutate = (fn: () => unknown) =>
    key ? decisionMutation(control, owner, action, key, params, async () => fn()) : fn()
  switch (action) {
    case 'commercial.license.status':
      return licenseStatus(control, owner)
    case 'commercial.license.activate':
      return mutate(() =>
        activateLicense(control, owner, parseGrowthInput(ActivateLicenseRequestSchema, params).license_key)
      )
    case 'pack.trial':
      return mutate(() =>
        runTrial(control, owner, String(params.pack_id), parseGrowthInput(PackTrialRequestSchema, params))
      )
    case 'share.create':
      return mutate(() => createShare(control, owner, parseGrowthInput(ShareSnapshotCreateRequestSchema, params)))
    case 'share.list':
      return listShares(control, owner)
    case 'share.revoke':
      return mutate(() => revokeShare(control, owner, String(params.share_ref)))
    case 'stats.roi_ledger':
      return roiLedger(control, owner, params.days === undefined ? 30 : Number(params.days))
    case 'audit.procurement_kit':
      return procurementKit(control, owner)
    default:
      throw new ControlPlaneApiError(400, 'UNKNOWN_ACTION', 'Unknown commercial growth action.')
  }
}
