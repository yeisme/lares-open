## Why

The audit page shows only decisions and logs, with no view of how much got done, what failed, or when work happens; the user wants 审计 to become 统计 with richer statistics. The settings page has no Skills or MCP management, so the user cannot see which skills and MCP services exist, enable or disable them, or know which Bot uses what. Connectors can only be inspected, not added, and there is no choice between the native integrations and reused open-source frameworks (Hermes Gateway, OpenClaw). Bots have no tool management: the client cannot see or change which tools, skills, and MCP services a Bot may use, or when it must ask for approval. New-Bot creation asks for too much up front. The composer `@` mentions Bots but not assets. Apart from the dispatch and task pages, most lists have no right-click menu.

## What Changes

- 统计: the 「审计」 page is renamed 「统计」; `#/stats` is the new address, and `#/audit` redirects there with its query kept. A new 「概览」 tab is the default.
  - It splits 「现在」 (counted from the snapshot, always shown) from 「历史」 (from `stats_rollup`).
  - The overview covers: KPIs with comparison to the previous period, a daily stacked bar chart, a weekday × hour heatmap with the busiest slot, and a breakdown table by Bot / runtime / connector / team.
  - The period and dimension are written into the URL; table rows have a right-click menu.
  - The success rate excludes unknown and cancelled runs. Unknown outcomes are always listed separately. When there are no known outcomes the rate shows 「—」, not 0%.
  - 用量与花费, 路由, 待决策, 决策记录, and 审计日志 move under 统计 as their own tabs.
- Settings get a new 「Skills 与 MCP」 section.
  - Skills: source filter (Yeisme / imported / local / made by Agent), search, enable and disable. Invalid skills have no toggle and explain why. A right-click menu offers enable/disable, open the Bots that use it, and copy the skill name.
  - MCP: connection state, credentials shown only as set / not set, and each tool's risk (read-only / changes things / external or costs money / unknown). Actions are probe, enable/disable, and add a service.
  - Adding a service takes only a name, a transport, and a command or address; it collects no credentials. The list shows only the host or command name.
- Connector setup: the connectors page gets a framework catalog.
  - The catalog has two kinds of entry: native ones (built-in Webhook / Feishu) and reused open source (Hermes Gateway, OpenClaw). Each shows its license, platforms, state, and setup steps.
  - Frameworks that are not installed or not supported cannot be used to create a connector.
  - The create form collects no secrets; secret fields only point to the control plane's credential entry.
  - Connectors created here can be removed after confirmation; existing ones cannot.
  - The runtime panel lists runtime framework hookup states.
- Bot tools: the Bot inspector gets a new 「工具」 tab (key 8), covering built-in tools with risk labels, Skills, MCP services narrowed to individual tools, and the approval level (不用批 / 改东西前批 / 每次都批).
  - Saves send only the changed fields and are revision-guarded; on conflict the panel reloads and says so.
  - 「交给 Agent 配置」 first shows a suggestion as a diff marked 「还没生效」. It is written only after the user applies it, and is recorded as configured by the Agent.
- Simple new-Bot creation: only a name and a job are needed. The 「它负责什么」 note is folded under 「可选」. The dialog explains that tools follow the job's defaults and can be adjusted later in 工具 or handed to the Agent.
- `@` assets: composer `@` merges snapshot outputs with library assets in a separate 「资产」 group, with recently used items first. Inserting one adds a single asset reference.
- Right-click menus: chat bubbles (copy text, turn into a todo, copy the message id), the Bot management table (open the chat, configure tools, edit, select, view stats and usage, copy the name), connector message rows, the stats breakdown table, Skills, and MCP. Every menu also opens with `Shift+F10` and the context-menu key.

## Impact

- Changes only `apps/web`, `packages/contracts` (new client-owned, optional `assistant.tooling.v1` contract), `packages/client-core`, and the original BFF client mock. The real control-plane endpoints are described in `docs/integration/tooling-stats-backend-handoff.md` (INTEGRATION_PENDING).
- Each feature is enabled only when its capability is declared: `stats_rollup`, `skills_registry`, `mcp_servers`, `bot_tools`, `connector_setup`. Undeclared features show an honest 「控制面未提供…」 message, with no fake data and no writes.
- Unknown risk is treated as the highest risk, and an unknown approval level is treated as `always`. The client stores no credentials, and localStorage gains nothing new.
