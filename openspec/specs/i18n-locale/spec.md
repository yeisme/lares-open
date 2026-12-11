# i18n-locale Specification

## Purpose
Define the behavioral contract and invariants for i18n locale in Lares, covering Chinese default, English available, switchable in settings.
## Requirements
### Requirement: Chinese default, English available, switchable in settings
The UI MUST default to zh-CN, offer en, and support `system`. The `locale` preference MUST go through the safe preference whitelist and set `<html lang>`. zh-CN and en tables MUST have identical keys and placeholders. The vocab tables MUST keep their exported API and provide English labels. Missing keys MUST fall back without throwing.

#### Scenario: Switch to English
- **WHEN** the user picks English in system preferences
- **THEN** the nav, page titles and connection badge are English and `<html lang>` is `en`

