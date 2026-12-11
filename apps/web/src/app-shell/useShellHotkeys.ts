import { useEffect, useRef } from 'react'
import { appStore, TOOL_IDS, type ToolId } from '../app/app-store'
import { navigateTo } from '../app/router'
import { isEditableTarget } from '../primitives/dom-utils'
import { toggleInspectorDrawer, type ShellOverlay } from './shell-actions'

/**
 * Modifier keys each workbench owns. The shell steps aside for these so local shortcuts keep working
 * regardless of listener registration order (e.g. lazy-loaded workspaces mount after the shell).
 */
const WORKBENCH_OWNED_KEYS: Partial<Record<ToolId, readonly string[]>> = {
  ide: ['p', 'f', 's'],
  studio: ['1', '2', '3', 's'],
  media: ['0'],
}

export interface ShellHotkeyOptions {
  overlay: ShellOverlay
  onOverlayChange: (overlay: ShellOverlay) => void
  enabled?: boolean
}

function toolIndexForKey(key: string): number | null {
  if (key.length !== 1 || key < '1' || key > '9') return null
  const index = Number(key) - 1
  return index < TOOL_IDS.length ? index : null
}

/**
 * Global shell hotkeys (ignored while typing in inputs / textareas / contenteditable, and during IME composition):
 * `⌘K` command palette · `?` shortcut guide · `I` inspector drawer · `T` theme · `⌘1..⌘8` tools.
 */
export function useShellHotkeys({ overlay, onOverlayChange, enabled = true }: ShellHotkeyOptions): void {
  const latest = useRef({ overlay, onOverlayChange, enabled })

  useEffect(() => {
    latest.current = { overlay, onOverlayChange, enabled }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const state = latest.current
      if (!state.enabled || event.defaultPrevented || event.repeat || event.isComposing) return
      if (isEditableTarget(event.target)) return

      const mod = event.metaKey || event.ctrlKey
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key

      // An open overlay owns the keyboard; the shell only mirrors its own toggle so `?` closes what it opened.
      if (state.overlay === 'command-palette') return
      if (state.overlay === 'shortcut-guide') {
        if (key === '?' && !mod && !event.altKey) {
          event.preventDefault()
          state.onOverlayChange(null)
        }
        return
      }

      if (mod) {
        if (event.altKey) return
        const snapshot = appStore.getSnapshot()
        const owned =
          snapshot.surface.kind === 'tool' ? WORKBENCH_OWNED_KEYS[snapshot.surface.tool] : undefined
        if (owned?.includes(key)) return

        if (key === 'k' && !event.shiftKey) {
          event.preventDefault()
          state.onOverlayChange('command-palette')
          return
        }
        const toolIndex = event.shiftKey ? null : toolIndexForKey(key)
        if (toolIndex !== null) {
          event.preventDefault()
          navigateTo({ kind: 'tool', tool: TOOL_IDS[toolIndex] })
        }
        return
      }

      if (event.altKey) return
      if (key === '?') {
        event.preventDefault()
        state.onOverlayChange('shortcut-guide')
      } else if (key === 't' && !event.shiftKey) {
        event.preventDefault()
        appStore.toggleTheme()
      } else if (key === 'i' && !event.shiftKey) {
        event.preventDefault()
        toggleInspectorDrawer()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
