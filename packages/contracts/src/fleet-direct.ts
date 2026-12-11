/**
 * Wave 5 Phase 0 Contract: Generic Host Direct Endpoint & Fleet Statistics
 *
 * Vendor-neutral direct connection endpoints (IP / domain + port + protocol)
 * and host/fleet operational statistics. Zero third-party vendor coupling.
 */

export const HOST_DIRECT_PROTOCOLS = ['https', 'http', 'ws', 'wss', 'ssh', 'lares-node'] as const
export type HostDirectProtocol = (typeof HOST_DIRECT_PROTOCOLS)[number]

export const HOST_DIRECT_AUTH_TYPES = ['bearer', 'setup_code', 'ssh_key', 'none'] as const
export type HostDirectAuthType = (typeof HOST_DIRECT_AUTH_TYPES)[number]

export const HOST_SERVICE_KINDS = ['lares-api', 'herdr', 'ssh', 'web-preview', 'custom'] as const
export type HostServiceKind = (typeof HOST_SERVICE_KINDS)[number]

export const HOST_PROBE_STATUSES = ['reachable', 'degraded', 'unreachable', 'unknown'] as const
export type HostProbeStatus = (typeof HOST_PROBE_STATUSES)[number]

export const FLEET_STATS_RANGES = ['24h', '7d'] as const
export type FleetStatsRange = (typeof FLEET_STATS_RANGES)[number]

export interface HostServiceDescriptor {
  name: string
  protocol: HostDirectProtocol
  port: number
  path?: string
  url?: string
  kind: HostServiceKind
  healthy: boolean
}

export interface HostDirectEndpoint {
  host_ref: string
  label: string
  /** IP address or domain name */
  address: string
  port: number
  protocol: HostDirectProtocol
  base_path?: string
  auth_type: HostDirectAuthType
  tls_verify: boolean
  services: HostServiceDescriptor[]
  last_rtt_ms?: number
  probe_status: HostProbeStatus
  probe_error?: string
  updated_at: string
}

export interface HostProbeRequest {
  host_ref?: string
  address: string
  port: number
  protocol: HostDirectProtocol
  base_path?: string
  auth_type?: HostDirectAuthType
  tls_verify?: boolean
  timeout_ms?: number
}

export interface HostProbeResponse {
  reachable: boolean
  rtt_ms: number
  tls_valid?: boolean
  discovered_services: HostServiceDescriptor[]
  error_code?: string
  error_message?: string
}

export interface HostStatsPoint {
  timestamp: string
  cpu_pct: number
  mem_pct: number
  active_ptys: number
  active_agents: number
}

export interface HostStatsSummary {
  host_ref: string
  label: string
  online: boolean
  rtt_ms: number
  cpu_pct: number
  mem_pct: number
  disk_pct: number
  agent_run_count: number
  agent_success_rate: number
  avg_duration_ms: number
  total_tokens: number
  total_cost_usd: number
  active_forwards: number
  series: HostStatsPoint[]
}

export interface FleetStatsTotals {
  hosts_total: number
  hosts_online: number
  agent_run_count: number
  agent_success_rate: number
  avg_duration_ms: number
  total_tokens: number
  total_cost_usd: number
  active_forwards: number
}

export interface FleetStatsResponse {
  range: FleetStatsRange
  hosts: HostStatsSummary[]
  totals: FleetStatsTotals
}
