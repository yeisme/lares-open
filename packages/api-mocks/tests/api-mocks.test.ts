import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isMockModeEnabled, loadDevMocks } from '../src/index'

describe('@pa/api-mocks fail-closed lazy boundary', () => {
  test('isMockModeEnabled is strictly fail-closed', () => {
    expect(isMockModeEnabled('')).toBe(false)
    expect(isMockModeEnabled('?mode=live')).toBe(false)
    expect(isMockModeEnabled('?mode=MOCK')).toBe(false)
    expect(isMockModeEnabled('?foo=bar')).toBe(false)
    expect(isMockModeEnabled('https://lares.example/workbench')).toBe(false)
    expect(isMockModeEnabled('?mode=mock')).toBe(true)
    expect(isMockModeEnabled('mode=mock&debug=1')).toBe(true)
    expect(isMockModeEnabled('https://lares.example/workbench?mode=mock#top')).toBe(true)
  })

  test('loadDevMocks returns null without ?mode=mock and loads typed bundle with ?mode=mock', async () => {
    expect(await loadDevMocks({ search: '' })).toBeNull()
    expect(await loadDevMocks({ search: '?mode=live' })).toBeNull()

    const bundle = await loadDevMocks({ search: '?mode=mock' })
    expect(bundle).not.toBeNull()
    expect(bundle?.mode).toBe('mock')
    expect(bundle?.health.status).toBe('ok')
    expect(bundle?.plans.length).toBeGreaterThan(0)
    expect(bundle?.goals.length).toBeGreaterThan(0)
    expect(bundle?.companions.length).toBeGreaterThan(0)

    const mockFetch = bundle!.createMockFetch()
    const healthRes = await mockFetch('/healthz')
    expect(healthRes.status).toBe(200)
    expect(await healthRes.json()).toEqual({ status: 'ok', service: 'lares-api-mock' })
  })

  test('entry point has no static runtime import of dev-mocks', () => {
    const entrySource = readFileSync(resolve(import.meta.dir, '../src/index.ts'), 'utf8')
    // Only `import type` and dynamic `import('./dev-mocks')` are allowed
    expect(entrySource).not.toMatch(/^\s*import\s+(?!type\b).*['"]\.\/dev-mocks['"]/m)
    expect(entrySource).toContain("import('./dev-mocks')")
  })
})
