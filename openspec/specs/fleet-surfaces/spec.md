# fleet-surfaces Specification

## Purpose
Define the behavioral contract and invariants for fleet surfaces in Lares, covering Fleet page SHALL summarize all machines and threads; Adding a machine SHALL require fingerprint confirmation; Fleet surfaces SHALL be accessible.
## Requirements
### Requirement: Fleet page SHALL summarize all machines and threads
The client SHALL provide a `/fleet` page showing running, needs-you and reported counts, per-host telemetry, a constellation of the Hub, machines and agents, and a thread list filterable by machine.

#### Scenario: Select a machine
- **WHEN** the user selects a machine in the constellation by pointer or keyboard
- **THEN** the thread list SHALL show only that machine's threads

### Requirement: Adding a machine SHALL require fingerprint confirmation
The add-machine wizard SHALL show the probed host key fingerprint and SHALL submit it only after the user confirms it.

#### Scenario: User cancels at fingerprint step
- **WHEN** the user closes the wizard at the fingerprint step
- **THEN** no machine SHALL be added

### Requirement: Fleet surfaces SHALL be accessible
Fleet surfaces SHALL pass serious axe checks at 1440 and 390 widths in light and dark themes, and animations SHALL stop under reduced motion.

#### Scenario: Reduced motion
- **WHEN** reduced motion is preferred
- **THEN** constellation edge animations SHALL NOT run

