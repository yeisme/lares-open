## ADDED Requirements

### Requirement: lares-node Herdr attach SHALL invoke herdr agent attach CLI contract
`node/internal/herdr/attach_unix.go` `AttachHerdrPTY` MUST execute `herdr agent attach <target>` (appending `--takeover` only when requested) instead of `attach --pane <paneID>`, maintaining zero listening ports (`serve --stdio` NDJSON only) and isolating cleanup to the attach child process. `node/internal/server/raw_stream_test.go` MUST verify the exact CLI arguments without a fake `--pane` Python stub.

#### Scenario: Raw attach spawns herdr agent attach with optional takeover
- **WHEN** `AttachHerdrPTY` starts an ephemeral PTY attach session for target `agent_target_01`
- **THEN** it invokes `<herdr_bin> agent attach agent_target_01` (with `--takeover` when requested)
- **AND** closing `AttachSession` terminates only the attach child process without killing the underlying Herdr session

### Requirement: Executor Resize SHALL separate pane layout from raw PTY TIOCSWINSZ
`node/internal/herdr/herdr.go` `Executor.Resize(ctx, terminalID, cols, rows)` MUST NOT invoke `herdr pane.resize` with `cols`/`rows`; it MUST return `proto.CodeUnsupported` on non-raw mirror panes so exact dimension sync (`SIGWINCH` via `TIOCSWINSZ`) routes through `pty_mode="raw"` (`executor.Native`).

#### Scenario: Resize on non-raw Herdr pane fails closed with CodeUnsupported
- **WHEN** `Executor.Resize(ctx, terminalID, 120, 40)` is called on `node/internal/herdr/herdr.go`
- **THEN** no `pane.resize` RPC carrying `cols`/`rows` is sent and the call returns `proto.CodeUnsupported`

### Requirement: lares-node gitx capabilities SHALL be gated behind optional dev_host_git capability
`node/internal/server/server.go` MUST NOT unconditionally advertise `"worktree"`, `"git.bundle"`, and `"git.diff"` in default capabilities; those capabilities MUST be emitted only when optional `dev_host_git` is enabled, keeping general non-Git agent execution functional.

#### Scenario: Node capability handshake omits gitx methods when dev_host_git is disabled
- **WHEN** `lares-node` performs capability handshake with `dev_host_git` disabled
- **THEN** `"telemetry"`, `"agents"`, `"terminal.mirror"`, and `"terminal.raw"` are advertised while `"worktree"`, `"git.bundle"`, and `"git.diff"` are omitted

### Requirement: FleetHerdrCoreClient SHALL persist terminal bindings in DB
`server/src/runtime/fleet-herdr-client.ts` MUST persist `labelsByTerminal`, `parentByTerminal`, and `templateByTerminal` across restarts via Lares DB (`assistant_herdr_bindings` or `FleetStore` `fleet_docs` `kind: 'herdr_binding'`).

#### Scenario: Terminal bindings survive server restart via FleetHerdrCoreClient
- **WHEN** `FleetHerdrCoreClient.spawnTerminal` or `setLabels` persists bindings and the server restarts
- **THEN** `FleetHerdrCoreClient` hydrates those bindings from persistent storage on startup

### Requirement: Control plane SHALL remove SocketHerdrCoreClient and HerdrWorkspaceSync polling
`server/src/main.ts` MUST instantiate `FleetHerdrCoreClient`, remove `startHerdrWorkspaceSync` polling, and route `AcpHerdrMirror` via `FleetHub` projections. `SocketHerdrCoreClient` MUST be removed from `main.ts`, `core.ts`, and `herdr-core.ts`, while `herdr-workspace.ts` keeps read-only helpers (`diagnoseLocalHub`, `probeLocalHerdr`, `resolveHerdrWorkspaceSocket`, `HERDR_ALLOWED_KEYS`) for `onboarding/routes.ts` and `office-bridge.ts`.

#### Scenario: SocketHerdrCoreClient and sync polling are removed without breaking onboarding diagnostics
- **WHEN** static inspection scans `server/src/main.ts` and `server/src/core.ts`
- **THEN** `SocketHerdrCoreClient` and `startHerdrWorkspaceSync` have zero references while `onboarding/routes.ts` and `office-bridge.ts` still compile

### Requirement: Go test and build verification SHALL enforce CGO_ENABLED=0 and forbid -race
All Go verification commands in `node/` and `desktop/` MUST execute `CGO_ENABLED=0 go test -count=1 ./...` and `go vet ./...` and MUST NEVER invoke `go test -race`, overriding any external skill guidance.

#### Scenario: Go validation runs without race detector
- **WHEN** Wave 15A or Wave 15B Go tests run in `node/` and `desktop/`
- **THEN** `CGO_ENABLED=0 go test -count=1 ./...` passes with zero `-race` flags
