import {
  acpAuthStatusSchema, acpLoginGuideSchema, jevPolicySchema, piRuntimeConfigSchema,
  type AcpAuthStatusItem, type AcpLoginGuide, type JevPolicy, type PiRuntimeConfig, type PiRuntimeConfigPatch,
} from '@pa/contracts'
import { ResultHttpTransport, type TransportResult } from './transport-result'

export type { AcpAuthStatusItem, AcpLoginGuide, JevPolicy, PiRuntimeConfig, PiRuntimeConfigPatch } from '@pa/contracts'

export interface RuntimeConfigTransport {
  getPiConfig(): Promise<TransportResult<PiRuntimeConfig>>
  updatePiConfig(patch: PiRuntimeConfigPatch): Promise<TransportResult<PiRuntimeConfig>>
  getAcpAuthStatus(): Promise<TransportResult<{ items: AcpAuthStatusItem[] }>>
  loginAcpRuntime(runtimeRef: string): Promise<TransportResult<AcpLoginGuide>>
  getJevPolicy(): Promise<TransportResult<JevPolicy>>
  updateJevPolicy(patch: Partial<JevPolicy>): Promise<TransportResult<JevPolicy>>
}

const piPath = '/v1/runtimes/pi/config'
const jevPath = '/v1/kernel/jev-policy'
export class HttpRuntimeConfigTransport extends ResultHttpTransport implements RuntimeConfigTransport {
  getPiConfig() { return this.request(piPath, piRuntimeConfigSchema) }
  updatePiConfig(patch: PiRuntimeConfigPatch) { return this.request(piPath, piRuntimeConfigSchema, { method: 'PUT', body: patch }) }
  getAcpAuthStatus() { return this.request('/v1/runtimes/acp/auth-status', acpAuthStatusSchema) }
  loginAcpRuntime(runtimeRef: string) {
    return this.request('/v1/runtimes/acp/' + encodeURIComponent(runtimeRef) + '/login', acpLoginGuideSchema, { method: 'POST' })
  }
  getJevPolicy() { return this.request(jevPath, jevPolicySchema) }
  updateJevPolicy(patch: Partial<JevPolicy>) { return this.request(jevPath, jevPolicySchema, { method: 'PUT', body: patch }) }
}
export function createRuntimeConfigTransport(opts: { baseUrl?: string } = {}): RuntimeConfigTransport {
  return new HttpRuntimeConfigTransport(opts.baseUrl)
}
