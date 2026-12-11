# Capability: bots-detail

## ADDED Requirements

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
The Agent 工作区 MUST show four common tabs (待处理, 概览, Agent and 成果) and a 「更多」 menu for 改动, 运行环境, 资料 and 工具, on one row without wrapping. An active overflow tab MUST appear temporarily next to the common tabs. Digits 1–8 MUST switch tabs in that order, and MUST NOT fire inside inputs or dialogs.

#### Scenario: Press 6
- **WHEN** the user presses 6 outside an input
- **THEN** 运行环境 is selected and shown as a fifth tab
