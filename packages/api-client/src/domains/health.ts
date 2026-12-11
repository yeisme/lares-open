import type { CapabilitiesSummary } from '@pa/contracts'
import type { ApiHttpClient, ApiResponseMeta } from '../http'

export interface HealthzPayload {
  status: string
  service: string
}

export interface ReadyzPayload {
  status: 'ready' | 'degraded' | 'blocked'
  checks: Record<string, unknown>
}

export interface HealthApi {
  healthz(): Promise<HealthzPayload>
  readyz(): Promise<ReadyzPayload>
  capabilities(): Promise<CapabilitiesSummary>
  capabilitiesWithMeta(): Promise<ApiResponseMeta<CapabilitiesSummary>>
  metricsJson(): Promise<Record<string, unknown>>
  metricsPrometheus(): Promise<string>
}

export function createHealthApi(http: ApiHttpClient): HealthApi {
  return {
    healthz: () => http.get<HealthzPayload>('/healthz', { useEtagCache: false }),
    readyz: () => http.get<ReadyzPayload>('/readyz', { useEtagCache: false }),
    capabilities: () => http.get<CapabilitiesSummary>('/v1/capabilities'),
    capabilitiesWithMeta: () => http.requestWithMeta<CapabilitiesSummary>('/v1/capabilities', { method: 'GET' }),
    metricsJson: () => http.get<Record<string, unknown>>('/v1/system/metrics', { useEtagCache: false }),
    metricsPrometheus: () =>
      http.get<string>('/v1/system/metrics', {
        query: { format: 'prometheus' },
        responseType: 'text',
        useEtagCache: false,
      }),
  }
}
