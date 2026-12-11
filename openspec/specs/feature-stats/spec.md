# feature-stats Specification

## Purpose
Define the behavioral contract and invariants for feature stats in Lares, covering Feature statistics from the rollup.
## Requirements
### Requirement: Feature statistics from the rollup
The 概览 history MUST show 工具调用 and 等你批准中位 from optional `stats_rollup` day fields, a 最常用工具 list and a Skills / MCP usage table from optional `tools` rows, and 工具调用 / 等批准中位 breakdown columns. Days without a value MUST NOT count as 0; the KPI MUST state how many days have data. Missing per-row values MUST show 「—」. When the rollup has no `tools`, the tool lists MUST show an unsupported notice.

#### Scenario: Two days not reported
- **WHEN** two of the last 14 days have no `tool_calls`
- **THEN** the 工具调用 KPI sums the other 12 and notes 「12/14 天有数」

