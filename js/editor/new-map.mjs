/** 「新圖預設版型」：只在建立空白新圖時用，改了不動任何現有的圖。偏好存在這台裝置。 */
import { LAYOUTS, createDefaultDoc } from './model.js'
import { rememberPreference } from './preference.js'

const KEY = 'mindflow.layout.default'

export function getNewMapLayout() {
  const saved = globalThis.localStorage?.getItem(KEY)
  return LAYOUTS.includes(saved) ? saved : 'mindmap-both'
}

export function setNewMapLayout(layout) {
  return rememberPreference(() => globalThis.localStorage.setItem(KEY, layout))
}

export const blankDocument = () => createDefaultDoc({ layout: getNewMapLayout() })
