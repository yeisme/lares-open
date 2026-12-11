# Capability: genome-workshop

## ADDED Requirements

### Requirement: Six-layer genome editor
The client SHALL provide a genome editor with six layers: appearance, soul, charter, loadout, compensation guard and career. Saving MUST send `PATCH /v1/social/bots/:bot_ref/genome` with `If-Match`. A 409 response MUST offer a reload and MUST NOT overwrite the remote change.

#### Scenario: Revision conflict
- **WHEN** the PATCH returns 409 `revision_conflict`
- **THEN** the editor shows a conflict message with a reload action and keeps the local draft unsaved

#### Scenario: Unknown spent budget
- **WHEN** `spent_today_units` is unknown
- **THEN** the guard shows "未知" and never shows 0

#### Scenario: Redline limit
- **WHEN** a seventh redline is added
- **THEN** the field shows an inline error and the save button is disabled

### Requirement: Lazy turntable with disposal
Three.js MUST be loaded with dynamic `import('three')` only when the 3D preview is expanded, reusing `ModelTurntable`. The client MUST dispose geometry, materials, textures, the renderer, animation frames and observers when the panel closes, the Bot changes, or the route changes. A GLB over 12MiB or failing to parse SHALL fall back to the SVG preview.

#### Scenario: No three outside the workshop
- **WHEN** `#/dispatch` and `#/bots` load without opening the 3D preview
- **THEN** no network request for the three chunk is made

#### Scenario: Dispose on close
- **WHEN** the 3D preview is closed
- **THEN** the dispose hook runs once and no animation frame remains scheduled

#### Scenario: Oversized model
- **WHEN** the `model_ref` GLB is larger than 12MiB
- **THEN** the SVG preview is shown with a reason and saving is still allowed

### Requirement: Promotion needs human approval
The client SHALL show a PromotionProposal card only when the control plane reports thresholds met, and SHALL call `promotion/approve` only after an explicit click. The client MUST NOT compute eligibility or unlock Lead rights locally.

#### Scenario: Approve promotion
- **WHEN** the user clicks "批准晋升"
- **THEN** one approve request is sent and the stamp moment runs, or a static stamp under reduced motion
