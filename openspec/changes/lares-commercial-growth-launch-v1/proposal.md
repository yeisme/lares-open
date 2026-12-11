# Commercial growth launch

## Why

An independent operator can already turn research into a monitored venture. Before paying for a Pack, that operator needs to see its output. Before passing a replay or a cost estimate to a client, they need to know what leaves their workspace and how the estimate was calculated.

## What Changes

- Keep self-hosted BYOK available on Free. Add offline-verifiable paid plans, Polar fulfillment, Founding seats, referrals, brand permissions and three dry runs per official Pack. [Licensing and Polar MoR](specs/commercial-licensing-and-polar-mor/spec.md)
- Give owners an interactive HTML export and a revocable public link for a redacted snapshot. A desktop clone link opens the Pack preview for consent. [Replay sharing and deep links](specs/dlp-shareable-replays-and-deeplinks/spec.md)
- Show the inputs behind estimated savings, render an SVG opportunity quadrant and weekly poster, and export deployment-specific evidence for procurement in the commercial EN/ZH workflow. [Ledger and procurement](specs/roi-ledger-and-procurement-kit/spec.md)

## Impact

The frozen data contract at `cc501a7` is shared by the control plane, SDK, explicit mocks, Web, CLI and MCP. Desktop owns import link validation. The Web surfaces use existing navigation and locale infrastructure. The launch kit documents prices, operating procedures and public copy. Runtime acceptance is tracked by the integration owner. [Contract](../../../packages/contracts/src/commercial-growth.ts) · [Tasks](tasks.md) · [Launch kit](../../../docs/launch/PRODUCT_HUNT_LAUNCH.md)
