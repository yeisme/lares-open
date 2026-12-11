import { useState } from 'react'
import { FileArchive, FileText, ShieldCheck, ShieldAlert } from 'lucide-react'
import { CopyableCodeChip, EmptyLiveState, StatusPill } from '../../primitives'
import {
  MOCK_EVIDENCE_PACKS,
  isPlaybookMockMode,
  type EvidencePack,
} from './playbooks-mock-data'

export interface EvidencePackViewerProps {
  mockMode?: boolean
  queryOverride?: string
  packs?: EvidencePack[]
  className?: string
}

type EvidenceTab = 'summary.json' | 'command.txt' | 'stdout.log' | 'stderr.log' | 'artifacts/'

const TABS: readonly EvidenceTab[] = [
  'summary.json',
  'command.txt',
  'stdout.log',
  'stderr.log',
  'artifacts/',
]

export function EvidencePackViewer({
  mockMode,
  queryOverride,
  packs,
  className = '',
}: EvidencePackViewerProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const items = packs ?? (isMock ? MOCK_EVIDENCE_PACKS : [])
  const [selectedRunId, setSelectedRunId] = useState<string>(items[0]?.runId ?? '')
  const [activeTab, setActiveTab] = useState<EvidenceTab>('summary.json')

  if (!isMock && !packs) {
    return (
      <EmptyLiveState
        title="集成证据包浏览器（Live Mode 未连接）"
        description="Fail-Closed：未挂载本地 temp/integration-test-runs/ 证据目录；追加 ?mode=mock 可预览脱敏证据包。"
        className={className}
      />
    )
  }

  const activePack = items.find((p) => p.runId === selectedRunId) ?? items[0]

  if (!activePack) {
    return (
      <EmptyLiveState
        title="暂无集成证据包"
        description="尚未发现任何集成测试运行记录。"
        className={className}
      />
    )
  }

  return (
    <section
      data-testid="evidence-pack-viewer"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FileArchive className="h-4 w-4 text-brand" aria-hidden="true" />
          <div>
            <h2 className="text-sm font-semibold text-foreground">
              集成测试证据包浏览器
            </h2>
            <p className="text-xs text-muted-foreground">
              结构化查阅 temp/integration-test-runs/&lt;run-id&gt;/ 与 DLP 脱敏状态。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            status={activePack.dlpRedacted ? 'done' : 'needs_you'}
            label={
              activePack.dlpRedacted
                ? `DLP 已脱敏 (${activePack.redactedCount} 处)`
                : '未脱敏警告'
            }
          />
          <select
            aria-label="选择证据运行批次"
            data-testid="evidence-run-select"
            value={activePack.runId}
            onChange={(e) => setSelectedRunId(e.target.value)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {items.map((p) => (
              <option key={p.runId} value={p.runId}>
                {p.runId}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-surface-sunken px-3 py-2 text-xs">
        <span className="font-medium text-foreground">{activePack.goalTitle}</span>
        <CopyableCodeChip value={activePack.dirPath} label="证据目录" />
      </div>

      <div className="flex flex-wrap items-center gap-1 border-b border-hairline pb-2">
        {TABS.map((tab) => (
          <button
            key={tab}
            type="button"
            data-testid={`evidence-tab-${tab}`}
            onClick={() => setActiveTab(tab)}
            className={`rounded-md px-2.5 py-1 font-mono text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              activeTab === tab
                ? 'bg-brand-soft text-brand'
                : 'text-muted-foreground hover:bg-control-hover hover:text-foreground'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      <div data-testid="evidence-tab-content">
        {activeTab === 'artifacts/' ? (
          <ul className="flex flex-col gap-2">
            {activePack.artifacts.map((art) => (
              <li
                key={art.name}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline bg-surface-raised px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                  <span className="font-mono font-medium text-foreground">{art.name}</span>
                  <span className="rounded border border-hairline bg-control px-1.5 py-0.5 font-mono text-muted-foreground">
                    {art.kind}
                  </span>
                </div>
                <div className="flex items-center gap-3 font-mono text-muted-foreground">
                  <span className="tabular-nums">{art.sizeBytes} B</span>
                  <span>sha256:{art.sha256.slice(0, 12)}</span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <pre className="max-h-64 overflow-auto rounded-md border border-hairline bg-surface-sunken p-3 font-mono text-xs text-foreground">
            {activeTab === 'summary.json'
              ? activePack.summaryJson
              : activeTab === 'command.txt'
                ? activePack.commandTxt
                : activeTab === 'stdout.log'
                  ? activePack.stdoutLog
                  : activePack.stderrLog}
          </pre>
        )}
      </div>

      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {activePack.dlpRedacted ? (
          <ShieldCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />
        ) : (
          <ShieldAlert className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
        )}
        <span>
          {activePack.dlpRedacted
            ? '所有敏感凭据与环境秘钥已通过 DLP 自动脱敏。'
            : '当前证据包尚未经过 DLP 脱敏，禁止对外分享。'}
        </span>
      </div>
    </section>
  )
}
