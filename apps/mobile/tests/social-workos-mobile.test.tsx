import { buildSocialMockScenario } from '@pa/api-mocks'
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { rulingMatrix } from '@pa/client-core'
import { SocialMobileHome, type NeedsYouItem } from '../src/index'

afterEach(() => cleanup())

const sc = buildSocialMockScenario()
const needs: NeedsYouItem[] = [
  { item_id: 'n1', kind: 'question', title: '周会改期？', updated_at: '2026-11-11T08:00:00.000Z' },
  { item_id: 'n2', kind: 'approval', title: '发布公告', updated_at: '2026-11-11T09:00:00.000Z', status: 'unknown' },
]

function home(over: Partial<Parameters<typeof SocialMobileHome>[0]> = {}) {
  const props = {
    spaces: sc.spaces,
    activeSpaceRef: sc.spaces[0]!.space_ref,
    brief: { ...sc.brief, items: [{ item_id: 'p1', kind: 'plan' as const, text: '整理周报', sensitivity: 'private' as const, redacted_preview: '计划（已脱敏）' }] },
    rulings: [rulingMatrix('下一步怎么走')],
    needsYou: needs,
    onSelectSpace: vi.fn(),
    onRule: vi.fn(),
    onDispatch: vi.fn(),
    onReconcile: vi.fn(),
    ...over,
  }
  render(<SocialMobileHome {...props} />)
  return props
}

describe('SocialMobileHome', () => {
  it('switches space from the bottom drawer', () => {
    const p = home()
    fireEvent.click(screen.getByRole('button', { name: /切换空间/ }))
    const drawer = screen.getByTestId('space-drawer')
    const target = sc.spaces[1]!
    fireEvent.click(within(drawer).getByTestId(`space-${target.space_ref}`))
    expect(p.onSelectSpace).toHaveBeenCalledWith(target.space_ref)
    expect(screen.queryByTestId('space-drawer')).toBeNull()
  })

  it('one-tap ruling fires once and then disables options', () => {
    const p = home()
    fireEvent.click(screen.getByTestId('ruling-option-adopt_lead'))
    expect(p.onRule).toHaveBeenCalledWith('ruling_matrix', 'adopt_lead')
    expect((screen.getByTestId('ruling-option-stop') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText('预估花费：未知').length).toBe(2)
  })

  it('dispatches plan items from the brief', () => {
    const p = home()
    fireEvent.click(screen.getByTestId('brief-dispatch'))
    expect(p.onDispatch).toHaveBeenCalledWith(['p1'])
  })

  it('unknown item offers reconcile only', () => {
    const p = home()
    const row = screen.getByTestId('needs-you-n2')
    expect(row.getAttribute('data-kind')).toBe('reconcile_required')
    fireEvent.click(within(row).getByRole('button'))
    expect(p.onReconcile).toHaveBeenCalled()
  })

  it('locked redacts brief, rulings and needs-you titles and disables actions', () => {
    home({ locked: true })
    expect(screen.queryByText('整理周报')).toBeNull()
    expect(screen.queryByText('下一步怎么走')).toBeNull()
    expect(screen.queryByText('周会改期？')).toBeNull()
    expect(screen.queryByTestId('ruling-option-adopt_lead')).toBeNull()
    expect((screen.getByTestId('brief-dispatch') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('SocialMobileHome locked actions', () => {
  it('disables needs-you actions with a reason unless lockScreenSafe', () => {
    const p = home({
      locked: true,
      needsYou: [...needs, { item_id: 'n3', kind: 'question', title: '安全项', updated_at: '2026-11-11T10:00:00.000Z', lockScreenSafe: true }],
    })
    expect((within(screen.getByTestId('needs-you-n1')).getByRole('button') as HTMLButtonElement).disabled).toBe(true)
    expect((within(screen.getByTestId('needs-you-n2')).getByRole('button') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId('needs-you-locked-n1').textContent).toContain('锁定')
    expect(screen.getByTestId('needs-you-n1').textContent).toContain('已保护')
    expect(screen.queryByTestId('needs-you-locked-n3')).toBeNull()
    const safe = within(screen.getByTestId('needs-you-n3')).getByRole('button') as HTMLButtonElement
    expect(safe.disabled).toBe(false)
    fireEvent.click(within(screen.getByTestId('needs-you-n2')).getByRole('button'))
    expect(p.onReconcile).not.toHaveBeenCalled()
  })

  it('resolves V3 contested facts and resumes browser takeovers when unlocked, and redacts when locked', () => {
    const onResolveFact = vi.fn()
    const onResumeTakeover = vi.fn()
    const fact = {
      fact_ref: 'f_mob_1',
      space_ref: sc.spaces[0]!.space_ref,
      topic: 'sla',
      status: 'contested' as const,
      text: '移动端冲突事实正文',
      valid_from: '2026-11-12T08:00:00Z',
    }
    const tko = {
      takeover_ref: 'tko_mob_1',
      space_ref: sc.spaces[0]!.space_ref,
      reason: 'mfa' as const,
      domain: 'portal.example.com',
      note: '请在桌面端输入验证码',
      status: 'pending' as const,
      requested_at: '2026-11-12T08:05:00Z',
    }

    home({
      contestedFacts: [fact],
      pendingTakeovers: [tko],
      onResolveFact,
      onResumeTakeover,
    })
    fireEvent.click(screen.getByTestId('mobile-keep-f_mob_1'))
    expect(onResolveFact).toHaveBeenCalledWith('f_mob_1', 'keep')
    fireEvent.click(screen.getByTestId('mobile-resume-tko_mob_1'))
    expect(onResumeTakeover).toHaveBeenCalledWith('tko_mob_1')

    cleanup()
    home({
      locked: true,
      contestedFacts: [fact],
      pendingTakeovers: [tko],
    })
    expect(screen.queryByText('移动端冲突事实正文')).toBeNull()
    expect(screen.queryByText('请在桌面端输入验证码')).toBeNull()
    expect((screen.getByTestId('mobile-resume-tko_mob_1') as HTMLButtonElement).disabled).toBe(true)
  })
})
