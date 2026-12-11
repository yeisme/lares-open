status: draft
owner: agent/lares
updated: 2026-11-22
openspec: —

# Frontend contract: plugins, skill assets, connector links

All routes are owner-scoped, JSON, and also reachable via MCP `pa.execute` (same names as the action column).
Capability flags: `plugin_management`, `skill_assets`, `connector_links`.

## Plugins
| Route | Action |
|---|---|
| GET `/v1/plugins?state=&tier=` → `{plugins[]}` | `plugin.list` |
| GET `/v1/plugins/:id` → `{plugin}` | `plugin.get` |
| POST `/v1/plugins` (manifest body) / POST `/v1/plugins/:id/install` → 201 `{plugin, digest_verified}` | `plugin.install` |
| POST `/v1/plugins/:id/{enable,disable,kill,rollback}` → `{plugin}` | `plugin.enable/disable/kill` |
| GET `/v1/plugins/:id/permissions` → `{permissions, network_allowlist, tier, signature_status, sandboxed}` | - |
| GET `/v1/plugin-ui-slots` → `{slots[{plugin_id, plugin_name, tier, slot}]}` (enabled plugins only) | - |

Plugin view: `id,name,version,tier,state,revision,digest_sha256,signature_status,permissions,network_allowlist,ui_slots,entry,fault_detail,installed_at`. Content is never returned. Tiers: `declarative|mcp|worker_sandbox|ui_sandbox`. Concurrency: `expected_revision` body or `If-Match`; 409 `revision_conflict`.

## Skill assets
- GET `/v1/skill-assets?tag=&source=&q=` → `{skills[], tag_counts}` (skill + `tags,version_count,file_count,total_bytes,bound_bots,bound_teams`)
- GET `/v1/skill-assets/:ref` → `{skill, versions, files, origin}`; GET `.../versions`
- PUT `/v1/skill-assets/:ref/tags` `{tags}` (max 8, 24 chars)
- POST `/v1/skill-assets/:ref/{bind,unbind}` `{bot_ref | team_ref}` (team binds all bot members)
- POST `/v1/skill-assets/import` `{source:'url'|'path', location, name, version?, description?, tags?, files?[{path,size}], digest_sha256?}` -> 201. Metadata only: nothing fetched/executed; https only, no private hosts; result is `imported-<name>`, state `disabled`; duplicate version -> 409 `conflict`.

## Connector links
- GET `/v1/connector-links?connector_ref=&target_ref=` → `{links[]}`
- POST `/v1/connector-links` `{connector_ref, bot_ref|team_ref, direction?: inbound|outbound|both, enabled?}` → `{link, replaced}` (201/200)
- PATCH/DELETE `/v1/connector-links/:link_id`
- Inbound connector messages are forwarded to the linked bot/team thread (`chat.message_posted` with `via_connector`).

## Notes
- Errors: 400 `invalid_argument`, 404 `not_found`, 409 `revision_conflict|conflict|invalid_state`.
- Skill assets and connector links persist; the PluginHost state is NOT persisted yet.
- CLI equivalents in the action catalog are placeholders.
