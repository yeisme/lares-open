# Capability: mention-menu

## ADDED Requirements

### Requirement: One scrolling mention list
The `@` menu MUST render one vertically scrolling list grouped Bot, then 编队, then 资产. It MUST NOT use side-by-side columns. Group headers MUST stick to the top of the list and show their count. The active row MUST stay fully visible below the sticky header as it moves.

Without a scope, the menu MUST cap Bots at 6, teams at 4 and assets at 30, and show at most 40 rows. PageUp and PageDown MUST move the active row by 5 without wrapping.

#### Scenario: Page through a long list
- **WHEN** the user types `@` and presses PageDown three times
- **THEN** exactly one row is selected, and it is fully visible below the group header

### Requirement: Scope prefixes
The `@` menu MUST limit the list to one kind when the query starts with a scope prefix: `bots:` or `bot:` for Bots, `teams:` or `team:` for teams, and `assets:` or `asset:` for assets.

A scoped list MUST NOT apply the per-kind cap. When the query is a non-empty partial prefix with no colon, the menu MUST show 范围 rows first. Picking a 范围 row MUST replace the query with the full prefix and keep the menu open. The header MUST show the hint for `bots:` and `assets:`.

#### Scenario: Narrow to Bots
- **WHEN** the user types `@b` and picks the 范围 row
- **THEN** the input reads `@bots:`, the menu stays open, and it lists only Bots

#### Scenario: Narrow to assets
- **WHEN** the user types `@assets:`
- **THEN** every row in the menu is an asset

### Requirement: Bot mentions are written with their scope
Picking a Bot MUST insert `@bots:<name> `, and picking a team MUST insert `@teams:<name> `. Picking an asset MUST insert `@<title> `. Highlighting in the composer and the mentions passed on send MUST match the same inserted text.

#### Scenario: Pick a Bot
- **WHEN** the user picks Bot 研究员 from the menu
- **THEN** the input contains `@bots:研究员 ` and that text is highlighted as a mention
