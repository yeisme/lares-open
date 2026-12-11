# fill-and-skeleton Specification

## Purpose
Define the behavioral contract and invariants for fill and skeleton in Lares, covering First screens are not blank; Skeleton loading.
## Requirements
### Requirement: First screens are not blank
When nothing is selected, the asset preview MUST list the three most recent assets, and MUST show a drop hint when upload is allowed. The goals tab MUST show 「本周节奏」, which has seven day columns anchored to the snapshot time, the next checkpoint due, and up to five overdue or upcoming items. These are progress hints only.

#### Scenario: Asset library
- **WHEN** the asset library opens with no selection
- **THEN** `assets-preview-recent` items are visible

### Requirement: Skeleton loading
Loading states MUST use the shared `Skeleton`, which has `role=status` and an sr-only label, in place of spinner text.

#### Scenario: Loading the task board
- **WHEN** the snapshot is not yet loaded
- **THEN** a skeleton with a status role is shown

