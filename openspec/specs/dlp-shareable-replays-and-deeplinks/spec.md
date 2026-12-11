# dlp-shareable-replays-and-deeplinks Specification

## Purpose

Share a reviewable snapshot of selected work while protecting the owner’s session and requiring local consent before importing a Pack.

## Requirements

### Requirement: Outbound DLP before every distribution path

The owner-scoped exporter SHALL redact all six categories (`secret`, `email`, `phone`, `private_ip`, `host_path`, `custom_term`) from all externally visible content, including titles, source links, embedded data, SVG and replay text. It SHALL scan the assembled output again and return a `lares.dlp_audit.v1` report with category counts. Reported reasons SHALL omit matched sensitive values.

#### Scenario: A private label occurs in the title and timeline

- **WHEN** the owner creates a replay with the label in `custom_redact_terms`
- **THEN** both occurrences are redacted in the downloaded file and the hosted representation. If safety cannot be established, including a residual high-risk match, the export fails closed. A blocked export yields no distributable HTML or public URL.

### Requirement: Standalone interactive snapshots

`POST /v1/shares` SHALL resolve the current owner's source, capture a DLP-approved snapshot and return a `lares.share_snapshot.v1` record including `standalone_html`. A single HTML file SHALL work offline with embedded data and code, escaped untrusted content, and no external dependencies. `publish_public_route: false` SHALL produce an offline export only.

#### Scenario: A recipient opens a downloaded file with networking off

- **WHEN** they adjust the four weights in an `opportunity_matrix` or step through a `swarm_replay`
- **THEN** the top candidates reorder locally or the timeline plays, pauses and steps through captured events. A `roi_weekly_poster` renders its embedded SVG. Interactions do not fetch owner data, rerun agents or change the source. Opening an explicit source link is a separate user action.

### Requirement: Isolated read-only public viewing and withdrawal

`GET /s/:slug` SHALL serve only the sanitized snapshot on an isolated, read-only surface, with a restrictive Content-Security-Policy, no external scripts or network connections, no forms, frames or referrer leakage. It MUST ignore incoming cookies, never set cookies and neither read nor write localStorage. The public document MUST have no access to the Hub origin's storage or privileged routes. Listing, detail and revocation SHALL require owner authorization.

#### Scenario: A visitor follows a published link while signed in to the Hub

- **WHEN** the visitor opens the link or uses the sliders
- **THEN** the page works anonymously, receives no Hub session and returns no `Set-Cookie`. CSP defaults to `default-src 'none'`, permits only the inline assets needed for interaction and blocks forms, framing and base URL changes. Responses include `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`.

#### Scenario: An owner withdraws a snapshot

- **WHEN** the owner calls `DELETE /v1/shares/:share_ref`, or its expiry passes
- **THEN** a new request to the published slug returns `410 Gone` without the snapshot. The owner's list exposes the revocation or expiry. Downloaded copies remain in the recipient's possession.

### Requirement: Allowlisted desktop import preview

The desktop handler SHALL accept only `lares://import` with allowlisted `pack`, `source`, `ref` and `share` parameters. Generated Pack, referral and share identifiers SHALL use the contract's bounded safe alphabet. The handler SHALL reject unsupported targets, traversal, oversized values and private or non-HTTPS source URLs before any fetch or write.

#### Scenario: A visitor opens a legitimate clone link

- **WHEN** the recipient chooses the link for a known Pack
- **THEN** the desktop opens the matching Pack preview. Only a separate, explicit owner confirmation can install it. Closing the preview leaves workspace resources unchanged.

#### Scenario: The link contains an unexpected parameter or an unsafe source

- **WHEN** validation fails
- **THEN** the handler declines the link without opening the source, executing commands or importing content.
