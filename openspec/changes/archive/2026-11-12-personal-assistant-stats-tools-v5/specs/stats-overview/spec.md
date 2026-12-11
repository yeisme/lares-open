# Capability: stats-overview

## ADDED Requirements

### Requirement: Statistics replace audit
The page MUST be named 「统计」 at `#/stats`, and `#/audit` MUST redirect there with its query kept. The default 「概览」 tab MUST show 「现在」 counted from the snapshot. 「历史」 MUST come only from `stats_rollup`; when that is undeclared, the page MUST say so and MUST NOT estimate history from the snapshot.

#### Scenario: Old backend
- **WHEN** the control plane does not declare `stats_rollup`
- **THEN** 「现在」 shows as normal, and the history area reads 「控制面未提供统计汇总」 with no KPIs or charts

### Requirement: Unknown outcomes are counted separately
The success rate MUST be completed / (completed + failed). Unknown and cancelled runs MUST NOT be in the denominator. Unknown outcomes MUST be listed separately. When there are no known outcomes the rate MUST show 「—」, not 0%. A comparison MUST be given only when the previous period has a full set of days.

#### Scenario: Only unknown outcomes
- **WHEN** every run in the period has an unknown outcome
- **THEN** the success rate shows 「—」, and 「结果未知」 shows the count

### Requirement: Period and dimension in the URL
The period (7 / 14 / 30 days) and the breakdown dimension (Bot / runtime / connector / team) MUST be written into the URL. The breakdown table MUST be sortable, MUST expose `aria-sort`, and its rows MUST have a right-click menu.

#### Scenario: Switch to 30 days
- **WHEN** the user picks 30 days
- **THEN** the URL contains `days=30` and the daily chart has 30 columns
