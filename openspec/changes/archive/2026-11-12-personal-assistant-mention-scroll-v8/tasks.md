## 1. Implementation
- [x] 1.1 `buildMentionMenu`: scope parsing (`bots:` / `teams:` / `assets:`, singular too), a scoped view without per-kind caps, 范围 rows for partial prefixes, `token` on Bot and team options, caps Bot 6 / 编队 4 / 资产 30 / limit 40
- [x] 1.2 `PickerLayer`: one list with sticky group headers and counts, `scroll-pt`, a scope hint in the header, 440×360 placement for `@`, a PageUp/PageDown hint, and the scroll body as the focusable element; split mode removed
- [x] 1.3 `PromptComposer`: inserts `token ?? label`; a scope row rewrites the query and keeps the menu open; PageUp/PageDown (`pickerStep`); the send filter and `tokenizeComposer` use the token
- [x] 1.4 `useScrollRegions` (overflow-only `tabindex`, role and label), `focusScrollRegion` (innermost region, dialog-scoped), F6 / Shift+F6 in the shell, and a keymap entry
- [x] 1.5 `scroll-region` utility: focus-visible inset outline, darker thumb, and a thicker WebKit thumb on hover; applied to the Panel body, page content, side pane, session list, Agent workspace and both transcripts

## 2. Verification
- [x] 2.1 Unit tests: scope parsing, scoped and partial-prefix menus, `pickerStep` / `stripScope`, token insert and highlight, scope-row pick, `cycleIndex` / `overflows`, nested-region F6
- [x] 2.2 e2e `mention-scroll.spec.ts`: a single list with sticky headers (PageDown keeps the active row visible), `@b` → `@bots:` → `@bots:名字`, `@assets:`, F6 cycling with a focus ring and Home/End scrolling, axe and screenshots in both themes
- [x] 2.3 Updated `agent-bubble.spec.ts` and `dock-drag.spec.ts` D5 for the single list
- [x] 2.4 Full `bun run verify`
