## REMOVED Requirements

### Requirement: Four scenes plus settings
**Reason**: Superseded by ADR 0009 `5+1` convergence (`inbox / bots / agents / connectors / assets + system`) and `4+1` mobile bottom dock (`inbox / bots / agents / assets + nodes`).
**Migration**: Route `/dispatch` and `/workbench` consumers to `/inbox`, merge `automation` into `agents`, and expose `connectors` as the fourth primary rail item.

### Requirement: Sub-scenes light their parent
**Reason**: Legacy `/market` (`market-crumb`) parent highlight rule is replaced by `5+1` sub-scene rules (`/teams` under `nav-bots` without `/fleet`/`/machines`, `/automation` under `nav-agents`, `/stats` under `nav-system`).
**Migration**: Update `scenes.ts` `also` arrays and parent highlight assertions to `5+1` targets.

### Requirement: Old and new addresses both resolve
**Reason**: Legacy `#/work -> #/quests` and `#/stage` routing rules are superseded by `5+1` compatibility redirects in `App.tsx`.
**Migration**: Redirect `index`, `*`, `/workbench`, `/dispatch`, `/today`, and `/approvals` to `/inbox`, `/automation` to `/agents?view=automation`, and `/runs/:ref` to `/agents?run=:ref`.

### Requirement: Frozen stage collapsed on today
**Reason**: Legacy `/dispatch` daily-loop stage is replaced by `/inbox` unified triage and `/agents` execution lanes.
**Migration**: Remove internal references to `#/dispatch` and `/workbench`; render active triage directly at `/inbox`.

## ADDED Requirements

### Requirement: Five-plus-one desktop navigation and Herdr mode switcher SHALL converge to inbox and agents
`apps/web/src/app-shell/scenes.ts` MUST declare five `rail: 'main'` items (`inbox`, `bots`, `agents`, `connectors`, `assets`) and one `rail: 'foot'` item (`system`, `also: ['/stats']`), keeping `fleet` as `rail: 'none'`. `bots.also` MUST include `['/teams']` only (omitting `/fleet` and `/machines`), and `agents.also` MUST include `['/automation']`. Switching `ShellSidebar.tsx` from `herdr` mode back to `lares` mode and activating `Hotbar.tsx` `inbox` MUST navigate to `/inbox`.

#### Scenario: Desktop 5+1 rail order and Herdr mode return
- **WHEN** the desktop sidebar renders at 1440px width
- **THEN** `nav-inbox`, `nav-bots`, `nav-agents`, `nav-connectors`, `nav-assets` appear in primary order and `nav-system` in footer
- **AND** switching `ShellSidebar` from `herdr` (`/fleet`) back to `lares` navigates to `/inbox`

#### Scenario: Sub-scenes highlight their 5+1 parent without leaking fleet
- **WHEN** the user visits `#/teams` or `#/automation`
- **THEN** `nav-bots` is current for `#/teams` and `nav-agents` is current for `#/automation`
- **AND** visiting `#/fleet` or `#/machines` SHALL NOT highlight `nav-bots`

### Requirement: Compatibility redirects SHALL resolve legacy routes to /inbox and /agents
During Wave 15B transition, `apps/web/src/App.tsx` SHALL redirect root `index`, `*` fallback, `/workbench`, `/dispatch`, `/today`, and `/approvals` to `/inbox`, redirect `/automation` to `/agents?view=automation`, and redirect `/runs/:ref` to `/agents?run=:ref`.

#### Scenario: Legacy workbench, dispatch, and run deep links resolve cleanly
- **WHEN** a user opens `#/`, `#/workbench`, or `#/dispatch`
- **THEN** the router navigates to `#/inbox`
- **WHEN** a user opens `#/runs/run_123`
- **THEN** the router navigates to `#/agents?run=run_123`

### Requirement: Mobile companion dock SHALL provide four primary tabs plus nodes drawer
`apps/web/src/app-shell/mobile-tabs.ts` MUST define `PRIMARY_TAB_KEYS = ['inbox', 'bots', 'agents', 'assets'] as const` and `MOBILE_DOCK_ORDER = ['inbox', 'bots', 'agents', 'assets', 'nodes'] as const` so `splitTabs().primary` renders four valid tabs and routes `needsYou` badges to `inbox`.

#### Scenario: Mobile 4+1 dock renders all four primary tabs
- **WHEN** the mobile shell renders at 390px width
- **THEN** `splitTabs().primary` contains `inbox`, `bots`, `agents`, and `assets` in order, and `nodes` hosts `connectors`, `system`, `fleet`, and `stats`

### Requirement: Dead legacy artifacts SHALL be physically removed
Dead directory `apps/web/src/components/apparatus/` (5 tracked files) and its test `apparatus-stage.test.tsx`, stale `GlobalBotDock` comment in `HostManagementView.tsx:179`, and untracked residue `packages/bff-client/` MUST be removed.

#### Scenario: Dead components and bff-client directory are absent
- **WHEN** Wave 15A-1 completes
- **THEN** `apps/web/src/components/apparatus/` and `packages/bff-client/` no longer exist and `GlobalBotDock` has zero references in `apps/web/src`

### Requirement: Internal modules and PWA assets SHALL eliminate stale route links
Web source modules, PWA assets, and helper libraries outside `apps/web/src/App.tsx` MUST NOT link to retired `/workbench`, `/dispatch`, `/market`, `/media`, `/quests?tab=decide`, or `/runs/:ref` routes, redirecting users directly to canonical `5+1` routes (`/inbox`, `/bots?view=manage`, `/agents`, `/agents?run=...`, `/assets?lens=gallery`).

#### Scenario: Shell, PWA, and notification helpers target canonical routes
- **WHEN** `manifest.webmanifest`, `sw.js`, `auth-client.ts`, `GuidePage.tsx`, `PageHost.tsx`, `NeedsYouStrip.tsx`, `RunReplayView.tsx`, `notify-center.ts`, `notify.ts`, `hotbar-actions.ts`, `side-pane.ts`, `thread-attention.ts`, and `event-cues.ts` construct navigation links
- **THEN** all `/workbench`, `/dispatch`, `/quests?tab=decide`, and `/runs/:ref` targets resolve to `/inbox`, `/agents`, or `/agents?run=...`

#### Scenario: Bot, audit, and asset pages eliminate market, media, and run links
- **WHEN** `BotProfilePage.tsx`, `ThreadMoreMenu.tsx`, `BotDialogs.tsx`, `BotManagement.tsx`, `BotsPage.tsx`, `MarketSummonDrawer.tsx`, `DecideCards.tsx`, `AssetHubPanel.tsx`, `asset-actions.ts`, `OutcomeReportPanel.tsx`, and `bots-route.ts` render internal links
- **THEN** `/market` targets `/bots?view=manage` or `/assets`, `/media` targets `/assets?lens=gallery`, and `/runs/:ref` targets `/agents?run=...`

#### Scenario: Zero stale internal route references outside App.tsx redirects
- **WHEN** static grep scans `apps/web/src` and `apps/web/public` excluding `apps/web/src/App.tsx`
- **THEN** zero references to `/workbench`, `/dispatch`, `/market`, `/media`, `/quests?tab=decide`, or `/runs/` internal route concatenation remain
