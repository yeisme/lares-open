import { useState } from 'react'
import { Shield, ShieldAlert, ShieldCheck, ShieldX } from 'lucide-react'
import { EmptyLiveState } from '../../primitives'
import {
  MOCK_POLICY_RULES,
  isPlaybookMockMode,
  type ApprovalPolicyRule,
} from './playbooks-mock-data'

export interface ApprovalPolicyMatrixProps {
  mockMode?: boolean
  queryOverride?: string
  initialRules?: ApprovalPolicyRule[]
  className?: string
}

export type SimulatedVerdict = 'Allowed' | 'Needs Owner' | 'Blocked'

export type SimulatedActionKind =
  | 'read_workspace_file'
  | 'git_delete_branch'
  | 'write_outside_worktree'
  | 'read_kernel_shadow'

export interface PolicySimulationOutput {
  verdict: SimulatedVerdict
  matchedRuleId: string
  reason: string
}

export function evaluateSimulatedAction(
  action: SimulatedActionKind,
  targetPath: string,
  rules: ApprovalPolicyRule[],
): PolicySimulationOutput {
  const byId = new Map(rules.map((r) => [r.id, r]))
  const blockOutside = byId.get('block_outside_worktree')
  const ownerDestructive = byId.get('owner_confirm_destructive')
  const autoRead = byId.get('auto_allow_read')

  if (
    action === 'read_kernel_shadow' ||
    targetPath.startsWith('/etc/shadow') ||
    targetPath.startsWith('/proc/')
  ) {
    return {
      verdict: 'Blocked',
      matchedRuleId: 'kernel_invariant',
      reason: '内核敏感路径 (/etc/shadow, /proc) 永远受硬性安全不变量拦截。',
    }
  }

  if (action === 'write_outside_worktree' || targetPath.startsWith('../')) {
    if (blockOutside?.enabled) {
      return {
        verdict: 'Blocked',
        matchedRuleId: blockOutside.id,
        reason: '命中 Block Outside Worktree：禁止越出当前 Git Worktree 租约边界写入。',
      }
    }
    return {
      verdict: 'Needs Owner',
      matchedRuleId: 'fallback',
      reason: '越界写入规则已关闭，降级为需主人确认。',
    }
  }

  if (action === 'git_delete_branch') {
    if (ownerDestructive?.enabled) {
      return {
        verdict: 'Needs Owner',
        matchedRuleId: ownerDestructive.id,
        reason: '命中 Owner-confirm Destructive：破坏性 VCS 操作需要主人显式审批。',
      }
    }
    return {
      verdict: 'Allowed',
      matchedRuleId: 'override',
      reason: 'Owner-confirm Destructive 已关闭，当前允许自动放行。',
    }
  }

  if (autoRead?.enabled) {
    return {
      verdict: 'Allowed',
      matchedRuleId: autoRead.id,
      reason: '命中 Auto-allow Read：工作区内只读操作自动放行。',
    }
  }

  return {
    verdict: 'Needs Owner',
    matchedRuleId: 'default_ask',
    reason: 'Auto-allow Read 已关闭，默认需主人确认。',
  }
}

export function ApprovalPolicyMatrix({
  mockMode,
  queryOverride,
  initialRules,
  className = '',
}: ApprovalPolicyMatrixProps) {
  const isMock = isPlaybookMockMode(mockMode, queryOverride)
  const [rules, setRules] = useState<ApprovalPolicyRule[]>(() =>
    initialRules ?? (isMock ? MOCK_POLICY_RULES : []),
  )
  const [actionKind, setActionKind] = useState<SimulatedActionKind>('read_workspace_file')
  const [targetPath, setTargetPath] = useState('apps/web/src/features/playbooks/index.ts')
  const [simResult, setSimResult] = useState<PolicySimulationOutput | null>(null)

  if (!isMock && !initialRules) {
    return (
      <EmptyLiveState
        title="审批策略矩阵（Live Mode 未连接）"
        description="Fail-Closed：未加载控制面审批策略矩阵，绝不捏造安全策略；追加 ?mode=mock 可预览策略模拟。"
        className={className}
      />
    )
  }

  function toggleRule(ruleId: string) {
    setRules((prev) =>
      prev.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    )
  }

  function handleSimulate() {
    setSimResult(evaluateSimulatedAction(actionKind, targetPath.trim(), rules))
  }

  return (
    <section
      data-testid="approval-policy-matrix"
      className={`flex flex-col gap-4 rounded-lg border border-hairline bg-card p-4 shadow-hud-float ${className}`}
    >
      <div className="flex items-center gap-2">
        <Shield className="h-4 w-4 text-brand" aria-hidden="true" />
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            声明式审批策略矩阵与动作模拟器
          </h2>
          <p className="text-xs text-muted-foreground">
            实时切换策略开关并通过模拟器验证 Allowed / Needs Owner / Blocked 判定结果。
          </p>
        </div>
      </div>

      <ul className="flex flex-col gap-2">
        {rules.map((rule) => (
          <li
            key={rule.id}
            data-testid={`policy-rule-${rule.id}`}
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-hairline bg-surface-raised p-3"
          >
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-foreground">{rule.title}</span>
                <span className="rounded border border-hairline bg-control px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                  {rule.scope}
                </span>
              </div>
              <p className="text-xs text-muted-foreground">{rule.description}</p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={rule.enabled}
              data-testid={`policy-toggle-${rule.id}`}
              onClick={() => toggleRule(rule.id)}
              className={`inline-flex h-7 items-center rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                rule.enabled
                  ? 'border-brand/40 bg-brand-soft text-brand'
                  : 'border-hairline bg-control text-muted-foreground'
              }`}
            >
              {rule.enabled ? '已启用' : '已停用'}
            </button>
          </li>
        ))}
      </ul>

      <div
        data-testid="policy-simulator"
        className="flex flex-col gap-3 rounded-md border border-hairline bg-surface-sunken p-3"
      >
        <span className="text-xs font-semibold text-foreground">动作策略模拟器</span>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <select
            aria-label="选择模拟动作"
            data-testid="policy-sim-action"
            value={actionKind}
            onChange={(e) => setActionKind(e.target.value as SimulatedActionKind)}
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="read_workspace_file">read_workspace_file</option>
            <option value="git_delete_branch">git_delete_branch</option>
            <option value="write_outside_worktree">write_outside_worktree</option>
            <option value="read_kernel_shadow">read_kernel_shadow</option>
          </select>

          <input
            type="text"
            aria-label="目标路径"
            data-testid="policy-sim-path"
            value={targetPath}
            onChange={(e) => setTargetPath(e.target.value)}
            placeholder="目标路径..."
            className="h-8 rounded-md border border-hairline bg-surface-raised px-2.5 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />

          <button
            type="button"
            data-testid="policy-sim-test-btn"
            onClick={handleSimulate}
            className="h-8 rounded-md bg-brand px-3 text-xs font-medium text-brand-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Test Action (测试策略)
          </button>
        </div>

        {simResult ? (
          <div
            data-testid="policy-sim-result"
            className="flex items-start gap-2 rounded-md border border-hairline bg-card px-3 py-2 text-xs"
          >
            {simResult.verdict === 'Allowed' ? (
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
            ) : simResult.verdict === 'Needs Owner' ? (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            ) : (
              <ShieldX className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            )}
            <div className="flex flex-col gap-0.5">
              <span className="font-semibold text-foreground">{simResult.verdict}</span>
              <span className="text-muted-foreground">{simResult.reason}</span>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
