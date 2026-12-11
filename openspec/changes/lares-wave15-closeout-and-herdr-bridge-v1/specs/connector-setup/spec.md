## ADDED Requirements

### Requirement: Canonical ten-state connector health contract SHALL govern connector surfaces
`packages/contracts/src/connectors-v2.ts` (`lares.connector.v2`) MUST serve as the canonical connector health source of truth with exact `CONNECTOR_HEALTH_STATES`: `ready`, `unconfigured`, `unauthorized`, `expired_token`, `rate_limited`, `degraded`, `unreachable`, `reconcile_required`, `disabled`, and `unknown`.

#### Scenario: Unknown connector state blocks blind retry and forces reconcile
- **WHEN** a connector record returns `health_state: 'reconcile_required'` or `'unknown'` (or `stats_24h.unknown > 0`)
- **THEN** resend and blind-retry actions are disabled and only `reconcile` is enabled

### Requirement: TransportResult and ConnectorsTransport SHALL eliminate bare fetch and silent null fallbacks
`@pa/api-client` MUST export discriminated union `TransportResult<T>` and `packages/api-client/src/connectors-api.ts [NEW]` (`ConnectorsTransport`). `ConnectorsPage.tsx` MUST replace all 9 bare `fetch()` calls with `ConnectorsTransport` via `transport-mode.ts`, and `WorkbenchContext.tsx` (`listConnectors`, `probeConnector`) MUST return `TransportResult<T>` instead of `null`.

#### Scenario: Non-mock connector failure surfaces explicit error via TransportResult
- **WHEN** `ConnectorsPage` or `WorkbenchContext.listConnectors` receives a non-2xx or network error without `?mode=mock`
- **THEN** `TransportResult` returns `{ ok: false, tone: 'error' | 'unknown', code, message }` and the UI renders Fail-Closed `<ErrorState>` instead of an empty list or `null`

### Requirement: External dsh-plugin package SHALL preserve contract compatibility
`packages/dsh-plugin/` (`@yeisme/dsh-personal-assistant`) MUST remain intact as the read-only and RPC plugin boundary consuming `@pa/contracts` and MUST pass its package test suite after `@pa/contracts` updates.

#### Scenario: dsh-plugin passes unit tests against updated contracts
- **WHEN** `packages/contracts` exports `connectors-v2.ts` and `asset-registry.ts [NEW]`
- **THEN** `bun run --cwd packages/dsh-plugin test` passes with zero breaking contract errors
