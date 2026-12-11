status: superseded
owner: agent/lares
updated: 2026-11-19
openspec: openspec/changes/lares-agent-team-ux-v1

# Statistics, Skills, MCP, Bot tools and connector setup: backend handoff

Status: `INTEGRATION_PENDING`. The frontend and the contract-derived mock (`packages/api-mocks/src/tooling-mock.ts`) are done and accepted; the real control plane has not been integrated yet.

Contract: `assistant.tooling.v1` (`packages/contracts/src/tooling.ts`). The client normalizes every response fail-closed: unknown enum values fall back to the most conservative value, invalid entries are dropped, and the client never fills in data the server did not send.

Client entry points:

| Feature | Address |
| --- | --- |
| Statistics overview | `#/stats` (`#/audit` redirects here) |
| Skills and MCP | `#/system?section=tools` |
| Connector framework catalog | `#/system?section=connectors` |
| Bot tools | Agent 工作区「工具」 tab, `#/bots?c=bot:<ref>&pane=tools` |

## Capability declaration

Each endpoint is requested only when the matching flag under `features` in `GET /v1/capabilities` is strictly `true`. A missing flag means not provided: the area shows 「控制面未提供…」, makes no writes, and does not fall back to a local estimate.

| Field | Endpoints |
| --- | --- |
| `stats_rollup` | `GET /v1/stats/rollup` |
| `skills_registry` | `GET /v1/skills`, `PATCH /v1/skills/{ref}` |
| `mcp_servers` | `GET/POST /v1/mcp-servers`, `PATCH /v1/mcp-servers/{ref}`, `POST /v1/mcp-servers/{ref}/probe` |
| `bot_tools` | `GET/PATCH /v1/bots/{ref}/tools`, `POST /v1/bots/{ref}/tools/suggest` |
| `connector_setup` | `GET /v1/connector-frameworks`, `POST /v1/connectors`, `DELETE /v1/connectors/{ref}` |

## Write rules

- `PATCH` sends `If-Match: <revision>`. When the revision is stale the server MUST return `revision_conflict`; the client then reloads and tells the user. There are no optimistic updates.
- `POST` requests that create something send `Idempotency-Key`.
- When the writer kill-switch is on, the server returns `writer_unavailable`.
- Every write should leave a record in the audit log (`AuditEntry`), so it shows up under 统计 · 审计日志.

## Endpoints

### `GET /v1/stats/rollup`

Response: `{ schema, generated_at, days: StatsDay[], breakdown: StatsBreakdownRow[], heatmap?: number[7][24], tools?: StatsToolRow[] }`

- `StatsDay`
  - `day`: `YYYY-MM-DD`. Entries with an invalid date are dropped.
  - counts: `completed`, `failed`, `cancelled`, `unknown`, `todos_created`, `todos_done`, `decisions`. A negative or non-integer value is counted as 0.
  - `unknown` is a run whose outcome is not yet known (reconcile_required, a lost connection, and so on). It MUST NOT be counted as `failed`, because the client excludes it from the success rate and lists it separately.
  - optional: `tool_calls`, `approvals`, `approval_wait_p50_ms` (median time a run waited for the user's approval that day). Leave a field out when it was not counted; an invalid value is dropped, never counted as 0. The client sums only reported days and shows 「n/N 天有数」.
- `StatsBreakdownRow`
  - `dimension` ∈ `bot | runtime | connector | team`; rows with any other dimension are dropped.
  - `key`, `label`, `completed`, `failed`, `unknown`, `todos_done`
  - optional: `median_run_ms`, `messages_in` (connector), `last_active_at`, `tool_calls`, `approval_wait_p50_ms`; missing values show 「—」
- `heatmap`: run start times by local weekday (Mon…Sun) × hour. The array MUST be exactly 7×24, otherwise the client ignores it.
- `StatsToolRow` (optional, for the period): `kind` ∈ `builtin | skill | mcp` (other kinds are dropped), `name` (built-in id, skill name, or `server/tool`), `label?`, `calls` (non-negative integer, required), optional `failed`, `bots` (number of Bots that used it), `last_used_at`. The client sorts by `calls`. When `tools` is absent the tool lists show 「控制面未提供工具统计」.
- Enough days should be returned to cover the previous period as well (60 days recommended), because the client only shows a comparison when the previous period is complete.

### Skills

- `GET /v1/skills` → `{ skills: SkillItem[] }`
- `PATCH /v1/skills/{ref}` with body `{ state: 'enabled' | 'disabled' }` → `{ skill }`
- `SkillItem` fields:
  - `skill_ref`, `name`, `display_name`, `description`
  - `source` ∈ `yeisme | imported | local | agent_made`
  - `version?`
  - `state` ∈ `enabled | disabled | invalid`. For `invalid`, `detail` gives the reason; the client shows no toggle.
  - `used_by: bot_ref[]`, `updated_at`, `revision`

### MCP

- `GET /v1/mcp-servers` → `{ servers: McpServerItem[] }`
- `PATCH /v1/mcp-servers/{ref}` with body `{ enabled }`
- `POST /v1/mcp-servers/{ref}/probe` → `{ server }`, refreshing `state`, `tools` and `last_checked_at`
- `POST /v1/mcp-servers` with body `McpServerDraft { display_name, transport: stdio|http|sse, endpoint }` → `{ server }`
- `McpServerItem` fields:
  - `endpoint_label` holds only the command name or host name. Never return the full address, arguments or query: they may contain credentials.
  - `auth` ∈ `none | set | missing`. Only this state; never return a credential value.
  - `tools[].risk` ∈ `read | write | external`. Anything else is treated as `unknown` and shown as the highest risk.

### Bot tool policy

- `GET /v1/bots/{ref}/tools` → `{ policy: BotToolPolicy }`
- `PATCH /v1/bots/{ref}/tools` with body `BotToolPolicyPatch` (changed fields only) plus `configured_by?: 'user' | 'agent'` → `{ policy }`
- `POST /v1/bots/{ref}/tools/suggest` → `{ suggestion: BotToolPolicyPatch }`
  - Read-only: it returns the suggestion and MUST NOT write anything.
  - The client writes it with `PATCH` and `configured_by: 'agent'` only after the user has seen it and clicked apply.
- `BotToolPolicy` fields:
  - `builtin`: a subset of `web_search | web_fetch | files_read | files_write | shell | todos | artifacts | send_message`
  - `skills: skill_ref[]`
  - `mcp: { server_ref, tools: string[] }[]`, where an empty `tools` means the whole server
  - `approval` ∈ `never | write | always`; an unknown value is treated as `always`
  - `configured_by` ∈ `user | agent | default`
  - `revision`
- A new Bot starts from the job's defaults with `configured_by = default`.

### Connector setup

- `GET /v1/connector-frameworks` → `{ frameworks: ConnectorFramework[] }`
- `POST /v1/connectors` with body `ConnectorDraft { framework_ref, platform, display_name, config }` → `{ connector }`
- `DELETE /v1/connectors/{ref}`
- `ConnectorFramework` fields:
  - `kind` ∈ `native | hermes_gateway | openclaw | webhook`
  - `origin` ∈ `native | reuse`
  - `license?`, `homepage?` (accepted only if it is https), `platforms[]`
  - `state` ∈ `ready | needs_setup | not_installed | unsupported`; the client lets users create only from `ready | needs_setup`
  - `install_hint?`, `setup_steps[]`
  - `fields: { key, label, kind: text|select|secret, options?, required? }[]`
- `config` carries only the values of non-`secret` fields. Secrets are set through the control plane's own credential entry, and the client never collects them.
- Only connectors created through this endpoint should come back from `GET /v1/connectors` with `removable: true`. Existing connectors must not be removed from the client.
