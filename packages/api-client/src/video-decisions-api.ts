import {
  type DecisionEvaluateRequest,
  DecisionEvaluateRequestSchema,
  DecisionEvaluateResponseSchema,
  DecisionStatusResponseSchema,
  GEMINI_DECISIONS_API as core,
  VIDEO_DECISIONS_API as video,
  type VideoCutAnalyzeRequest,
  VideoCutAnalyzeRequestSchema,
  type VideoCutExecuteRequest,
  VideoCutExecuteRequestSchema,
  VideoCutExecutionReceiptSchema,
  VideoCutPlanListResponseSchema,
  VideoCutPlanSchema,
  type VideoCutRulingRequest,
  VideoCutRulingRequestSchema,
  VideoDecisionPresetsResponseSchema,
} from '@pa/contracts'
import { ApiHttpClient, type ApiRequestOptions } from './http'

type WriteOptions = Pick<ApiRequestOptions, 'idempotencyKey' | 'ifMatch' | 'signal'>
const write = (options?: WriteOptions) => ({ idempotencyKey: true as const, ...options })

export function createVideoDecisionsApi(http = new ApiHttpClient()) {
  return {
    async status() {
      return DecisionStatusResponseSchema.parse(await http.get(core.status))
    },
    async evaluate(input: DecisionEvaluateRequest, opts?: WriteOptions) {
      return DecisionEvaluateResponseSchema.parse(
        await http.post(core.evaluate, DecisionEvaluateRequestSchema.parse(input), write(opts)),
      )
    },
    async presets() {
      return VideoDecisionPresetsResponseSchema.parse(await http.get(video.presets))
    },
    async list() {
      return VideoCutPlanListResponseSchema.parse(await http.get(video.list))
    },
    async detail(ref: string) {
      return VideoCutPlanSchema.parse(await http.get(video.detail(ref)))
    },
    async analyze(input: VideoCutAnalyzeRequest, opts?: WriteOptions) {
      return VideoCutPlanSchema.parse(
        await http.post(video.analyze, VideoCutAnalyzeRequestSchema.parse(input), write(opts)),
      )
    },
    async ruling(ref: string, input: VideoCutRulingRequest, opts?: WriteOptions) {
      return VideoCutPlanSchema.parse(
        await http.post(video.ruling(ref), VideoCutRulingRequestSchema.parse(input), write(opts)),
      )
    },
    async execute(ref: string, input: VideoCutExecuteRequest, opts?: WriteOptions) {
      return VideoCutExecutionReceiptSchema.parse(
        await http.post(video.execute(ref), VideoCutExecuteRequestSchema.parse(input), write(opts)),
      )
    },
    async reconcile(ref: string, opts?: WriteOptions) {
      return VideoCutPlanSchema.parse(await http.post(video.reconcile(ref), {}, opts))
    },
  }
}
export type VideoDecisionsApi = ReturnType<typeof createVideoDecisionsApi>
