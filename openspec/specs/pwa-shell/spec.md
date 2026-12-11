# pwa-shell Specification

## Purpose
Define the behavioral contract and invariants for pwa shell in Lares, covering Installable shell that never caches the API; Background notifications are opt-in.
## Requirements
### Requirement: Installable shell that never caches the API
The app MUST ship a standalone manifest with token-derived colours, maskable icon, apple meta tags and `viewport-fit=cover`. The service worker MUST register only in production builds and never under `?mode=mock`, MUST NOT intercept `/v1`, `/api`, cross-origin or non-GET requests, and `notificationclick` MUST open or focus the in-app hash route in the notification data, falling back to `#/dispatch` for anything else.

#### Scenario: API request
- **WHEN** the page fetches `/v1/snapshot`
- **THEN** the service worker does not respond to it

### Requirement: Background notifications are opt-in
Notifications MUST be off by default, permission MUST be requested only from the settings toggle, and `notifyIfHidden` MUST show a notification only when the preference is on, permission is granted, the document is hidden and a registration exists.

#### Scenario: Visible document
- **WHEN** a notifiable event arrives while the page is visible
- **THEN** no notification is shown

