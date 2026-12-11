import {
  OpportunityMatrixRequestSchema,
  ResearchBatchIngestRequestSchema,
  VentureLaunchPreviewRequestSchema,
  VentureLaunchRequestSchema,
  WatchRuleCreateInputSchema,
} from '../../../packages/contracts/src/research-watch-venture.js'

const ref = {
  type: 'object',
  properties: { watch_ref: { type: 'string' } },
  required: ['watch_ref'],
  additionalProperties: false,
}
const empty = { type: 'object', properties: {}, additionalProperties: false }
type Schema = { properties?: Record<string, unknown>; required?: string[]; [key: string]: unknown }

function action(
  name: string,
  cli: string,
  title: string,
  schema: Schema,
  mutating: boolean,
  example: Record<string, unknown>,
) {
  return { action: name, cli: 'pa ' + cli, title, schema, mutating, example, required: schema.required ?? [] }
}

const sample = { matrix_ref: 'matrix_example', candidate_id: 'src_example' }

export const researchActions = [
  action(
    'research.batch_ingest',
    'research ingest',
    'Ingest research sources',
    ResearchBatchIngestRequestSchema.toJSONSchema({ io: 'input' }),
    true,
    { urls: ['https://github.com/ollama/ollama'] },
  ),
  action(
    'research.opportunity_matrix',
    'research rank',
    'Rank opportunities',
    OpportunityMatrixRequestSchema.toJSONSchema({ io: 'input' }),
    true,
    { bundle_ref: 'bundle_example' },
  ),
  action('watch.list', 'watch list', 'List watch rules', empty, false, {}),
  action(
    'watch.create',
    'watch create',
    'Create a watch rule',
    WatchRuleCreateInputSchema.toJSONSchema({ io: 'input' }),
    true,
    { display_name: 'Release notes', url: 'https://example.org/releases', kind: 'url_diff' },
  ),
  action('watch.check', 'watch check <watch_ref>', 'Check a watched source', ref, true, { watch_ref: 'watch_example' }),
  action('watch.toggle', 'watch toggle <watch_ref>', 'Pause or resume a watch', ref, true, {
    watch_ref: 'watch_example',
  }),
  action(
    'venture.preview',
    'venture preview',
    'Preview a venture blueprint',
    VentureLaunchPreviewRequestSchema.toJSONSchema({ io: 'input' }),
    false,
    sample,
  ),
  action(
    'venture.launch',
    'venture launch',
    'Launch a confirmed venture',
    VentureLaunchRequestSchema.toJSONSchema({ io: 'input' }),
    true,
    { ...sample, confirmed: true },
  ),
]

export function isResearchAction(name: string) {
  return researchActions.some((d) => d.action === name)
}
