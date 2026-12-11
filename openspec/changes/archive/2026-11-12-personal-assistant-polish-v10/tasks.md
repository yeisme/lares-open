## 1. Implementation
- [x] 1.1 P0: `ConnectionChip` and `ActionStrip` replace the full-width recovery banner; `StatusLights` shows text chips whose accessible name is the visible text
- [x] 1.2 P1: `PageBar` gains `summary`, `stats` and a fixed 48 px head; add `HeaderStat` and `PAGE_PAD`; move the five pages onto them
- [x] 1.3 P2: add `vocab.ts`, used by `StatusPill`, the kill switches, capabilities, trust tiers, device platforms, the connection chip and the goals rule
- [x] 1.4 P3: add `Skeleton`; the empty asset preview shows recent assets; the goals tab gains `WeekRhythm`
- [x] 1.5 P4: a single avatar badge; the sticky in-flow density bar; `InspectorTabStrip` with 4 common tabs plus 更多, and digits 1–8
- [x] 1.6 P5: one scrolling chip row; pull-down search with a reveal button; the bottom-nav indicator and attention dot
- [x] 1.7 P6: `text-meta` and `text-display` tokens; thin tabular header numbers; dark `chart-good` / `chart-bad`

## 2. Verification
- [x] 2.1 e2e `polish-v10.spec.ts` V1–V9: top-bar status, title position across pages, no raw ids, first-screen fill, Bots details, single badge, 390 layout, dark chart tokens, and axe in light and dark with screenshots
- [x] 2.2 Existing e2e updated for the 更多 tabs and the new digit order
- [x] 2.3 Full `bun run verify`
