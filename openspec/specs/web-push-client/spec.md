# web-push-client Specification

## Purpose
Define the behavioral contract and invariants for web push client in Lares, covering Push subscription follows the notifications toggle; Honest status; Service worker display.
## Requirements
### Requirement: Push subscription follows the notifications toggle
Turning notifications on after permission is granted SHALL fetch the public key, call `pushManager.subscribe({userVisibleOnly:true, applicationServerKey})` and register the subscription with the backend. Turning it off SHALL unsubscribe in the browser and delete the server record. The subscription SHALL NOT be written to Web Storage.

#### Scenario: Subscribe
- **WHEN** the user enables notifications and a service worker is registered
- **THEN** the subscription SHALL be posted to the backend

### Requirement: Honest status
The settings panel SHALL show 已开启推送 when a browser subscription exists, 仅页面在后台时提醒 when push or the service worker is unavailable or subscribing fails, and 浏览器已拒绝 when permission is denied. Failure to subscribe SHALL never block the in-page notification preference.

#### Scenario: No push service
- **WHEN** `pushManager.subscribe` rejects
- **THEN** the status SHALL be 仅页面在后台时提醒

### Requirement: Service worker display
The service worker SHALL display push payloads `{title, body, url, tag}` with the tag as replacement key and route clicks through the existing `notificationclick` handler, falling back to a generic notification when the payload cannot be parsed.

#### Scenario: Unparseable payload
- **WHEN** a push arrives with invalid JSON
- **THEN** a generic notification SHALL still be shown

