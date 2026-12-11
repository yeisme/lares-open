import type { HookAuditRecord, HookStage } from '../../../packages/contracts/src/agent-events.js'
export type { HookAuditRecord, HookStage }

export interface HookContext {
  owner_ref: string
  correlation_id: string
  tool?: string
  args?: Record<string, unknown>
  /** Trusted executor metadata. Never copy an approval bit from event payload or tool arguments. */
  risk_tier?: 0 | 1 | 2 | 3
  approved?: boolean
  output?: unknown
}
export interface HookResult {
  decision: HookAuditRecord['decision']
  reason: string
  output?: unknown
  output_ref?: string
}
export type Hook = (context: Readonly<HookContext>) => HookResult | Promise<HookResult>
