import { describe, expect, test } from 'bun:test'
import { RunEventSpine, projectLegacyEvent } from '../src/spine/run-events.js'

describe('run event projections', () => {
  test('cursor paging is monotonic and child runs retain parent projection', () => {
    const spine = new RunEventSpine()
    const first = spine.record('owner-a', { run_id: 'parent', kind: 'session.started', source: 'native', started_at: '2026-01-01T00:00:00.000Z' })
    const child = spine.record('owner-a', { run_id: 'child', parent_run_id: 'parent', kind: 'session.started', source: 'native', started_at: '2026-01-01T00:00:01.000Z' })
    expect('event' in first ? first.event.seq : 0).toBe(1)
    expect('event' in child ? child.event.parent_run_id : undefined).toBe('parent')
    const page = spine.list('owner-a', new Set(['parent', 'child'])).filter((item) => item.seq > 1)
    expect(page).toHaveLength(1)
    expect(page[0]?.run_id).toBe('child')
  })

  test('event bodies become references and owner cannot read another owner blob', () => {
    const spine = new RunEventSpine()
    const recorded = spine.record('owner-a', { run_id: 'run-body', kind: 'tool.finished', source: 'native', started_at: '2026-01-01T00:00:00.000Z', body: { result: 'safe summary' } })
    if (!('event' in recorded)) throw new Error('event was rejected')
    expect(recorded.event.evidence_ref).toMatch(/^art_/)
    expect(spine.blob('owner-a', recorded.event.evidence_ref!)).toMatchObject({ owner_ref: 'owner-a', body: { result: 'safe summary' } })
    expect(spine.blob('owner-b', recorded.event.evidence_ref!)).toBeUndefined()
    expect(JSON.stringify(recorded.event)).not.toContain('safe summary')
  })

  test('legacy child event projects without rewriting the source event', () => {
    const projected = projectLegacyEvent({ event_type: 'run.subagent_spawned', aggregate_ref: 'child', correlation: { run_ref: 'child', parent_run_ref: 'parent' }, data: {}, created_at: '2026-01-01T00:00:00.000Z' }, 'owner-a')
    expect(projected).toMatchObject({ run_id: 'child', parent_run_id: 'parent', projected_from: 'run.subagent_spawned' })
  })
})
