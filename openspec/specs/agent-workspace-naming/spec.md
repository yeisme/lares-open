# agent-workspace-naming Specification

## Purpose
Define the behavioral contract and invariants for agent workspace naming in Lares, covering One name for the Bot page's right-hand pane.
## Requirements
### Requirement: One name for the Bot page's right-hand pane
The right-hand pane on the Bot page MUST be shown as 「Agent 工作区」 in its title, collapse button, tab list label, header toggle, key help and dialog hints. No visible text on the pane MAY say 「检查器」. The inner tab listing run panes and worktrees MUST be called 「运行环境」 so that two different things are not both called 工作区. Test ids and the stored preference key MUST stay unchanged.

#### Scenario: Open a Bot conversation
- **WHEN** the user opens a Bot conversation
- **THEN** the pane is labelled 「Agent 工作区」, its tab list is 「Agent 工作区分页」, the environment tab reads 「运行环境」, and the collapse button reads 「收起 Agent 工作区」

