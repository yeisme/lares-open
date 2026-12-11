## 1. Implementation
- [x] 1.1 Q0: add `WAKE_DECISION_VOCAB`, `REASON_VOCAB` and `reasonLabel`; put the arbitration verdict, tombstone, Grounding badges and DigestTag labels in Chinese
- [x] 1.2 Q1: `DensityMenu` in the thread header replaces the in-transcript density bar
- [x] 1.3 Q2: add the ui-kit `Select` and use it for every page select; shorten the dispatch picker options and add a `leading` avatar
- [x] 1.4 Q3: hide the kind label on rows inside a kind group, using `sr-only`
- [x] 1.5 Q4: give `StatTile` a neutral number and a tone shape; add `heatSummary` and the heatmap footer
- [x] 1.6 Q5: make the DigestTag expand a button; add the `attention-text` token

## 2. Verification
- [x] 2.1 Unit `polish-v11.test.ts`: heatSummary (empty, wrap-around quiet span, all hours busy) and the vocabulary fallbacks
- [x] 2.2 e2e `polish-v11.spec.ts` W1–W6, with axe in light and dark and screenshots
- [x] 2.3 Updated `polish-v10` V5 and `sessions` S3 for the header menu
- [x] 2.4 Full `bun run verify`
