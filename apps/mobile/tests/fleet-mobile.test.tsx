// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { normalizeOverview } from '@pa/contracts'
import { MobileFleetCard, fleetNeedsYouItems } from '../src/index'

afterEach(() => cleanup())

const overview = normalizeOverview({
  hub: { machine_ref: 'mach_local', label: 'hub', version: '0.1.0' },
  counts: { running: 1, needs_you: 1, reported: 0, machines: 2, machines_connected: 1 },
  machines: [
    { machine_ref: 'mach_local', label: '本机', kind: 'server', state: 'connected', counts: { running: 1, needs_you: 1, reported: 0, total: 2 } },
    { machine_ref: 'mach_b', label: '构建机', kind: 'server', state: 'offline' },
  ],
  threads: [
    { thread_ref: 't_run', machine_ref: 'mach_local', terminal_id: 'a', title: '修登录页', runtime: 'claude', project: 'web', status: 'running', updated_at: '2026-11-13T01:00:00Z' },
    { thread_ref: 't_ask', machine_ref: 'mach_local', terminal_id: 'b', title: '要不要删旧表？', runtime: 'codex', status: 'needs_you', updated_at: '2026-11-13T02:00:00Z' },
    { thread_ref: 't_lost', machine_ref: 'mach_b', terminal_id: 'c', title: '整理脚本', runtime: 'pi', status: 'needs_you', observability: 'observability_disconnected', updated_at: '2026-11-13T00:30:00Z' },
  ],
})

describe('MobileFleetCard', () => {
  it('shows the sentence, active threads, machines and quota warnings read-only', () => {
    const open = vi.fn()
    render(<MobileFleetCard overview={overview} onOpenThread={open} quotaItems={[{ provider: 'anthropic', account_label: '主账号', kind: 'weekly', used_pct: 96, source: 'measured' }]} />)
    expect(screen.getByTestId('mobile-fleet-sentence').textContent).toContain('1/2 台机器在线')
    expect(screen.getByTestId('mobile-fleet-quota').textContent).toContain('96%')
    expect(screen.getByTestId('mobile-fleet-machines').textContent).toContain('离线')
    fireEvent.click(screen.getByText('修登录页'))
    expect(open).toHaveBeenCalledWith('t_run')
    expect(screen.queryByRole('button', { name: /派发|停止|迁移/ })).toBeNull()
  })
  it('hides thread titles and projects when locked', () => {
    render(<MobileFleetCard overview={overview} locked />)
    expect(screen.queryByText('修登录页')).toBeNull()
    expect(screen.getByTestId('mobile-fleet-threads').textContent).not.toContain('web')
  })
  it('renders an unavailable state without data', () => {
    render(<MobileFleetCard overview={null} />)
    expect(screen.getByTestId('mobile-fleet').textContent).toContain('连不上机群')
  })
  it('shows readonly terminal snapshot only when unlocked', () => {
    const { rerender } = render(<MobileFleetCard overview={overview} readonlySnapshot={{ threadRef: 't_run', text: 'npm test PASS' }} />)
    expect(screen.getByTestId('mobile-fleet-snapshot').textContent).toContain('npm test PASS')
    rerender(<MobileFleetCard overview={overview} locked readonlySnapshot={{ threadRef: 't_run', text: 'npm test PASS' }} />)
    expect(screen.queryByTestId('mobile-fleet-snapshot')).toBeNull()
  })
})

describe('fleetNeedsYouItems', () => {
  it('turns waiting threads into Needs You rows; unobservable ones are reconcile-only', () => {
    const items = fleetNeedsYouItems(overview)
    expect(items.map((i) => i.item_id)).toEqual(['fleet:t_ask', 'fleet:t_lost'])
    expect(items[0]).toMatchObject({ kind: 'question', title: '要不要删旧表？ · 本机' })
    expect(items[1]!.status).toBe('unknown')
    expect(fleetNeedsYouItems(overview, true)[0]!.title).not.toContain('删旧表')
  })
})
