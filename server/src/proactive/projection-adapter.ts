import type { HerdrAgentProjection } from '../core.js'

export type CanonicalStationPhase =
  | 'running'
  | 'queued'
  | 'awaiting_contract'
  | 'checkpoint_blocked'
  | 'reviewing'
  | 'idle'
  | 'completed'
  | 'error'

export interface NormalizedStationSnapshot {
  stationId: string
  displayName: string
  roleKind: string
  rawPhase: string
  canonicalPhase: CanonicalStationPhase
  activeRunId: string | null
  updatedAtIso: string
}

type ProjectionWithRun = HerdrAgentProjection & { run_ref?: string }

const PHASE: Record<string, CanonicalStationPhase> = {
  working: 'running',
  idle: 'idle',
  blocked: 'checkpoint_blocked',
  unknown: 'error',
  disconnected: 'error',
  events_lost: 'error',
}

export function adaptAgentProjection(raw: HerdrAgentProjection): NormalizedStationSnapshot {
  const projection = raw as ProjectionWithRun
  const rawPhase = projection.state
  return {
    stationId: projection.pane_ref,
    displayName: projection.template_name ?? projection.agent_ref,
    roleKind: projection.labels?.role ?? projection.source,
    rawPhase,
    canonicalPhase: PHASE[rawPhase] ?? 'error',
    activeRunId: typeof projection.run_ref === 'string' && projection.run_ref.length > 0 ? projection.run_ref : null,
    updatedAtIso: projection.last_seen_at,
  }
}
