import { ShieldCheck } from 'lucide-react'
import { StatusPill, type SemanticStatus } from '../../primitives'
import type { HygieneGateStatus, WorkspaceHygieneGate } from './telemetry-types'

export interface WorkspaceHealthScorecardProps {
  gates: readonly WorkspaceHygieneGate[]
  className?: string
}

const GATE_STATUS_SPEC: Record<HygieneGateStatus, { semantic: SemanticStatus; label: string }> = {
  pass: { semantic: 'done', label: '通过' },
  warn: { semantic: 'needs_you', label: '警告' },
  unknown: { semantic: 'unknown', label: '未知' },
}

export function WorkspaceHealthScorecard({
  gates,
  className = '',
}: WorkspaceHealthScorecardProps) {
  const passCount = gates.filter((g) => g.status === 'pass').length
  const unknownCount = gates.filter((g) => g.status === 'unknown').length

  return (
    <section
      data-testid="workspace-health-scorecard"
      className={`flex flex-col gap-3 rounded-lg border border-hairline bg-card p-4 ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-foreground">工程卫生评分卡（Workspace Health Scorecard）</h3>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs tabular-nums text-muted-foreground">
          <span>通过 {passCount}/{gates.length}</span>
          {unknownCount > 0 ? <span>· 未知 {unknownCount}</span> : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {gates.map((gate) => {
          const spec = GATE_STATUS_SPEC[gate.status]
          return (
            <div
              key={gate.id}
              data-testid={`hygiene-gate-${gate.id}`}
              className="flex flex-col justify-between gap-2 rounded-md border border-hairline bg-surface-raised p-3 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-[11px] text-muted-foreground">{gate.category}</div>
                  <div className="mt-0.5 font-semibold text-foreground">{gate.label}</div>
                </div>
                <StatusPill status={spec.semantic} label={spec.label} />
              </div>

              <div className="flex flex-col gap-1 border-t border-hairline pt-2 font-mono text-[11px]">
                <span className="text-foreground">{gate.metric_label}</span>
                <span className="truncate text-muted-foreground" title={gate.evidence_path}>
                  证据: {gate.evidence_path}
                </span>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
