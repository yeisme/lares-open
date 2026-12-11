import { expect, test } from 'bun:test'
import type { IntentContract } from './intent-contract.js'
import { fromHerdrIntent, toHerdrIntent } from './herdr-intent-adapter.js'

const contract = (): IntentContract => ({
  contractId: 'contract-a', runId: 'run-a', stationId: 'pane-a', version: 2, status: 'awaiting_confirmation', goal: 'Review the change', successCriteria: ['A report exists'], inScope: ['src/'], outOfScope: ['secrets/'],
  plannedSteps: [{ stepId: 'step-a', title: 'Inspect', actionClass: 'observe', targetSummary: 'Inspect files' }], assumptions: [{ id: 'assumption-a', text: 'Repository exists', reversible: true }], contextRefs: [{ kind: 'project_state', label: 'repo', locator: 'repo:lares', staleWarning: null, capturedAtIso: '2026-11-23T00:00:00.000Z' }], clarifyingQuestion: null, riskAssessmentId: 'risk-a', autoStartCountdownSec: null, createdAtIso: '2026-11-23T00:00:00.000Z', resolvedAtIso: null, resolvedBy: null,
})

test('herdr.intent/v1 round trips the internal contract without renaming it', () => {
  const encoded = toHerdrIntent(contract())
  expect(encoded.schema).toBe('herdr.intent/v1')
  const decoded = fromHerdrIntent(encoded)
  expect(decoded).toEqual({ ok: true, value: contract() })
})

test('unknown protocol versions are explicitly rejected', () => {
  const encoded = toHerdrIntent(contract())
  const result = fromHerdrIntent({ ...encoded, schema: 'herdr.intent/v2' })
  expect(result).toMatchObject({ ok: false, code: 'unsupported_protocol_version' })
})

test('missing key_question is rejected while explicit null remains available', () => {
  const encoded = toHerdrIntent(contract())
  const missing = { ...encoded } as Record<string, unknown>
  delete missing.key_question
  expect(fromHerdrIntent(missing)).toMatchObject({ ok: false, code: 'invalid_argument' })
  const explicitNull = fromHerdrIntent({ ...encoded, key_question: null })
  expect(explicitNull).toEqual({ ok: true, value: contract() })
})

test('clarifying question answer preserves absent and null values distinctly', () => {
  const encoded = toHerdrIntent({ ...contract(), clarifyingQuestion: { questionId: 'q-a', prompt: 'Choose', whyItMatters: 'Scope', options: [{ optionId: 'yes', label: 'Yes', recommended: true, impactSummary: 'Proceed' }], allowFreeText: true, answer: null } })
  const decoded = fromHerdrIntent(encoded)
  expect(decoded.ok).toBe(true)
  if (decoded.ok) expect(decoded.value.clarifyingQuestion?.answer).toBeNull()
  const withoutAnswer = { ...encoded, key_question: { ...encoded.key_question!, answer: undefined } }
  expect(fromHerdrIntent(withoutAnswer)).toMatchObject({ ok: false, code: 'invalid_argument' })
})
