# mobile-shell Specification

## Purpose
Define the behavioral contract and invariants for mobile shell in Lares, covering Five-slot bottom tab bar; Side pane is a bottom sheet on phones.
## Requirements
### Requirement: Five-slot bottom tab bar
At 820 px and below the bottom bar MUST show exactly five slots: Dispatch, Bots, Quests, Assets and More. More MUST open a bottom sheet listing every other scene (Market, Stats, System, Stage), MUST show as selected while one of them is the current route, and MUST return focus to itself when the sheet closes. The bar MUST leave `env(safe-area-inset-bottom)` free and MUST NOT mark the active slot with a coloured vertical bar.

#### Scenario: Opening More
- **WHEN** the user taps More at 390 px
- **THEN** a sheet lists Market, Stats, System and Stage, and choosing one navigates and closes the sheet

### Requirement: Side pane is a bottom sheet on phones
At 767 px and below, `?side=` content MUST render in a bottom sheet with a drag handle, half and full snap points, finger-following drag, close on release past the threshold, Esc, close button and overlay close. At 768 px and above it MUST keep the right-hand dock or overlay.

#### Scenario: Drag to close
- **WHEN** the user drags the handle down past 60 percent of the half height and releases
- **THEN** the sheet closes and the `side` parameter is removed from the address

