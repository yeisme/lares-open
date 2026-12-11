# session-sign-in Specification

## Purpose
Define the behavioral contract and invariants for session sign in in Lares, covering Sign-in only in session mode; The session token never reaches JavaScript; Device management.
## Requirements
### Requirement: Sign-in only in session mode
The client MUST show the sign-in screen only when `/v1/auth/session` reports `mode: session` and `authenticated: false`. In `dev_owner` mode, mock mode, or when the session check fails, it MUST render the app unchanged.

#### Scenario: First device
- **WHEN** a fresh session-mode server is opened in the browser
- **THEN** the sign-in screen offers first-time setup, and after submitting the app opens

#### Scenario: Pairing link
- **WHEN** a second browser opens a `?pair=CODE` link
- **THEN** the code is pre-filled, pairing signs it in, and `pair` is removed from the URL

### Requirement: The session token never reaches JavaScript
Browser sign-in MUST request cookie transport. The client MUST NOT write any token, pairing code or device secret to Web Storage.

#### Scenario: Storage scan
- **WHEN** sign-in completes
- **THEN** the `pa_session` cookie is HttpOnly and SameSite=Strict, and no `pat_` value appears in localStorage or sessionStorage

### Requirement: Device management
The system page MUST list login devices. It MUST allow removing another device and signing out the current device. A removed device MUST see the sign-in screen on its next load.

#### Scenario: Revoke
- **WHEN** device A removes device B
- **THEN** B's requests get 401 and B shows the sign-in screen after reload

