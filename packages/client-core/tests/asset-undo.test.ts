import { expect, test } from 'bun:test'
import { assetUndoReducer, createAssetUndoState, type AssetUndoEntry } from '../src/asset-undo'

const entry = (id: string): AssetUndoEntry => ({ id, label: '评分', intent: 'rate', forwardBatchRef: 'abt_example1', ops: [], refs: [], createdAt: 0, status: 'ready', attemptKey: id })
test('bounds undo, preserves unknown attempts, transfers acknowledged counterparts and clears redo', () => {
  let state = createAssetUndoState()
  for (let id = 0; id < 51; id += 1) state = assetUndoReducer(state, { type: 'pushForward', entry: entry(String(id)) })
  expect(state.undo).toHaveLength(50)
  expect(state.undo[0].id).toBe('1')
  state = assetUndoReducer(state, { type: 'begin', stack: 'undo', id: '50' })
  state = assetUndoReducer(state, { type: 'markUnknown', stack: 'undo', id: '50' })
  expect(state.undo.at(-1)).toMatchObject({ status: 'unknown', attemptKey: '50' })
  state = assetUndoReducer(state, { type: 'begin', stack: 'undo', id: '50' })
  state = assetUndoReducer(state, { type: 'settle', stack: 'undo', id: '50', counterpart: entry('redo') })
  expect(state.redo).toEqual([entry('redo')])
  state = assetUndoReducer(state, { type: 'pushForward', entry: entry('new') })
  expect(state.redo).toEqual([])
  expect(assetUndoReducer(state, { type: 'clear', reason: 'locked' })).toEqual(createAssetUndoState())
})
