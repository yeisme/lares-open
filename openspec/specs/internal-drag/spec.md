# internal-drag Specification

## Purpose
Define the behavioral contract and invariants for internal drag in Lares, covering Upload prompt only for files from outside; Thumbnails are not drag sources.
## Requirements
### Requirement: Upload prompt only for files from outside
The asset library MUST show 「松开即可上传」 only when files are dragged in from outside the page. A drag carrying the artifact marker, the in-app marker, or one that started inside the page MUST NOT show it, even if the browser also lists `Files`. The prompt MUST clear when the drag leaves the library, on drop, and on dragend.

#### Scenario: Drag an asset card
- **WHEN** the user drags a library card (grid or list)
- **THEN** no upload prompt appears, and the card can be dropped into the Agent composer as an attachment

#### Scenario: Drag a file in and back out
- **WHEN** the user drags a file from the system over the library and then out again
- **THEN** the prompt appears while over the library and disappears after leaving

### Requirement: Thumbnails are not drag sources
Thumbnail images MUST NOT be draggable on their own; the card is the only drag source.

#### Scenario: Inspect a card
- **WHEN** a library card is rendered
- **THEN** the card is draggable and none of its images are

