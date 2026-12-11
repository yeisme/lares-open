## ADDED Requirements

### Requirement: RuntimeConfigTransport and MockRuntimeConfigTransport SHALL isolate runtime configuration IO
`@pa/api-client` MUST add `packages/api-client/src/runtime-config-api.ts [NEW]` (`RuntimeConfigTransport`) for `/v1/runtimes/pi/config`, `/v1/runtimes/acp/auth-status`, `/v1/runtimes/acp/:runtime_ref/login`, and `/v1/kernel/jev-policy`. `@pa/api-mocks` MUST add `packages/api-mocks/src/runtime-config-mock.ts [NEW]` lazy-loaded via `transport-mode.ts`, and `EngineModelConfigPopover.tsx` MUST remove all 6 bare `fetch()` calls and inline `MOCK_*` constants.

#### Scenario: Production bundle omits inline runtime-config mocks and uses RuntimeConfigTransport
- **WHEN** the runtime configuration UI loads without `?mode=mock`
- **THEN** all requests dispatch through `RuntimeConfigTransport` without importing `@pa/api-mocks`
- **AND** zero `MOCK_PI_CONFIG`, `MOCK_ACP_ITEMS`, or `MOCK_JEV_POLICY` constants remain in `apps/web/src`

### Requirement: Single isMockRequested gate and agent_team_ops default scenario SHALL govern mock mode
`packages/api-mocks/src/index.ts` MUST set the default `?mode=mock` scenario ID to `'agent_team_ops'` (replacing `'acp_team_showcase'`). `WorkbenchContext.tsx`, `apps/web/src/components/plans/plan-store.ts`, `apps/web/src/pages/system/SystemPage.tsx`, and `apps/web/src/features/proactive/store.ts` MUST determine mock mode exclusively via `isMockRequested()` from `@pa/api-client`, with `WorkbenchContext.tsx` aligned to default scenario `'agent_team_ops'`.

#### Scenario: Unspecified scenario in mock mode resolves to agent_team_ops
- **WHEN** the application runs with `?mode=mock` and no `scenario` query parameter
- **THEN** both `packages/api-mocks/src/index.ts` and `WorkbenchContext.tsx` resolve the scenario to `'agent_team_ops'`
- **AND** all mock checks evaluate through `isMockRequested()`
