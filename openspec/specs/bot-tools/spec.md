# bot-tools Specification

## Purpose
Define the behavioral contract and invariants for bot tools in Lares, covering Per-Bot tool configuration; Hand off to the Agent, then confirm; Simple new-Bot creation.
## Requirements
### Requirement: Per-Bot tool configuration
The Bot inspector MUST have a 「工具」 tab covering built-in tools (with risk labels), Skills, MCP services that can be narrowed to individual tools, and the approval level. A save MUST send only the changed fields and MUST be revision-guarded; on conflict the panel MUST reload and say that the changes were not saved. An unknown approval level MUST be treated as 「每次都批」. Without `bot_tools` the tab MUST be read-only and say so.

#### Scenario: Revision conflict
- **WHEN** the configuration was changed elsewhere before the save
- **THEN** the panel reloads and says 「配置刚被别处改过…」

### Requirement: Hand off to the Agent, then confirm
「交给 Agent 配置」 MUST first show the suggestion as additions and removals, marked 「还没生效」. It MUST be written only after the user clicks apply, and then recorded as configured by the Agent. While the user has unsaved changes, applying the suggestion MUST be disabled.

#### Scenario: Apply the suggestion
- **WHEN** the user looks at the suggestion and clicks 「应用建议」
- **THEN** the configuration is saved, the source shows 「Agent 配置」, and the suggestion card disappears

### Requirement: Simple new-Bot creation
Creating a Bot MUST need only a name and a job. The responsibility note MUST be optional and folded away. The dialog MUST explain that tools can be adjusted later or handed to the Agent.

#### Scenario: Create with defaults
- **WHEN** the user enters only a name and picks a job
- **THEN** the Bot can be created, and its tools follow the job's defaults

