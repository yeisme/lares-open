# context-actions Specification

## Purpose
Define the behavioral contract and invariants for context actions in Lares, covering Right-click on other pages.
## Requirements
### Requirement: Right-click on other pages
Chat bubbles, Bot management table rows, connector message rows, the statistics breakdown table, and Skills / MCP items MUST have right-click menus. Each menu MUST also open with `Shift+F10` and the context-menu key, and MUST NOT take over the native menu inside text fields or links. A menu item that is unavailable MUST be disabled with the reason given.

#### Scenario: Configure tools from the management table
- **WHEN** the user right-clicks a Bot row and picks 「配置工具」
- **THEN** that Bot's chat opens with the inspector on 「工具」

