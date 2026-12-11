## ADDED Requirements

### Requirement: Three-layer composer architecture SHALL govern CenteredAgentBar
`CenteredAgentBar.tsx` MUST replace its raw `<textarea>` (`CenteredAgentBar.tsx:1106`) and non-portal dropdowns with `<PromptComposer layoutVariant="floating" />` backed by `apps/web/src/components/composer/useComposerSession.ts`, without introducing any banned heavy editor or state libraries.

#### Scenario: CenteredAgentBar uses floating PromptComposer with Portal picker
- **WHEN** the user opens the global floating bar outside `/bots*` and `/teams*` and types `/` or `@`
- **THEN** `CenteredAgentBar` renders `PromptComposer` with `layoutVariant="floating"` and a `document.body`-portaled `PickerLayer` via `useComposerSession`

### Requirement: ThreadChatView SHALL migrate off legacy ui-kit Composer
`ThreadChatView.tsx` (`ThreadChatView.tsx:535`) MUST migrate off legacy `Composer` (`packages/ui-kit/src/bots.tsx:431`) onto `ThreadComposer` (`compact`) or `PromptComposer` + `useComposerSession.ts`, and legacy `Composer` MUST be marked `@deprecated` (or removed once `mobile-390-audit.test.tsx` migrates).

#### Scenario: ThreadChatView renders unified PromptComposer shell
- **WHEN** `ThreadChatView` renders a thread input in `/fleet`
- **THEN** it mounts `ThreadComposer` or `PromptComposer` with `/` and `@` picker support instead of `packages/ui-kit/src/bots.tsx:431`

### Requirement: Fail-closed slash barrier and guard dialogs SHALL apply identically on floating surface
`CenteredAgentBar` MUST enforce `resolveSlashInput` fail-closed blocking so slash inputs are NEVER sent via `sendChat` as plain text. When execution returns `needs_confirmation`, it MUST open a shared `<ConfirmDialog>`; when it returns `unknown`, it MUST clear the draft and surface a `runReconcile` action without blind retry.

#### Scenario: Dangerous command confirmation and unknown reconciliation in CenteredAgentBar
- **WHEN** a command submitted from `CenteredAgentBar` returns `needs_confirmation`
- **THEN** a shared `@pa/ui-kit` `<ConfirmDialog>` opens in place for confirmation
- **WHEN** a command returns `unknown`
- **THEN** the draft clears and `runReconcile` is presented without auto-retrying the write

### Requirement: ComposerEngineCapsule and EngineAdvancedSettingsDialog SHALL replace dual model pickers
`EngineModelConfigPopover` and `RuntimeModelPicker` (`apps/web/src/components/composer-toolbar/pickers.tsx:30-82`) MUST converge into a two-level UX: a primary `ComposerEngineCapsule` selecting runtime engine, send mode, and autonomy tier (`ApprovalLevelPicker`), and a secondary `EngineAdvancedSettingsDialog` managing Pi, ACP login, and JEV policy via `RuntimeConfigTransport`.

#### Scenario: Engine capsule and advanced settings dialog separate daily vs advanced controls
- **WHEN** the user opens the composer runtime capsule
- **THEN** `ComposerEngineCapsule` displays engine, send mode, and autonomy tier, and opens `EngineAdvancedSettingsDialog` for Pi/ACP/JEV configuration backed by `RuntimeConfigTransport`
