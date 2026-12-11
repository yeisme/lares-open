import { describe, expect, it } from 'bun:test'
import { adaptAgentProjection } from './projection-adapter.js'
import type { HerdrAgentProjection } from '../core.js'

const pane = (state: HerdrAgentProjection['state'], extra: Partial<HerdrAgentProjection> = {}): HerdrAgentProjection => ({
  pane_ref: 'pane_1',
  owner_ref: 'owner_1',
  workspace_ref: 'workspace_1',
  agent_ref: 'agent_1',
  agent_session_ref: 'session_1',
  state,
  state_seq: 3,
  source: 'herdr',
  resume_capability: 'available',
  last_seen_at: '2026-11-22T00:00:00.000Z',
  ...extra,
})

describe('adaptAgentProjection', () => {
  it('maps all six real server states without inventing a state', () => {
    expect(adaptAgentProjection(pane('working')).canonicalPhase).toBe('running')
    expect(adaptAgentProjection(pane('idle')).canonicalPhase).toBe('idle')
    expect(adaptAgentProjection(pane('blocked')).canonicalPhase).toBe('checkpoint_blocked')
    expect(adaptAgentProjection(pane('unknown')).canonicalPhase).toBe('error')
    expect(adaptAgentProjection(pane('disconnected')).canonicalPhase).toBe('error')
    expect(adaptAgentProjection(pane('events_lost')).canonicalPhase).toBe('error')
  })

  it('preserves unknown raw state and degrades it to error', () => {
    const value = adaptAgentProjection({ ...pane('unknown'), state: 'future_state' as HerdrAgentProjection['state'] })
    expect(value.rawPhase).toBe('future_state')
    expect(value.canonicalPhase).toBe('error')
  })

  it('normalizes optional fields honestly and keeps role/display sources', () => {
    expect(adaptAgentProjection(pane('idle')).activeRunId).toBeNull()
    expect(adaptAgentProjection(pane('idle', { template_name: 'Research', labels: { role: 'researcher' } })).displayName).toBe('Research')
    expect(adaptAgentProjection(pane('idle', { labels: { role: 'researcher' } })).roleKind).toBe('researcher')
    expect(adaptAgentProjection(pane('idle', { run_ref: 'run_1' } as never)).activeRunId).toBe('run_1')
  })
})
