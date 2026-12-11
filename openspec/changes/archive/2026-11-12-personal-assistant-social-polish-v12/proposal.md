## Why

Social WorkOS v2 shipped its surfaces behaviour-first. The 2.5D stage reads as flat grey diamonds with clip-art figures, labels collide with speech bubbles, two members with the same seat index stand on top of each other, and the dispatch mini-stage is cramped. The market shows twenty near-identical cards (same avatar colour, raw archetype / tone / prop identifiers, boilerplate summaries), no sign that the manifest digest was checked, and the try-out dialog mixes English identifiers with Chinese. Group chat extras, GenUI cards, canvas collaboration, quest social tabs, the genome workshop and the mobile / desktop shells need the same neutral dense SaaS-console polish.

## What Changes

Three parallel areas share this change:

- **A. Stage and market (this agent)**: LiveStage visuals, space switcher and first-run picker, stage page panels, dispatch mini-stage, market cards and the try-out / offer / import dialogs.
  - Stage: one slab with thickness, tinted tiles in alternating shade, per-zone furniture (desk and monitors, round table with stools, counter, shelf, sofa and plant, reconcile tray), crafted figures (head outline, shoulders highlight, feet), zone labels placed under each zone instead of on top of bubbles, larger figures in theater mode, collision-free seating by rank within a zone, walking between zones as a 320 ms CSS transition with the walking pose, nothing animated under reduced motion. The keyboard assign menu uses the shared Select. Split mode shows only attention bubbles; others appear on hover / focus.
  - Narrow screens: the strip wraps on the full stage page and scrolls inside the dispatch mini-stage.
  - Market: avatars get a stable hue, cards show role, persona, tone, model tier, suited spaces and a locally recomputed 「摘要已核验」 seal; org packs show member avatars and the groups they create; wardrobe uses vocab terms; loading uses the shared skeleton. Try-out and offer dialogs share one `OfferFields` (space + daily budget with a hint), show permissions and model tier with vocab terms, and keep every test id.
  - Space picker: archetype icons and member counts; stage panels use the shared Select, field styles and roster names instead of raw refs.
- **B. Social extras (another agent)**: group chat extras, GenUI cards, canvas collaboration, quest social tabs, genome workshop.
- **C. Mobile and desktop capsule (another agent)**.

## Impact

- Area A touches `packages/ui-kit/src/live-stage.tsx`, `packages/ui-kit/src/vocab.ts` (additive tables), `apps/web/src/app-shell/SpaceSwitcher.tsx`, `apps/web/src/pages/stage/*`, `apps/web/src/pages/market/*`.
- No contract, transport or storage changes. Test ids, ARIA names and keyboard behaviour stay. `seatPosition` keeps its signature; its vertical percentage now uses the taller canvas (the horizontal one is unchanged).
- No new localStorage keys, bare CSS selectors or hex colours.
