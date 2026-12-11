status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —
# UI Wave Agents · Cockpit · Fleet v2

Wave C makes the Agents, Cockpit, and Fleet first screens read as control consoles. Existing real snapshot data, routes, write gates, guest mode, locked mode, and fail-closed states remain authoritative.

## Shared semantics

- Agents keeps the derived/read-only banner above disabled controls and gives waiting and reconcile facts visible priority. Global, lane, and team capacity are text facts with explicit unknown handling.
- Cockpit uses the shared status vocabulary in the page bar. Stale event gaps use the unknown/reconcile treatment. Approval uses the shared approval frame and keeps the primary approval action visible. Arena scores remain text facts.
- Fleet quota facts remain text and preserve unknown values. CPU, memory, and load percentages are telemetry facts rather than progress UI.
- RunDrawer subagent rows use `StatusBadge`; the subagent tab remains keyboard reachable and renders its panel without runtime errors.

## State and accessibility contract

`healthy` uses a check icon and normal text, `attention` uses a clock and needs-you text, `blocked` uses an alert icon and blocked text, and `unknown` uses a help icon with the exact text `未知，需对账`. Locked and guest modes keep their visible reason and remove writes. Approval and unavailable states retain an outer frame before their details.

## Responsive contract

At 1440px the three page clusters keep their operational regions. At 390px each surface collapses into a single readable column, keeps approval/unknown/locked signals above fixed navigation, and avoids horizontal overflow.

## Evidence boundary

`ui-research-v2/recommendation.md` is absent from the repository and surrounding workplace tree. This implementation uses `docs/design/ui-audit-v2.md` and `docs/design/shared-shell-v2.md` as the available design authority.

## Verification

Focused suites run from `apps/web` cover Agents, Cockpit, and Fleet. The final browser evidence is stored under `~/herdr-survey/lares-design/ui-wave-agents-cockpit-fleet-v2/` with light, dark, and 390px captures for each page cluster.
