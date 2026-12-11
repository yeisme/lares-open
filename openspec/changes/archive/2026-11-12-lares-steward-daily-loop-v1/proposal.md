## Why

L2 asks the user to live with the steward Bot for seven days. The first-run path is a bare settings form, the morning brief is one paragraph plus a footer line, the Tier 2 approval preview shows no before/after content, and nothing answers "did the steward behave today".

## What Changes

- **U1 Setup wizard.** A 3-step dialog (model route, daily budget, send a test) over the existing `PUT /v1/steward/settings` (with `expected_revision`) and `POST /v1/steward/test`. The Today page shows an entry while the steward is not ready. The settings panel stays for later edits.
- **U2 Brief card.** Spend reads 「已用 / 预算」, unknown reads 「未知」 and never 0. Watched items (overdue, due today, high priority) are rows with a status chip. Pending decisions reuse `InboxRow`. The card still hides itself on 404.
- **U3 Approval diff.** The Tier 2 preview shows a short digest code and, when the intent carries before/after text, a word diff built from `wordDiff` / `htmlToText`. The approve request already sends `payload_digest` and `intent_revision` from the opened anchor; a unit test pins this.
- **U4 Acceptance panel.** A 「管家验收」 tab under 设置 → 统计 shows per-day: brief delivered, spend vs budget, unapproved external writes. It reads `GET /v1/steward/briefs`. Fields the backend does not provide show 「未知」.

## Impact

- Client only. `StewardTransport` gains `briefs(limit)`; `ActionIntentItem` gains optional `preview_before` / `preview_after` (absent = no diff).
- No storage keys, routes or testids are renamed.
