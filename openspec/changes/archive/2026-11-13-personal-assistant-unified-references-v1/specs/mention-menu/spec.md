## MODIFIED Requirements

### Requirement: Scope prefixes
The `@` menu MUST limit the list to one kind when the query starts with a scope prefix: `bots:` or `bot:` for Bots, `teams:` or `team:` for teams, and `assets:` or `asset:` for assets.

A scoped list MUST NOT apply the per-kind cap. When the query is a non-empty partial prefix with no colon, the menu MUST show 范围 rows first. Picking a 范围 row MUST replace the query with the full prefix and keep the menu open.

The menu header MUST show scope chips (全部, Bot, 编队, 资产) from the same scope table as the「+」reference panel. Clicking a chip MUST write or remove the matching prefix and keep the menu open.

#### Scenario: Narrow to Bots
- **WHEN** the user types `@b` and picks the 范围 row
- **THEN** the input reads `@bots:`, the menu stays open, and it lists only Bots

#### Scenario: Narrow to assets
- **WHEN** the user types `@assets:`
- **THEN** every row in the menu is an asset

#### Scenario: Scope chip
- **WHEN** the user types `@小` and clicks the Bot scope chip
- **THEN** the input reads `@bots:小` and the Bot chip is pressed

### Requirement: Bot mentions are written with their scope
Picking a Bot MUST insert `@bots:<name> `, and picking a team MUST insert `@teams:<name> `. Picking an asset MUST remove the `@` query from the body and add the asset to the attachment tray instead of inserting text. Highlighting in the composer and the mentions passed on send MUST match the same inserted text.

#### Scenario: Pick a Bot
- **WHEN** the user picks Bot 研究员 from the menu
- **THEN** the input contains `@bots:研究员 ` and that text is highlighted as a mention

#### Scenario: Pick an asset
- **WHEN** the user types `看看 @assets:` and presses Enter on the first asset
- **THEN** the input reads `看看 `, keeps focus, and the asset is shown as an attachment chip
