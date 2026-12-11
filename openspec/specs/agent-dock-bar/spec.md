# agent-dock-bar Specification

## Purpose
Define the behavioral contract and invariants for agent dock bar in Lares, covering Wide input bar instead of a corner card; Target picker and recent exchanges.
## Requirements
### Requirement: Wide input bar instead of a corner card
When opened, the page-level assistant MUST show an input bar at the bottom centre, at least 700px wide on a 1440px viewport and no wider than the viewport minus 1.5rem. The bar MUST stay below the top bar and above the small-screen navigation. Esc MUST close it back to the ball.

#### Scenario: Open with ⌘J
- **WHEN** the user presses ⌘J on a page without its own composer
- **THEN** a dialog appears, horizontally centred near the bottom, with a composer at least 660px wide that has focus

#### Scenario: Phone
- **WHEN** the viewport is 390px wide
- **THEN** the bar fits the width, sits above the bottom navigation and does not cause horizontal scrolling

### Requirement: Target picker and recent exchanges
The bar MUST show who will receive the message as a picker button. The picker opens a searchable radio list of Bots and teams. Recent exchanges MUST sit in a card above the bar that the user can collapse. Whether it is collapsed MUST be stored as the non-sensitive UI preference `agentBubble.history`. Message text MUST NOT be stored.

#### Scenario: Collapse the recent exchanges
- **WHEN** the user collapses the recent exchanges and reloads the page
- **THEN** the bar opens again with them collapsed and the toggle marked not pressed

#### Scenario: Pick another target
- **WHEN** the user picks a different Bot in the picker
- **THEN** the picker closes, the button shows the new name, and the composer sends to that Bot

