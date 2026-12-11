## Why

The client has no public face yet: no license, a README written for developers, no way to bring Bots over from other apps, and no page that explains the product to someone who is not signed in. The backend half (import endpoints, demo script, installer) is built in parallel in `agent/personal-assistant`.

## What Changes

- **License.** Proprietary, closed-source commercial (all rights reserved, 2026 Yeisme), `license: UNLICENSED`. The root package keeps `private: true`; nothing is published.
- **README.** A short public README with a real mock-mode screenshot, a feature status table, a quick start that points at the backend demo and installer, and a 模型与费用 note: paid model calls are off by default and the backend opts in with `PA_SOCIAL_LIVE_LLM=1`. Developer details move to `docs/development.md`.
- **Import from other apps.**
  - `packages/contracts` gets the import types and parsers. original BFF client gets an HTTP transport and a mock transport for `POST /v1/import/preview` and `POST /v1/import/apply`.
  - The System page (偏好 section) gets a three-step panel: pick source and JSON, preview and select, apply and see results.
  - Nothing is written before apply. The import payload stays in memory and never goes to Web Storage.
  - An unknown or network result on apply offers only 重新预览. The same Idempotency-Key is reused only for a rate-limit retry of the same apply.
- **Public guide.** `#/guide` renders without a session or control plane: five surfaces with demo screenshots, plus the paid-model default.

## Impact

- Client only. The backend contract is read-only here; no cross-end integration was run (INTEGRATION_PENDING).
