# drag-ghost Specification

## Purpose
Define the behavioral contract and invariants for drag ghost in Lares, covering Custom drag ghost.
## Requirements
### Requirement: Custom drag ghost
Dragging a message grip, an artifact card, an asset row or a message attachment MUST set a custom drag image. The image MUST be a pill with a kind badge, a single-line title of at most 42 characters, and an optional line saying where the item can be dropped. The pill MUST be built with text nodes only, never HTML parsing, and MUST be removed from the document right after the browser captures it.

#### Scenario: Drag a message
- **WHEN** the user starts dragging a message grip
- **THEN** the drag image is `drag-ghost` with the badge 引用 and the line 放到别的 Bot 上, and no `drag-ghost` element remains in the page afterwards

#### Scenario: Markup in a title
- **WHEN** the dragged title contains `<b>`
- **THEN** the ghost shows the literal text and contains no `b` element

