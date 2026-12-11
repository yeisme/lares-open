# tooling-registry Specification

## Purpose
Define the behavioral contract and invariants for tooling registry in Lares, covering Skills management; MCP services.
## Requirements
### Requirement: Skills management
Settings MUST have a 「Skills 与 MCP」 section. Skills MUST support filtering by source, searching, and enabling or disabling. An invalid skill MUST NOT have a toggle and MUST show the reason. Writes MUST be revision-guarded. Without `skills_registry` the section MUST be read-only and say so.

#### Scenario: Invalid skill
- **WHEN** a skill's SKILL.md is missing its description
- **THEN** the item is marked invalid, shows the reason, and has no enable switch

### Requirement: MCP services
MCP services MUST show connection state, credentials only as set / not set, and each tool's risk; unknown risk MUST be shown and treated as the highest risk. Adding a service MUST collect no credentials, an http / sse address MUST be http(s), and the list MUST show only the host or command name.

#### Scenario: Address with a token
- **WHEN** the user adds `https://notes.example/mcp?token=x`
- **THEN** the list shows only the host name and never echoes `token=x`

