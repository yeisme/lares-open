# office-agent-backend Specification

## Purpose
Define the behavioral contract and invariants for office agent backend in Lares, covering Control plane SHALL provide dual-mode PGlite and PostgreSQL persistence and default to rt_pa_native without Hermes readiness blocking; Control plane SHALL host first-party office connectors, Chrome Relay, ecosystem delegators, Memory, Prompt Apps, and tooling.v1 without @oomol-lab/open-connector; Control plane SHALL isolate assistant.plugin.v1 code plugins in Bun Workers and issue cloud realtime multimodal session tickets.
## Requirements
### Requirement: Control plane SHALL provide dual-mode PGlite and PostgreSQL persistence and default to rt_pa_native without Hermes readiness blocking
The control plane SHALL support `PA_PERSISTENCE=pglite` (default standalone mode) and `PA_PERSISTENCE=postgres` using one Drizzle schema, expose `rt_pa_native` (embedding `@earendil-works/pi-coding-agent`) as the default chat and task runtime, report `/readyz` as `ready` without `HERMES_API_KEY`, and provide `pa migrate --from hermes|openclaw` for idempotent configuration and archive migration.

#### Scenario: Standalone startup with PGlite and no Hermes key
- **WHEN** the server starts with `PA_PERSISTENCE=pglite` and unset `HERMES_API_KEY`
- **THEN** `GET /readyz` SHALL return HTTP 200 with `status: "ready"` and `rt_pa_native` in `ready` state
- **AND** creating a Bot chat turn SHALL stream steps and replies persisted in PGlite

#### Scenario: Tier 2 tool call inside rt_pa_native pauses for user approval
- **WHEN** `rt_pa_native` invokes an outbound office write tool classified as Tier 2
- **THEN** the Run SHALL transition to `waiting_approval` and emit an `Approval` bound to `(revision, payload_digest)`
- **AND** the external write SHALL execute only after valid user confirmation

### Requirement: Control plane SHALL host first-party office connectors, Chrome Relay, ecosystem delegators, Memory, Prompt Apps, and tooling.v1 without @oomol-lab/open-connector
The control plane MUST NOT depend on `@oomol-lab/open-connector` and SHALL implement native office connector frameworks (Feishu WS/Card, WeCom/DingTalk Stream, Slack, Mail/Calendar, signed Webhook, Chrome Browser Relay), `assistant.tooling.v1` endpoints (`/v1/stats/rollup`, `/v1/skills*`, `/v1/mcp-servers*`, `/v1/bots/{ref}/tools*`, `/v1/connector-frameworks`, `/v1/connectors*`), `/v1/memories*` (with Incognito bypass), `/v1/prompt-apps*`, and typed Yeisme ecosystem delegators.

#### Scenario: Feishu inbound message creates todo or routes to Bot thread
- **WHEN** a connected Feishu WebSocket channel receives a message prefixed with `待办：` or addressed to a Bot
- **THEN** the connector host SHALL idempotently create an `assistant.todo.v1` item or append to the mapped thread and record `messages_in` telemetry

#### Scenario: Incognito thread skips memory retrieval and extraction
- **WHEN** a thread has `incognito: true` enabled during a conversation turn
- **THEN** `rt_pa_native` MUST NOT retrieve memories into context and MUST NOT extract or save new `assistant.memory.v1` entries

### Requirement: Control plane SHALL isolate assistant.plugin.v1 code plugins in Bun Workers and issue cloud realtime multimodal session tickets
The control plane SHALL execute Tier 2 `assistant.plugin.v1` packages inside isolated Bun Workers with manifest permission enforcement, SHA-256 integrity checks, `credential_ref` host proxy, and 5000ms hook timeouts, and SHALL expose `POST /v1/realtime/sessions`, `POST /v1/multimodal/vision-extract`, and E2EE mobile pairing endpoints without persisting raw audio or plaintext secrets.

#### Scenario: Worker plugin timeout does not fail active chat or run
- **WHEN** an installed plugin's `chat.message.willSend` hook hangs past the configured timeout
- **THEN** the Plugin Host SHALL abort the hook, transition the plugin to `faulted`, write an `AuditEntry`, and proceed with normal control-plane policy evaluation

