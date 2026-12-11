import { useEffect, useRef, useSyncExternalStore } from 'react'
import { appStore, useAppState, type DensityMode } from '../app/app-store'
import { readStorage, writeStorage } from '../primitives/dom-utils'

export const DENSITY_STORAGE_KEY = 'lares.web.density'
export const DIRECTORY_PINS_STORAGE_KEY = 'lares.web.directory-pins'

export function readStoredDensity(): DensityMode | null {
  const saved = readStorage(DENSITY_STORAGE_KEY)
  return saved === 'compact' || saved === 'comfortable' ? saved : null
}

/**
 * Persists the Compact / Comfortable density in localStorage.
 * The stored value is re-applied once on mount; later changes are written through.
 */
export function useShellDensityPersistence(): void {
  const density = useAppState((s) => s.density)
  const hydrated = useRef(false)

  useEffect(() => {
    if (!hydrated.current) {
      hydrated.current = true
      const stored = readStoredDensity()
      if (stored && stored !== density) {
        appStore.setDensity(stored)
        return
      }
    }
    writeStorage(DENSITY_STORAGE_KEY, density)
  }, [density])
}

function readPins(): string[] {
  const raw = readStorage(DIRECTORY_PINS_STORAGE_KEY)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is string => typeof entry === 'string')
  } catch {
    return []
  }
}

/**
 * Quick pins live in a module-level store (not component state): every open popover, and even a
 * toast's undo action created by an already-closed popover, observes and mutates the same set.
 */
let pinsSnapshot: ReadonlySet<string> | null = null
const pinsListeners = new Set<() => void>()

function loadPins(): ReadonlySet<string> {
  if (!pinsSnapshot) pinsSnapshot = new Set(readPins())
  return pinsSnapshot
}

function notifyPins(): void {
  for (const listener of pinsListeners) listener()
}

const subscribePins = (listener: () => void): (() => void) => {
  pinsListeners.add(listener)
  return () => {
    pinsListeners.delete(listener)
  }
}

const getPinsSnapshot = (): ReadonlySet<string> => loadPins()

/** Toggles one directory entry id and persists the resulting set. */
export function toggleDirectoryPin(id: string): void {
  const next = new Set(loadPins())
  if (next.has(id)) next.delete(id)
  else next.add(id)
  pinsSnapshot = next
  writeStorage(DIRECTORY_PINS_STORAGE_KEY, JSON.stringify([...next]))
  notifyPins()
}

export function resetDirectoryPinsForTests(): void {
  pinsSnapshot = null
  notifyPins()
}

/** Shared, persisted quick-pin set for directory entries. */
export function useDirectoryPins(): [ReadonlySet<string>, (id: string) => void] {
  const pins = useSyncExternalStore(subscribePins, getPinsSnapshot, getPinsSnapshot)
  return [pins, toggleDirectoryPin]
}
