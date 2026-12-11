status: frozen
owner: agent/lares
updated: 2026-12-01
openspec: —

# Design system

Single source of truth: `packages/tokens` (`@pa/tokens`, TypeScript, no DOM). CSS lives in `apps/web/src/styles/tailwind.css`; `apps/web/tests/unit/tokens.test.ts` parses that file and fails if any value differs from the TS maps, so the two cannot drift. Native or other shells import `@pa/tokens` directly. Key names are the camelCase of the CSS variable (`--bg-card` is `bgCard`).

## Hard rules

1. Cards are neutral. A card never takes a state colour as background, border or stripe.
2. State is shown only as an icon chip (shape plus text), never as colour alone.
3. Primary (near-white in dark, near-black in light) is reserved for the one primary action in a view. The single accent, macOS system blue `#0A84FF` (`bgBrand`, `bgBrandSoft`, `bgRing`, `bgSelected`; `bgInfo` is its text-safe shade), is only for the logo, agent identity, the focus ring, selected state and soft glows; never for buttons, state or card fills.
4. Amber (`bgWarning`, `agent-waiting` family) means exactly one thing: waiting for a human. Priority badges use destructive / primary / info / neutral (P0–P3), never amber, and cards stay neutral even when they list waiting items (the amber lives on the chip).
5. No exclamation marks in UI copy, in either language.
6. Motion is enter-only, animates `opacity` and `transform` only, and does nothing under reduced motion (system setting or the `reduceMotion` preference). JS animation (WAAPI, View Transitions) must ask `prefersReducedMotion()` first.
7. No hex colours outside `tailwind.css` (and the `@pa/tokens` mirror, allowlisted in `scripts/check-ui-selectors.mjs`); no bare page-level CSS selectors.
8. Copy goes through `t()` / vocab tables; raw identifiers only in `title`.

## Colour tokens

Graphite layering, after openbot.run: canvas (`bgBackground`) → sidebar (`bgSidebar`) → card (`bgCard`) → raised (`bgSurfaceRaised`), separated by hairlines (`bgHairline`) rather than solid borders. Controls (`bgControl*`) are translucent so they read the same on any layer. Dark is the default theme.

| Token | Light | Dark |
| --- | --- | --- |
| `bgBackground` | `#fcfcfd` | `#0f1217` |
| `bgForeground` | `#111318` | `#eef1f6` |
| `bgMuted` | `#eceef2` | `#212834` |
| `bgMutedForeground` | `#5c6270` | `#9da7b8` |
| `bgCard` | `#ffffff` | `#191f28` |
| `bgCardForeground` | `#111318` | `#eef1f6` |
| `bgBorder` | `#e5e7ec` | `#252d3a` |
| `bgPrimary` | `#111318` | `#eef1f6` |
| `bgPrimaryForeground` | `#ffffff` | `#0f1217` |
| `bgSuccess` | `#136f3a` | `#4ade80` |
| `bgWarning` | `#7a4d00` | `#f0c451` |
| `bgDestructive` | `#b42318` | `#fb8a8a` |
| `bgChartGood` | `#15803d` | `#4ade80` |
| `bgChartBad` | `#b42318` | `#f87171` |
| `bgInfo` | `#0050aa` | `#64b5ff` |
| `bgSurfaceSunken` | `#f4f5f7` | `#0f1217` |
| `bgGridLine` | `#e5e7ec` | `#252d3a` |
| `bgAgentWaiting` | `#57534e` | `#d6d3d1` |
| `bgBubble` | `#f4f5f7` | `#191f28` |
| `bgBubbleForeground` | `#111318` | `#eef1f6` |
| `bgAttention` | `#e5484d` | `#ff6369` |
| `bgAttentionText` | `#c4282e` | `#ff7a7f` |
| `botSat` | `64%` | `62%` |
| `botLight` | `48%` | `58%` |
| `botSoftLight` | `95%` | `16%` |
| `bgTeam1` | `#0c4a6e` | `#7dd3fc` |
| `bgTeam2` | `#1d4ed8` | `#60a5fa` |
| `bgTeam3` | `#be123c` | `#fb7185` |
| `bgTeam4` | `#4d7c0f` | `#a3e635` |
| `bgTeam5` | `#57534e` | `#d6d3d1` |
| `bgTag1` | `#0369a1` | `#7dd3fc` |
| `bgTag2` | `#0e7490` | `#22d3ee` |
| `bgTag3` | `#be185d` | `#f9a8d4` |
| `bgTag4` | `#4d7c0f` | `#bef264` |
| `bgTag5` | `#b45309` | `#fcd34d` |
| `bgTag6` | `#0f766e` | `#5eead4` |
| `bgBackdrop` | `#eceef2` | `#0f1217` |
| `bgBackdropDot` | `rgb(17 19 24 / 5%)` | `rgb(255 255 255 / 3%)` |
| `bgFloatRing` | `rgb(17 19 24 / 6%)` | `rgb(255 255 255 / 7%)` |
| `bgGlass` | `#ffffff` | `#191f28` |
| `bgKeyFace` | `#ffffff` | `#191f28` |
| `bgKeyFace2` | `#f4f5f7` | `#141820` |
| `bgKeyEdge` | `#e5e7ec` | `#0f1217` |
| `bgKeyInk` | `#5c6270` | `#9da7b8` |
| `bgSelected` | `rgb(10 132 255 / 9%)` | `rgb(10 132 255 / 14%)` |
| `hudShadowFloat` | `0 0 0 1px rgb(17 19 24 / 5%), 0 6px 18px -10px rgb(17 19 24 / 10%)` | `0 0 0 1px rgb(255 255 255 / 6%), 0 8px 24px -12px rgb(0 0 0 / 50%)` |
| `hudShadowLift` | `0 0 0 1px rgb(17 19 24 / 8%), 0 20px 44px -16px rgb(17 19 24 / 20%)` | `0 0 0 1px rgb(255 255 255 / 8%), 0 24px 48px -16px rgb(0 0 0 / 65%)` |
| `hudShadowKey` | `0 0 0 1px #e5e7ec, 0 1px 0 #e5e7ec` | `0 0 0 1px #252d3a, 0 1px 0 #0f1217` |
| `hudCardInset` | `none` | `inset 0 1px 0 rgb(255 255 255 / 5%)` |
| `hudImageOutline` | `oklch(0 0 0 / 0.08)` | `oklch(1 0 0 / 0.1)` |
| `bgNote` | `#fbf3c9` | `#353122` |
| `bgNoteInk` | `#4a4636` | `#ece6c8` |
| `bgBoard` | `#fcfcfd` | `#141820` |
| `bgBoardLine` | `#e5e7ec` | `#252d3a` |
| `bgScrollThumb` | `rgb(17 19 24 / 0.14)` | `rgb(238 241 246 / 0.15)` |
| `bgScrollThumbHover` | `rgb(17 19 24 / 0.30)` | `rgb(238 241 246 / 0.34)` |
| `bgBrand` | `#0a84ff` | `#0a84ff` |
| `bgBrandForeground` | `#ffffff` | `#ffffff` |
| `bgBrandSoft` | `rgb(10 132 255 / 10%)` | `rgb(10 132 255 / 18%)` |
| `bgSyntaxKeyword` | `#9b2393` | `#fc5fa3` |
| `bgSyntaxString` | `#c41a16` | `#fc6a5d` |
| `bgSyntaxNumber` | `#1c00cf` | `#d0bf69` |
| `bgSyntaxComment` | `#5d6c79` | `#8a97a3` |
| `bgSyntaxType` | `#0b4f79` | `#5dd8ff` |
| `bgRing` | `rgb(10 132 255 / 45%)` | `rgb(10 132 255 / 55%)` |
| `bgSidebar` | `#f4f5f7` | `#141820` |
| `bgSurfaceRaised` | `#ffffff` | `#212834` |
| `bgControl` | `rgb(17 19 24 / 4.5%)` | `rgb(255 255 255 / 5.5%)` |
| `bgControlHover` | `rgb(17 19 24 / 7.5%)` | `rgb(255 255 255 / 9%)` |
| `bgControlActive` | `rgb(17 19 24 / 11%)` | `rgb(255 255 255 / 12.5%)` |
| `bgHairline` | `#e5e7ec` | `#252d3a` |
| `bgGlassBorder` | `#e5e7ec` | `#252d3a` |
| `bgOverlay` | `rgb(17 19 24 / 32%)` | `rgb(6 9 14 / 70%)` |
| `bgAccent` | `#0a84ff` | `#0a84ff` |
| `bgLiquid` | `#3a87a8` | `#4c9cbf` |
| `bgLiquidDeep` | `#1f5e7a` | `#1f5e7a` |
| `bgAgent1` | `#60768c` | `#8fa0b2` |
| `bgAgent2` | `#2675be` | `#3f8fd8` |
| `bgAgent3` | `#2d7c8b` | `#58b7c9` |
| `bgAgent4` | `#566fc3` | `#7c8fd0` |
| `bgAgent5` | `#457e61` | `#5fa782` |
| `bgAgent6` | `#6d793e` | `#9fae62` |
| `bgAgent7` | `#9a6939` | `#c08a55` |
| `bgAgent8` | `#9a617f` | `#a8748f` |
| `hudShadowComposer` | `0 0 0 1px #e5e7ec, 0 6px 18px -10px rgb(17 19 24 / 9%)` | `0 0 0 1px #252d3a, 0 8px 22px -12px rgb(0 0 0 / 48%)` |
| `hudShadowControl` | `0 0 0 1px rgb(17 19 24 / 7%)` | `0 0 0 1px rgb(255 255 255 / 7%)` |

## Elevation

| Level | Token | Use |
| --- | --- | --- |
| control | `hudShadowControl` | Pill buttons: top inner highlight plus a soft drop |
| e1 | `hudShadowFloat` | Floating cards, popovers at rest |
| e2 | `hudShadowLift` | Lifted or dragged surfaces, dialogs |
| e3 | `hudShadowKey` | Keycaps and small pressable chips |

Tailwind utilities: `shadow-control`, `shadow-float`, `shadow-lift`, `shadow-key`. Every level starts with a 1px inner top highlight and a 6 to 8% hairline ring, so cards need no `border`.

Surface utilities: `bg-canvas` (canvas plus a faint brand glow at the top), `bg-hero-grid` (masked 48px brand grid for boot and sign-in), `glass` (translucent fill, blur, glass border for floating chrome).

## Radius scale

| Name | Value |
| --- | --- |
| `md` | 0.625rem |
| `lg` | 0.875rem |
| `xl` | 1.25rem |
| `2xl` | 1.5rem |
| `3xl` | 1.75rem (28px feature cards and the app window) |
| `float` | 1rem (floating cards and page bars) |
| `pill` | 9999px (segmented controls, composer send, user message pills) |

## Type scale

| Name | Size | Line height | Use |
| --- | --- | --- | --- |
| `xs` | 12px | 1rem | Chips, helper text |
| `meta` | 13px | 1.25rem | Summaries, metadata |
| `sm` | 14px | 1.25rem | Body in dense lists |
| `base` | 16px | 1.5rem | Reading text |
| `xl` | 20px | 1.75rem | Page titles |
| `display` | 28px | 2.25rem (-0.02em) | Empty states, hero numbers |
| `title` | 32px | 2.25rem (-0.03em) | Large page titles |
| `hero` | 48px | 3.25rem (-0.045em) | Boot, sign-in, first-run |

10 to 11px is only for badges, keycaps and counts.

Font: self-hosted Inter Variable (`@fontsource-variable/inter`, OFL-1.1) with `cv11`/`ss01`; CJK falls back to PingFang SC / Microsoft YaHei.

## Density

`<html data-density>` drives three variables. Components read them with `h-(--control-h)` and friends.

| Variable | compact (default) | comfortable |
| --- | --- | --- |
| `--control-h` | 2rem | 2.25rem |
| `--row-h` | 2.25rem | 2.75rem |
| `--gap-page` | 1.25rem | 1.75rem |

## Motion

Durations: `fast` 140 ms (press, check, chips), `base` 180 ms (morphs, cross-fades, panel width), `slow` 180 ms (large entrances). Easings: `easeSpring` for entrances, `easeSnappy` for small springs (`cubic-bezier(0.2, 0, 0, 1)`). `@pa/ui-kit` `MOTION` and `MOTION_EASE` re-export these values.

### Scenario motion table

Every row is enter-only, animates `opacity` and `transform` only (the check mark animates stroke only), plays once unless noted, and is cancelled under reduced motion. CSS-driven rows carry a `data-motion` attribute; the global rules `[data-reduce-motion] [data-motion]` (in-app preference) and `@media (prefers-reduced-motion: reduce)` set `animation: none`, so the element renders in its final state. JS-driven rows ask `prefersReducedMotion()` first.

| Scenario | Desktop | Mobile (touch, below 820 px) | Token / utility | Reduced motion |
| --- | --- | --- | --- | --- |
| Page switch | Nav click runs a View Transition: the main stage (`view-transition-name: scene-stage`) cross-fades in place, the shell stays still | `SceneStage` pushes in from the right (forward, deeper, later scene) or from the left (back, shallower, earlier scene, browser Back), 240 ms, 28 px | `withViewTransition`, `animate-page-push`, `animate-page-back`, `pageMotion()` in `app-shell/mobile-tabs.ts` | No transition and no push; the page simply appears |
| Reply arrival | A bot message that arrives after the thread was opened fades in and rises 8 px, 120 ms, once | Same | `animate-reply-in`, `data-motion="reply"`; history load never animates | Final state at once |
| Waiting for you | Amber (`warning`) chip pops 0.92 to 1 on appear, 160 ms, no loop | Same | `animate-chip-pop` inside `Badge` | Final state at once |
| Done or approved | Success status pills draw a check, stroke 320 ms | Same, plus an 8 ms haptic when `sounds` is on | `DrawCheck`, `animate-check-draw` | Check is fully drawn at once; no haptic change |
| Error | Chip is destructive tone with its text; no motion, no shake | Same | `Badge tone="destructive"` | Same |
| Press | Hover tint only; no lift | Pressed buttons, links, summaries scale to 0.97 (`scale` property, does not clobber `transform`), 120 ms | `@media (pointer: coarse)` rule in `tailwind.css` | No scale |
| Bot working | Avatar ring keeps the orbit arc and gains a slow 3.2 s halo breathe; one status line above the composer while a reply is pending | Same | `animate-halo` (`data-motion="halo"`), `animate-fade-in` on `chat-working-line` | Static ring, line appears at once |
| First load | Skeleton swaps to content; the boot splash covers the first snapshot; no whole-page animation | Same | `animate-fade-in` on late content | Content at once |
| Bottom sheet | Not used (side pane docks or overlays) | Rises from the bottom edge 260 ms, follows the finger, snaps half or full, release past 60 percent of the half height or a fast down fling closes | `BottomSheet`, `animate-sheet-in`, `settleSheet()` | No slide-in, no close transition |
| Haptics | None | `navigator.vibrate` 8 ms on send and done, coarse pointers only | `haptic()` in `sfx/synth.ts`, gated by the existing `sounds` preference | Independent of reduced motion, off by default |

## Dock and panes

The Bots page uses the generic Dock from `@pa/ui-kit` (`packages/ui-kit/src/dock/`). The model follows DSH: the main area holds one view and is never split; panes live only in the side docks.

- **Layout.** Left dock, main area, right dock. Each side is its own stack of at most 3 groups, stacked vertically. A group is a tab strip plus one active pane. Empty groups merge away. The right dock renders into the shell side pane, so `?side=` and the side-pane width handle are unchanged.
- **Defaults.** Bot thread: left `[会话]`, right `[待处理, 概览, Agent, 成果, 档案]`. Team thread: right `[成员, 编排, 队列, 可视化]`. Other panes open from the group's `+` menu.
- **Drop targets.**
  - Tab strip: insert at that position.
  - Group body: the top or bottom 25 percent splits off a new group; the centre merges into the group. A side at 3 groups offers only the centre.
  - Empty side: becomes that side's first group.
  - Main area: floats the pane as a `FloatingWindow`. Docking back returns it to the right dock.
- **Drop hints.** Hints use `bg-selected` plus `ring-ring` and a label card ("拆到下方", "并入", "松开浮出为窗口"). Motion is enter-only and is cancelled under reduced motion.
- **Keyboard.**
  - Tabs follow WAI-ARIA tabs: Left and Right move, Home and End jump.
  - Space picks a tab up, the arrow keys step through drop targets, Space drops it, and Esc cancels. Each step is announced in Chinese through the dnd-kit live region.
  - Shift+F10 or the `⋯` button opens the pane menu: move to the other side, split into a new group, float, close.
  - Alt+Shift+1–9 opens and focuses a workspace pane, opening it first if needed.
  - Mod+Alt+Z undoes the last layout change. It does not fire while typing.
- **Undo and persistence.**
  - Moves and closes show a toast with `撤销`. History is in memory only and holds 50 steps.
  - The layout is stored per scope in `prefs.docks` (`bots.bot`, `bots.team`). It contains only pane ids, group size ratios and float rectangles; side widths and collapsed state stay in the existing `paneSizes` and `paneCollapsed`. Writes are throttled to 250 ms.
  - `validateLayout` drops anything malformed. Panes that are not registered yet are hidden, not deleted.
- **Narrow screens.** Below 1180 px the right dock moves into the dialog, and below 820 px into the bottom sheet. All groups flatten into one tab strip there, and only the menu actions remain; there is no drag.
- **Registering panes.** Use `registerPane({ id, title, scopes, source, render })` from `app-shell/dock/pane-registry.ts`; it returns a disposer. A pane that manages its own scrolling sets `selfScroll`.
- **Plugin panes.**
  - Each `ui_slots` entry of an enabled, valid plugin becomes the pane `plugin:<plugin_ref>:<slot_ref>`. Unsafe characters become `_`.
  - The pane carries the `插件` badge and renders through `PluginSandboxFrame` (strict CSP, `srcDoc`, `assistant.plugin_frame.v1`).
  - Plugins contribute panes only; they never create docks. Disabling or uninstalling a plugin disposes its panes.
  - The id also works as a `?pane=` deep link.

## Internationalisation, sound and notifications

- Languages: `zh-CN` (default, key source) and `en`; preference `locale` (`zh-CN` | `en` | `system`) sets `<html lang>`. Tables are in `packages/ui-kit/src/i18n/`, parity is unit-tested.
- Synthesised sounds (`send`, `reply`, `done`, `attention`, `error`) are off by default (`sounds`), independent of reduced motion.
- Background notifications are off by default (`notifications`); permission is requested only from the settings toggle.
