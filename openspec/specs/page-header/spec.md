# page-header Specification

## Purpose
Define the behavioral contract and invariants for page header in Lares, covering One header for the main pages; Header numbers.
## Requirements
### Requirement: One header for the main pages
调度台, 任务板, 统计, 资产库 and 系统 MUST use `PageBar` with a 48 px head that holds the title and a one-line summary. Each page MUST use the same padding (`PAGE_PAD`) and the 1480 px centred column, so that the title sits in the same place on every page.

#### Scenario: Switch pages
- **WHEN** the user moves through the five pages at 1440 px wide
- **THEN** the title's x and y vary by no more than 1 px

### Requirement: Header numbers
Key counts in the header MUST use `HeaderStat`: a light, tabular number above its label, with the label first in the DOM so screen readers read it first.

#### Scenario: Task board
- **WHEN** the task board loads
- **THEN** 待你处理 and 目标已完成 appear as header stats

