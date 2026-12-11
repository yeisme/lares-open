# Capability: steward-approval-diff

## ADDED Requirements

### Requirement: Digest code and diff
The Tier 2 approval preview MUST show a short digest code (first 8 hex characters). When the intent has `preview_before` and `preview_after`, it MUST show a word diff using `htmlToText` and `wordDiff`; otherwise no diff block is shown.

#### Scenario: Before and after present
- **WHEN** both texts exist
- **THEN** `approval-diff` shows deleted and inserted words

### Requirement: Bound approval
The approve request MUST carry `payload_digest` and `intent_revision` of the opened anchor.

#### Scenario: Approve
- **WHEN** the user approves
- **THEN** the request has the opened digest and revision
