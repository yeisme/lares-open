import { expect, test } from 'bun:test'
import { laresExtensionForCheckpoint, protocolKindForCheckpoint } from './checkpoint.js'

test('maps the seven Lares checkpoint kinds to protocol kinds or explicit extensions', () => {
  expect(protocolKindForCheckpoint('branch_divergence')).toBe('CP-FORK')
  expect(protocolKindForCheckpoint('first_external_write')).toBe('CP-EXTERNAL')
  expect(protocolKindForCheckpoint('assumption_conflict')).toBe('CP-SCOPE')
  expect(protocolKindForCheckpoint('blast_radius_expansion')).toBe('CP-SCOPE')
  expect(protocolKindForCheckpoint('cost_budget_exceeded')).toBe('CP-COST')
  expect(protocolKindForCheckpoint('untrusted_instruction_detected')).toBeUndefined()
  expect(protocolKindForCheckpoint('verification_unprovable')).toBeUndefined()
  expect(laresExtensionForCheckpoint('untrusted_instruction_detected')).toBe('lares.untrusted_instruction_detected')
  expect(laresExtensionForCheckpoint('verification_unprovable')).toBe('lares.verification_unprovable')
  expect(protocolKindForCheckpoint('future_kind')).toBeUndefined()
  expect(laresExtensionForCheckpoint('future_kind')).toBeUndefined()
})
