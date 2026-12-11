import {
  computeRoiNetMultiple,
  RoiAssumptionsSchema,
  RoiSavingsLedgerSchema,
} from '../../../packages/contracts/src/commercial-growth.js'
import { GEMINI_DECISION_MODEL } from '../../../packages/contracts/src/gemini-decisions.js'
import type { ControlPlane } from '../core.js'
import { ControlPlaneApiError } from '../errors.js'

const dayMs = 86_400_000
export function roiLedger(control: ControlPlane, owner: string, days = 30, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new ControlPlaneApiError(400, 'invalid_argument', 'days must be 1 through 365.')
  }
  const start = Math.floor(now / dayMs) * dayMs - (days - 1) * dayMs
  const inWindow = (time: string) => Date.parse(time) >= start && Date.parse(time) <= now
  const assumptions = RoiAssumptionsSchema.parse({})
  const series = Array.from(
    { length: days },
    (_, i) => ({
      day: new Date(start + i * dayMs).toISOString().slice(0, 10),
      zero_llm_skipped_checks: 0,
      saved_usd: 0,
      actual_spend_usd: 0,
    }),
  )
  const bucket = (time: string) => series[Math.floor((Date.parse(time) - start) / dayMs)]!
  const watches = [...control.store.watchRules.values()].filter((w) => w.owner_ref === owner)
  const refs = new Set(watches.map((w) => w.watch_ref))
  let skips = 0, decisions = 0, spend = 0, excluded = 0
  for (const receipt of control.store.watchReceipts.values()) {
    if (
      !refs.has(receipt.watch_ref) || !inWindow(receipt.checked_at) || receipt.status !== 'unchanged' ||
      receipt.llm_tokens_used !== 0
    ) continue
    skips++
    const point = bucket(receipt.checked_at)
    point.zero_llm_skipped_checks++
    point.saved_usd += assumptions.llm_poll_usd
  }
  for (const row of control.usage.listUsage(owner, new Date(start).toISOString()).entries) {
    if (!inWindow(row.created_at)) continue
    const point = bucket(row.created_at)
    if (row.model_ref === GEMINI_DECISION_MODEL && row.outcome === 'ok' && row.output_tokens === 0) {
      decisions++
      point.saved_usd += assumptions.gd1_vs_cot_usd
    }
    if (row.cost_state === 'actual' && row.currency === 'USD' && row.cost_minor != null) {
      point.actual_spend_usd += row.cost_minor / 100
      spend += row.cost_minor / 100
    } else excluded++
  }
  const completed =
    [...control.store.goals.values()].filter((g) =>
      g.owner_ref === owner && g.status === 'completed' && inWindow(g.updated_at)
    ).length
  const hours = completed * 0.5, labor = hours * assumptions.hourly_rate_usd
  const saved = skips * assumptions.llm_poll_usd + decisions * assumptions.gd1_vs_cot_usd + labor
  return RoiSavingsLedgerSchema.parse({
    schema: 'lares.roi_savings_ledger.v1',
    owner_ref: owner,
    window_days: days,
    assumptions,
    zero_llm_skipped_checks: skips,
    zero_llm_saved_usd: skips * assumptions.llm_poll_usd,
    gd1_zero_output_calls: decisions,
    gd1_saved_usd: decisions * assumptions.gd1_vs_cot_usd,
    completed_goals_count: completed,
    active_watchers_count: watches.filter((w) => w.state === 'active').length,
    estimated_hours_saved: hours,
    estimated_labor_value_usd: labor,
    actual_llm_spend_usd: spend,
    total_saved_usd: saved,
    net_roi_multiple: computeRoiNetMultiple(saved, spend),
    daily_series: series,
    weekly_highlights: [
      'Labor estimate assumes 0.5 hours per completed goal.',
      'Observed unchanged checks: ' + skips,
      'Confirmed USD spend excludes ' + excluded + ' estimated, unknown or other-currency records.',
    ],
    generated_at: new Date(now).toISOString(),
  })
}
