## Placement

| Kind | Where it lands | From `@` | From「+」| From page buttons / drag |
|---|---|---|---|---|
| Bot | inline token `@bots:name` | caret | caret, panel closes | — |
| Team | inline token `@teams:name` | caret | caret, panel closes | — |
| Todo | inline token `#title` | caret (`#`) | caret, panel closes | — |
| Asset | tray chip | `@query` removed, chip added | single click attaches; ⌘/Ctrl/Shift click or Space toggles multi-select;「附带 N 项」| 附带到输入框 / 附带到会话… / drop |
| Quoted message | tray chip | — | — | drag a message, 「放进别的 Bot 的输入框」|

The `@` menu and the「+」panel call the same source:
- `@` uses `buildMentionMenu(snapshot, query, trigger)`.
- 「+」uses `scopeQuery(scope, q)` → `buildMentionMenu(..., { browse: true })`.

Both map rows with `mentionPickerGroups`, so the row key `kind:ref`, the group order and the ranking are identical. `@` is capped (typing flow); 「+」 is not (browsing flow). For the same scope and query, the `@` rows are always a prefix of the「+」rows.

## Vocabulary (`REF_VOCAB`)

| Word | Meaning |
|---|---|
| 引用 | umbrella: 引用面板, 添加引用 |
| 提及 | inline token in the body |
| 附带 | asset / file chip |
| 引用消息 | quote chip |
| 复制 ID | copy a ref id (was 复制引用) |

## Targets

`targetCandidates(snapshot, { teams })` returns Bots first, then teams, with three team modes:
- `active`: chat targets (assistant bubble, forward, 附带到会话).
- `open`: non-archived teams (assignee, dispatch).
- `none`.

`rankTargets` uses `matchRank`, which includes pinyin initials.

## Storage

Attachments, quotes and pending mention inserts live in memory per thread key and are never written to Web Storage. `clearTray` clears both attachments and quotes after a successful send.

## INTEGRATION_PENDING

- **Structured mentions.** Send still carries mentions only as body text (`@bots:name`); refs carry artifacts only. Minimal contract proposal: `sendChat` body gains `mentions: [{ kind: 'bot'|'team'|'todo', ref }]`, validated by the owner. Until then the server parses text.
- **Group chat `@bots:` parsing.** Group-chat `resolveMentions` / `parseRitualCommand` do not understand `@bots:name` / `@teams:name`, so mentions inserted by the composer inside team threads are not resolved server-side. Owner surfaces: `agent/personal-assistant/src/social/orchestrator.ts`, `packages/contracts/src/social-workos.ts`. This change does not touch them.
