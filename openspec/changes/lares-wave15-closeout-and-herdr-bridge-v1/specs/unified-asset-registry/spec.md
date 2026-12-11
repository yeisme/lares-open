## ADDED Requirements

### Requirement: Unified asset registry contract SHALL define lares.asset_registry.v1
`@pa/contracts` MUST add `packages/contracts/src/asset-registry.ts [NEW]` and re-export it from `packages/contracts/src/index.ts`, defining `ASSET_REGISTRY_SCHEMA = 'lares.asset_registry.v1'`, 8 `UNIFIED_ASSET_KINDS`, 4 `ASSET_LIFECYCLE_STATES`, 4 `ASSET_VISIBILITY_SCOPES`, `AssetAclGrant`, `AssetVersionSnapshot`, and `AssetRegistryEntry` (with persistent `starred`, independent `rating`, and `write_gate_required`).

#### Scenario: Registry contract validates unified asset kinds and persistent starred flag
- **WHEN** an `AssetRegistryEntry` payload with `asset_kind: 'skill'`, `starred: true`, and `lifecycle: 'active'` is parsed
- **THEN** schema validation succeeds and keeps `starred` independent from `rating`

### Requirement: ASSET_REF_RE and LARES_ASSET_URI_RE SHALL accept all registry prefixes and version anchors
`packages/contracts/src/asset-uri.ts` (`ASSET_REF_RE` and `LARES_ASSET_URI_RE`) MUST accept prefixes `art|ast|skl|mem|app|tpl|preset|cpk` and optional `@<version_id>` version anchors (`lares://asset/<asset_ref>[@<version_id>][#anchor]`) while preserving strict rejection of host absolute paths, encoded slashes, and control characters.

#### Scenario: Versioned skill and memory URIs parse safely while host paths fail closed
- **WHEN** `lares://asset/skl_audit_01@ver_002#line=12` is parsed
- **THEN** `asset_ref`, `version_id`, and anchor parse successfully
- **WHEN** `lares://asset//etc/passwd` or `lares://asset/art_123%2f..` is parsed
- **THEN** parsing fails closed with `invalid_argument`

### Requirement: LibraryPage SHALL persist starred state and deduplicate tag editor
`apps/web/src/pages/library/AssetsBrowser.tsx` MUST replace transient `localFavorites` state (`AssetsBrowser.tsx:204`) with persistent `starred` updates decoupled from `rating`, and MUST remove its duplicate `data-testid="assets-tag-input"` (`AssetsBrowser.tsx:1279`) so only `AssetInspector` renders the tag editor.

#### Scenario: Starring persists and only one assets-tag-input exists in LibraryPage
- **WHEN** a user stars an asset in `/assets` and inspects it
- **THEN** `starred` reflects persisted state and `document.querySelectorAll('[data-testid="assets-tag-input"]')` has length `<= 1`

### Requirement: LibraryPage SHALL retire 1000-row useAssetData and fix spatial workspace cards
`AssetSideView.tsx` and `GenomeWorkshop.tsx` MUST retire 1000-item `useAssetData` client sweeps in favor of on-demand resolution/pagination. `useSpatialAssets.ts:84` MUST NOT inject `file_workspace` records with empty `content_path: ''` disguised as downloadable artifacts. Gallery E2E specs (`assets*.spec.ts`, `media.spec.ts`) MUST target `?lens=gallery`, and `bots-teams-group.test.tsx` (`#/teams`) MUST pass.

#### Scenario: Spatial canvas and side views avoid 1000-row fetches and fake artifact paths
- **WHEN** `AssetSideView`, `GenomeWorkshop`, or `useSpatialAssets` loads workspace assets
- **THEN** zero 1000-row `useAssetData` requests fire and no `file_workspace` entry masquerades with `content_path: ''`
