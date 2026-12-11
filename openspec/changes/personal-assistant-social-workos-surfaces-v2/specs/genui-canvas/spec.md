# Capability: genui-canvas

## ADDED Requirements

### Requirement: Whitelisted GenUI renderer
The client SHALL render only the eight whitelisted GenUI block types: decision_matrix, quest_plan, param_form, diff_proposal, budget_receipt, standup_digest, ecosystem_artifact, preference_nudge. An unknown type MUST render a collapsed safe card without raw content. Text MUST be rendered as text nodes.

#### Scenario: Unknown block
- **WHEN** a block has type `fancy_widget`
- **THEN** a collapsed card titled "未识别的卡片" is rendered and its payload is not shown

#### Scenario: Budget receipt unknown
- **WHEN** a budget receipt has pending or unknown paid amount
- **THEN** the card shows "未知" and never 0

#### Scenario: Locked artifact
- **WHEN** `locked=true` and an ecosystem_artifact block arrives
- **THEN** only `redacted_preview` is rendered

### Requirement: Dual cursor canvas
The canvas SHALL provide `coedit`, `diff` and `source` views. The preview frame MUST use `sandbox="allow-scripts"` and MUST NOT include `allow-same-origin`. Block diff MUST be a pure function in `@pa/client-core`.

#### Scenario: Sandbox attribute
- **WHEN** the preview frame is rendered
- **THEN** its sandbox attribute equals `allow-scripts`

#### Scenario: Hunk keys
- **WHEN** a proposal has two hunks and the user presses `]`, `A`, `]`, `X` and enters a reason
- **THEN** hunk 1 is accepted, hunk 2 is rejected with the reason, the merged text matches, and a preference_nudge card appears

#### Scenario: Optimistic lock conflict
- **WHEN** a hunk decision returns 409
- **THEN** the canvas refetches the document and does not merge silently

### Requirement: Tier 2 gate for external write-back
External write-back to Pinax, DriveBridge or Feishu MUST be disabled until a Tier 2 approval for the `payload_digest` is granted.

#### Scenario: Unapproved write-back
- **WHEN** no Tier 2 approval exists for the digest
- **THEN** the write-back button is disabled with an explanation

#### Scenario: Locked canvas
- **WHEN** `locked=true`
- **THEN** canvas text is `redacted_preview` and the ⌘K command box is disabled
