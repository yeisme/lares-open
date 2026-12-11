# mobile-desktop-capsule Specification

## Purpose
Define the behavioral contract and invariants for mobile desktop capsule in Lares, covering Mobile companion and desktop capsule polish (area C).
## Requirements
### Requirement: Mobile companion and desktop capsule polish (area C)
The mobile companion shell and the desktop capsule MUST reuse the shared tokens, vocab and motion rules, keep their existing safety behaviour (fail-closed, redacted lock-screen previews), and pass the same axe and overflow checks.

#### Scenario: Narrow and capsule layouts
- **WHEN** the mobile shell and the desktop capsule are shown in light and dark
- **THEN** content fits without horizontal scrolling and focus rings are visible

