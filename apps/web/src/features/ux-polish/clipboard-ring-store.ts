export type ClipboardItemKind = 'sha' | 'path' | 'command' | 'text'

export interface ClipboardRingItem {
  id: string
  text: string
  kind: ClipboardItemKind
  copiedAt: number
}

const MAX_ITEMS = 10

function inferClipboardKind(text: string): ClipboardItemKind {
  const trimmed = text.trim()
  if (/^[0-9a-f]{7,40}$/i.test(trimmed)) return 'sha'
  if (/^(\/|~\/|\.\/|[a-zA-Z0-9_-]+\/[a-zA-Z0-9_./-]+)/.test(trimmed) && !trimmed.includes(' ')) {
    return 'path'
  }
  if (/^(git|bun|npm|pnpm|yarn|docker|kubectl|go|cargo|lares|pa|node)\b/.test(trimmed)) {
    return 'command'
  }
  return 'text'
}

type Listener = () => void

class ClipboardRingStore {
  private items: ClipboardRingItem[] = []
  private listeners = new Set<Listener>()
  private seq = 0

  getItems(): readonly ClipboardRingItem[] {
    return this.items
  }

  push(text: string, kind?: ClipboardItemKind): ClipboardRingItem | null {
    const normalized = text.trim()
    if (!normalized) return null

    const resolvedKind = kind ?? inferClipboardKind(normalized)
    const filtered = this.items.filter((item) => item.text !== normalized)
    const entry: ClipboardRingItem = {
      id: `clip-${++this.seq}`,
      text: normalized,
      kind: resolvedKind,
      copiedAt: Date.now(),
    }

    this.items = [entry, ...filtered].slice(0, MAX_ITEMS)
    this.emit()
    return entry
  }

  remove(id: string): void {
    const next = this.items.filter((item) => item.id !== id)
    if (next.length === this.items.length) return
    this.items = next
    this.emit()
  }

  clear(): void {
    if (this.items.length === 0) return
    this.items = []
    this.emit()
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  resetForTests(): void {
    this.items = []
    this.seq = 0
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener()
    }
  }
}

/**
 * In-memory-only clipboard history ring (max 10 items).
 * Never persisted to localStorage or sessionStorage for secret hygiene.
 */
export const clipboardRingStore = new ClipboardRingStore()
