# motion-tokens Specification

## Purpose
Define the behavioral contract and invariants for motion tokens in Lares, covering Three motion durations; JS motion honours reduced motion.
## Requirements
### Requirement: Three motion durations
Motion durations MUST come from three steps: fast 120 ms, base 200 ms and slow 320 ms. The CSS variables `--motion-fast`, `--motion-base` and `--motion-slow` and the `MOTION` constant in `@pa/ui-kit` MUST hold the same values. Press and chip feedback MUST use fast. Morphs, crossfades, pane widths and list moves MUST use base.

#### Scenario: Token values agree
- **WHEN** a component reads `MOTION.base`
- **THEN** it equals the `--motion-base` value of 200 ms

### Requirement: JS motion honours reduced motion
Every animation started from script (WAAPI or View Transitions) MUST first check `prefersReducedMotion()`. That check MUST return true when either the system `prefers-reduced-motion: reduce` or the local 减少动效 preference is on. When it returns true, the state MUST change directly, with no animation.

#### Scenario: Local preference
- **WHEN** 减少动效 is on in local preferences and the user toggles a pane or pins a session
- **THEN** no View Transition starts and no row animates

