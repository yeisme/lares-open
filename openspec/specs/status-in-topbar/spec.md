# status-in-topbar Specification

## Purpose
Define the behavioral contract and invariants for status in topbar in Lares, covering Connection state lives in the top bar; Action strip only when the user must act; Link status as text.
## Requirements
### Requirement: Connection state lives in the top bar
The control-plane connection state MUST be shown as a chip inside the top bar (`connection-status-badge` with `data-connection`). While recovering, the chip MUST turn into 「恢复同步中」 plus a 「重同步」 button, with the reason in a popover. No full-width banner may be inserted above the page for synchronized or recovering states.

#### Scenario: Synchronized
- **WHEN** the snapshot is synchronized
- **THEN** the chip sits in the top bar and `action-strip` is absent

### Requirement: Action strip only when the user must act
A strip above the page MUST appear only when the control plane is unavailable. It MUST offer 重新连接 and 关闭, and it MUST reappear after a later disconnect.

#### Scenario: Unavailable
- **WHEN** the connection becomes unavailable
- **THEN** `action-strip` appears with role alert

### Requirement: Link status as text
Runtime and connector status MUST be shown as text chips (for example 「运行时 2/4」), with an alert icon when any is in error. The trigger's accessible name MUST contain its visible text.

#### Scenario: Read the chip
- **WHEN** two of four runtimes are ready
- **THEN** `runtime-lights` reads `2/4`

