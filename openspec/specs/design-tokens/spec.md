# design-tokens Specification

## Purpose
Define the behavioral contract and invariants for design tokens in Lares, covering One DOM-free token source that cannot drift from CSS.
## Requirements
### Requirement: One DOM-free token source that cannot drift from CSS
`@pa/tokens` MUST export `light`, `dark`, `radius`, `motion`, `typeScale` and `elevation` without any DOM dependency, and a unit test MUST fail when any value differs from `apps/web/src/styles/tailwind.css`. `@pa/ui-kit` MUST read motion durations and easing from it. `client-core`, `contracts` and `tokens` sources MUST NOT reference `window`, `document`, `localStorage`, `react-dom` or `@pa/ui-kit`.

#### Scenario: A colour changes in CSS only
- **WHEN** a value in `tailwind.css` is edited without updating `@pa/tokens`
- **THEN** the token test fails naming the differing key

