# scenario-motion Specification

## Purpose
Define the behavioral contract and invariants for scenario motion in Lares, covering Enter-only, transform and opacity motion; Reply arrival, chips and press; Haptics are opt-in.
## Requirements
### Requirement: Enter-only, transform and opacity motion
Scenario motion MUST be enter-only and animate only `opacity` and `transform` (the check mark animates stroke only). Every scenario in `docs/design-system.md` MUST be cancelled under `prefers-reduced-motion` and under the in-app `reduceMotion` preference; CSS-driven motion MUST carry `data-motion` so one rule cancels it.

#### Scenario: Reduced motion
- **WHEN** reduced motion is on and a bottom sheet opens
- **THEN** every `[data-motion]` element has computed `animation-name: none`

### Requirement: Reply arrival, chips and press
A bot message arriving after the thread was opened MUST fade in and rise 8 px once in 120 ms; history load MUST NOT animate. An amber chip MUST pop once from 0.92 to 1 and MUST NOT loop. Errors MUST NOT shake. On coarse pointers pressed controls MUST scale to 0.97 and MUST NOT lift on hover.

#### Scenario: History load
- **WHEN** a thread opens with existing bot messages
- **THEN** none of them has `data-motion="reply"`

### Requirement: Haptics are opt-in
Haptics MUST be limited: `navigator.vibrate(8)` MUST only be called on send and done, only on coarse pointers, and only while the `sounds` preference is on.

#### Scenario: Sounds off
- **WHEN** the `sounds` preference is off and the user sends a message
- **THEN** no vibration is requested

