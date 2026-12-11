import {
  OpportunityMatrixListResponseSchema,
  OpportunityMatrixRequestSchema,
  OpportunityMatrixSchema,
  RESEARCH_API,
  ResearchBatchIngestRequestSchema,
  ResearchBundleSchema,
  VentureLaunchPreviewRequestSchema,
  VentureLaunchPreviewSchema,
  VentureLaunchReceiptSchema,
  VentureLaunchRequestSchema,
  VentureListResponseSchema,
  VENTURES_API,
  WatchCheckReceiptSchema,
  WATCHERS_API,
  WatchReceiptListResponseSchema,
  WatchRuleCreateInputSchema,
  WatchRuleListResponseSchema,
  WatchRuleSchema,
} from '@pa/contracts'
import { ApiHttpClient, type ApiRequestOptions } from './http'
type Options = Pick<ApiRequestOptions, 'idempotencyKey' | 'signal'>
const write = (options?: Options) => ({ idempotencyKey: true as const, ...options })
export function createResearchWatchApi(http = new ApiHttpClient()) {
  return {
    async batchIngest(input: typeof ResearchBatchIngestRequestSchema._input, opts?: Options) {
      return ResearchBundleSchema.parse(
        await http.post(RESEARCH_API.batchIngest, ResearchBatchIngestRequestSchema.parse(input), write(opts)),
      )
    },
    async opportunityMatrix(input: typeof OpportunityMatrixRequestSchema._input, opts?: Options) {
      return OpportunityMatrixSchema.parse(
        await http.post(RESEARCH_API.opportunityMatrix, OpportunityMatrixRequestSchema.parse(input), write(opts)),
      )
    },
    async listMatrices() {
      return OpportunityMatrixListResponseSchema.parse(await http.get(RESEARCH_API.matrices))
    },
    async getMatrix(ref: string) {
      return OpportunityMatrixSchema.parse(await http.get(RESEARCH_API.matrixDetail(ref)))
    },
    async listWatchers() {
      return WatchRuleListResponseSchema.parse(await http.get(WATCHERS_API.list))
    },
    async createWatch(input: typeof WatchRuleCreateInputSchema._input, opts?: Options) {
      return WatchRuleSchema.parse(
        await http.post(WATCHERS_API.list, WatchRuleCreateInputSchema.parse(input), write(opts)),
      )
    },
    async updateWatch(ref: string, patch: Partial<typeof WatchRuleCreateInputSchema._input>, opts?: Options) {
      return WatchRuleSchema.parse(await http.patch(WATCHERS_API.detail(ref), patch, write(opts)))
    },
    async getWatch(ref: string) {
      return WatchRuleSchema.parse(await http.get(WATCHERS_API.detail(ref)))
    },
    async checkWatch(ref: string, opts?: Options) {
      return WatchCheckReceiptSchema.parse(await http.post(WATCHERS_API.check(ref), {}, write(opts)))
    },
    async toggleWatch(ref: string, opts?: Options & { state?: 'active' | 'paused' }) {
      return WatchRuleSchema.parse(await http.post(WATCHERS_API.toggle(ref), { state: opts?.state }, write(opts)))
    },
    async deleteWatch(ref: string, opts?: Options) {
      const result = await http.delete<{ deleted: boolean; watch_ref: string }>(WATCHERS_API.detail(ref), write(opts))
      if (result?.deleted !== true || result.watch_ref !== ref) throw new Error('Invalid watch deletion receipt')
      return result
    },
    async listWatchReceipts(ref: string) {
      return WatchReceiptListResponseSchema.parse(await http.get(WATCHERS_API.receipts(ref)))
    },
    async previewVenture(input: typeof VentureLaunchPreviewRequestSchema._input) {
      return VentureLaunchPreviewSchema.parse(
        await http.post(VENTURES_API.preview, VentureLaunchPreviewRequestSchema.parse(input)),
      )
    },
    async launchVenture(input: typeof VentureLaunchRequestSchema._input, opts?: Options) {
      return VentureLaunchReceiptSchema.parse(
        await http.post(VENTURES_API.launch, VentureLaunchRequestSchema.parse(input), write(opts)),
      )
    },
    async listVentures() {
      return VentureListResponseSchema.parse(await http.get(VENTURES_API.list))
    },
  }
}
export type ResearchWatchApi = ReturnType<typeof createResearchWatchApi>
