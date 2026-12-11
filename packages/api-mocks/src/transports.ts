import { MockBotContinuityTransport } from './bot-continuity-mock'
import { MockBotMemoryTransport } from './bot-memory-mock'
import { MockBudgetsTransport } from './budgets-mock'
import { MockChannelsTransport } from './channels-mock'
import { MockEcosystemJobsTransport } from './ecosystem-jobs-mock'
import { MockExtensionsTransport } from './extensions-mock'
import { MockFleetTransport } from './fleet-mock'
import { MockImportTransport } from './import-mock'
import { MockInboxTransport } from './inbox-mock'
import { MockLaresV4Transport } from './lares-v4-mock'
import { MockOnboardingTransport } from './onboarding-client-mock'
import { MockQueueTransport } from './queue-api-mock'
import { MockRoutinesTransport } from './routines-mock'
import { MockSetupTransport } from './setup-mock'
import { MockSocialWorkosTransport } from './social-workos-mock'
import { MockStagedRunsTransport } from './staged-runs-mock'
import { MockStewardTransport } from './steward-mock'
import { MockWorkspaceTransport } from './workspace-mock'

export function createMockBotContinuityTransport() {
  return new MockBotContinuityTransport()
}

export function createMockBotMemoryTransport() {
  return new MockBotMemoryTransport()
}

export function createMockBudgetsTransport() {
  return new MockBudgetsTransport()
}

export function createMockChannelsTransport() {
  return new MockChannelsTransport()
}

export function createMockEcosystemJobsTransport(search: string) {
  const fixture = new URLSearchParams(search).get('ecosystem')
  return new MockEcosystemJobsTransport({ fixture: fixture === 'unknown' || fixture === 'locked' ? fixture : undefined })
}

export function createMockExtensionsTransport() {
  return new MockExtensionsTransport()
}

export function createMockFleetTransport(search: string) {
  return new MockFleetTransport({ deterministic: new URLSearchParams(search).get('deterministic') === '1' })
}

export function createMockImportTransport() {
  return new MockImportTransport()
}

export function createMockInboxTransport() {
  return new MockInboxTransport()
}

export function createMockLaresV4Transport(search: string) {
  const ecosystem = new URLSearchParams(search).get('ecosystem')
  return new MockLaresV4Transport({ sonoraReady: ecosystem !== 'unavailable' })
}

export function createMockOnboardingTransport() {
  return new MockOnboardingTransport()
}

export function createMockQueueTransport() {
  return new MockQueueTransport()
}

export function createMockRoutinesTransport() {
  return new MockRoutinesTransport()
}

export function createMockSetupTransport() {
  return new MockSetupTransport()
}

export function createMockSocialWorkosTransport(search: string) {
  return new MockSocialWorkosTransport({ firstRun: new URLSearchParams(search).get('scenario') === 'first_run' })
}

export function createMockStagedRunsTransport() {
  return new MockStagedRunsTransport()
}

export function createMockStewardTransport() {
  return new MockStewardTransport()
}

export function createMockWorkspaceTransport() {
  return new MockWorkspaceTransport()
}
