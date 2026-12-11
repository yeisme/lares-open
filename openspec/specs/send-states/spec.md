# send-states Specification

## Purpose
Define the behavioral contract and invariants for send states in Lares, covering Visible sending state; Failures are classified, uncertain sends are never retried; Delivery line.
## Requirements
### Requirement: Visible sending state
While a chat message is being posted, the thread MUST show it at the end as 发送中, with a spinner and the attachment count. On success it MUST be removed, because the control-plane snapshot is the source of truth and messages are not added optimistically.

#### Scenario: Normal send
- **WHEN** the user sends a message and the control plane accepts it
- **THEN** the outbox is empty, the composer is cleared, and the message appears from the snapshot

### Requirement: Failures are classified, uncertain sends are never retried
Failed sends MUST classify explicit 4xx or non-unknown stable rejections as `not_sent` (keeping composer text and showing「没发出去」with reason) and all other failures (no response, 5xx, `network_unavailable`, `provider_unknown`, `reconcile_required`, `internal_error`, `idempotency_conflict`, unrecognized codes) as `uncertain` (clearing composer, showing「不确定送到没有」with only 核对会话 and 复制内容, and NEVER rendering a retry button).

#### Scenario: Network drops during send
- **WHEN** the post fails with `network_unavailable`
- **THEN** the outbox shows 不确定送到没有 with 核对会话 and 复制内容, and there is no retry or resend button

#### Scenario: Team paused
- **WHEN** the post is rejected with `team_paused`
- **THEN** the outbox shows 没发出去 and the text is still in the composer

### Requirement: Delivery line
The last own message MUST show its delivery state as both an icon and text. An `unknown` state MUST offer 核对 (reload the thread) and no resend.

#### Scenario: Unknown delivery
- **WHEN** the last own message has delivery state `unknown`
- **THEN** it shows a question icon, the label, and a 核对 button

