## 1. Implementation
- [x] 1.1 Agent dock bar: a wide bottom-centred bar with target picker, state, context, recent-exchange toggle (`agentBubble.history`), 去会话 / ⌘J / 收起, and a full-width composer; Esc closes; corner dragging removed
- [x] 1.2 `@` picker shows two columns (Bots and teams | assets) when wide enough, with group counts in the header and a preferred width of 600px; keyboard order unchanged
- [x] 1.3 Message drag handle and `MESSAGE_DRAG_MIME`; session rows accept message and asset drops (`useBotDrop`) and composers accept message drops; the right-click 「放进别的 Bot 的输入框」; `PromptComposer` `insert` prop; nothing auto-sends
- [x] 1.4 `sendChat` returns the classified result; the outbox (发送中 / 没发出去 / 不确定送到没有) has no retry for uncertain sends; the delivery line has icons and 核对
- [x] 1.5 The list and Agent workspace toggles are fixed at the two ends of the thread header (welcome view, connector thread and management view included)

## 2. Verification
- [x] 2.1 Unit test `dock-drag.test.tsx`: send classification, outbox store and render, quote format, insert queue, `PromptComposer` insert, `dragKind` message, mention caps, `placePicker` width, two-column picker
- [x] 2.2 e2e `dock-drag.spec.ts` (D1–D6: drag handle, forward menu, asset drop, sending, two-column `@`, axe light/dark with screenshots); `agent-bubble.spec.ts` rewritten for the bar; `bots-panes` P3 checks toggle positions; `shell-hud` S9–S12 and `stats-speed` S5 still pass

## 6. Default plan follow-ups
- [x] 6.1 Session list J/K/Enter via `useTriageList` (`lib/use-triage-list.ts`, rows marked `data-triage-row`), with keymap help entry
- [x] 6.2 Thin recovery strip (`recovery-banner`, `recovery-banner-resync`)
- [x] 6.3 Top-bar cluster dividers (`top-cluster-sep`)
- [x] 6.4 Unit `stepIndex`, e2e D7/D8
