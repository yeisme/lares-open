import type { AssetInverseOp, AssetUndoableIntent } from '@pa/contracts'

export const ASSET_UNDO_MAX_ENTRIES = 50
export interface AssetUndoEntry {
  id: string
  label: string
  intent: AssetUndoableIntent
  forwardBatchRef: string
  ops: AssetInverseOp[]
  refs: string[]
  createdAt: number
  status: 'ready' | 'in_flight' | 'unknown'
  attemptKey: string
}
export interface AssetUndoState { undo: AssetUndoEntry[]; redo: AssetUndoEntry[] }
export type AssetUndoAction =
  | { type: 'pushForward'; entry: AssetUndoEntry }
  | { type: 'begin' | 'markUnknown'; stack: 'undo' | 'redo'; id: string }
  | { type: 'settle'; stack: 'undo' | 'redo'; id: string; counterpart: AssetUndoEntry | null }
  | { type: 'clear'; reason: 'locked' | 'owner_changed' | 'capability_off' | 'unmount' }

export function createAssetUndoState(): AssetUndoState {
  return { undo: [], redo: [] }
}
export function assetUndoReducer(state: AssetUndoState, action: AssetUndoAction): AssetUndoState {
  if (action.type === 'clear') return createAssetUndoState()
  if (action.type === 'pushForward') {
    return { undo: [...state.undo, action.entry].slice(-ASSET_UNDO_MAX_ENTRIES), redo: [] }
  }
  const entries = state[action.stack]
  const entry = entries.at(-1)
  if (!entry || entry.id !== action.id) return state
  if (action.type === 'begin') {
    if (state.undo.at(-1)?.status === 'in_flight' || state.redo.at(-1)?.status === 'in_flight') return state
    return { ...state, [action.stack]: [...entries.slice(0, -1), { ...entry, status: 'in_flight' }] }
  }
  if (entry.status !== 'in_flight') return state
  if (action.type === 'markUnknown') {
    return { ...state, [action.stack]: [...entries.slice(0, -1), { ...entry, status: 'unknown' }] }
  }
  if (action.type === 'settle') {
    const opposite = action.stack === 'undo' ? 'redo' : 'undo'
    return {
      ...state, [action.stack]: entries.slice(0, -1),
      [opposite]: action.counterpart ? [...state[opposite], action.counterpart].slice(-ASSET_UNDO_MAX_ENTRIES) : state[opposite],
    }
  }
  return state
}
