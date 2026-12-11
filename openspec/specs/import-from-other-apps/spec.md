# import-from-other-apps Specification

## Purpose
Define the behavioral contract and invariants for import from other apps in Lares, covering Preview before write; Payload never persisted; Unknown apply outcome.
## Requirements
### Requirement: Preview before write
The import panel MUST call `/v1/import/preview` first and MUST NOT call `/v1/import/apply` until the user confirms. Preview items default to selected only when `action` is `create`; `skip_exists` and `unsupported` items MUST be shown but not selectable. When `dropped_secrets > 0` the panel MUST show 「已去掉 n 个密钥，不会导入」.

#### Scenario: Preview
- **WHEN** a preview contains create, skip_exists and unsupported items
- **THEN** only the create items are checked and enabled, and no apply request has been sent

### Requirement: Payload never persisted
The import payload MUST stay in memory. It MUST NOT be written to Web Storage. Files and pasted text larger than 2 MiB MUST be rejected on the client.

#### Scenario: Oversized file
- **WHEN** the content exceeds 2 MiB
- **THEN** a Chinese error is shown and no request is sent

### Requirement: Unknown apply outcome
When apply fails with a network error, a 5xx or any unclassified error, the panel MUST NOT show a plain retry and MUST disable direct re-submission; it MUST offer 重新预览. Expired or missing previews MUST also offer 重新预览. The Idempotency-Key MUST be reused only when retrying the same apply after a rate limit.

#### Scenario: Network failure on apply
- **WHEN** apply cannot reach the server
- **THEN** the failure says the outcome is uncertain, shows 重新预览, and has no retry button

