# session-keys Specification

## Purpose
Define the behavioral contract and invariants for session keys in Lares, covering J/K move through the session list.
## Requirements
### Requirement: J/K move through the session list
On the Bots page, J and K MUST move keyboard focus to the next or previous visible session row. When focus is not in the list, J and K MUST start from the open session's row, or from the first or last row if no session is open. Movement MUST stop at the ends without wrapping. Enter MUST open the focused row through the row button itself. The keys MUST be ignored while typing in an input or while a dialog is open.

#### Scenario: Move and open
- **WHEN** the user presses J twice and then Enter with focus outside the list
- **THEN** focus first lands on the open session's row, then on the row after it, and Enter opens that session

#### Scenario: Typing
- **WHEN** focus is in the composer and the user types j
- **THEN** the letter is typed and focus stays in the composer

