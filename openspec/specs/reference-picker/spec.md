# reference-picker Specification

## Purpose
Define the behavioral contract and invariants for reference picker in Lares, covering One reference model for every entry point; 「+」reference panel shares the `@` list; Quoted messages are chips; One target list.
## Requirements
### Requirement: One reference model for every entry point
The client MUST decide where a reference lands by its kind alone:
- Bot, team and todo are inline mention tokens in the body.
- Asset and quoted message are chips in the tray above the input.

The `@` menu, the「+」reference panel, page buttons, drag and drop, and the forward menu MUST all produce the same result for the same kind. Tray items MUST be kept in memory per thread and MUST NOT be written to Web Storage.

#### Scenario: Same asset from `@` and「+」
- **WHEN** the user picks the same asset once from `@assets:` and once from「+」
- **THEN** both times the asset appears as one attachment chip and the body contains no `@<title>` text

### Requirement: 「+」reference panel shares the `@` list
The composer MUST offer a「+」button opening a reference panel that shares candidate sources, rows, groups, ordering, and scope table with `@`, plus search, counted scope chips, wide-screen asset preview, and file upload when `chat_attachments` is declared. Picking a Bot, team, or todo MUST insert and highlight its mention token and close; clicking an asset MUST attach it; modifier-click or Space MUST multi-select tray kinds for「附带 N 项」.

#### Scenario: Insert a Bot at the caret
- **WHEN** the caret is between「请 」and「帮忙」and the user picks Bot X from the「+」Bot scope
- **THEN** the input reads `请 @bots:X 帮忙` and the token is highlighted as a mention

#### Scenario: Same rows as `@`
- **WHEN** the user compares `@bots:` with the「+」Bot scope
- **THEN** the `@` rows are a prefix of the「+」rows in the same order

### Requirement: Quoted messages are chips
Forwarding or dropping a message into a composer MUST add a「引用消息」chip (at most 6, duplicates ignored) and move focus to the input. On send, quotes MUST be serialized into the body in the existing quote format before the typed text. Sending MUST be allowed with only tray items, and a successful send MUST clear the tray.

#### Scenario: Send with a quote
- **WHEN** a quote chip is present and the user sends「就是这条」
- **THEN** the message is sent and the tray is empty

### Requirement: One target list
The assistant bubble「发给谁」picker, the library「附带到会话…」dialog, the task `@` assignee, the forward submenu, the todo「派给…」menu and Kanban dispatch MUST take candidates from one target source, listing Bots first and then teams.

Chat targets MUST list only active teams. Dispatch targets MUST list all non-archived teams. Searchable target lists MUST use the same matcher as `@`, including pinyin initials, and MUST expose radio semantics with the current target checked.

#### Scenario: Attach library assets to a chosen thread
- **WHEN** the user picks「附带到会话…」on a library asset, searches a Bot name and presses Enter
- **THEN** that Bot's thread opens with the asset as an attachment chip, and nothing is sent

### Requirement: One reference vocabulary
User-facing labels MUST use the following words:
- 引用: umbrella term
- 提及: body token
- 附带: asset chip
- 引用消息: quote chip
- 复制 ID: copy an identifier

「引用到输入框」MUST read「附带到输入框」, and「复制引用」MUST read「复制 ID」.

#### Scenario: Asset action labels
- **WHEN** the user opens an asset's action menu
- **THEN** it shows「附带到会话…」and「复制 ID」

