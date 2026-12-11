## Why

Lares had three unrelated ways to put something into an Agent composer:

- **`@` menu.** Assets were inserted as `@title` body text and only became refs at send time.
- **Paperclip `AssetPicker`.** It listed assets only, each in a chip tray, with its own fetch, its own grouping and substring matching.
- **Page buttons and drops.** Each of these called `addAttachments` or `queueDraftInsert` on its own.

On top of that, five separate Bot lists each used their own filter and row style:

- The assistant bubble target.
- The task `@` assignee.
- The forward submenu.
- The todo「派给…」menu.
- Kanban dispatch.

The word「引用」meant attachment, quote and ID depending on the screen.

## What Changes

- **One reference model** in `packages/client-core/src/reference.ts`:
  - Placement by kind: Bot, team and todo are inline mention tokens; asset and quoted message go to the chip tray. `placementOf` is the only decision point.
  - `REFERENCE_SCOPES` is one table shared by the `@` prefixes and the「+」scope chips.
  - `targetCandidates` and `rankTargets` provide one target list (Bots plus teams), filtered and ranked with the same `matchRank` as `@`.
  - `MentionOption` carries `placement` and `hue`.
  - `buildMentionMenu` gains `kinds` and a `browse` mode (no per-kind caps).
- **One list, two shells.**
  - The ui-kit `ReferenceList` serves the `@` menu, the「+」panel, the target list and the task assignee.
  - The `@` menu gets scope chips in place of the static `bots:` hint.
  - The paperclip is replaced by「+」(`ReferencePicker`): the same rows as `@`, plus search, scope chips with counts, multi-select (tray items only), preview and upload.
  - Picking an asset from `@` removes `@query` and adds a chip. Picking a Bot from「+」inserts `@bots:name` at the caret and highlights it.
- **Quote chips.**
  - Dropped or forwarded messages become「引用消息」chips (in memory, max 6) instead of inserted `> ` text.
  - On send they are serialized into the body with the existing quote format, so the wire format is unchanged.
  - The composer takes focus when a quote arrives.
- **Every entry point uses the shared candidates.**
  - The assistant bubble target picker, task `@` assignee, forward submenu, todo「派给…」and Kanban dispatch all use `targetCandidates` and/or `ReferenceList`.
  - The library「附带到会话…」first opens a thread chooser (the same target list), then routes to `/bots/<kind>/<ref>?attach=`.
- **Vocabulary**: `REF_VOCAB` provides 引用 / 提及 / 附带 / 引用消息 / 复制 ID. 「引用到输入框」is renamed to「附带到输入框」, and「复制引用」to「复制 ID」.

## Impact

- **Code:**
  - `packages/client-core` (`command-menu.ts`, new `reference.ts`).
  - `packages/ui-kit` (`composer/*`, `vocab.ts`).
  - `apps/web`:
    - components: `ThreadComposer`, `ReferencePicker`, `TargetList`, `ThreadAttachments`, `attachment-store`, `draft-insert`, `useBotDrop`.
    - `AgentBubble`, the todo menus, `KanbanBoard`, `TaskQuickInput`, `message-menu`.
    - library actions and quests labels.
  - `AssetPicker.tsx` is removed.
- **Tests:**
  - Unit: `references.test.tsx`.
  - e2e: new `references.spec.ts` (R1–R6). Rewritten: `chat-attachments`, `dock-drag` (D1/D2), `agent-bubble`, `todo-kanban` (K5c).
- **PHASE: FRONTEND.** No contract or backend change. INTEGRATION_PENDING items are listed in design.md.
