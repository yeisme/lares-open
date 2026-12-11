/**
 * Minimal local typing for `bun:test`, used only by the Mira component tests.
 *
 * The web program must NOT reference `@types/bun`: its global augmentations
 * (for example a required `fetch.preconnect`) leak into every other web file and
 * break existing tests. This shim types just the runner API the Mira tests use.
 * It is ambient on purpose: no file needs a triple-slash reference.
 */
declare module 'bun:test' {
  export interface MiraExpectation<T> {
    not: MiraExpectation<T>
    toBe(expected: T): void
    toEqual(expected: unknown): void
    toMatchObject(expected: Record<string, unknown>): void
    toStrictEqual(expected: unknown): void
    toContain(item: unknown): void
    toHaveLength(length: number): void
    toBeTruthy(): void
    toBeFalsy(): void
    toBeNull(): void
    toBeUndefined(): void
    toBeDefined(): void
    toBeGreaterThan(value: number): void
    toBeGreaterThanOrEqual(value: number): void
    toBeLessThanOrEqual(value: number): void
    toBeGreaterThanOrEqual(value: number): void
    toBeLessThan(value: number): void
    toMatch(pattern: RegExp | string): void
    toHaveProperty(key: string | readonly string[]): void
    resolves: MiraExpectation<T>
    rejects: MiraExpectation<T>
  }

  export type MiraTestFn = () => void | Promise<void>

  export function expect<T>(value: T): MiraExpectation<T>
  export function describe(name: string, fn: MiraTestFn): void
  export function it(name: string, fn: MiraTestFn): void
  export const test: typeof it
  export function beforeEach(fn: MiraTestFn): void
  export function afterEach(fn: MiraTestFn): void
}
