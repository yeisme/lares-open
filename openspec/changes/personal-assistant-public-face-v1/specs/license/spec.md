# Capability: license

## ADDED Requirements

### Requirement: Proprietary license
The product is closed-source commercial software. The repository SHALL ship a proprietary `LICENSE` ("Copyright (c) 2026 Yeisme. All rights reserved." with no grant of rights outside a separate written agreement), and package.json SHALL declare `"license": "UNLICENSED"` while keeping `"private": true`. No source file, README, or guide SHALL describe the project as open source.

#### Scenario: Package metadata
- **WHEN** package.json is read
- **THEN** `license` SHALL be `UNLICENSED` and `private` SHALL be `true`

#### Scenario: No copyleft dependency in the shipped runtime
- **WHEN** the production dependency tree is scanned for licenses
- **THEN** no runtime dependency SHALL be GPL, AGPL, LGPL, SSPL, or another copyleft license unless it is recorded with a justification in the docs
