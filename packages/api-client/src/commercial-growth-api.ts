import {
  ActivateLicenseRequestSchema,
  COMMERCIAL_GROWTH_API as api,
  LicenseStatusSchema,
  PackTrialReceiptSchema,
  PackTrialRequestSchema,
  PackTrialStatusSchema,
  PolarCheckoutRequestSchema,
  PolarCheckoutResponseSchema,
  ProcurementKitSchema,
  RoiSavingsLedgerSchema,
  ShareSnapshotCreateRequestSchema,
  ShareSnapshotListResponseSchema,
  ShareSnapshotRecordSchema,
  ShareSnapshotSummarySchema,
  WhiteLabelBrandUpdateSchema,
} from '@pa/contracts'
import { ApiHttpClient, type ApiRequestOptions } from './http'

type Options = Pick<ApiRequestOptions, 'signal' | 'idempotencyKey'>
const write = (opts?: Options) => ({ idempotencyKey: true as const, ...opts })
export class HttpCommercialGrowthClient {
  constructor(private readonly http = new ApiHttpClient()) {}
  async getLicense() {
    return LicenseStatusSchema.parse(await this.http.get(api.license))
  }
  async activateLicense(input: typeof ActivateLicenseRequestSchema._input, opts?: Options) {
    return LicenseStatusSchema.parse(
      await this.http.post(api.licenseActivate, ActivateLicenseRequestSchema.parse(input), write(opts)),
    )
  }
  async deactivateLicense(opts?: Options) {
    return LicenseStatusSchema.parse(await this.http.delete(api.license, write(opts)))
  }
  async createCheckout(input: typeof PolarCheckoutRequestSchema._input, opts?: Options) {
    return PolarCheckoutResponseSchema.parse(
      await this.http.post(api.checkout, PolarCheckoutRequestSchema.parse(input), write(opts)),
    )
  }
  async updateWhiteLabel(input: typeof WhiteLabelBrandUpdateSchema._input, opts?: Options) {
    return LicenseStatusSchema.parse(
      await this.http.patch(api.whitelabel, WhiteLabelBrandUpdateSchema.parse(input), write(opts)),
    )
  }
  async getPackTrialStatus(id: string) {
    return PackTrialStatusSchema.parse(await this.http.get(api.packTrial(id)))
  }
  async runPackTrial(id: string, input: typeof PackTrialRequestSchema._input = {}, opts?: Options) {
    return PackTrialReceiptSchema.parse(
      await this.http.post(api.packTrial(id), PackTrialRequestSchema.parse(input), write(opts)),
    )
  }
  async listShares() {
    return ShareSnapshotListResponseSchema.parse(await this.http.get(api.shares))
  }
  async getShare(ref: string) {
    return ShareSnapshotRecordSchema.parse(await this.http.get(api.shareDetail(ref)))
  }
  async createShare(input: typeof ShareSnapshotCreateRequestSchema._input, opts?: Options) {
    return ShareSnapshotRecordSchema.parse(
      await this.http.post(api.shares, ShareSnapshotCreateRequestSchema.parse(input), write(opts)),
    )
  }
  async revokeShare(ref: string, opts?: Options) {
    return ShareSnapshotSummarySchema.parse(await this.http.delete(api.shareDetail(ref), write(opts)))
  }
  async getPublicShare(slug: string) {
    return this.http.get<string>(api.publicShare(slug), { responseType: 'text', useEtagCache: false })
  }
  async getRoiLedger(days = 30) {
    return RoiSavingsLedgerSchema.parse(await this.http.get(api.roiLedger, { query: { days } }))
  }
  async getProcurementKit() {
    return ProcurementKitSchema.parse(await this.http.get(api.procurementKit))
  }
}
export const createCommercialGrowthApi = (http?: ApiHttpClient) => new HttpCommercialGrowthClient(http)
