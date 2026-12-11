## ADDED Requirements

### Requirement: Recent references lead the `@` menu
The client MUST remember recently used references as `bot:`, `team:` or `artifact:` keys with a timestamp, capped at 20 and never including body text. A successful send MUST record the message's Bot and team mentions, its attached assets, and the current thread's Bot or team.

When the `@` query is empty and has no scope prefix, the menu MUST start with a 「最近」 group of at most 5 items, newest first. Each row's detail MUST say how long ago it was used. Items shown in 「最近」 MUST NOT repeat in the groups below. Refs no longer in the snapshot MUST be skipped. The group MUST NOT appear for `#`, for a non-empty query, or for a scoped query. Assets MUST NOT appear in it when session attachments are unavailable.

#### Scenario: Recent Bot first
- **WHEN** the user sends a message that mentions Bot Pinax and then types `@`
- **THEN** the first group is 「最近」 and its first row is Pinax with detail starting 「刚刚」

#### Scenario: Query hides recent
- **WHEN** the user types `@助`
- **THEN** no 「最近」 group is shown

#### Scenario: Stale ref skipped
- **WHEN** a remembered Bot no longer exists in the snapshot
- **THEN** it does not appear in 「最近」
