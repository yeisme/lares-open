## Why

The v7 two-column `@` menu split attention between columns. The keyboard still moved through one hidden order, so the active row jumped between columns. It also capped assets at 6, and the only way to reach more was the attachment search. The user asked for a Codex-style menu instead: one list that scrolls up and down, and an explicit `@bots:` form for Bot mentions.

Scroll containers were also hard to use from the keyboard:
- Panels, the session list, the transcript and the side pane could only be scrolled with a pointer.
- There was no way to move focus between them.
- Nothing showed which area would scroll.

## What Changes

- **`@` menu is one scrolling list.**
  - Groups appear in the order Bot → 编队 → 资产.
  - Group headers stick to the top and show their count.
  - `scroll-padding` keeps the active row from hiding under a header.
  - Caps rise to Bot 6, 编队 4 and 资产 30, with a limit of 40.
  - The picker prefers 440px wide and 360px tall.
  - The two-column split, `SPLIT_MIN_W` and the `*-col-people` / `*-col-assets` / `*-counts` testids are removed.
- **Scope prefixes.**
  - `@bots:` / `@bot:` lists only Bots, `@teams:` only teams, and `@assets:` / `@asset:` only assets. A scope shows every match of that kind, without the per-kind cap.
  - When the user has typed only the start of a prefix (`@b`, `@as`), the menu puts a 范围 row at the top. Picking it rewrites the query to `@bots:` and keeps the menu open.
  - The header shows the hint `bots: 只看 Bot · assets: 只看资产`.
- **Mention tokens.**
  - Picking a Bot inserts `@bots:名字`, and a team inserts `@teams:名字`. Assets still insert `@名字`.
  - Highlighting and the send-time mention filter use the same token.
  - Hit highlighting in the menu ignores the prefix.
- **Picker keys.** PageUp / PageDown jump 5 rows without wrapping, and a hint for them appears when the list has more than 8 rows.
- **Scroll regions.**
  - Scroll containers carry `data-scroll-region="名字"`. This covers the Panel body, page content, the side pane, the Bots session list, the Agent workspace, the chat transcript and the connector transcript.
  - A shell-level manager gives a region `tabindex=0` only while it overflows, and adds `role=region` and `aria-label` where they are missing.
  - F6 / Shift+F6 cycle focus through visible focusable regions, inside the top dialog when one is open. Nested regions resolve to the innermost one.
  - Once a region has focus, the arrow keys, PageUp/PageDown and Home/End scroll it natively.
- **Scrollbar look.**
  - A focused region gets an inset outline built from the primary token and a darker thumb.
  - On WebKit, the thumb grows thicker on hover.
  - The keymap help lists F6.

## Impact

- Changes:
  - `packages/client-core`: `buildMentionMenu`, plus the new `parseMentionScope`, `mentionToken` and `MENTION_SCOPES`.
  - `packages/ui-kit`: `PickerLayer`, `PromptComposer`, `tokens`, `useScrollRegions` / `focusScrollRegion`, and the Panel body.
  - `apps/web`: the shell, the Bots page, the transcripts, the side pane and `tailwind.css` (the `scroll-region` utility).
- No contract changes.
- Bot mentions are plain text, and only asset mentions become attachments, so the new `bots:` text does not change what reaches the control plane.
- No new page-level selectors and no hex colours.
