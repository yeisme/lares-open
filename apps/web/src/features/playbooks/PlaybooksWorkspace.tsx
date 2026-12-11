import { useState } from 'react'
import { Layers } from 'lucide-react'
import { StatusPill } from '../../primitives'
import { ApprovalPolicyMatrix } from './ApprovalPolicyMatrix'
import { CronScheduleBuilder } from './CronScheduleBuilder'
import { EvidencePackViewer } from './EvidencePackViewer'
import { GoalTrackerPanel } from './GoalTrackerPanel'
import { MemoryGraphBrowser } from './MemoryGraphBrowser'
import { PlanDagViewer } from './PlanDagViewer'
import { PlaybookLibrary } from './PlaybookLibrary'
import { PlaybookRunnerModal } from './PlaybookRunnerModal'
import { PromptTemplateStudio } from './PromptTemplateStudio'
import { RunTimelineCompare } from './RunTimelineCompare'
import { SlashCommandRegistry } from './SlashCommandRegistry'
import { WebhookTriggerInspector } from './WebhookTriggerInspector'
import {
  isPlaybookMockMode,
  type PlaybookDefinition,
} from './playbooks-mock-data'

export type PlaybooksWorkspaceTab =
  | 'goals'
  | 'playbooks'
  | 'evidence'
  | 'policies'
  | 'memory'

export interface PlaybooksWorkspaceProps {
  mockMode?: boolean
  queryOverride?: string
  initialTab?: PlaybooksWorkspaceTab
  className?: string
}

const WORKSPACE_TABS: ReadonlyArray<{
  id: PlaybooksWorkspaceTab
  label: string
}> = [
  { id: 'goals', label: 'Goals & Plan DAG' },
  { id: 'playbooks', label: 'Playbooks & Schedules' },
  { id: 'evidence', label: 'Evidence & Compare' },
  { id: 'policies', label: 'Policies & Triggers' },
  { id: 'memory', label: 'Memory & Prompts' },
]

export function PlaybooksWorkspace({
  mockMode,
  queryOverride,
  initialTab = 'goals',
  className = '',
}: PlaybooksWorkspaceProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const [activeTab, setActiveTab] = useState<PlaybooksWorkspaceTab>(initialTab)
  const [runnerPlaybook, setRunnerPlaybook] = useState<PlaybookDefinition | null>(
    null,
  )

  return (
    <div
      data-testid="playbooks-workspace"
      className={`flex flex-col gap-5 ${className}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hairline bg-card px-4 py-3 shadow-hud-float">
        <div className="flex flex-wrap items-center gap-2.5">
          <Layers className="h-4 w-4 text-brand" aria-hidden="true" />
          <h1 className="text-base font-semibold text-foreground">
            Goal · Plan · Playbook · Cron 自动化工作台
          </h1>
          <StatusPill
            status={isMock ? 'working' : 'unknown'}
            label={isMock ? 'Mock 沙箱模式 (?mode=mock)' : 'Live Fail-Closed'}
          />
        </div>

        <nav
          aria-label="Playbooks 工作台分页"
          className="flex flex-wrap items-center gap-1 rounded-md border border-hairline bg-surface-sunken p-0.5"
        >
          {WORKSPACE_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`workspace-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                activeTab === tab.id
                  ? 'bg-card text-foreground shadow-hud-control'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      {activeTab === 'goals' ? (
        <div className="flex flex-col gap-5">
          <GoalTrackerPanel mockMode={isMock} queryOverride={queryOverride} />
          <PlanDagViewer mockMode={isMock} queryOverride={queryOverride} />
        </div>
      ) : null}

      {activeTab === 'playbooks' ? (
        <div className="flex flex-col gap-5">
          <PlaybookLibrary
            mockMode={isMock}
            queryOverride={queryOverride}
            onLaunchPlaybook={(pb) => setRunnerPlaybook(pb)}
          />
          <CronScheduleBuilder />
        </div>
      ) : null}

      {activeTab === 'evidence' ? (
        <div className="flex flex-col gap-5">
          <EvidencePackViewer mockMode={isMock} queryOverride={queryOverride} />
          <RunTimelineCompare mockMode={isMock} queryOverride={queryOverride} />
        </div>
      ) : null}

      {activeTab === 'policies' ? (
        <div className="flex flex-col gap-5">
          <ApprovalPolicyMatrix mockMode={isMock} queryOverride={queryOverride} />
          <WebhookTriggerInspector mockMode={isMock} queryOverride={queryOverride} />
        </div>
      ) : null}

      {activeTab === 'memory' ? (
        <div className="flex flex-col gap-5">
          <MemoryGraphBrowser mockMode={isMock} queryOverride={queryOverride} />
          <PromptTemplateStudio mockMode={isMock} queryOverride={queryOverride} />
          <SlashCommandRegistry />
        </div>
      ) : null}

      <PlaybookRunnerModal
        playbook={runnerPlaybook}
        open={runnerPlaybook !== null}
        mockMode={isMock}
        onClose={() => setRunnerPlaybook(null)}
      />
    </div>
  )
}
