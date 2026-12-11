import { expect, test } from 'bun:test'
import {
  ASSET_LIFECYCLE_STATES, ASSET_REGISTRY_SCHEMA, ASSET_VISIBILITY_SCOPES, UNIFIED_ASSET_KINDS,
  assetAclGrantSchema, assetRegistryEntrySchema, assetVersionSnapshotSchema, type AssetRegistryEntry,
} from '../src'

const now = '2026-12-01T00:00:00Z'
const entry: AssetRegistryEntry = {
  schema: ASSET_REGISTRY_SCHEMA, asset_ref: 'skl_audit', agent_uri: 'lares://asset/skl_audit@ver_one',
  asset_kind: 'skill', title: 'Audit', lifecycle: 'active', visibility: 'team', owner_ref: 'user_a',
  current_version_id: 'ver_one', revision: 1, tags: [], starred: true, write_gate_required: true,
  acl_grants: [{ grant_id: 'grant_a', principal_kind: 'bot', principal_ref: 'bot_a', permissions: ['read', 'use'], granted_by: 'user_a', granted_at: now }],
  created_at: now, updated_at: now,
}

test('registry vocabulary and independent persistent metadata', () => {
  expect(ASSET_REGISTRY_SCHEMA).toBe('lares.asset_registry.v1')
  expect(UNIFIED_ASSET_KINDS).toEqual(['artifact', 'workspace_file', 'skill', 'memory', 'prompt_app', 'blueprint', 'bot_preset', 'context_pack'])
  expect(ASSET_LIFECYCLE_STATES).toEqual(['draft', 'active', 'deprecated', 'archived'])
  expect(ASSET_VISIBILITY_SCOPES).toEqual(['private', 'team', 'workspace', 'public'])
  for (const starred of [true, false]) for (const rating of [1, 5, undefined]) {
    const payload = { ...entry, starred, rating }
    expect(assetRegistryEntrySchema.parse(payload)).toEqual(payload)
  }
  for (const patch of [{ write_gate_required: undefined }, { rating: 0 }, { rating: 6 }, { lifecycle: 'ready' }, { visibility: 'all' }, { asset_kind: 'file' }, { asset_kind: 'memory' }, { asset_ref: 'ast_other' }, { agent_uri: '/tmp/file' }, { collection: 'a/b/c/d' }]) {
    expect(assetRegistryEntrySchema.safeParse({ ...entry, ...patch }).success).toBe(false)
  }
})

test('grants validate principals and permissions, immutable snapshots retain version ancestry', () => {
  for (const patch of [{ principal_kind: 'system' }, { permissions: ['own'] }, { granted_at: 'invalid' }]) {
    expect(assetAclGrantSchema.safeParse({ ...entry.acl_grants[0], ...patch }).success).toBe(false)
  }
  const snapshot = { version_id: 'ver_two', version_number: 2, parent_version_id: 'ver_one', content_digest: 'sha256:' + 'a'.repeat(64), created_by: 'user_a', created_at: now, change_summary: 'Review', payload_ref: 'blob_two' }
  expect(assetVersionSnapshotSchema.parse(snapshot)).toEqual(snapshot)
  expect(Object.isFrozen(assetVersionSnapshotSchema.parse(snapshot))).toBe(true)
  for (const patch of [{ version_number: 0 }, { version_id: 'a/b' }, { content_digest: 'bad' }]) {
    expect(assetVersionSnapshotSchema.safeParse({ ...snapshot, ...patch }).success).toBe(false)
  }
})
