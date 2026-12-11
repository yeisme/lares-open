/**
 * Zero-dependency DOM helpers shared by the Studio Component Kit.
 * Everything here is safe under jsdom (no matchMedia / scrollIntoView / PointerCapture assumptions).
 */

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

/** True when a keystroke target is a text-entry control (input, textarea, select, contenteditable). */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (EDITABLE_TAGS.has(target.tagName)) return true
  if (target.isContentEditable) return true
  return target.closest('[contenteditable]:not([contenteditable="false"])') !== null
}

/** Whether the user asked the OS to minimize motion. Falls back to `false` when matchMedia is missing. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '0'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  let ok = false
  try {
    ok = typeof document.execCommand === 'function' && document.execCommand('copy')
  } catch {
    ok = false
  }
  document.body.removeChild(textarea)
  return ok
}

/**
 * Clipboard write that degrades gracefully:
 * Async Clipboard API → hidden-textarea `execCommand` fallback → `false` (caller keeps text selectable).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Permission denied or insecure context: fall through to the legacy path.
    }
  }
  return legacyCopy(text)
}

/** localStorage read that never throws (private mode, quota, SSR). */
export function readStorage(key: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(key) ?? null
  } catch {
    return null
  }
}

/** localStorage write that never throws. */
export function writeStorage(key: string, value: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Storage is restricted: preferences simply do not persist.
  }
}

export function removeStorage(key: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Ignore storage restriction.
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** Focusable descendants of `container`, in DOM order, skipping hidden subtrees. */
export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0 && !el.closest('[hidden],[aria-hidden="true"]'),
  )
}

interface TrapKeyEvent {
  key: string
  shiftKey: boolean
  preventDefault: () => void
}

/**
 * Keeps Tab / Shift+Tab cycling inside `container`. Call it from the container's onKeyDown;
 * accepts both React synthetic events and native KeyboardEvents.
 */
export function keepFocusInside(event: TrapKeyEvent, container: HTMLElement | null): void {
  if (event.key !== 'Tab' || !container) return
  const focusable = getFocusableElements(container)
  if (focusable.length === 0) {
    event.preventDefault()
    container.focus()
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  const inside = active instanceof HTMLElement && container.contains(active)
  if (event.shiftKey) {
    if (!inside || active === first) {
      event.preventDefault()
      last.focus()
    }
  } else if (!inside || active === last) {
    event.preventDefault()
    first.focus()
  }
}

/** Remembers the element to restore focus to when an overlay closes. */
export function captureRestoreTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  return document.activeElement instanceof HTMLElement ? document.activeElement : null
}

/** Restores focus to a previously captured target if it is still mounted. */
export function restoreFocus(target: HTMLElement | null): void {
  if (target && target.isConnected) target.focus()
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}
