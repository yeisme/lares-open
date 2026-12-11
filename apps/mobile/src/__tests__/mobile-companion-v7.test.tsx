import './dom.cjs'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'bun:test'
import { AGENT_RUNTIME_IDS, NativeAgentQuotaSnapshotSchema, type AgentQuestionPrompt } from '@pa/contracts'
import {
  AgentQuotaSummary,
  MachinesCard,
  MobileCompanionApp,
  MobileTerminalBar,
  NeedsYouRow,
  buildWakeRequest,
  formatResetIn,
  mobileLabels,
  type MobileMachine,
  type NeedsYouItem,
} from '../index'

afterEach(cleanup)
const t = mobileLabels('zh')
const NOW = Date.parse('2026-12-10T13:00:00.000Z')

const question: AgentQuestionPrompt = {
  question_id: 'q_thu',
  prompt: '周会改到周四还是周五？',
  redacted_prompt: 'Agent 正在等待你的选择',
  sensitivity: 'private',
  options: [
    { option_id: 'thu', label: '周四', recommended: true },
    { option_id: 'fri', label: '周五', recommended: false },
    { option_id: 'mon', label: '下周一', recommended: false },
    { option_id: 'skip', label: '这周不开', recommended: false },
  ],
  allow_freeform: false,
  status: 'pending',
}

const questionItem: NeedsYouItem = { item_id: 'q1', kind: 'question', title: '周会时间', updated_at: '2026-12-10T12:58:00.000Z', question }

describe('quick replies (1-tap 1 / 2 / 3)', () => {
  it('answers a question in one tap and leaves the full sheet for the rest', () => {
    const answered: string[] = []
    render(<NeedsYouRow item={questionItem} t={t} onOpen={() => {}} onReconcile={() => {}} onAnswer={(qid, oid) => void answered.push(`${qid}:${oid}`)} />)
    expect(screen.getByTestId('quick-replies-q1').textContent).toContain('4 个选项，点按回答查看全部')
    fireEvent.click(screen.getByTestId('quick-reply-thu'))
    expect(answered).toEqual(['q_thu:thu'])
    expect(document.querySelectorAll('[data-testid^="quick-reply-"]').length).toBe(3)
    expect(screen.getByRole('button', { name: '点按回答' })).toBeTruthy()
  })

  it('stays disabled on a locked device and never appears on reconcile-only rows', () => {
    render(<NeedsYouRow item={questionItem} t={t} onOpen={() => {}} onReconcile={() => {}} onAnswer={() => {}} deviceLocked />)
    expect(document.querySelectorAll('[data-testid^="quick-reply-"]').length).toBe(0)
    expect(screen.getByTestId('quick-replies-q1').textContent).toContain('解锁后才能一键回复')
    cleanup()
    render(<NeedsYouRow item={{ ...questionItem, kind: 'reconcile_required' }} t={t} onOpen={() => {}} onReconcile={() => {}} onAnswer={() => {}} />)
    expect(document.querySelector('[data-testid^="quick-replies-"]')).toBeNull()
    cleanup()
    render(<NeedsYouRow item={questionItem} t={t} onOpen={() => {}} onReconcile={() => {}} />)
    expect((screen.getByTestId('quick-reply-thu') as HTMLButtonElement).disabled).toBe(true)
  })

  it('wires quick replies through the pocket desk app', () => {
    const answered: string[] = []
    render(<MobileCompanionApp needsYou={[questionItem]} onAnswer={(qid, oid) => void answered.push(`${qid}:${oid}`)} />)
    fireEvent.click(screen.getByTestId('quick-reply-fri'))
    expect(answered).toEqual(['q_thu:fri'])
    expect(screen.queryByTestId('answer-sheet')).toBeNull()
  })
})

describe('computers & devices with one-tap Wake-on-LAN', () => {
  const machines: MobileMachine[] = [
    { ref: 'mach_local', label: 'This computer', kind: 'local', awake: true, os: 'macOS' },
    { ref: 'mach_studio', label: 'mac-studio', kind: 'ssh', host: 'yeisme@192.168.1.24', awake: true },
    { ref: 'mach_nas', label: 'nas-box', kind: 'sleeping', host: 'yeisme@192.168.1.30', mac_address: 'AA:BB:CC:DD:EE:01', awake: false },
    { ref: 'mach_nomac', label: 'old-laptop', kind: 'sleeping', awake: false },
  ]

  it('builds a contract-valid magic-packet request only with a MAC address', () => {
    expect(buildWakeRequest(machines[2] as MobileMachine)).toEqual({ machine_ref: 'mach_nas', method: 'wol', mac_address: 'AA:BB:CC:DD:EE:01', auto_attach_herdr: true })
    expect(buildWakeRequest(machines[3] as MobileMachine)).toBeNull()
  })

  it('wakes a sleeping machine in one tap and disables unknown or in-flight ones', () => {
    const woken: string[] = []
    render(<MachinesCard machines={machines} wakingMachineRef="mach_studio" onWakeMachine={(machine, request) => void woken.push(`${machine.ref}:${request.mac_address}`)} />)
    expect(screen.getByTestId('machine-mach_local').textContent).toContain('这台电脑')
    expect(screen.getByTestId('machine-mach_studio').textContent).toContain('yeisme@192.168.1.24')
    fireEvent.click(screen.getByTestId('wake-mach_nas'))
    expect(woken).toEqual(['mach_nas:AA:BB:CC:DD:EE:01'])
    expect((screen.getByTestId('wake-mach_nomac') as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId('wake-mach_nomac') as HTMLButtonElement).title).toContain('没有登记 MAC 地址')
    cleanup()
    render(<MachinesCard machines={machines} wakingMachineRef="mach_nas" onWakeMachine={() => {}} />)
    expect(screen.getByTestId('wake-mach_nas').textContent).toBe('唤醒中…')
    expect((screen.getByTestId('wake-mach_nas') as HTMLButtonElement).disabled).toBe(true)
    cleanup()
    render(<MachinesCard machines={machines} />)
    expect((screen.getByTestId('wake-mach_nas') as HTMLButtonElement).disabled).toBe(true)
  })

  it('renders the machines card and the quota summary inside the pocket desk', () => {
    render(<MobileCompanionApp needsYou={[]} machines={machines} agentQuota={quota()} />)
    expect(screen.getByTestId('mobile-machines')).toBeTruthy()
    expect(screen.getByTestId('mobile-agent-quota')).toBeTruthy()
    expect(document.querySelectorAll('[data-testid="mobile-agent-quota"] li').length).toBe(7)
  })
})

const quota = () =>
  NativeAgentQuotaSnapshotSchema.parse({
    schema: 'lares.agent_quota.v1',
    generated_at: '2026-12-10T13:00:00.000Z',
    items: [
      { runtime: 'agy', display_name: 'Antigravity', machine_ref: 'mach_local', account_label: '个人档', supports_swarm: true, primary_window_label: '5 小时窗口', primary_used_pct: 62, resets_at: '2026-12-10T16:00:00.000Z', today_tokens: 184000 },
      { runtime: 'claude_code', display_name: 'Claude Code', machine_ref: 'mach_local', account_label: '', supports_swarm: false, primary_window_label: '5 小时窗口', primary_used_pct: 88, today_tokens: 912000 },
    ],
  })

describe('7-Agent quota summary', () => {
  it('lists all seven runtimes in the fixed order and never shows a missing one as zero', () => {
    render(<AgentQuotaSummary snapshot={quota()} nowMs={NOW} />)
    expect(Array.from(document.querySelectorAll('[data-testid="mobile-agent-quota"] li')).map((row) => row.getAttribute('data-testid'))).toEqual(
      AGENT_RUNTIME_IDS.map((runtime) => `quota-${runtime}`),
    )
    expect(screen.getByTestId('quota-agy').getAttribute('data-missing')).toBe('false')
    expect(screen.getByTestId('quota-agy').textContent).toContain('62%')
    expect(screen.getByTestId('quota-reset-agy').textContent).toContain('3h 00m 后重置')
    expect(screen.getByTestId('quota-claude_code').textContent).toContain('88%')
    expect(screen.getByTestId('quota-reset-claude_code').textContent).toContain('重置时间未知')
    expect(screen.getByTestId('quota-kimi').getAttribute('data-missing')).toBe('true')
    expect(screen.getByTestId('quota-kimi').textContent).toContain('未探测到')
    expect(screen.getByTestId('quota-kimi').textContent).not.toContain('0%')
    expect(screen.getByTestId('quota-agy').textContent).toContain('Swarm')
  })

  it('formats reset countdowns language-neutrally', () => {
    expect(formatResetIn('2026-12-10T13:20:00.000Z', NOW)).toBe('20m')
    expect(formatResetIn('2026-12-10T16:00:00.000Z', NOW)).toBe('3h 00m')
    expect(formatResetIn('2026-12-13T15:00:00.000Z', NOW)).toBe('3d 2h')
    expect(formatResetIn(undefined, NOW)).toBe('')
    expect(formatResetIn('not-a-date', NOW)).toBe('')
    expect(formatResetIn('2026-12-10T12:00:00.000Z', NOW)).toBe('0m')
  })
})

describe('thumb-friendly terminal bar', () => {
  it('keeps every tactile key and adds a typed command row', () => {
    const keys: string[] = []
    const commands: string[] = []
    const lines = [{ id: 'l1', role: 'assistant' as const, text: 'ls' }]
    render(<MobileTerminalBar lines={lines} onKey={(key) => void keys.push(key)} onCommand={(command) => void commands.push(command)} />)
    for (const key of ['esc', 'ctrl_c', 'tab', 'left', 'up', 'down', 'right', 'ctrl_d', 'enter']) fireEvent.click(screen.getByTestId(`terminal-key-${key}`))
    expect(keys).toEqual(['esc', 'ctrl_c', 'tab', 'left', 'up', 'down', 'right', 'ctrl_d', 'enter'])
    const input = screen.getByTestId('terminal-command-input') as HTMLInputElement
    expect((screen.getByTestId('terminal-command-send') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(input, { target: { value: '  bun run typecheck  ' } })
    fireEvent.submit(screen.getByTestId('terminal-command-row'))
    expect(commands).toEqual(['bun run typecheck'])
    expect(input.value).toBe('')
    cleanup()
    render(<MobileTerminalBar lines={lines} />)
    expect((screen.getByTestId('terminal-command-input') as HTMLInputElement).disabled).toBe(true)
  })

  it('sends typed commands from the pocket desk', () => {
    const commands: string[] = []
    render(<MobileCompanionApp needsYou={[]} onTerminalCommand={(command) => void commands.push(command)} />)
    fireEvent.click(screen.getByTestId('view-terminal'))
    fireEvent.change(screen.getByTestId('terminal-command-input'), { target: { value: 'git status' } })
    fireEvent.click(within(screen.getByTestId('mobile-terminal')).getByTestId('terminal-command-send'))
    expect(commands).toEqual(['git status'])
  })
})
