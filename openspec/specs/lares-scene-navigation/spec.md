# lares-scene-navigation Specification

## Purpose
Define the behavioral contract and invariants for lares scene navigation in Lares, covering Four scenes plus settings; Sub-scenes light their parent; Old and new addresses both resolve; Frozen stage collapsed on today.
## Requirements
### Requirement: Four scenes plus settings
The desktop rail MUST show, in order, 今天, Bots, 工作 and 资料, then 设置 pinned to the bottom. 模板, 统计 and 舞台 MUST NOT appear in the rail. The mobile 更多 sheet MUST offer 设置, 模板 and 统计, and MUST NOT offer 舞台.

#### Scenario: Desktop rail
- **WHEN** any page renders at 1440 wide
- **THEN** the visible rail items are `nav-dispatch`, `nav-bots`, `nav-quests`, `nav-assets` and `nav-system`, in that order

### Requirement: Sub-scenes light their parent
`/market` MUST mark 「Bots」 as the current page and `/stats` MUST mark 「设置」 as the current page. Their page titles MUST be a crumb whose parent links back to the parent page.

#### Scenario: Templates
- **WHEN** the user opens `#/market`
- **THEN** `nav-bots` has `aria-current="page"`, and activating `market-crumb` opens the Bots page

### Requirement: Old and new addresses both resolve
Existing routes MUST keep working. `#/today`, `#/work`, `#/settings` and `#/templates` MUST redirect to the today, work, settings and templates pages. `#/stage` MUST still render the full stage.

#### Scenario: Alias
- **WHEN** the user opens `#/work`
- **THEN** the URL becomes `#/quests` and the work page renders

### Requirement: Frozen stage collapsed on today
The office stage embedded in the today page MUST start collapsed unless this browser stored an explicit expand. The 「打开完整舞台」 link MUST stay visible while it is collapsed.

#### Scenario: First visit
- **WHEN** a browser with no stored preference opens `#/dispatch`
- **THEN** `live-stage` is absent and `dispatch-stage-full` is visible

