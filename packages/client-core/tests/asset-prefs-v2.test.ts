import { expect, test } from 'bun:test'
import { cleanPrefs, resolveAssetLibraryPrefs } from '../src/index'

const baselineKeys = [
  'theme', 'density', 'sidebarCollapsed', 'inspectorOpen', 'sound', 'locale', 'sounds', 'notifications', 'reduceMotion',
  'quickBoardRect', 'quickBoardSwimlane', 'todoView', 'todoSwimlane', 'todoDensity', 'todoWip', 'taskViews', 'taskActiveView',
  'taskSidebarCollapsed', 'hotbarSlots', 'keymap', 'focusMode', 'paneSizes', 'paneCollapsed', 'assetsView', 'assetsGap',
  'assetsExpanded', 'assetsPreviewFloat', 'recentAssetRefs', 'recentRefs', 'timelineDensity', 'sessionPins', 'agentBubble',
  'floats', 'quietHours', 'botsDeckMode', 'cockpitAutonomy', 'cockpitMuted',
]
test('v2 asset prefs persist only valid explicit values', () => {
  expect(Object.keys(cleanPrefs({}))).toEqual(baselineKeys)
  expect(Object.keys(cleanPrefs({ assetsCornerPolicy: 'bogus', assetsCardSize: 'x', assetsItemInfo: ['bogus'] }))).toEqual(baselineKeys)
  const prefs = cleanPrefs({ assetsCardSize: 999, assetsItemInfo: ['title', 'title', 'rating'], assetsPocketIncludeChildren: false })
  expect(prefs).toMatchObject({ assetsCardSize: 360, assetsItemInfo: ['title', 'rating'], assetsPocketIncludeChildren: false })
  expect(resolveAssetLibraryPrefs(prefs, { v2Enabled: false })).toMatchObject({ size: 200, cornerPolicy: 'gap_coupled' })
  expect(resolveAssetLibraryPrefs(prefs, { v2Enabled: true })).toMatchObject({ size: 360, cornerPolicy: 'micro' })
  expect(cleanPrefs({ assetsExpanded: Array.from({ length: 14 }, (_, i) => 'group_' + String.fromCharCode(97 + i)) }).assetsExpanded).toHaveLength(12)
})
