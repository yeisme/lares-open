## ADDED Requirements

### Requirement: Local composer commands
The `/` menu MUST list local composer commands first, in a group labeled 「输入框」. A local command MUST appear only while its capability exists:
- `/upload` needs session attachments and upload.
- `/attach` needs session attachments.
- `/quote` needs a last message from the other side.
- `/dispatch` needs a dispatch target that is not blocked and no control-plane `/dispatch`.
- `/canvas` needs an interactive canvas.
- `/incognito` needs an incognito store.
- `/hire` and `/app` need the summon drawer.
- `/clear` and `/mention` are always present.

A local command that is no longer available when run MUST NOT execute.

Local client commands with no argument MUST run on the first pick, within the same key or pointer gesture. `/clear` MUST clear attachments and quotes and offer 撤销, which restores them.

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
