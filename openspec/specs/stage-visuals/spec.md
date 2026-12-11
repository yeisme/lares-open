# stage-visuals Specification

## Purpose
Define the behavioral contract and invariants for stage visuals in Lares, covering Calm, legible isometric stage; Walking is a transition and respects reduced motion; Small stage stays uncluttered.
## Requirements
### Requirement: Calm, legible isometric stage
LiveStage MUST draw the six zones as one slab with visible thickness, tiles tinted from theme tokens in alternating shade, and one restrained furniture group per zone. Zone labels MUST sit beneath their zone in the full stage and MUST NOT be drawn in the small split stage. Members MUST be seated by rank within their zone so that two members never share a position, even if the control plane reports the same seat index. Colours MUST come from theme tokens.

#### Scenario: Two members report the same seat
- **WHEN** two members in the same zone have the same `seat.index`
- **THEN** their buttons have different positions

### Requirement: Walking is a transition and respects reduced motion
When a member changes zone the list item MUST move by a CSS transition and the figure MUST show the walking pose for the transit. With reduced motion (system preference or the local preference) no member MUST be marked as walking and the transition MUST be effectively instant.

#### Scenario: Reduced motion
- **WHEN** reduced motion is on and a member changes zone
- **THEN** no list item has `data-walking`, and its computed transition duration is not longer than 10 ms

### Requirement: Small stage stays uncluttered
In split and strip modes only attention bubbles MUST be always visible; other bubbles MUST appear on hover or keyboard focus and MUST remain in the accessible name. The keyboard assign menu MUST use the shared Select.

#### Scenario: Dispatch mini-stage
- **WHEN** the dispatch page shows the split stage with two members at work desks
- **THEN** no two bubbles overlap until one member is hovered or focused

