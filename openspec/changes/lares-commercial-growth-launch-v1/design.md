# Commercial launch design

## From checkout to an offline grant

The owner requests checkout for a catalog plan. The control plane supplies the price and product mapping, associates the owner and optional referral with the order, and returns the Polar checkout URL. Polar is the merchant of record. The browser redirect lets the UI poll status. A signed webhook supplies the payment evidence.

Verify the Standard Webhooks signature on the original body and check timestamp freshness before parsing the event. Bind the product, order and owner to the checkout. Record successful processing, grant, Founding allocation and referral credit atomically. Deduplicate both delivery IDs and fulfillment for the same purchase across event types. On an ambiguous outcome reconcile the original order. A failed signing or storage attempt must remain recoverable without a second allocation.

Keep the Ed25519 private key on the issuer. An installation needs only its pinned public key to verify a delivered license. Evaluate expiry and default 14-day grace on read. A known revocation overrides grace. A disconnected verifier learns about a new revocation when its state is reconciled. Downgrade gates paid capabilities while retaining access to existing user data.

Plan features determine effective entitlements. In particular Studio includes shared approvals and Agency enables custom branding. Founding also includes custom branding. Trial usage is keyed by owner and Pack and updated with the dry-run receipt. Sample output can be inspected before a separate import.

## From an owner record to a public snapshot

Resolve the source under owner authorization, select display fields, redact and safely encode untrusted text for its HTML, JSON, URL or SVG context. Re-scan the final artifact before storing a share or exposing any URL. Feed both export modes from this single sanitized record. The offline file contains the viewer and its data. An unlisted hosted copy resolves only by opaque slug and checks publication, revocation and expiry on each new request.

Serve public pages on a storage-isolated origin or an equivalently isolated sandbox with working inline interactions. Strip inbound cookies at the public boundary, omit Set-Cookie and apply the restrictive CSP, no-referrer and no-framing headers. A URL path by itself shares the Hub's origin and cannot supply this isolation. Owner list and revoke calls stay on the authenticated control plane. Withdrawing a hosted resource cannot recall copies already downloaded.

Desktop validates the import URI and maps allowed values to a Pack preview on `/bots`. The canonical builder emits bounded `pack`, `ref` and `share` identifiers. The receiver additionally supports a validated public HTTPS `source`. Selecting the external link cannot supply the confirmation required for installation.

## From receipts to a client-facing report

The ledger reads the owner's watcher, decision, goal and usage evidence for one window. It returns observed activity and spend alongside assumptions for polling, zero-output decisions and labor. The UI shows coverage, currency, period and generation time. A poster is a projection of the dated week, so changing its orientation cannot alter the values. Procurement joins audit-chain verification to deployment controls, records degraded checks, and releases redacted Markdown after review.

The `/system` panel holds licenses, branding, referrals and procurement. Pack trials and the three onboarding actions live on `/bots`. Opportunity and swarm cards own sharing. ROI and poster downloads live on `/audit`. An app-local commercial dictionary consumes the existing locale provider. These additions fit the 5+1 shell, use pure SVG and preserve the frozen design system. [ADR 0010](../../../docs/adr/0010-web-vnext-directory-tree-and-beeswarm.md)

## Delivery and verification

The P0 contract and P4 documentation can be reviewed at this base. P1–P3 and integration require an assembled build. Verify successful and rejected operations through real entry points, restart persistence, owner isolation, device locks, browser storage isolation and offline file interaction. A deterministic fixture can demonstrate webhook processing. Confirming live Polar fulfillment requires a corresponding provider event and order. [Acceptance checklist](tasks.md)
