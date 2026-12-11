status: draft
owner: agent/lares
updated: 2026-12-09
openspec: openspec/changes/lares-commercial-growth-launch-v1

# Lares benchmark and product comparison

This comparison covers a single operator who researches projects, watches for changes and shares results. The Lares measurements come from the integrated native-research baseline (`b563ef8`). Commercial licensing, the ROI ledger and share export describe the Wave P1 contract at `cc501a7`. Competitor entries describe their deployment and billing models. Equivalent benchmark runs and current price quotes were unavailable for this edition. [Research baseline](../../openspec/changes/lares-native-research-watch-venture-v1/tasks.md) · [Commercial release status](../../openspec/changes/lares-commercial-growth-launch-v1/tasks.md)

## Deployment and buying model

| Product | Where the work and data go | What the buyer pays for | A reason to choose it |
| --- | --- | --- | --- |
| Lares | Desktop PGlite or owner-hosted PostgreSQL. A local model can keep inference local. Hosted BYOK and enabled connectors send their inputs to their providers. | Free self-hosted BYOK, optional paid entitlements. External model usage is billed by the provider. Managed cloud credits are a separate track. | You own the work history and need receipts for an AI team running across machines. [Architecture](../architecture/overview.md) |
| Manus | Hosted agent workspace and cloud execution. Check the selected service terms for region and retention. | Hosted plans and usage credits. | You want a managed agent to research and deliver a finished artifact. [Manus](https://manus.im/) |
| OpenClaw / ClawHub | Operator-hosted gateway. Model providers, message channels and installed skills determine the additional data destinations. ClawHub distributes skills. | Self-hosting costs and the selected model provider's billing. | You want to bring an assistant and community skills into an existing messaging channel. [OpenClaw docs](https://docs.openclaw.ai/) · [ClawHub](https://clawhub.ai/) |
| Claude Cowork | Works with user-authorized files and connectors. Local folder access still involves the Claude service for model processing. | Claude plan access and its applicable usage limits. | Your primary task is delegated work on selected documents with Claude. [Claude](https://claude.com/product/cowork) |
| Sintra | Hosted helpers use business context and connected apps. Confirm region, retention and connector permissions for the chosen plan. | A hosted subscription with its plan's usage allowances. | You want preconfigured business roles and shared business context. [Sintra](https://sintra.ai/) |
| n8n | Cloud or self-hosted workflow execution. Data destinations depend on the nodes in each workflow. | Self-hosted Community Edition or paid plans based on workflow executions. Model calls may have a separate provider bill. | You want a visual workflow canvas and a large integration catalog. [n8n pricing](https://n8n.io/pricing/) · [Hosting](https://docs.n8n.io/hosting/) |

## Engineering evidence and limits

| Product | Unchanged watch and savings | Initial Web entry JS (gzip) | Node listening ports | Unknown external outcome |
| --- | --- | --- | --- | --- |
| Lares | Deterministic unchanged receipt uses 0 LLM tokens. Dollar savings require an explicit counterfactual unit price. | **25.6 KiB gz** for the baseline entry chunk | **0** for the stdio `lares-node` process | RunKernel exposes reconciliation only while the outcome is unknown. |
| Manus | No equivalent run measured | Unmeasured | Hosted sandbox, no equivalent node measured | Unverified |
| OpenClaw / ClawHub | Depends on configured jobs and skills | Unmeasured | Gateway deployment differs from a stdio worker | Unverified |
| Claude Cowork | No equivalent run measured | Unmeasured | No equivalent worker measured | Unverified |
| Sintra | No equivalent run measured | Unmeasured | Hosted service, no equivalent worker measured | Unverified |
| n8n | A workflow can poll and branch without an LLM node. Cost depends on hosting and executions. | Unmeasured | Workflow worker deployment dependent | Depends on workflow state and retry configuration |

**How to reproduce the Lares row**

1. Build the comparison revision with `bun run build:web`, then run `node scripts/check-bundle-budget.mjs`. The script gzips each `index-*.js` entry and divides bytes by 1024. Lazy chunks, CSS, server and desktop binaries fall outside this metric. [Budget script](../../scripts/check-bundle-budget.mjs)
2. Run an unchanged GitHub Release check on a warmed watcher and inspect its receipt for status, model tokens and dispatched actions. Example arithmetic for 100 such checks is 100 × $0.015 = $1.50 in modeled savings. Provider invoices, network requests and hosting are separate inputs. [Watchdog specification](../../openspec/specs/zero-llm-watchdogs/spec.md)
3. Inspect listening sockets for the running `lares-node` PID. The claim is scoped to the node binary. The Hub has an HTTP port and targets behind forwarded ports can also have listeners. [Node protocol](../../node/)
4. Open an existing unknown run in the inbox and reconcile it against the original receipt. Count actual external side effects before the run and after reconciliation to verify a read-only recovery. [Operator guide](../USER_GUIDE_UPGRADE.md)

For a cross-product measurement, record the edition, runtime, deployment region, model, polling interval, cache state, input and time window. An unmeasured cell carries no performance ranking.
