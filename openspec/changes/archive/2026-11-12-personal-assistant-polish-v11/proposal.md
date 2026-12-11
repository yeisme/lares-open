## Why

The screenshot review after v10 still found rough spots:
- The system page showed raw `granted`, `trusted_foreground_preferred` and English Grounding badges. Digest tags were labelled `correlation_id`, `cursor` and `receipt`. Deleted transcripts read `TOMBSTONE · user_requested`.
- The floating 步骤显示 bar in Bots covered the first checkpoint card.
- About twenty native `<select>` elements each had their own height, radius and system arrow. The dispatch Bot picker packed 「在跑 n · 排队 n」 into every option, so the selected value was cut off.
- In grouped inbox lists, every row repeated the kind label that its group heading already showed.
- The stats KPI numbers were a rainbow of tone colours, and the 「什么时候在跑」 card left a large blank area.
- An expandable DigestTag was a clickable span, so keyboard users could not reach it.

## What Changes

- **Q0 vocabulary sweep.**
  - `vocab.ts` gains `WAKE_DECISION_VOCAB`, `REASON_VOCAB` and `reasonLabel`. An unknown reason shows 「其他原因」 and never the raw code.
  - The arbitration verdict, the tombstone line, Grounding badges and DigestTag labels are in Chinese, with the raw values kept in `title`.
- **Q1 density menu.** 步骤显示 moves into the thread header as an icon menu (`thread-density`) with three radio items. A dot on the icon marks a non-default choice.
- **Q2 unified select.**
  - The ui-kit `Select` is still a native `<select>`. It has `pill`, `field` and `ghost` variants, `sm` and `md` sizes, a shared chevron, and an optional `leading` slot.
  - Every page select uses it.
  - Each dispatch picker option shows the name plus one state: the block reason, 在跑 n, 排队 n or 空闲. The selected Bot's avatar is shown as `leading`.
- **Q3 grouped inbox.** Rows inside a kind group hide their kind label visually but keep it for screen readers.
- **Q4 stats.**
  - `StatTile` numbers use the foreground colour. Tone appears as a small shape before the label: dot for info, triangle for warning, cross for destructive, check for success.
  - The heatmap card gets a summary footer: 总运行, 最忙的一天, 安静时段, and a legend.
- **Q5 accessibility.**
  - An expandable DigestTag is a real `<button aria-expanded>`.
  - Small attention text uses a new `attention-text` token that meets 4.5:1 on light backgrounds.

## Impact

- `packages/ui-kit`: `vocab.ts`, `select.tsx` (new), `primitives.tsx`, `visuals.tsx`, `workspace.tsx` and `monitor.tsx`.
- `apps/web`:
  - pages: system, assets, bots, dispatch, stats, todos and audit
  - the dialogs that contain selects
  - the `attention-text` token in `tailwind.css`
- Tests: the new unit file `polish-v11.test.ts` and the new e2e `polish-v11.spec.ts` (W1–W6). The `polish-v10` V5 and `sessions` S3 tests are updated.
- There are no contract or control-plane changes. Raw ids are only moved into `title`.
