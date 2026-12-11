## 1. Model and vocabulary
- [x] 1.1 `reference.ts`: placement, scopes, `scopeQuery`, `targetCandidates`, `rankTargets`
- [x] 1.2 `buildMentionMenu`: `placement`, `hue`, `kinds`, `browse`; archived teams hidden
- [x] 1.3 `REF_VOCAB`

## 2. Shared list and shells
- [x] 2.1 ui-kit `ReferenceList` (groups, leading, multi-select, radio, trailing)
- [x] 2.2 `@` menu renders `ReferenceList`, scope chips replace the hint
- [x] 2.3「+」`ReferencePicker` replaces `AssetPicker`

## 3. Placement
- [x] 3.1 `@` asset → tray chip; 「+」mention → caret insert with highlight
- [x] 3.2 Quote chips; serialize on send; focus on arrival

## 4. Entry points
- [x] 4.1 AgentBubble target, task assignee, forward, todo dispatch, Kanban dispatch
- [x] 4.2 Library「附带到会话…」thread chooser; relabels (附带到输入框, 复制 ID)

## 5. Verification
- [x] 5.1 typecheck, lint, unit, build
- [x] 5.2 e2e R1–R6 plus rewritten specs; axe light/dark; screenshots at 1440 and 390
