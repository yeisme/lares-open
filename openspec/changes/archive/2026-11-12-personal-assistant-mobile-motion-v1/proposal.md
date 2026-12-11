## Why

At phone and tablet widths the shell still behaves like a shrunken desktop: the bottom bar carries seven tabs, the side pane is a right-hand overlay that does not fit a thumb, and motion is a handful of unrelated entrance animations. One failing e2e (the top bar at 1680 px) also hides a real clipping bug.

## What Changes

- **Bottom tab bar**: five slots at or below 820 px (Dispatch, Bots, Quests, Assets, More). More opens a bottom sheet with Market, Stats, System and Stage. The bar honours `env(safe-area-inset-bottom)`; the active indicator stays a short neutral underline.
- **`BottomSheet` primitive** in `@pa/ui-kit`: drag handle, pointer-event follow, half and full snap points, release past a threshold closes, Esc and overlay close, focus trapped and returned to the opener. Used by the More sheet and by the side pane at 767 px and below.
- **Scenario motion**: `--animate-*` tokens and small helpers for page push and back, reply arrival, waiting chip pop, check draw, avatar halo, sheet, fade. Desktop page switch becomes a View Transition on the main stage. Touch press scales to 0.97. Haptics (8 ms) on send and done, gated by the existing `sounds` preference.
- **Docs**: scenario motion table in `docs/design-system.md`.
- **Fix**: top bar centre pill no longer overflows at 1680 px (the board label now shows from 1760 px).

## Impact

- No new localStorage keys and no preference changes. Contracts, transport and routes unchanged.
- The side pane is a `sheet` (not `overlay`) below 768 px; `data-testid="side-pane"` is kept, `data-mode` gains the value `sheet`.
- The Bots "电脑" inspector is also a bottom sheet below 768 px. It stays a dialog from 768 to 1179 px and the docked side pane from 1180 px (e2e M7).
- Skeleton-to-content fade (`useSettleIn`) covers the chat surfaces and the six page-level skeletons; sub-tab skeletons (usage, routes, audit log) stay plain.
