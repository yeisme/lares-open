## Why

The Lares composer had only `/hire` and `/app` as local commands. Common actions — upload a file, attach an asset, quote the last reply, clear the tray, open the canvas, toggle incognito — all required leaving the keyboard for the「+」menu or the thread header. Commands with a fixed set of values (`/mode ask | code | plan`) only offered free text. Typing `@` always started from the full Bot / 编队 / 资产 lists, even when the user just wanted the Bot or asset they used a minute ago.

## What Changes

- **Recent references.** A new safe preference `recentRefs` (`bot:` / `team:` / `artifact:` keys with a timestamp, capped at 20, no body text) is written on successful send: the message's Bot and team mentions, its attached assets, and the current thread's Bot or team.
- **`@` 「最近」 group.** With an empty query and no scope prefix, the `@` menu (and the「+」panel's 全部 view, which uses the same builder) starts with a 「最近」 group of up to 5 items. Each row's detail shows when it was last used. Items in that group are removed from the groups below. Refs missing from the snapshot are skipped.
- **Local `/` commands** in a first group 「输入框」, each shown only when its capability exists:
  - `/upload`: opens the file dialog and uploads the chosen files.
  - `/attach`: opens the「+」panel on the asset scope.
  - `/clear`: clears attachments and quotes, with 撤销 to restore them.
  - `/quote`: quotes the other side's last message.
  - `/mention`: inserts `@` and opens the mention menu.
  - `/dispatch`: opens the dispatch dialog, only if the control plane has no `/dispatch` of its own.
  - `/canvas`: opens the interactive result canvas.
  - `/incognito`: toggles incognito for this thread.
  - `/hire` and `/app`: unchanged.
  - Local client commands with no argument run on the first pick, inside the key gesture, so the file dialog can open.
- **Argument candidates.** A command whose hint reads `a | b | c` (two or more simple values) lists those values once it is pending. Typing filters the list, and picking a value runs the command with it. When no value matches, Enter runs the typed text as-is.
- The control-plane `/todo` stays as is. The local `/clear` replaces the old notice-only `/clear`.

## Impact

- `packages/client-core`: `recentRefs` preference, `pushRecentRefs`, `cleanRecentRefKeys`, `buildMentionMenu({ recent, agoLabel })`, `buildCommandMenu({ localNames })`, `commandOptions`.
- `packages/ui-kit`: `PromptComposer` `commandOptions` prop and argument sub-picker; immediate run for local commands with no argument.
- `apps/web`: `ThreadComposer` local commands, hidden upload input, undo notice, recent tracking; `ReferencePicker` `openRequest`; `BotChat` passes `lastQuotable` and `onOpenCanvas`; `useIncognito().available`.
- No contract or wire changes; no new dependencies.
