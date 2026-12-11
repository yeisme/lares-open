# Work submenu

## ADDED Requirements

### Requirement: Work navigation SHALL be capability gated and additive

Clients SHALL recognize work_submenu_v1 while preserving existing routes and preferences. The workSubmenuOpen preference SHALL be optional.

#### Scenario: Legacy preferences load

- WHEN a preference payload has no workSubmenuOpen
- THEN it SHALL remain valid and default to closed.
