## 1. Recent references
- [x] 1.1 `recentRefs` safe preference, `pushRecentRefs`, `cleanRecentRefKeys`
- [x] 1.2 `buildMentionMenu` 「最近」 group (empty query, `@` only, cap 5, dedupe below, skip stale)
- [x] 1.3 Write on successful send (mentions, attached assets, current thread)

## 2. Local commands
- [x] 2.1 `buildCommandMenu` 「输入框」 group via `localNames`
- [x] 2.2 `/upload` `/attach` `/clear` (undo) `/quote` `/mention` `/dispatch` `/canvas` `/incognito`, gated by capability
- [x] 2.3 `ReferencePicker` `openRequest`; `BotChat` passes `lastQuotable` / `onOpenCanvas`
- [x] 2.4 Local client commands with no argument run on first pick

## 3. Argument candidates
- [x] 3.1 `commandOptions` parses `a | b | c` hints
- [x] 3.2 `PromptComposer` argument sub-picker (filter, keyboard pick, Enter as-is when nothing matches)

## 4. Verification
- [x] 4.1 Unit: `composer-commands.test.tsx`; preference allowlist in `workbench.test.tsx`
- [x] 4.2 e2e: `composer-commands.spec.ts` (commands, candidates, 最近, axe 1440/1024/390 × light/dark)
- [x] 4.3 Regression: references, mention-scroll, composer-add-menu, chat-attachments, bots
