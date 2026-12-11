# Capability: public-guide-page

## ADDED Requirements

### Requirement: Guide without a session
`#/guide` MUST render a static page without the auth gate and without connecting to the control plane. It MUST explain the five core surfaces with demo-data screenshots, mention import from other apps, and state that paid model calls are off by default.

#### Scenario: Open the guide
- **WHEN** an unauthenticated visitor opens `#/guide`
- **THEN** the guide page renders with the paid-model note
