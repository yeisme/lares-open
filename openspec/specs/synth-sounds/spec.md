# synth-sounds Specification

## Purpose
Define the behavioral contract and invariants for synth sounds in Lares, covering Deterministic synthesised sounds, off by default.
## Requirements
### Requirement: Deterministic synthesised sounds, off by default
`renderSound` MUST return the same bounded samples (peak at most 1) for the same name and sample rate for each of `send`, `reply`, `done`, `attention` and `error`. `playSound` MUST do nothing unless the `sounds` preference is on and MUST never throw.

#### Scenario: Preference off
- **WHEN** `playSound('send')` is called with `sounds` off
- **THEN** no audio context is created

