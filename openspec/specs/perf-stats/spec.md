# perf-stats Specification

## Purpose
Define the behavioral contract and invariants for perf stats in Lares, covering Speed and token tab behind the usage ledger; Unknown speed is not zero; Comparison and breakdown.
## Requirements
### Requirement: Speed and token tab behind the usage ledger
统计 MUST have a 「速度与 Token」 tab at `?tab=perf`, between 用量与花费 and 路由. When `usage_ledger` is not declared it MUST say so and show no numbers.

#### Scenario: Old backend
- **WHEN** the control plane does not declare `usage_ledger`
- **THEN** the tab shows the unsupported notice and no token band or KPIs

### Requirement: Unknown speed is not zero
Speed fields (`ttft_ms`, `latency_ms`, `queue_ms`), extra token fields and `outcome` MUST be optional. Every figure MUST be computed only from entries that report it, MUST carry its coverage as n/N, and MUST be 「—」 when nothing is known. The error rate MUST exclude unknown outcomes and count timeouts as errors. Output speed MUST use only the generation phase (`latency_ms − ttft_ms`). Invalid values MUST be dropped by the normalizer.

#### Scenario: Partial coverage
- **WHEN** some entries in the period lack speed fields
- **THEN** the band shows 「覆盖：n/N 条有测速」 with n < N, and chart buckets with gaps are drawn as partial

### Requirement: Comparison and breakdown
Each KPI MUST compare with the previous period of equal length, with an arrow and percentage, and inverted tone where higher is worse. The latency chart MUST offer 首字 / 总耗时, p50 and p95, keyboard reading and a table. The breakdown MUST switch between model / provider / Bot / runtime with the choice in the URL (`by=`), MUST be sortable with `aria-sort` and unknowns last, MUST mark health with a shape, and its rows MUST have a right-click menu and open the matching 用量与花费 rows.

#### Scenario: Switch the breakdown
- **WHEN** the user picks 服务商
- **THEN** the URL contains `by=provider` and the table groups by provider, with unattributed entries in their own row

