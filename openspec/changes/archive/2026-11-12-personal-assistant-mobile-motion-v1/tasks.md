## 1. Bottom tab bar

- [x] 1.1 `mobile-tabs.ts`: primary keys, `splitTabs`, `moreIsActive`, `pageMotion`
- [x] 1.2 Five-slot bar with More sheet, safe-area margin, `nav.more` i18n keys
- [x] 1.3 Unit tests for overflow into More and page motion direction

## 2. Bottom sheet

- [x] 2.1 `BottomSheet` in ui-kit with `settleSheet`, handle, snap, Esc, focus return
- [x] 2.2 Side pane uses the sheet below 768 px
- [x] 2.3 Unit tests: drag threshold close, snap, Esc

## 3. Scenario motion

- [x] 3.1 Tokens in `tailwind.css` (`fade-in`, `sheet-in`, `page-push`, `page-back`, `reply-in`, `chip-pop`, `check-draw`, `halo`)
- [x] 3.2 Reduced-motion cancel for `[data-motion]` (system and in-app preference)
- [x] 3.3 Call sites: SceneStage, nav View Transition, reply arrival, Badge pop, DrawCheck in success pills, avatar halo, working line, coarse press
- [x] 3.4 Haptics on send and done behind `sounds`
- [x] 3.5 Skeleton-to-content fade: `useSettleIn` on stage, quests, system, stats, market and run replay (fades only after a skeleton was shown; `settle-in.test.tsx`)

## 4. Layout fix

- [x] 4.1 Top bar centre pill no longer clipped at 1680 px (shell-hud S13)

## 5. Docs and verification

- [x] 5.1 Scenario motion table in `docs/design-system.md`
- [x] 5.2 typecheck, lint, unit tests
- [x] 5.3 e2e: `mobile-motion.spec.ts`, shell-hud, side-pane, polish-v10, motion
- [x] 5.4 Screenshots at 390 and 768, light and dark
- [x] 2.9 Bots "电脑" inspector opens as a bottom sheet below 768 px (`mobile-motion.spec.ts` M7)
