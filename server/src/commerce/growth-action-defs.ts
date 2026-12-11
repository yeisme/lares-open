// The server consumes @pa/contracts through its workspace source, like research/action-defs.
import {
  ActivateLicenseRequestSchema,
  PackTrialRequestSchema,
  ShareSnapshotCreateRequestSchema,
} from '../../../packages/contracts/src/commercial-growth.js'

type Shape = { properties?: Record<string, unknown>; required?: string[]; [key: string]: unknown }
const empty = { type: 'object', properties: {}, additionalProperties: false }
const text = { type: 'string', minLength: 1 }
const trial = PackTrialRequestSchema.toJSONSchema({ io: 'input' })
function action(
  name: string,
  cli: string,
  title: string,
  schema: Shape,
  mutating = false,
  example = {} as Record<string, unknown>,
) {
  return { action: name, cli: 'pa ' + cli, title, schema, required: schema.required ?? [], mutating, example }
}
export const growthActions = [
  action('commercial.license.status', 'license status', 'Inspect offline license', empty),
  action(
    'commercial.license.activate',
    'license activate <license_key>',
    'Activate offline license',
    ActivateLicenseRequestSchema.toJSONSchema({ io: 'input' }),
    true,
    { license_key: '<signed-license>' },
  ),
  action(
    'pack.trial',
    'pack trial <pack_id>',
    'Run a sandbox pack preview',
    { ...trial, properties: { ...trial.properties, pack_id: text }, required: ['pack_id'] },
    true,
    { pack_id: 'pack_indie_saas_opc' },
  ),
  action('share.list', 'share list', 'List share snapshots', empty),
  action(
    'share.create',
    'share create',
    'Create a redacted share snapshot',
    ShareSnapshotCreateRequestSchema.toJSONSchema({ io: 'input' }),
    true,
    { kind: 'roi_weekly_poster', source_ref: 'weekly' },
  ),
  action(
    'share.revoke',
    'share revoke <share_ref>',
    'Revoke a published snapshot',
    { ...empty, properties: { share_ref: text }, required: ['share_ref'] },
    true,
    { share_ref: 'share_example' },
  ),
  action('stats.roi_ledger', 'roi', 'Read the ROI savings ledger', {
    ...empty,
    properties: { days: { type: 'integer', minimum: 1, maximum: 365 } },
  }),
  action('audit.procurement_kit', 'audit procurement-kit', 'Export the security procurement kit', empty),
]
export const isGrowthAction = (name: string) => growthActions.some((d) => d.action === name)
