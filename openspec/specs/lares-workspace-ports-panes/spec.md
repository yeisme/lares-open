# lares-workspace-ports-panes Specification

## Purpose
Define the behavioral contract and invariants for lares workspace ports panes in Lares, covering lares-node SHALL provide safe read-only workspace inspection and multiplexed tunneling without listening sockets; Hub SHALL support origin-isolated Web preview, path proxy fallback, and raw TCP WebSocket forwarding; MyGo desktop host SHALL manage local loopback port bindings safely; Bots and Fleet workspace SHALL provide composable split panes without a VS Code IDE shell.
## Requirements
### Requirement: lares-node SHALL provide safe read-only workspace inspection and multiplexed tunneling without listening sockets
`lares-node` SHALL expose `fs.roots`, `fs.list`, `fs.search`, `fs.read`, `git.diff`, `ports.list`, and multiplexed `tunnel.*` methods exclusively over `lares.node.v1` stdio NDJSON without opening any TCP or UDP listening socket.

#### Scenario: Sensitive file read is blocked
- **WHEN** a client requests `fs.read` on `.env`, `.ssh/id_ed25519`, or a symlink escaping the approved root
- **THEN** `lares-node` SHALL reject the read with `sensitive_blocked` or `invalid_argument` and SHALL return no file contents

#### Scenario: Tunnel connects only to allowed loopback targets
- **WHEN** `tunnel.open` targets `127.0.0.1` or `::1` without override
- **THEN** `lares-node` SHALL open the stream and enforce priority scheduling so control and terminal frames are not starved by bulk tunnel traffic
- **AND** non-loopback targets outside `LARES_NODE_TUNNEL_ALLOW_HOSTS` SHALL be rejected

### Requirement: Hub SHALL support origin-isolated Web preview, path proxy fallback, and raw TCP WebSocket forwarding
The Hub SHALL persist port forwards in `fleet_docs`, issue single-use short-lived forward tickets, isolate Web preview cookies on a distinct origin (`preview_origin`), strip Hub session credentials on `path_proxy`, and bridge raw TCP over `/v1/fleet/forwards/:ref/tcp` for desktop and CLI local bindings.

#### Scenario: Origin-isolated preview does not leak Hub session cookies
- **WHEN** a user opens an active `preview_origin` forward with a valid single-use ticket
- **THEN** the preview listener SHALL exchange the ticket for a preview-scoped cookie on the preview origin only
- **AND** upstream requests SHALL NOT receive Hub `pa_session` or authorization headers

### Requirement: MyGo desktop host SHALL manage local loopback port bindings safely
The MyGo desktop host SHALL bind `127.0.0.1:<local_port>` listeners on user request, bridge connections to the Hub `/tcp` WebSocket with device authentication, and tear down active listeners on device lock, server switch, or forward removal.

#### Scenario: Device lock closes local port listeners
- **WHEN** the desktop session locks or the forward stops
- **THEN** `PortBridge` SHALL close the corresponding `127.0.0.1` listener immediately

### Requirement: Bots and Fleet workspace SHALL provide composable split panes without a VS Code IDE shell
The Web client SHALL allow users to open multi-column `SplitPane` workspace decks in `#/bots` and `#/fleet` with terminal, remote file browser (`⌘P` quick open, `CodeView`, prompt quote, and `vscode://` handoff), live git diff review, port forward management, and embedded service preview panes without embedding Monaco or xterm.

#### Scenario: User previews a forwarded service and opens a remote file in local VS Code
- **WHEN** a user selects a running thread or Bot workspace, forwards a discovered listening port, and clicks "在本地 VS Code 打开" on a file
- **THEN** the workspace SHALL render the service preview in an isolated pane and launch the `vscode://` URI matching the machine's local or `ssh_target` configuration

