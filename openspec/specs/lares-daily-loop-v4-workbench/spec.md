# lares-daily-loop-v4-workbench Specification

## Purpose
Define the behavioral contract and invariants for lares daily loop v4 workbench in Lares, covering Unified monorepo server SHALL preserve modular HTTP/CLI split, fleet preview isolation, and durable plugin state; Web shell SHALL enforce a 4+1 primary navigation architecture and quiet top-bar hierarchy; Daily loop surfaces SHALL connect proactive drafts, memory provenance review, composer context bar, and one-click skillify; Bots workspace SHALL mount adaptive v4 pane decks, multimodal compare-3 jobs, crew anchor gates, and strict sandbox isolation.
## Requirements
### Requirement: Unified monorepo server SHALL preserve modular HTTP/CLI split, fleet preview isolation, and durable plugin state
The `agent/lares/server` package SHALL serve HTTP routes via modular `http/server.ts` and `http/responses.ts`, expose bridged CLI catalog actions alongside `fleet` subcommands, and persist `PluginHost` registration state and revisions across `PGlite` and `PostgreSQL` restarts.

#### Scenario: Plugin enablement and revision survive database restart
- **WHEN** an owner installs a plugin, enables it, and restarts the control plane against the same `PGlite` database
- **THEN** `GET /v1/plugins` SHALL return the plugin in `enabled` state with its incremented `revision` and SHALL reject stale `expected_revision` mutations with `409 revision_conflict`

#### Scenario: Steward overview reports explicit live-model readiness
- **WHEN** an owner queries `GET /v1/steward` before and after completing live model verification
- **THEN** the response SHALL include `live_ready`, `last_verified_at`, and `budget_remaining_tokens` without coercing unknown usage into `0`

### Requirement: Web shell SHALL enforce a 4+1 primary navigation architecture and quiet top-bar hierarchy
The Web client SHALL render exactly four main navigation items (`今天`, `Bots`, `工作`, `资料`) plus one footer item (`设置`), unify task views and decision/goal tabs within the `工作` experience while keeping legacy `#/tasks`, `#/work`, and `#/agents` deep links functional, and maintain full `zh-CN` / `en` i18n parity with zero bare CSS selectors or hardcoded hex colors.

#### Scenario: Primary rail matches 4+1 contract and preserves deep links
- **WHEN** a user opens the workbench at `1440x900` or `390x844` and navigates to `#/tasks?scope=smart:all` or `#/agents`
- **THEN** the visible rail items SHALL strictly equal `nav-dispatch`, `nav-bots`, `nav-quests`, `nav-assets`, and `nav-system`
- **AND** task database views and agent queue controls SHALL render without broken links or unwrapped locale keys

### Requirement: Daily loop surfaces SHALL connect proactive drafts, memory provenance review, composer context bar, and one-click skillify
The workbench SHALL allow users to triage proactive drafts on `今天`, inspect and edit referenced memories inline from `Bots` replies, view model/budget/worktree context beneath the composer, and extract declarative skills from succeeded runs via `POST /v1/playbooks/skillify`.

#### Scenario: Succeeded run is distilled into a declarative skill
- **WHEN** a user triggers Skillify on a succeeded run with an `Idempotency-Key`
- **THEN** the client SHALL display the extracted SOP/PromptApp/TasteRule summary and persist it idempotently

### Requirement: Bots workspace SHALL mount adaptive v4 pane decks, multimodal compare-3 jobs, crew anchor gates, and strict sandbox isolation
The `#/bots` workspace SHALL render `AmbientHud` (keeping `null` credits distinct from `0`), switch recommended panes (`bot_profile_compact`, `storyboard_cast`, `script_outline_diff`, `live_webapp_sandbox`), gate batch crew rendering until lead character anchors are frozen (`409 character_anchor_unfrozen`), support 3-candidate image adoption and commerce quote confirmation, and restrict `unknown` media jobs to single-step `reconcile`.

#### Scenario: Unfrozen lead character anchor blocks batch render and sandbox omits allow-same-origin
- **WHEN** a user attempts batch rendering in `storyboard_cast` before freezing lead anchors or opens a `live_webapp_sandbox` pane
- **THEN** the UI SHALL surface the anchor-freeze requirement on `409 character_anchor_unfrozen` and render the sandbox iframe with `sandbox="allow-scripts"` and without `allow-same-origin`

