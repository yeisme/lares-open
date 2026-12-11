status: draft
owner: agent/lares
updated: 2026-11-23
openspec: —
# Shared UI Shell v2 · Wave A

Wave A extracts semantic surfaces shared by Dispatch, Agents, and proactive Agent work. It keeps page-specific layout and existing gray/blue styling in place while giving state, cost, approval, checkpoint, and result semantics one accessible vocabulary.

## Shared contract

- `PageBar`, `EmptyState`, `EmptyBlocker`, and `Skeleton` remain the page-shell primitives. Existing page layouts continue to own their spacing and navigation.
- `StatusBadge` has four explicit states. `healthy`, `attention`, `blocked`, and `unknown` carry both an icon and text. `unknown` always says `未知，需对账` and never becomes a success, zero, or percentage.
- `CostStrip` renders tokens, estimated USD, and duration. Missing values say `未知` or `时长未知`. It never substitutes zero.
- `ApprovalCard` keeps the approval frame visible around the action area. `CheckpointCard` keeps a hard stop visible with the reason and status.
- `ResultSummary` leads with the result and keeps process details collapsed until requested.

## Wave A consumers

- Proactive HUD uses `ApprovalCard` for an intent waiting for confirmation and `CheckpointCard` for a hard stop. Existing controls and test IDs remain in the HUD.
- Proactive outcome reports use `CostStrip` for the footer economics. Existing rollback and verification behavior remains local to the report panel.
- Agents Run Drawer uses `StatusBadge` to distinguish healthy, attention, blocked, and unknown runs.
- Dispatch reconcile rows use the shared unknown badge in addition to their existing action semantics.

## Focused evidence

`apps/web/tests/unit/shared-shell.test.tsx` covers the four status states, explicit unknown semantics, missing cost facts, visible approval framing, and collapsed result process. It runs through the app Web Vitest jsdom configuration together with the focused media, commerce, and recovery suites.

## Visual evidence

The Wave A screenshot set is stored under `~/herdr-survey/lares-design/shared-shell-v2/`. Captures cover the shared surfaces at light 1440, dark 1440, and 390px. Existing page-specific screenshots remain the baseline because Wave A does not rewrite page visual hierarchy.
