# market-cards Specification

## Purpose
Define the behavioral contract and invariants for market cards in Lares, covering Talent and pack cards say who, what and whether it is intact; One offer form.
## Requirements
### Requirement: Talent and pack cards say who, what and whether it is intact
Talent cards MUST show a distinguishable avatar, name, role title, a two-line summary, persona and tone, model tier and suited spaces, all through vocab terms with raw identifiers only in `title`. Cards MUST show 「摘要已核验」 only when the manifest digest recomputed in the client matches, and a visible warning otherwise. Pack cards MUST show member avatars, member and group counts and the groups the pack creates.

#### Scenario: Valid manifest
- **WHEN** the market lists a blueprint whose digest matches
- **THEN** its card shows 「摘要已核验」 and no raw identifiers such as `executive_concise`

### Requirement: One offer form
The try-out dialog and the pack offer dialog MUST share one form for 派驻空间 and 每日预算 with a hint, an invalid state for values outside 0 to 10, and the existing test ids. Loading MUST use the shared skeleton. Failures MUST be shown as an alert block and MUST NOT write anything.

#### Scenario: Invalid budget
- **WHEN** the budget is 11
- **THEN** the field is marked invalid, the hint says it must be 0 to 10, and 发放 Offer is disabled

