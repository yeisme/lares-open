import {
  connectorActionReceiptSchema, connectorDeletionSchema, connectorDeliveriesSchema, connectorMutationSchema, connectorRegistryListSchema,
  type ConnectorActionReceipt, type ConnectorKind, type ConnectorRouteRule, type ConnectorV2DeliveryLog, type ConnectorWireRecord,
} from '@pa/contracts'
import { ResultHttpTransport, type TransportResult } from './transport-result'

export interface ConnectorPatch {
  name?: string
  enabled?: boolean
  config?: Record<string, string | number | null>
  routes?: ConnectorRouteRule[]
}
export type ConnectorCreate = ConnectorPatch & { kind: ConnectorKind; name: string }
export interface ConnectorsTransport {
  listConnectors(): Promise<TransportResult<{ items: ConnectorWireRecord[]; total: number }>>
  createConnector(input: ConnectorCreate): Promise<TransportResult<ConnectorWireRecord>>
  updateConnector(id: string, patch: ConnectorPatch): Promise<TransportResult<ConnectorWireRecord>>
  deleteConnector(id: string): Promise<TransportResult<{ deleted: true; id: string }>>
  probeConnector(id: string): Promise<TransportResult<ConnectorActionReceipt>>
  syncConnector(id: string): Promise<TransportResult<ConnectorActionReceipt>>
  reconcileConnector(id: string): Promise<TransportResult<ConnectorActionReceipt>>
  /** @deprecated Unmounted route on server (`POST /v1/connectors/:id/reauth`). Kept until legacy apps/web callers migrate to `probeConnector`/`reconcileConnector`. */
  reauthConnector(id: string): Promise<TransportResult<ConnectorActionReceipt>>
  saveRoutes(id: string, routes: ConnectorRouteRule[]): Promise<TransportResult<ConnectorWireRecord>>
  listDeliveries(id: string): Promise<TransportResult<ConnectorV2DeliveryLog[]>>
}

const collection = '/v1/connectors'
const resource = (id: string) => collection + '/' + encodeURIComponent(id)
const connector = connectorMutationSchema.transform(body => body.connector)
const deliveries = connectorDeliveriesSchema.transform(body => body.deliveries)
export class HttpConnectorsTransport extends ResultHttpTransport implements ConnectorsTransport {
  listConnectors() { return this.request(collection, connectorRegistryListSchema) }
  createConnector(input: ConnectorCreate) { return this.request(collection, connector, { method: 'POST', body: input }) }
  updateConnector(id: string, patch: ConnectorPatch) { return this.request(resource(id), connector, { method: 'PATCH', body: patch }) }
  deleteConnector(id: string) { return this.request(resource(id), connectorDeletionSchema, { method: 'DELETE' }) }
  private action(id: string, action: string) {
    return this.request(resource(id) + '/' + action, connectorActionReceiptSchema, { method: 'POST' })
  }
  probeConnector(id: string) { return this.action(id, 'test') }
  syncConnector(id: string) { return this.action(id, 'sync') }
  reconcileConnector(id: string) { return this.action(id, 'reconcile') }
  reauthConnector(id: string) { return this.action(id, 'reauth') }
  saveRoutes(id: string, routes: ConnectorRouteRule[]) { return this.request(resource(id) + '/routes', connector, { method: 'PUT', body: { routes } }) }
  listDeliveries(id: string) { return this.request(resource(id) + '/deliveries', deliveries) }
}
export function createConnectorsTransport(opts: { baseUrl?: string } = {}): ConnectorsTransport {
  return new HttpConnectorsTransport(opts.baseUrl)
}
