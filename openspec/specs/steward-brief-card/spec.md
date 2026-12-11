# steward-brief-card Specification

## Purpose
Define the behavioral contract and invariants for steward brief card in Lares, covering Spend and unknown; Watched items and decisions.
## Requirements
### Requirement: Spend and unknown
The card MUST show spend as 「已用 X / 预算 Y」. Unknown spend MUST read 「未知」 and MUST NOT be summed into 0.

#### Scenario: Unknown spend
- **WHEN** `unknown_tokens` is non-zero
- **THEN** 「未知」 is shown next to the used figure

### Requirement: Watched items and decisions
Overdue, due-today and high-priority items MUST render as rows with a status chip (shape plus text). Pending decisions MUST be rendered with `InboxRow` so approving, denying and opening behave as on the dispatch inbox.

#### Scenario: 404 hides
- **WHEN** the steward overview returns 404
- **THEN** the card renders nothing

#### Scenario: Pending approval
- **WHEN** the brief reports pending approvals
- **THEN** the card lists them as inbox rows with approve and deny

