## 1. Implementation
- [x] 1.1 M0: add `--motion-fast/base/slow` to `tailwind.css`, plus `MOTION`, `MOTION_EASE`, `motionReduced`, `prefersReducedMotion` and `viewTransitionsOn` in `ui-kit/motion.ts`
- [x] 1.2 M1: `withViewTransition` wraps ⌘J, the ball and Esc, plus the Bots `[` / `]` pane toggles. Names are `agent-bubble`, `bots-list`, `bots-thread` and `side-pane`. The root animation is none, and a reduced-motion guard is added.
- [x] 1.3 M2: add the outbox `handoff` state with `settleSend`, `hasLanded` and `HANDOFF_MAX_MS = 2500`. `OutboxList` fades out the handoff copy once the message has landed, and `BotChat` marks newly arrived messages `data-arrived` with `animate-bubble-in`.
- [x] 1.4 M3: `setDragGhost` / `dragGhostText` drive message grips, `ArtifactCard`, asset rows and message attachments
- [x] 1.5 M4: `useFlipList` on the session sidebar (`data-flip-key`)
- [x] 1.6 M5: send-arrow lift, press scale on the send button and ball, the toggle knob squish, and attachment chip pop

## 2. Verification
- [x] 2.1 Unit tests `motion.test.tsx`: tokens, the reduced-motion union, the View Transition wrapper fallbacks, `flipDelta`, ghost text and its text-only DOM, `hasLanded`, and handoff removal both when the message lands and on timeout
- [x] 2.2 e2e `motion.spec.ts` V1–V6: bubble morph and its reduced-motion bypass, pane transitions with a fixed top bar, FLIP on pin, the send handoff, drag ghosts, the 减少动效 preference, and axe plus screenshots in dark mode
- [x] 2.3 Full `bun run verify`
