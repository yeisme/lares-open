# Capability: demo

## ADDED Requirements

### Requirement: Offline demo mode
`bun run demo` SHALL start the service with in-memory persistence, the fake Hermes adapter, `dev_owner` authentication bound to 127.0.0.1 only and the scheduler on, SHALL seed sample goals, bots, a social space with a group, todos and runs, and SHALL print one URL. It SHALL clear `PA_SOCIAL_LIVE_LLM` and `PA_NATIVE_LIVE_LLM` and SHALL NOT contact any paid model or external service. It SHALL serve the web dist when present and otherwise keep the API available.

#### Scenario: Seed without network
- **WHEN** the demo control plane is built with network access disabled
- **THEN** its snapshot SHALL contain goals, bots, todos and runs
