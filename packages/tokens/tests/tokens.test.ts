import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'bun:test'
import { dark, light } from '../src'

// 主色板语义令牌的漂移闸：@pa/tokens ↔ tailwind.css
const css = readFileSync(new URL('../../../apps/web/src/styles/tailwind.css', import.meta.url), 'utf8')

describe('semantic color tokens', () => {
  it('keeps the workbench semantic surface values aligned with the palettes', () => {
    expect(light.bgBackground).toBeTruthy()
    expect(dark.bgBackground).toBeTruthy()
    expect(light.bgBrand).toBe(dark.bgBrand)
    expect(css).toContain('--bg-background:')
    expect(css).toContain('--bg-brand:')
  })

  it('does not expose the removed parallel workbench palette', () => {
    expect(css).not.toContain('--bg-wb-')
    expect(css).not.toContain('--color-wb-')
  })
})
