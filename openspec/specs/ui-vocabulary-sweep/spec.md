# ui-vocabulary-sweep Specification

## Purpose
Define the behavioral contract and invariants for ui vocabulary sweep in Lares, covering Arbitration and deletion reasons in Chinese; Digest tags labelled in Chinese.
## Requirements
### Requirement: Arbitration and deletion reasons in Chinese
The wake arbitration verdict and the transcript tombstone MUST show Chinese text taken from `vocab.ts`. An unknown reason MUST show 「其他原因」, and an empty reason MUST show 「未说明」. The raw decision or reason code MUST only appear in `title`.

#### Scenario: System and transcripts pages
- **WHEN** the system page and the 会话档案 tab render
- **THEN** no `granted`, `trusted_foreground_preferred`, `TOMBSTONE`, `user_requested` or `Grounded` text is visible

### Requirement: Digest tags labelled in Chinese
DigestTag labels MUST be Chinese, such as 追踪号, 游标, 摘要 and 回执. An expandable DigestTag MUST be a keyboard-operable button that exposes `aria-expanded`.

#### Scenario: Keyboard expand
- **WHEN** a compact digest tag is focused and activated with Enter
- **THEN** it expands and `aria-expanded` becomes true

