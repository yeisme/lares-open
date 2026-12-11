status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —
# UI Wave Workbench · Dispatch v2

Wave B closes the P0 semantic gaps across Workbench, Dispatch, proactive HUD, and Bots/Teams approval surfaces. Existing mock data, routes, test IDs, and page hierarchy remain in place. The change keeps the triage inbox primary, leaves live and queue regions contextual, and makes state readable before a drawer is opened.

## Evidence and source boundary

The implementation follows `docs/design/ui-audit-v2.md`, `docs/client/design/ui-polish-roadmap.md`, and the shared shell contract in `docs/design/shared-shell-v2.md`. `ui-research-v2/recommendation.md` was requested but is absent from the repository and the surrounding workplace tree, so no recommendation from that path is represented as evidence.

## P0 semantics

- Approval and checkpoint frames remain visible with icon plus text and a clear primary action.
- Unknown and reconcile states remain explicit. They use the shared unknown treatment and do not become zero, retry, or a title shortcut.
- Failed and completed rows retain their outer status signal. A completed run remains a result statement and does not imply goal completion without evidence.
- Session and team run rows use the shared four-state badge vocabulary.
- Quantitative facts are text-first. Percentage-width bars were removed from live run rows, pulse load, risk score, team concurrency, session rows, current-run overview, viewed-file counts, Bot Work step summaries, and team budget summaries. Unknown budgets remain `额度未知` and do not become zero.

## Responsive contract

Workbench keeps three columns at 1060px and above, moves the queue to an overlay between 760px and 1059px, and uses queue/session overlays below 760px. Dispatch and team pane focused suites continue to cover 390px overflow and focus return.

## Verification

The pre-change browser baseline was captured under `~/herdr-survey/lares-design/ui-wave-workbench-dispatch-v2/` before source edits. The final capture set uses the same mock scenario and includes light/dark 1440px, light 390px, Workbench 1440px/390px, team approval, and completed Bot views.
