## Why

The workbench moved between states in jumps:
- The Agent ball and the wide input bar swapped instantly.
- Panes snapped open and shut.
- A sent message vanished from the outbox one frame before its snapshot copy appeared, so it flickered.
- Dragging a message or an asset showed the browser's translucent screenshot of the whole card.
- Re-sorting the session list teleported rows.

Durations were picked one at a time, so the motion felt uneven. The user asked for a motion plan in six steps, M0–M5.

## What Changes

- **M0 motion tokens.**
  - Durations come in three steps: fast 120, base 200 and slow 320 ms.
  - They exist as `--motion-fast/base/slow` in `tailwind.css` and as `MOTION` / `MOTION_EASE` in `@pa/ui-kit`, with the same values in both.
  - `prefersReducedMotion()` combines the system setting with the local 减少动效 preference. Every JS animation checks it first.
- **M1 View Transition morph.**
  - The ball and the bar share `view-transition-name: agent-bubble`, so ⌘J, clicking and Esc morph one into the other.
  - The Bots list and Agent workspace panes animate their width through named transitions: `bots-list`, `bots-thread` and `side-pane`.
  - The root does not animate, so the top bar never moves.
  - Without support, or with reduced motion, the state changes directly. The bar falls back to `animate-rise` only when no transition runs.
- **M2 outbox handoff.**
  - When a send succeeds, its outbox row becomes an `aria-hidden` handoff copy.
  - Once the matching message of the user's own is in the snapshot, the copy fades out, and the new message plays `animate-bubble-in` once.
  - If no matching message arrives, the copy is removed after 2.5 s.
- **M3 drag ghost.** Message and asset drags show a small pill: a kind badge, a one-line title, and where the item can be dropped. The pill is built with text only.
- **M4 FLIP list.** Session sidebar rows slide from their old position to the new one when the order changes. New rows fade in.
- **M5 micro-interactions.**
  - Press feedback on the send button, the ball and toggles.
  - The send arrow lifts out (`animate-send-lift`).
  - Attachment chips pop in.
  - Toggle knobs squish while pressed.

## Impact

- `packages/ui-kit`:
  - a new `motion.ts` with `MOTION`, `withViewTransition`, `useFlipList`, `fadeOut` and `setDragGhost`
  - `PromptComposer`
  - `ArtifactCard`
- `apps/web`:
  - `tailwind.css` (tokens, `::view-transition-*`, `press`, `send-lift`)
  - `AgentBubble`, `AppShell`, `BotsPage`, `SidePane`, `SessionSidebar`, `BotChat`, `OutboxList`, `outbox-store`, `ThreadComposer`, `ThreadAttachments`, `AssetRows`, `MessageAttachments` and `BotToolsPanel`
- No contract changes and no new storage.
- No new page-level selectors and no hex colours.
