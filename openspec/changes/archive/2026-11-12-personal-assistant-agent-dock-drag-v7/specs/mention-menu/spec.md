# Capability: mention-menu

## ADDED Requirements

### Requirement: Bots and assets visible together
The `@` menu MUST cap each kind (Bots 5, teams 3, assets 6) so assets are never crowded out. When the menu holds both Bots or teams and assets and is at least 520px wide, it MUST show two columns: Bots and teams on the left, assets on the right. The header MUST show how many entries each group has. Arrow-key order MUST stay Bots, then teams, then assets.

#### Scenario: Type @ in a wide composer
- **WHEN** the user types `@` in the session composer or the dock bar
- **THEN** both columns are visible with at least one option each, and the header reads like 「Bot 4 · 编队 2 · 资产 6」

#### Scenario: Narrow screen
- **WHEN** the picker is narrower than 520px
- **THEN** the groups stack in one column as before
