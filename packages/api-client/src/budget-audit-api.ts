import { AuditChainPageSchema, BudgetReservationsSchema, ProviderQuotasSchema, ReconcileReservationSchema,
  type AuditExportFormat, type AuditQuery } from '@pa/contracts'
import { resolveApiBaseUrl } from './http'
import { ResultHttpTransport, transportFailure, type TransportResult } from './transport-result'

type ExportFilters = { workspace_ref?: string; since?: string; until?: string }
const reservations = '/v1/budgets/reservations'

function filtered(path: string, filters: Record<string, string | number | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value !== undefined) params.set(key, String(value))
  return params.size ? path + '?' + params.toString() : path
}

export class BudgetAuditApi extends ResultHttpTransport {
  private readonly base: string
  constructor(baseUrl?: string, fetchImpl?: typeof fetch) {
    const base = resolveApiBaseUrl(baseUrl)
    super(base, fetchImpl)
    this.base = base
  }
  getAuditChain(query: AuditQuery & { workspace_ref?: string } = {}) {
    return this.request(filtered('/v1/audit', { ...query }), AuditChainPageSchema)
  }
  exportAuditUrl(format: AuditExportFormat, filters: ExportFilters = {}) {
    return this.base + filtered('/v1/audit/export', { ...filters, format })
  }
  async exportAudit(format: AuditExportFormat, filters: ExportFilters = {}): Promise<TransportResult<string>> {
    const mime = format === 'csv' ? 'text/csv' : 'application/x-ndjson'
    const result = await this.request<Response>(filtered('/v1/audit/export', { ...filters, format }), {
      safeParse(raw: unknown) {
        if (raw instanceof Response && raw.headers.get('content-type')?.split(';')[0] === mime &&
          raw.headers.get('x-audit-chain-verified') === 'true') return { success: true as const, data: raw }
        return { success: false as const }
      },
    }, { responseType: 'raw' })
    if (!result.ok) return result
    try { return { ok: true, data: await result.data.text() } }
    catch { return transportFailure({ code: 'network_unavailable', tone: 'unknown', message: 'Audit download was interrupted.' }) }
  }
  listBudgetReservations(workspace_ref?: string) {
    return this.request(filtered(reservations, { workspace_ref }), BudgetReservationsSchema)
  }
  reconcileReservation(ref: string, workspace_ref?: string) {
    return this.request(filtered(reservations + '/' + encodeURIComponent(ref) + '/reconcile', { workspace_ref }),
      ReconcileReservationSchema, { method: 'POST' })
  }
  getProviderQuotas(workspace_ref?: string) {
    return this.request(filtered('/v1/usage', { workspace_ref }), ProviderQuotasSchema)
  }
}
