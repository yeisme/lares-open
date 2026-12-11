# Capability: message-forwarding

## ADDED Requirements

### Requirement: Drag a message or asset to another Bot
Each message MUST have a drag handle that appears on hover or focus. Bubble text MUST remain selectable. Dropping a message on a Bot or team row in the session list MUST open that thread and append the message to its composer as a quote: a `> 来源：` line, then up to 12 lines each prefixed with `> `, then a blank line. Dropping an asset on a row MUST add it as an attachment to that thread's composer when `chat_attachments` is declared. Nothing MUST be sent automatically. A toast MUST say where the item went and that it was not sent.

#### Scenario: Drop a message on another Bot
- **WHEN** the user drags a message's handle onto another Bot in the session list
- **THEN** that Bot's thread opens, its composer contains the quote and has focus, and no message is sent

#### Scenario: Drop an asset on another Bot
- **WHEN** the user drops an asset on a Bot row
- **THEN** that Bot's composer shows the asset as an attachment chip, and no message is sent

### Requirement: Keyboard alternative
The message context menu MUST offer 「放进别的 Bot 的输入框」 with a submenu of other Bots and active teams (at most 12, excluding the current thread). It MUST do the same as dropping, and MUST be disabled while the screen is locked.

#### Scenario: Forward from the menu
- **WHEN** the user picks a Bot from 「放进别的 Bot 的输入框」
- **THEN** that Bot's thread opens with the quote in its composer, and nothing is sent

### Requirement: Pending inserts stay in memory
Quotes waiting for a composer MUST be kept in memory only, keyed by thread. They MUST NOT be written to localStorage.

#### Scenario: Reload before opening
- **WHEN** the page reloads before the target composer has taken the quote
- **THEN** the quote is gone and nothing about it is in localStorage
