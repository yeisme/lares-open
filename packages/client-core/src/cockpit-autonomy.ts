import type { RiskTier } from '@pa/contracts'

/**
 * 自主权推杆：四档只是「哪些审批要当面弹出」的偏好，诚实映射到控制面规则。
 * - 控制面的 bypass 最多只豁免 Tier ≤ 1，永不跳过权限；Tier ≥ 2 与未知档位在任何档都必须当面审批。
 * - 前端从不代替用户调用审批决定；自动放行只能是控制面策略（编队 approval_tier_ceiling）。
 */

export const AUTONOMY_LEVELS = ['step_review', 'auto_routine', 'policy_managed', 'full'] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export interface AutonomyPolicy {
  level: AutonomyLevel
  /** 本档在界面上不再当面弹出的最高档位；-1 = 全部弹出 */
  quietMaxTier: -1 | 0 | 1
  /** 写入编队策略的审批上限建议；undefined = 不改编队策略 */
  teamCeiling?: 0 | 1
}

const POLICIES: Record<AutonomyLevel, AutonomyPolicy> = {
  step_review: { level: 'step_review', quietMaxTier: -1 },
  auto_routine: { level: 'auto_routine', quietMaxTier: 0 },
  policy_managed: { level: 'policy_managed', quietMaxTier: 0, teamCeiling: 0 },
  full: { level: 'full', quietMaxTier: 1, teamCeiling: 1 },
}

export function autonomyPolicy(level: AutonomyLevel): AutonomyPolicy {
  return POLICIES[level] ?? POLICIES.step_review
}

export function isAutonomyLevel(v: unknown): v is AutonomyLevel {
  return typeof v === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(v)
}

/** 这条审批要不要在舞台中央当面弹出：未知或 Tier ≥ 2 永远要 */
export function requiresPrompt(level: AutonomyLevel, tier: RiskTier | undefined): boolean {
  if (typeof tier !== 'number' || tier >= 2) return true
  return tier > autonomyPolicy(level).quietMaxTier
}
