/// <reference types="bun" />
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { JSDOM } from 'jsdom'
import { AGENT_RUNTIME_IDS } from '@pa/contracts'
import {
  ApprovalPolicyMatrix,
  CronScheduleBuilder,
  EvidencePackViewer,
  GoalTrackerPanel,
  MOCK_PLAYBOOKS,
  MemoryGraphBrowser,
  PlanDagViewer,
  PlaybookLibrary,
  PlaybookRunnerModal,
  PlaybooksWorkspace,
  PromptTemplateStudio,
  RunTimelineCompare,
  SLASH_COMMANDS,
  SlashCommandRegistry,
  WebhookTriggerInspector,
  computeNextCronRuns,
  extractTemplateVariables,
  interpolateTemplate,
} from '../features/playbooks'

let act: typeof import('@testing-library/react').act
let cleanup: typeof import('@testing-library/react').cleanup
let fireEvent: typeof import('@testing-library/react').fireEvent
let render: typeof import('@testing-library/react').render

function installDomGlobals() {
  if (typeof globalThis.document !== 'undefined') return
  const dom = new JSDOM('<!doctype html><html class="dark"><body></body></html>', {
    url: 'http://127.0.0.1:5173/studio/playbooks',
  })
  const win = dom.window as unknown as Window & typeof globalThis
  globalThis.window = win
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.HTMLInputElement = dom.window.HTMLInputElement
  globalThis.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  globalThis.HTMLSelectElement = dom.window.HTMLSelectElement
  globalThis.HTMLFormElement = dom.window.HTMLFormElement
  globalThis.SVGElement = dom.window.SVGElement
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.InputEvent = dom.window.InputEvent
  globalThis.CustomEvent = dom.window.CustomEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.DOMException = dom.window.DOMException
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
  })
}

installDomGlobals()
const rtl = await import('@testing-library/react')
act = rtl.act
cleanup = rtl.cleanup
fireEvent = rtl.fireEvent
render = rtl.render

function typeInto(el: HTMLElement, value: string): void {
  fireEvent.input(el, { target: { value } })
  fireEvent.change(el, { target: { value } })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/studio/playbooks')
})

afterEach(() => {
  cleanup()
})

describe('Playbooks Studio v2 (13 Features + Invariants)', () => {
  it('enforces Fail-Closed Live Mode across all data-backed panels without ?mode=mock', () => {
    const panels = [
      <GoalTrackerPanel key="g" />,
      <PlanDagViewer key="d" />,
      <PlaybookLibrary key="l" />,
      <ApprovalPolicyMatrix key="a" />,
      <EvidencePackViewer key="e" />,
      <RunTimelineCompare key="r" />,
      <WebhookTriggerInspector key="w" />,
      <MemoryGraphBrowser key="m" />,
      <PromptTemplateStudio key="p" />,
    ]
    for (const panel of panels) {
      const { getByTestId, unmount } = render(panel)
      expect(getByTestId('empty-live-state').textContent).toContain('Fail-Closed')
      unmount()
    }
  })

  it('Feature 1: GoalTrackerPanel enforces CompletionEvidence gate and Unknown-Not-Zero Reconcile', async () => {
    const { getByTestId, queryByTestId, container } = render(
      <GoalTrackerPanel mockMode={true} />,
    )

    // Attempt to mark incomplete goal done -> blocked with explanation
    const markDoneBtn = getByTestId('goal-mark-done-goal-v2-release')
    await act(async () => {
      fireEvent.click(markDoneBtn)
    })
    const gateErr = getByTestId('goal-evidence-gate-error-goal-v2-release')
    expect(gateErr.textContent).toContain('CompletionEvidence 门禁拦截')

    // Verify evidence in mock mode -> now Mark Done succeeds
    await act(async () => {
      fireEvent.click(getByTestId('goal-verify-evidence-goal-v2-release'))
    })
    await act(async () => {
      fireEvent.click(getByTestId('goal-mark-done-goal-v2-release'))
    })
    expect(queryByTestId('goal-evidence-gate-error-goal-v2-release')).toBeNull()

    // Unknown goal shows Reconcile (对账), never Retry button
    const unknownCard = getByTestId('goal-card-goal-node-tunnel')
    const buttonTexts = Array.from(unknownCard.querySelectorAll('button')).map(
      (b) => b.textContent ?? '',
    )
    expect(buttonTexts.some((t) => t.includes('Retry') || t.includes('重试'))).toBe(false)
    const reconcileBtn = getByTestId('goal-reconcile-goal-node-tunnel')
    expect(reconcileBtn.textContent).toContain('对账')
    await act(async () => {
      fireEvent.click(reconcileBtn)
    })
    expect(queryByTestId('goal-reconcile-goal-node-tunnel')).toBeNull()

    // Status filter works
    await act(async () => {
      fireEvent.click(getByTestId('goal-filter-done'))
    })
    expect(container.textContent).toContain('goal-dlp-gate')
  })

  it('Feature 2: PlanDagViewer renders pure-SVG DAG, clickable node detail, and Reconcile on unknown node', async () => {
    const { getByTestId, queryByTestId } = render(<PlanDagViewer mockMode={true} />)
    const svg = getByTestId('plan-dag-svg')
    expect(svg.tagName.toLowerCase()).toBe('svg')

    const unknownNode = getByTestId('dag-node-node-reconcile')
    await act(async () => {
      fireEvent.click(unknownNode)
    })
    const detail = getByTestId('plan-dag-node-detail')
    expect(detail.textContent).toContain('远端节点产物对账')
    expect(detail.textContent).not.toContain('Retry')

    const reconcileBtn = getByTestId('dag-node-reconcile-node-reconcile')
    await act(async () => {
      fireEvent.click(reconcileBtn)
    })
    expect(queryByTestId('dag-node-reconcile-node-reconcile')).toBeNull()
  })

  it('Feature 3 & 4: PlaybookLibrary shows 8 curated playbooks and PlaybookRunnerModal supports 7 runtimes + workspace mode + dry-run', async () => {
    expect(MOCK_PLAYBOOKS.length).toBe(8)
    let launchedPlaybook = MOCK_PLAYBOOKS[0]
    const { getByTestId, queryByTestId } = render(
      <PlaybookLibrary
        mockMode={true}
        onLaunchPlaybook={(pb) => {
          launchedPlaybook = pb
        }}
      />,
    )

    for (const pb of MOCK_PLAYBOOKS) {
      expect(getByTestId(`playbook-card-${pb.id}`)).toBeTruthy()
    }

    // Category filter
    await act(async () => {
      fireEvent.click(getByTestId('playbook-category-security'))
    })
    expect(getByTestId('playbook-card-pb-security-audit')).toBeTruthy()
    expect(queryByTestId('playbook-card-pb-pr-review')).toBeNull()

    // Reset filter and search
    await act(async () => {
      fireEvent.click(getByTestId('playbook-category-all'))
      typeInto(getByTestId('playbook-search-input'), 'Incident')
    })
    expect(getByTestId('playbook-card-pb-incident-postmortem')).toBeTruthy()

    await act(async () => {
      fireEvent.click(getByTestId('playbook-launch-pb-incident-postmortem'))
    })
    expect(launchedPlaybook.id).toBe('pb-incident-postmortem')

    // Render PlaybookRunnerModal
    const executed: string[] = []
    const modal = render(
      <PlaybookRunnerModal
        playbook={MOCK_PLAYBOOKS[0]}
        open={true}
        mockMode={true}
        onClose={() => {}}
        onExecute={(p) => executed.push(p.dryRunCommand)}
      />,
    )

    const runtimeSelect = modal.getByTestId('runner-runtime-select') as HTMLSelectElement
    const options = Array.from(runtimeSelect.options).map((o) => o.value)
    for (const rt of AGENT_RUNTIME_IDS) {
      expect(options).toContain(rt)
    }

    await act(async () => {
      fireEvent.change(runtimeSelect, { target: { value: 'kimi' } })
      fireEvent.change(modal.getByTestId('runner-workspace-select'), {
        target: { value: 'sandbox' },
      })
    })

    const preview = modal.getByTestId('playbook-dry-run-preview').textContent ?? ''
    expect(preview).toContain('--runtime kimi')
    expect(preview).toContain('--workspace sandbox')
    expect(preview).toContain('--dry-run')

    await act(async () => {
      fireEvent.click(modal.getByTestId('playbook-confirm-launch'))
    })
    expect(executed.length).toBe(1)
  })

  it('Feature 5: CronScheduleBuilder calculates deterministic next 5 runs and supports presets', async () => {
    const runs = computeNextCronRuns('*/15 * * * *', new Date('2026-12-11T08:00:00Z'), 5)
    expect(runs).toEqual([
      '2026-12-11T08:15:00Z',
      '2026-12-11T08:30:00Z',
      '2026-12-11T08:45:00Z',
      '2026-12-11T09:00:00Z',
      '2026-12-11T09:15:00Z',
    ])

    const { getByTestId } = render(
      <CronScheduleBuilder anchorIso="2026-12-11T08:00:00Z" />,
    )
    await act(async () => {
      fireEvent.click(getByTestId('cron-preset-daily-0900'))
    })
    expect(getByTestId('cron-human-summary').textContent).toContain('每天 09:00')
    expect(getByTestId('cron-next-runs').querySelectorAll('li').length).toBe(5)
  })

  it('Feature 6: ApprovalPolicyMatrix toggles rules and simulates Allowed / Needs Owner / Blocked', async () => {
    const { getByTestId } = render(<ApprovalPolicyMatrix mockMode={true} />)

    // Default read -> Allowed
    await act(async () => {
      fireEvent.click(getByTestId('policy-sim-test-btn'))
    })
    expect(getByTestId('policy-sim-result').textContent).toContain('Allowed')

    // Destructive git -> Needs Owner
    await act(async () => {
      fireEvent.change(getByTestId('policy-sim-action'), {
        target: { value: 'git_delete_branch' },
      })
      fireEvent.click(getByTestId('policy-sim-test-btn'))
    })
    expect(getByTestId('policy-sim-result').textContent).toContain('Needs Owner')

    // Outside worktree -> Blocked
    await act(async () => {
      fireEvent.change(getByTestId('policy-sim-action'), {
        target: { value: 'write_outside_worktree' },
      })
      fireEvent.click(getByTestId('policy-sim-test-btn'))
    })
    expect(getByTestId('policy-sim-result').textContent).toContain('Blocked')

    // Toggle off owner_confirm_destructive -> git_delete_branch becomes Allowed
    await act(async () => {
      fireEvent.click(getByTestId('policy-toggle-owner_confirm_destructive'))
      fireEvent.change(getByTestId('policy-sim-action'), {
        target: { value: 'git_delete_branch' },
      })
      fireEvent.click(getByTestId('policy-sim-test-btn'))
    })
    expect(getByTestId('policy-sim-result').textContent).toContain('Allowed')
  })

  it('Feature 7: EvidencePackViewer displays DLP status and switches between evidence files', async () => {
    const { getByTestId } = render(<EvidencePackViewer mockMode={true} />)
    expect(getByTestId('evidence-pack-viewer').textContent).toContain('DLP 已脱敏')
    expect(getByTestId('evidence-tab-content').textContent).toContain('"status": "passed"')

    await act(async () => {
      fireEvent.click(getByTestId('evidence-tab-command.txt'))
    })
    expect(getByTestId('evidence-tab-content').textContent).toContain('check-ui-selectors.mjs')

    await act(async () => {
      fireEvent.click(getByTestId('evidence-tab-artifacts/'))
    })
    expect(getByTestId('evidence-tab-content').textContent).toContain('playbooks-workspace-dark.png')
  })

  it('Feature 8: RunTimelineCompare shows step status diff, duration delta, and token delta', () => {
    const { getByTestId } = render(<RunTimelineCompare mockMode={true} />)
    expect(getByTestId('compare-total-duration-delta').textContent).toBe('-5,450 ms')
    expect(getByTestId('compare-total-token-delta').textContent).toBe('-3,300 tok')
    expect(getByTestId('compare-step-s3').textContent).toContain('diff')
  })

  it('Feature 9: WebhookTriggerInspector previews schema and simulates test-fire', async () => {
    const { getByTestId } = render(<WebhookTriggerInspector mockMode={true} />)
    expect(getByTestId('webhook-payload-schema').textContent).toContain('pr_number')
    expect(getByTestId('webhook-delivery-log').querySelectorAll('li').length).toBe(1)

    await act(async () => {
      fireEvent.click(getByTestId('webhook-test-fire-btn'))
    })
    expect(getByTestId('webhook-delivery-log').querySelectorAll('li').length).toBe(2)
  })

  it('Feature 10: MemoryGraphBrowser filters by namespace and search query', async () => {
    const { getByTestId, queryByTestId } = render(<MemoryGraphBrowser mockMode={true} />)
    expect(getByTestId('memory-entry-mem-1').textContent).toContain('99%')

    await act(async () => {
      fireEvent.click(getByTestId('memory-ns-incidents'))
    })
    expect(getByTestId('memory-entry-mem-3')).toBeTruthy()
    expect(queryByTestId('memory-entry-mem-1')).toBeNull()
  })

  it('Feature 11: PromptTemplateStudio extracts {{variables}} and interpolates output in real time', async () => {
    expect(extractTemplateVariables('Hello {{a}} and {{b}} and {{a}}')).toEqual(['a', 'b'])
    expect(interpolateTemplate('Hi {{name}}', { name: 'Lares' })).toBe('Hi Lares')

    const { getByTestId } = render(<PromptTemplateStudio mockMode={true} />)
    await act(async () => {
      typeInto(getByTestId('prompt-var-branch_name'), 'feat/custom-branch')
    })
    expect(getByTestId('prompt-interpolated-preview').textContent).toContain(
      'feat/custom-branch',
    )
  })

  it('Feature 12: SlashCommandRegistry lists and searches all 6 built-in slash commands', async () => {
    expect(SLASH_COMMANDS.length).toBe(6)
    const { getByTestId, queryByTestId } = render(<SlashCommandRegistry />)
    for (const cmd of SLASH_COMMANDS) {
      expect(getByTestId(`slash-cmd-${cmd.command.slice(1)}`)).toBeTruthy()
    }
    await act(async () => {
      typeInto(getByTestId('slash-search-input'), '/verify')
    })
    expect(getByTestId('slash-cmd-verify')).toBeTruthy()
    expect(queryByTestId('slash-cmd-plan')).toBeNull()
  })

  it('Feature 13: PlaybooksWorkspace switches cleanly across all 5 tabs', async () => {
    const { getByTestId } = render(<PlaybooksWorkspace mockMode={true} />)
    expect(getByTestId('goal-tracker-panel')).toBeTruthy()
    expect(getByTestId('plan-dag-viewer')).toBeTruthy()

    await act(async () => {
      fireEvent.click(getByTestId('workspace-tab-playbooks'))
    })
    expect(getByTestId('playbook-library')).toBeTruthy()
    expect(getByTestId('cron-schedule-builder')).toBeTruthy()

    await act(async () => {
      fireEvent.click(getByTestId('workspace-tab-evidence'))
    })
    expect(getByTestId('evidence-pack-viewer')).toBeTruthy()
    expect(getByTestId('run-timeline-compare')).toBeTruthy()

    await act(async () => {
      fireEvent.click(getByTestId('workspace-tab-policies'))
    })
    expect(getByTestId('approval-policy-matrix')).toBeTruthy()
    expect(getByTestId('webhook-trigger-inspector')).toBeTruthy()

    await act(async () => {
      fireEvent.click(getByTestId('workspace-tab-memory'))
    })
    expect(getByTestId('memory-graph-browser')).toBeTruthy()
    expect(getByTestId('prompt-template-studio')).toBeTruthy()
    expect(getByTestId('slash-command-registry')).toBeTruthy()
  })
})
