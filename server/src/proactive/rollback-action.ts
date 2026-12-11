import { randomUUID } from 'node:crypto'
import { ControlPlaneApiError } from '../errors.js'
import type { RollbackActionRef } from '../../../packages/contracts/src/proactive/outcome-report.js'

const ALLOWED_COMMANDS = new Map<string, { capability: string; redactedCommand: string }>([
  ['git revert --no-edit', { capability: 'git.revert', redactedCommand: 'git revert --no-edit <approved-commit>' }],
  ['git restore --staged', { capability: 'git.restore_staged', redactedCommand: 'git restore --staged <approved-path>' }],
  ['git restore', { capability: 'git.restore', redactedCommand: 'git restore <approved-path>' }],
])

export function rollbackActionRefFromCommand(command: unknown): RollbackActionRef {
  if (typeof command !== 'string' || !command.trim()) throw new ControlPlaneApiError(400, 'rollback_not_allowed', 'Rollback command must be a supported command reference.')
  const normalized = command.trim().replace(/\s+/g, ' ')
  if (/[;&|`$<>]/.test(normalized)) throw new ControlPlaneApiError(409, 'rollback_not_allowed', 'Rollback command contains shell composition.', false, 'choose_supported_rollback')
  const match = [...ALLOWED_COMMANDS.entries()].find(([prefix]) => normalized === prefix || normalized.startsWith(`${prefix} `))
  if (!match) throw new ControlPlaneApiError(409, 'rollback_not_allowed', 'Rollback command is not on the trusted allowlist.', false, 'choose_supported_rollback')
  const [prefix, descriptor] = match
  const argument = normalized.slice(prefix.length).trim()
  const id = `rollback_action_${randomUUID().replaceAll('-', '')}`
  return { id, capability: descriptor.capability, redactedCommand: argument ? descriptor.redactedCommand : descriptor.redactedCommand }
}

export function assertTrustedRollbackAction(action: RollbackActionRef): void {
  const expected = action.capability === 'git.revert'
    ? 'git revert --no-edit <approved-commit>'
    : action.capability === 'git.restore_staged'
      ? 'git restore --staged <approved-path>'
      : action.capability === 'git.restore'
        ? 'git restore <approved-path>'
        : undefined
  if (!action.id.startsWith('rollback_action_') || !expected || (action.redactedCommand !== undefined && action.redactedCommand !== expected)) {
    throw new ControlPlaneApiError(409, 'rollback_not_allowed', 'Rollback action reference is not trusted.')
  }
}
