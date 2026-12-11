# Capability: desktop-first-run

## ADDED Requirements

### Requirement: Persisted, switchable server choice
The desktop host SHALL persist the choice as `server.json` in userData and SHALL route the same-origin API proxy to the chosen origin at runtime without a restart. A `PA_API_ORIGIN` environment value SHALL take precedence over the saved file and SHALL mark the choice as locked, in which case `SetServerChoice` SHALL fail with `locked`.

#### Scenario: Env wins
- **WHEN** `PA_API_ORIGIN` is set and `server.json` names a different origin
- **THEN** `GetServerChoice` SHALL report the env origin with `locked` true

### Requirement: Remote origin validation and probe
A remote origin SHALL use `https://` with no credentials, path, query or fragment; plain `http://` SHALL be allowed only for loopback hosts. Before saving, the host SHALL `GET <origin>/v1/auth/session` with a short timeout and redirects refused, and SHALL return `invalid_origin`, `unreachable` or `not_personal_assistant` without persisting or switching on failure.

#### Scenario: Not a Personal Assistant server
- **WHEN** the origin answers with a non-JSON or non-session body
- **THEN** the result SHALL be `not_personal_assistant` and `server.json` SHALL be unchanged

### Requirement: Gated bindings
`GetServerChoice` and `SetServerChoice` SHALL reject calls from untrusted pages.

#### Scenario: Untrusted caller
- **WHEN** the caller context is not an allowed app page
- **THEN** both methods SHALL return `forbidden`

### Requirement: First-run page before sign-in
On the desktop host with `configured` false and `locked` false, the web app SHALL show a first-run page offering 在这台电脑上运行 and 连接我的服务器 (URL field with inline validation and plain-Chinese errors) before the sign-in gate, then hand off to the existing sign-in flow. In a normal browser the page SHALL never appear.

#### Scenario: Browser unchanged
- **WHEN** `globalThis.mygo` is absent
- **THEN** the app SHALL render its children without calling any native method

### Requirement: Change server later
The system devices section SHALL offer 更换服务器 only on the desktop host and only when the choice is not locked.

#### Scenario: Locked
- **WHEN** `GetServerChoice` reports `locked` true
- **THEN** no change entry SHALL be rendered
