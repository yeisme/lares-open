status: draft
owner: agent/lares
updated: 2026-11-24
openspec: —

# Workbench lenses merge evidence

## Scope

The workbench stage now exposes two top-level lenses, **园区 / Campus** and **节拍 / Rhythm**. The former loom lens no longer has a separate route or render branch. Legacy `?lens=loom` values fail the `isLensId` check and fall back to village.

## Rhythm layout

The rhythm surface is responsive DOM. It uses one horizontal `-15m → now` axis for the call-rate bars and the per-pane activity rows. The call-rate section renders 15 real buckets from `activityEvents → callRate`. The activity section renders one row per real Herdr pane and the matching lane matrix. No full-canvas `1080×840` SVG is used for rhythm, so labels remain readable at desktop and 390px widths.

## Zero-pane state

When `lanes.length === 0`, the same call-rate and activity sections remain visible. The activity section explains that the time view only records attached Herdr terminal rounds. The top card links to `#/agents` for terminal attachment and `#/workbench` for the campus lens. Running and queued counts, open todo summaries, and the four latest artifacts come from the existing `runs`, `todos`, and `artifacts_recent` snapshot projections. Missing runtime and connector capacity is stated as “控制面运行时与连接器数量未上报” because the snapshot does not expose those fields.

## Browser evidence

| File | Viewport | Data | Evidence |
|---|---:|---|---|
| `data-dark-1440.png` | 1440×900 | normal mock snapshot | 15 rate bars, peak label, 3 pane rows, shared axes |
| `data-dark-390.png` | 390×844 | normal mock snapshot | stacked responsive DOM layout |
| `empty-real-1440.png` | 1440×900 | normal mock snapshot with `herdr_panes` cleared by an isolated route fixture | empty explanation, actions, real runs/todos/artifacts, 15 zero-or-real rate bars, empty activity note |
| `empty-real-390.png` | 390×844 | same isolated route fixture | narrow stacked card and actions remain visible |

These screenshots use the repository's mock transport through the real browser route. The `data-*` images use the normal snapshot. The `empty-real-*` images only clear `herdr_panes` in an isolated Playwright response route so the existing runs, todos, artifacts, and rate remain real fixture projections. They are fixture-backed browser renders, not DOM probe images.

## Verification

- Focused unit: `workbench-atelier.test.tsx` and `workbench-shell.test.tsx`, 19 passed.
- UI selector gate: 0 naked selectors, 0 hardcoded hex colors.
- TypeScript: changed workbench files report no errors. The repository-wide command still reports four pre-existing errors in `RunDrawer.tsx`, `TeamBoard.tsx`, and `InboxRow.tsx`.
- Browser checks: stage screenshots captured only after `workbench-shell` was present and the route had settled.

## Migration notes

Consumers should use `lens=village` or `lens=rhythm`. The old loom route is intentionally not a supported lens. Existing activity and rate derivations remain sourced from the same workbench projections.
