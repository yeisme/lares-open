# asset-mentions Specification

## Purpose
Define the behavioral contract and invariants for asset mentions in Lares, covering `@` can mention assets.
## Requirements
### Requirement: `@` can mention assets
The composer `@` menu MUST show Bots, teams, and assets in separate groups. Assets MUST merge snapshot outputs with library assets and be deduplicated, with recently used items first. Picking one MUST add a single attachment chip to the tray, not body text. When the screen is locked, the menu MUST show titles only.

#### Scenario: Mention a library asset
- **WHEN** the user types `@` and picks an asset from the 「资产」 group
- **THEN** one attachment chip for that asset appears and the `@` query is removed from the body

