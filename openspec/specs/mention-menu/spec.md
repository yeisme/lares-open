# mention-menu Specification

## Purpose
Define the behavioral contract and invariants for mention menu in Lares, covering Bots and assets visible together; One scrolling mention list; Scope prefixes; Bot mentions are written with their scope.
## Requirements
### Requirement: Bots and assets visible together
The `@` menu MUST cap each kind (Bots 5, teams 3, assets 6) so assets are never crowded out. When the menu holds both Bots or teams and assets and is at least 520px wide, it MUST show two columns: Bots and teams on the left, assets on the right. The header MUST show how many entries each group has. Arrow-key order MUST stay Bots, then teams, then assets.

#### Scenario: Type @ in a wide composer
- **WHEN** the user types `@` in the session composer or the dock bar
- **THEN** both columns are visible with at least one option each, and the header reads like 「Bot 4 · 编队 2 · 资产 6」

#### Scenario: Narrow screen
- **WHEN** the picker is narrower than 520px
- **THEN** the groups stack in one column as before

### Requirement: One scrolling mention list
The `@` menu MUST render one vertically scrolling list grouped Bot, then 编队, then 资产. It MUST NOT use side-by-side columns. Group headers MUST stick to the top of the list and show their count. The active row MUST stay fully visible below the sticky header as it moves.

Without a scope, the menu MUST cap Bots at 6, teams at 4 and assets at 30, and show at most 40 rows. PageUp and PageDown MUST move the active row by 5 without wrapping.

#### Scenario: Page through a long list
- **WHEN** the user types `@` and presses PageDown three times
- **THEN** exactly one row is selected, and it is fully visible below the group header

### Requirement: Scope prefixes
The `@` menu MUST filter to a single kind for `bot:`/`bots:`, `team:`/`teams:`, or `asset:`/`assets:` prefixes without applying the per-kind cap. Non-empty partial prefixes without a colon MUST show 范围 rows first, replacing the query with the full prefix while keeping the menu open. Header scope chips (全部, Bot, 编队, 资产) MUST share the「+」panel scope table and toggle matching prefixes in place.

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

### Requirement: Recent references lead the `@` menu
The client MUST track up to 20 recently used `bot:`, `team:`, or `artifact:` refs with timestamps (never body text) recorded on successful send. For empty unscoped `@` queries, the menu MUST show a「最近」group (max 5, newest first, with relative age), deduplicated from lower groups, skipping stale snapshot refs, omitting assets when attachments are unavailable, and hidden for `#`, non-empty, or scoped queries.

#### Scenario: Recent Bot first
- **WHEN** the user sends a message that mentions Bot Pinax and then types `@`
- **THEN** the first group is 「最近」 and its first row is Pinax with detail starting 「刚刚」

#### Scenario: Query hides recent
- **WHEN** the user types `@助`
- **THEN** no 「最近」 group is shown

#### Scenario: Stale ref skipped
- **WHEN** a remembered Bot no longer exists in the snapshot
- **THEN** it does not appear in 「最近」

