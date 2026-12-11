# message-forwarding Specification

## Purpose
Define the behavioral contract and invariants for message forwarding in Lares, covering Drag a message or asset to another Bot; Keyboard alternative; Pending inserts stay in memory.
## Requirements
### Requirement: Drag a message or asset to another Bot
Each message MUST expose a hover/focus drag handle while keeping bubble text selectable. Dropping a message on a Bot/team session row MUST open that thread, add a「引用消息」chip (serialized on send as `> 来源：` plus up to 12 `> ` lines), and focus input. Dropping an asset MUST attach it when `chat_attachments` is declared. Drops MUST NOT auto-send and MUST toast destination and unsent status.

#### Scenario: Drop a message on another Bot
- **WHEN** the user drags a message's handle onto another Bot in the session list
- **THEN** that Bot's thread opens, its composer shows one quote chip with an empty, focused input, and no message is sent

#### Scenario: Drop an asset on another Bot
- **WHEN** the user drops an asset on a Bot row
- **THEN** that Bot's composer shows the asset as an attachment chip, and no message is sent

### Requirement: Keyboard alternative
The message context menu MUST offer 「放进别的 Bot 的输入框」 with a submenu of other Bots and active teams, taken from the shared target list (at most 12, excluding the current thread). It MUST do the same as dropping, and MUST be disabled while the screen is locked.

#### Scenario: Forward from the menu
- **WHEN** the user picks a Bot from 「放进别的 Bot 的输入框」
- **THEN** that Bot's thread opens with a quote chip in its composer and focus in the input, and nothing is sent

### Requirement: Pending inserts stay in memory
Quotes waiting for a composer MUST be kept in memory only, keyed by thread. They MUST NOT be written to localStorage.

#### Scenario: Reload before opening
- **WHEN** the page reloads before the target composer has taken the quote
- **THEN** the quote is gone and nothing about it is in localStorage

