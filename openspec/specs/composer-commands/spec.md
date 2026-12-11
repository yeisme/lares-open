# composer-commands Specification

## Purpose
Define the behavioral contract and invariants for composer commands in Lares, covering Local composer commands; Argument candidates.
## Requirements
### Requirement: Local composer commands
The `/` menu MUST list local composer commands first under「输入框」, showing each only when its capability exists (`/upload`, `/attach`, `/quote`, `/dispatch`, `/canvas`, `/incognito`, `/hire`, `/app`, plus always-present `/clear` and `/mention`). Unavailable commands MUST NOT execute. Zero-argument local commands MUST run immediately on first pick; `/clear` MUST clear attachments and quotes with an 撤销 option to restore them.

#### Scenario: Upload from the keyboard
- **WHEN** the user types `/upload` and presses Enter
- **THEN** the file dialog opens and the chosen files appear as upload cards

#### Scenario: Clear and undo
- **WHEN** the tray has one asset and one quote and the user runs `/clear`
- **THEN** the tray empties, a notice says 「已清空 1 项附带、1 条引用」, and 撤销 restores both

#### Scenario: Missing capability hides the command
- **WHEN** session attachments are unavailable
- **THEN** `/upload` and `/attach` are not listed

### Requirement: Argument candidates
When a pending command's hint lists two or more simple values separated by `|`, the composer MUST show those values as a list titled `/<name> 的可选值`. Typing MUST filter the list, and picking a value MUST run the command with that value. When no value matches, Enter MUST run the command with the typed text.

#### Scenario: Pick a mode
- **WHEN** the user picks `/mode`, types `pl`, and presses Enter
- **THEN** the command runs with argument `plan`

