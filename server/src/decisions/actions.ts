import {
  DecisionEvaluateRequestSchema,
  VideoCutAnalyzeRequestSchema,
  VideoCutExecuteRequestSchema,
  VideoCutRulingRequestSchema,
} from '../../../packages/contracts/src/gemini-decisions.js';
const empty = { type: 'object', properties: {}, additionalProperties: false };
const params = (
  schema: typeof VideoCutExecuteRequestSchema | typeof VideoCutRulingRequestSchema,
  extra: Record<string, unknown>,
) => {
  const json = schema.toJSONSchema({ io: 'input' });
  return {
    ...json,
    properties: { ...json.properties, plan_ref: { type: 'string' }, ...extra },
    required: [...(json.required ?? []), 'plan_ref'],
  };
};
export const decisionActions: {
  action: string;
  title: string;
  cli: string;
  schema: Record<string, unknown> & { properties?: Record<string, unknown> };
  required: string[];
  example: Record<string, unknown>;
}[] = [
  {
    action: 'decision.status',
    title: 'Gemini decision readiness',
    cli: 'pa decision status',
    schema: empty,
    required: [],
    example: {},
  },
  {
    action: 'decision.evaluate',
    title: 'Evaluate decision questions',
    cli: 'pa decision evaluate --input <text|@file> --questions <json|@file>',
    schema: DecisionEvaluateRequestSchema.toJSONSchema({ io: 'input' }),
    required: ['input', 'questions'],
    example: {
      input: 'Review the draft.',
      questions: { clear: { type: 'noul', instructions: 'Is the draft clear?' } },
    },
  },
  {
    action: 'video.decision.presets',
    title: 'List video decision presets',
    cli: 'pa video presets',
    schema: empty,
    required: [],
    example: {},
  },
  {
    action: 'video.decision.analyze',
    title: 'Analyze a video for editing',
    cli: 'pa video decide --source <json> --preset-id <id>',
    schema: VideoCutAnalyzeRequestSchema.toJSONSchema({ io: 'input' }),
    required: ['source'],
    example: { source: { kind: 'editroom_project' } },
  },
  {
    action: 'video.decision.ruling',
    title: 'Apply human segment rulings',
    cli: 'pa video ruling <plan_ref> --rulings <json> --if-match <version>',
    schema: params(VideoCutRulingRequestSchema, { if_match: { type: 'string' } }),
    required: ['plan_ref', 'rulings'],
    example: { plan_ref: 'cut_example', rulings: [{ segment_id: 'seg_1', action: 'keep' }] },
  },
  {
    action: 'video.decision.execute',
    title: 'Execute a confirmed video cut',
    cli: 'pa video execute <plan_ref> --target <target> --confirmed',
    schema: params(VideoCutExecuteRequestSchema, {}),
    required: ['plan_ref', 'target', 'confirmed'],
    example: { plan_ref: 'cut_example', target: 'fcpxml', confirmed: true },
  },
];

export const isDecisionAction = (name: string) => decisionActions.some((d) => d.action === name);
