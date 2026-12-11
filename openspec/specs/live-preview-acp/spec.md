# live-preview-acp Specification

## Purpose
Define the behavioral contract and invariants for live preview acp in Lares, covering herdr sockets SHALL be resolved per protocol; Live herdr panes SHALL be projected with bounded reconnect; Pane keys SHALL be allowlisted; The LAN dev preview SHALL pass the fleet origin check.
## Requirements
### Requirement: herdr sockets SHALL be resolved per protocol
The control plane SHALL resolve the herdr-core (`hc`) socket and the herdr workspace manager socket independently, and SHALL NOT use a pane-inherited `HERDR_SOCKET_PATH` for the hc client unless `HERDR_PROTOCOL=legacy`.

#### Scenario: Backend started inside a herdr pane
- **WHEN** `HERDR_SOCKET_PATH` points at the workspace manager socket and the hc socket exists under `$XDG_RUNTIME_DIR/herdr-core/`
- **THEN** the hc client SHALL use the hc socket and the workspace client SHALL use the inherited socket

### Requirement: Live herdr panes SHALL be projected with bounded reconnect
With `PA_RUNTIME_HERDR_LIVE=1` the control plane SHALL project the owner's herdr workspace agent panes, SHALL remove panes that disappear, and on socket failure SHALL mark existing panes disconnected and retry with capped backoff.

#### Scenario: Socket goes away
- **WHEN** the workspace socket stops answering
- **THEN** projected panes SHALL become `disconnected` rather than deleted, and sync SHALL retry no more often than the backoff schedule

### Requirement: Pane keys SHALL be allowlisted
Pane key requests SHALL only forward esc, ctrl+c, tab, arrow keys and enter to herdr, SHALL reject other keys with `invalid_argument`, and SHALL refuse while the device is locked.

#### Scenario: Disallowed key
- **WHEN** a client posts key `ctrl_d` for a live herdr pane
- **THEN** the response SHALL be 400 and herdr SHALL NOT receive any keys

### Requirement: The LAN dev preview SHALL pass the fleet origin check
Allowlisted origins SHALL be compared after `URL.origin` normalization, and the dev proxy SHALL forward the browser Host as `X-Forwarded-Host` so a preview opened on a LAN address is same-host.

#### Scenario: Preview opened on a LAN IP
- **WHEN** the browser at `http://<lan-ip>:4238` requests a fleet terminal ticket through the dev proxy
- **THEN** the ticket SHALL be issued, while an unrelated origin SHALL still get `origin_forbidden`

### Requirement: Terminal failures SHALL be visible and not loop
The fleet terminal view SHALL show the server-provided failure reason and SHALL stop reconnecting on authorization, origin, not-found and feature-disabled failures.

#### Scenario: Origin rejected
- **WHEN** the ticket request fails with 403 `origin_forbidden`
- **THEN** the terminal SHALL show the reason and SHALL NOT schedule another reconnect

### Requirement: ACP updates SHALL become bounded run steps
ACP `tool_call`, `tool_call_update`, `plan` and `agent_thought_chunk` updates SHALL be recorded as run steps with truncated, secret-stripped detail, diffs and plan entries; unknown or malformed updates SHALL be ignored and SHALL NOT complete a turn.

#### Scenario: Turn ends with a running tool
- **WHEN** an ACP turn finishes while a tool step never reached a terminal status
- **THEN** that step SHALL be closed as `unknown`

### Requirement: Provider rejections SHALL be reported as definite
When an ACP prompt fails with a provider billing, authentication or rate-limit error, the turn SHALL be reported as rejected with a human-readable cause instead of an unknown outcome.

#### Scenario: Account out of balance
- **WHEN** dsh answers a prompt with "Insufficient Balance"
- **THEN** the chat SHALL show that the model account has insufficient balance and the delivery SHALL NOT be `unknown`

### Requirement: Connector presets SHALL stay fail-closed in live mode
Mock connector presets without a server driver SHALL render as 未接入 when the client is in live mode.

#### Scenario: Live mode catalog
- **WHEN** the client runs against a live control plane
- **THEN** a preset such as Notion that the server does not provide SHALL NOT appear connected

### Requirement: ACP thread herdr mirror
When `PA_ACP_HERDR_MIRROR=1` and the herdr workspace is connected, the system SHALL show each ACP thread in a read-only herdr tab inside a dedicated `lares 镜像` workspace, without taking focus, and mirror failures SHALL NOT change the turn outcome.

#### Scenario: first turn opens one tab
- **WHEN** an ACP thread runs its first turn with the mirror enabled
- **THEN** its secret-stripped transcript is appended to a per-thread file and one unfocused tab tails that file

#### Scenario: restart does not duplicate tabs
- **WHEN** the server restarts and the same thread runs another turn
- **THEN** the existing tab with the same label is reused and no new tab is created

### Requirement: Interactive mirror input
When mirror input is enabled, a bot thread's mirror tab SHALL accept typed lines and deliver each line as a normal message to the same bot through the queued bot-message path. The input endpoint SHALL accept only loopback requests carrying a valid per-thread token, and the token SHALL NOT appear in the tab command.

#### Scenario: typed line becomes a bot message
- **WHEN** a line is entered in the `⌨` mirror tab of `bot:<ref>`
- **THEN** `POST /v1/acp-mirror/input` with that thread's token returns 202 and the message is queued on `<ref>` like a web message

#### Scenario: invalid token or remote caller
- **WHEN** the token is unknown, or the request does not come from loopback
- **THEN** the endpoint returns 401 or 403 and nothing is delivered

#### Scenario: token survives restart
- **WHEN** the server restarts
- **THEN** tokens are reloaded from their 0600 files, so the open tab keeps working, and only hashes are held in memory

#### Scenario: team threads stay read-only
- **WHEN** a team thread is mirrored
- **THEN** no token is issued and the tab only follows the transcript

