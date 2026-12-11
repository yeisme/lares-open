## Why

The user found the page-level Agent assistant hard to use. When opened, the ball became a 400px card in a corner, so the input box was too narrow to write in. The `@` menu stacked Bots above assets in one 288px column, which pushed assets below the fold, although the user wants to mention Bots and assets with equal ease. On the Bot page, a message could not be handed to another Bot except by copy and paste. Sending had no visible states: a failed or uncertain send only produced a toast. The collapse buttons for the session list and the Agent workspace sat inside the panes they collapse, so the button moved or disappeared when its pane was collapsed.

## What Changes

- Agent dock bar: opening the ball now shows a wide input bar at the bottom centre, `min(46rem, 100vw - 1.5rem)`, instead of a corner card. The bar holds:
  - a target picker: avatar, name and ▾, opening a searchable radio list;
  - the state badge and note;
  - the selected-on-page context;
  - a toggle for the recent exchanges, remembered as the UI preference `agentBubble.history`;
  - 去会话, ⌘J and 收起;
  - a full-width composer.

  Recent exchanges and that thread's send states sit in a collapsible card above the bar. Esc closes the bar. Corner dragging is removed.
- `@` menu: when it has both Bots/teams and assets and the picker is at least 520px wide, the picker shows two columns, with Bots and teams on the left and assets on the right. The header counts each group. Keyboard order is unchanged: Bots first, then assets. The `@` picker prefers a width of 600px.
- Message forwarding: every message has a hover drag handle. Dropping it on another Bot or team row in the session list opens that thread and puts the message into its composer as a quote (`> 来源：` followed by quoted lines). Dropping an asset on a row adds it as an attachment. Nothing is sent automatically. A right-click item 「放进别的 Bot 的输入框」 does the same from the keyboard. A message dropped on a composer is quoted into it.
- Send states: an in-memory outbox per thread shows each message as 发送中 while the request is in flight. A failure is classified:
  - 没发出去 (`not_sent`): an explicit rejection. The text stays in the composer.
  - 不确定送到没有 (`uncertain`): timeout, network, 5xx, reconcile or unknown codes. The composer is cleared, and only 核对会话 and 复制内容 are offered, never a retry.

  The last own message shows its delivery state as an icon plus text. An unknown state offers 核对, which reloads the thread.
- Pane toggles: the session-list toggle sits at the left edge of the thread header and the Agent workspace toggle at its right edge. They stay in the same place whether the panes are open or collapsed; only the icon and label change.

## Impact

- Changes only `apps/web`, `packages/ui-kit` (`PickerLayer` columns and wider placement; a `PromptComposer` `insert` prop) and `packages/client-core` (the `agentBubble.history` preference).
- No contract changes. Drafts, the outbox and pending inserts stay in memory and are never written to localStorage.
- No new page-level CSS selectors and no hex colours.
- Removed: the corner-dragging floating card for the assistant, and the in-pane collapse buttons.
