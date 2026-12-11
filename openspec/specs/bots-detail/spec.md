# bots-detail Specification

## Purpose
Define the behavioral contract and invariants for bots detail in Lares, covering One avatar badge; Density bar does not cover the first message; Agent workspace tabs fit one row.
## Requirements
### Requirement: One avatar badge
A Bot avatar MUST carry at most one badge. The attention dot comes first; otherwise the state ring and dot for 受阻 or 工作中. The avatar MUST expose `data-badge`.

#### Scenario: Bot needs the user and is working
- **WHEN** a Bot needs the user and is working
- **THEN** only the attention dot is shown

### Requirement: Density bar does not cover the first message
The 步骤显示 control MUST occupy its own row at the top of the transcript, so it does not cover the first message, and it MUST stick to the top while the transcript is scrolled.

#### Scenario: Top of transcript
- **WHEN** the transcript is scrolled to the top
- **THEN** the density row ends above the first message

### Requirement: Agent workspace tabs fit one row
The Agent 工作区 MUST show four common tabs (待处理, 概览, Agent, 成果) and a「更多」menu (改动, 运行环境, 资料, 工具) on one row without wrapping, placing any active overflow tab beside the common tabs. Tab chords MUST bind to tab ids by physical key `code` (default Alt/Option+Shift+1..8, customizable/clearable, no bare digits), fire while typing unless an external dialog is open, and take precedence over hotbar chords on the bots page.

#### Scenario: Press Option+Shift+6
- **WHEN** the user presses Option+Shift+6 (physical Digit6) with the factory binding
- **THEN** 运行环境 is selected and shown as a fifth tab

#### Scenario: Bare digit does nothing
- **WHEN** the user presses 6 with no modifier
- **THEN** the workspace tab does not change

