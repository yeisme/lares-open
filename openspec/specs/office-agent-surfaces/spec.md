# office-agent-surfaces Specification

## Purpose
Define the behavioral contract and invariants for office agent surfaces in Lares, covering Shared contracts and client-core SHALL fail-closed normalize native harness, Memory, Prompt Apps, Plugins, Pairing, Realtime, and Office Canvas models; Web workbench SHALL provide Alma-grade triage, Herdr chat/PTY flip, Office Canvas, Prompt Apps, editable Memory, realtime voice bar, and CSP-isolated plugin slots; MyGo native desktop host, paired mobile companion, and DSH bridge plugin SHALL compose contracts without duplicating backend state.
## Requirements
### Requirement: Shared contracts and client-core SHALL fail-closed normalize native harness, Memory, Prompt Apps, Plugins, Pairing, Realtime, and Office Canvas models
`@pa/contracts` and `@pa/client-core` SHALL validate and normalize `rt_pa_native`, `assistant.memory.v1`, `assistant.prompt_app.v1`, `assistant.plugin.v1`, `assistant.pairing.v1`, `assistant.realtime.v1`, and interactive artifact payloads fail-closed, redacting `private` previews while `device_locked` is true and never persisting sensitive drafts, memories, or tokens in `localStorage`.

#### Scenario: Unknown plugin or connector enum falls back conservatively
- **WHEN** the control plane returns an unrecognized plugin state, permission tier, or runtime kind
- **THEN** `@pa/contracts` SHALL normalize it to `unknown` or `unsupported` with write actions disabled

#### Scenario: Device lock redacts private memories and artifacts
- **WHEN** the client enters `device_locked` state
- **THEN** `private` memories, transcripts, and Office Canvas previews SHALL immediately render `redacted_preview` placeholders

### Requirement: Web workbench SHALL provide Alma-grade triage, Herdr chat/PTY flip, Office Canvas, Prompt Apps, editable Memory, realtime voice bar, and CSP-isolated plugin slots
`apps/web` SHALL surface `Needs You` items first, toggle Herdr panes between structured conversation transcripts (with tappable multi-choice question buttons) and live terminal views, render split-screen sandboxed Office Canvas/Artifacts, manage Prompt Apps and editable Memories (including per-thread Incognito toggle), provide a cloud realtime voice bar with barge-in interruption, and isolate custom plugin UI inside `sandbox="allow-scripts"` iframes without `allow-same-origin`.

#### Scenario: Tapping a structured agent question option submits an answer
- **WHEN** an active Herdr or native Bot session presents structured question options and the user clicks an option button
- **THEN** the client SHALL submit the selected answer idempotently to the session thread without requiring raw terminal input

#### Scenario: Plugin UI iframe cannot access parent storage or origin
- **WHEN** a plugin contributes a custom panel rendered in the workbench
- **THEN** the iframe SHALL mount with `sandbox="allow-scripts"` and strict CSP, communicating exclusively via validated `postMessage` messages

### Requirement: MyGo native desktop host, paired mobile companion, and DSH bridge plugin SHALL compose contracts without duplicating backend state
`client/personal-assistant/desktop/` SHALL build with `CGO_ENABLED=0` on `mygo v0.6.3`, manage the local daemon lifecycle, enforce main-frame caller origin guards, serve local selections through opaque `pa-local://` loopback refs, and sync OS lock-screen events; `apps/mobile` SHALL pair via LAN or E2EE relay; and `packages/dsh-plugin` SHALL register official DSH `0.2.x` global/companion slots and `/api/pa-bridge/rpc` fetch routes cleanly.

#### Scenario: Untrusted frame call to MyGo native bridge is rejected
- **WHEN** a non-main frame or untrusted origin invokes a MyGo bound method
- **THEN** the Go host guard SHALL reject the call before opening any OS dialog or accessing local media

#### Scenario: DSH plugin hot-reload disposes styles and slots cleanly
- **WHEN** `@yeisme/dsh-personal-assistant` is reloaded or disabled in a DSH profile
- **THEN** all `ctx.effect` disposers SHALL remove injected styles and registered slots without duplicate sidebar entries or unhandled HTTP 400 errors

