# roi-ledger-and-procurement-kit Specification

## Purpose

Give an owner an inspectable account of avoided model calls, a portable weekly report, and deployment evidence a prospective customer can review.

## Requirements

### Requirement: Transparent ROI and Zero-LLM Savings Ledger

`GET /v1/stats/roi-ledger` SHALL aggregate the owner's observed unchanged watcher checks, zero-output Gemini Decision 1 calls, completed goals and recorded model spend for the requested window. The `lares.roi_savings_ledger.v1` response SHALL expose assumptions, counts, estimated hours and labor value, actual spend, daily series and the generated timestamp. Reported monetary savings SHALL be labeled estimates.

#### Scenario: An owner checks the arithmetic for a covered period

- **WHEN** the ledger contains 100 unchanged checks and 10 GD1 zero-output calls
- **THEN** at the default assumed USD rates of 0.015 per poll and 0.008 per zero-output decision, the two avoided-cost estimates are $1.50 and $0.08. GD1 input can incur charges. Labor value uses the disclosed estimated hours and default $60/hour. The multiple uses total estimated savings divided by the greater of actual spend and $1, rounded to one decimal place.

#### Scenario: Spend is missing for part of the selected window

- **WHEN** an input required for a total cannot be established
- **THEN** the surface exposes the missing coverage or an unavailable ledger and withholds unsupported figures. A measured zero uses the normal formula. The UI may display demo data only in explicit mock mode.

### Requirement: SVG opportunity quadrant and Weekly Battle Report Poster

The opportunity card SHALL offer a pure SVG 2D Opportunity Quadrant with startup-cost advantage on X, monetization clarity on Y and personal fit encoded by bubble size. The audit view SHALL provide a 7/30-day trend and a pure SVG Weekly Battle Report Poster in both 16:9 and 9:16 using the selected week's ledger. Outbound artifacts SHALL pass DLP.

#### Scenario: An owner selects a candidate and exports a weekly report

- **WHEN** a bubble is selected, or the owner switches the poster between landscape and portrait
- **THEN** the matching candidate card is highlighted, and both poster sizes show the same dated weekly figures and units. Generating the SVG requires no external chart service or model call.

### Requirement: Enterprise Security and Procurement Kit

`GET /v1/audit/procurement-kit` SHALL build an owner-authorized `lares.procurement_kit.v1` from the current deployment. It SHALL disclose version, deployment mode, audit chain verification and entry count, DLP and SSRF state, zero-port node count, and evidence for individual controls including device lock, kill switch and sensitive-path protection. The downloadable Markdown SHALL be redacted.

#### Scenario: An audit chain fails verification

- **WHEN** the owner generates the procurement report
- **THEN** the report records the failed check and the affected control as degraded. Each control distinguishes enforced, advisory and degraded evidence. The export carries the generation time and omits secrets, personal identifiers and private topology. It makes no certification claim.

### Requirement: English and Chinese across the commercial workflow

The Web client SHALL reuse the existing locale provider and keep new commercial strings in the app, preserving the frozen `packages/ui-kit/*` and ADR 0010 navigation. The `en` and `zh-CN` experiences SHALL cover onboarding, billing, all seven Pack trials, watchers, opportunity sharing, ROI/poster and procurement.

#### Scenario: An owner changes language mid-preview

- **WHEN** the owner switches between EN and 中文 with a Pack or share preview open
- **THEN** labels, instructions, errors and export choices use the selected language while identifiers, entitlement, source data and trial usage stay the same. Switching locale does not submit a trial, payment or import.
