# Capability: send-states

## ADDED Requirements

### Requirement: Visible sending state
While a chat message is being posted, the thread MUST show it at the end as 发送中, with a spinner and the attachment count. On success it MUST be removed, because the control-plane snapshot is the source of truth and messages are not added optimistically.

#### Scenario: Normal send
- **WHEN** the user sends a message and the control plane accepts it
- **THEN** the outbox is empty, the composer is cleared, and the message appears from the snapshot

### Requirement: Failures are classified, uncertain sends are never retried
A failed send MUST be classified as `not_sent` when the control plane explicitly rejected it: a 4xx, or a stable rejection code with no HTTP status, other than unknown-class codes. Any other failure MUST be classified as `uncertain`: no answer, `network_unavailable`, `provider_unknown`, `reconcile_required`, `internal_error`, `idempotency_conflict`, a 5xx, or an unrecognised code without status.

For `not_sent`, the text MUST stay in the composer and the outbox MUST say 「没发出去」 with the reason.

For `uncertain`, the composer MUST be cleared and the outbox MUST say 「不确定送到没有」. It MUST offer only 核对会话 (reload the thread) and 复制内容, and MUST NOT render a retry button.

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
