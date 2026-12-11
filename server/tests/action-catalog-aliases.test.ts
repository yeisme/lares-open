import { describe, expect, test } from 'bun:test';
import {
  ACTION_ALIAS_INVENTORY,
  ACTION_CATALOG,
  ACTION_NOT_FOUND_CODE,
  assertActionCatalogIntegrity,
  resolveActionAlias,
  resolveActionAliasOrThrow,
} from '../src/team-playbooks.js';

describe('action catalog aliases', () => {
  test('every catalog action and compatibility alias has one canonical inventory entry', () => {
    assertActionCatalogIntegrity();
    expect(ACTION_ALIAS_INVENTORY.length).toBeGreaterThanOrEqual(new Set(ACTION_CATALOG.map((action) => action.action)).size);
    expect(new Set(ACTION_ALIAS_INVENTORY.map((entry) => entry.alias)).size).toBe(ACTION_ALIAS_INVENTORY.length);
    for (const action of ACTION_CATALOG) {
      const entry = ACTION_ALIAS_INVENTORY.find((candidate) => candidate.alias === action.action);
      expect(entry?.canonical_action).toBe(action.action);
      expect(entry?.surfaces).toContain('catalog');
      expect(resolveActionAlias(action.action)?.action).toBe(action.action);
    }
  });

  test('unknown aliases are explicitly rejected with stable action_not_found code', () => {
    expect(resolveActionAlias('not.a.real.action')).toBeUndefined();
    try { resolveActionAliasOrThrow('not.a.real.action'); expect(false).toBe(true); }
    catch (error) { expect(error).toMatchObject({ code: ACTION_NOT_FOUND_CODE }); }
  });

  test('read_only is derived from the legacy mutating flag and all descriptors expose the new fields', () => {
    for (const action of ACTION_CATALOG) {
      expect(action.read_only).toBe(!action.mutating);
      expect(action.action_version).toBe('v1');
      expect(action.params_schema).toBe(action.input_schema);
      expect(action.owner_scope).toBeDefined();
      expect(action.approval).toBeDefined();
      expect(action.recovery).toBeDefined();
      expect(action.mcp_equivalent).toContain('pa.execute');
      expect(Array.isArray(action.compat_aliases)).toBe(true);
    }
  });
});

test('legacy CLI entry names resolve to exactly one canonical action', async () => {
  const { ACTION_ALIAS_INVENTORY, resolveActionAliasOrThrow, ACTION_CATALOG, assertActionCatalogIntegrity } = await import('../src/team-playbooks.js');
  assertActionCatalogIntegrity();
  const legacy = ACTION_ALIAS_INVENTORY.filter((entry) => entry.alias !== entry.canonical_action);
  // Drifted entry names are real: the CLI says `social verify`, the canonical
  // action is `social.verifier.review`. They must be inventoried, not dropped.
  expect(legacy.length).toBeGreaterThanOrEqual(20);
  for (const entry of legacy) {
    const resolved = resolveActionAliasOrThrow(entry.alias);
    expect(resolved.action).toBe(entry.canonical_action);
  }
  // No alias may point at two actions, and no alias may shadow a real action.
  const aliases = legacy.map((entry) => entry.alias);
  expect(new Set(aliases).size).toBe(aliases.length);
  for (const alias of aliases) expect(ACTION_CATALOG.some((item) => item.action === alias)).toBe(false);
  expect(resolveActionAliasOrThrow('social.verify').action).toBe('social.verifier.review');
  expect(resolveActionAliasOrThrow('run.spawn').action).toBe('subagent.spawn');
});
