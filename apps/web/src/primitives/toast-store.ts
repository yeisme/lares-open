import { useSyncExternalStore } from 'react'

export type ToastTone = 'done' | 'warning' | 'failed' | 'info'

export interface ToastAction {
  label: string
  onRun: () => void
}

export interface ToastOptions {
  /** Secondary line rendered under the title. */
  description?: string
  /** Inline text action, e.g. an undo affordance. */
  action?: ToastAction
  /** Auto-dismiss delay in ms. `0` keeps the toast on screen until dismissed. Default 5000. */
  duration?: number
}

export interface ToastRecord {
  id: number
  title: string
  tone: ToastTone
  description?: string
  action?: ToastAction
  duration: number
}

export interface ToastInput extends ToastOptions {
  title: string
  tone?: ToastTone
}

const DEFAULT_DURATION_MS = 5000
/** Older toasts are dropped first so the stack never covers the stage. */
const MAX_VISIBLE_TOASTS = 4

let nextToastId = 1

class ToastStore {
  private toasts: readonly ToastRecord[] = []
  private listeners = new Set<() => void>()

  getSnapshot = (): readonly ToastRecord[] => this.toasts

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  push(input: ToastInput): number {
    const record: ToastRecord = {
      id: nextToastId++,
      title: input.title,
      tone: input.tone ?? 'info',
      description: input.description,
      action: input.action,
      duration: input.duration ?? DEFAULT_DURATION_MS,
    }
    this.toasts = [...this.toasts, record].slice(-MAX_VISIBLE_TOASTS)
    this.notify()
    return record.id
  }

  dismiss(id: number): void {
    if (!this.toasts.some((toast) => toast.id === id)) return
    this.toasts = this.toasts.filter((toast) => toast.id !== id)
    this.notify()
  }

  clear(): void {
    if (this.toasts.length === 0) return
    this.toasts = []
    this.notify()
  }

  resetForTests(): void {
    this.toasts = []
    nextToastId = 1
    this.notify()
  }
}

export const toastStore = new ToastStore()

function pushWithTone(tone: ToastTone, title: string, options: ToastOptions = {}): number {
  return toastStore.push({ title, tone, ...options })
}

/** Imperative toast API: `toast.done('已归档', { action: { label: '撤销', onRun: undo } })`. */
export const toast = {
  show: (input: ToastInput): number => toastStore.push(input),
  done: (title: string, options?: ToastOptions): number => pushWithTone('done', title, options),
  warning: (title: string, options?: ToastOptions): number => pushWithTone('warning', title, options),
  failed: (title: string, options?: ToastOptions): number => pushWithTone('failed', title, options),
  info: (title: string, options?: ToastOptions): number => pushWithTone('info', title, options),
  dismiss: (id: number): void => toastStore.dismiss(id),
  clear: (): void => toastStore.clear(),
}

export function useToasts(): readonly ToastRecord[] {
  return useSyncExternalStore(toastStore.subscribe, toastStore.getSnapshot, toastStore.getSnapshot)
}
