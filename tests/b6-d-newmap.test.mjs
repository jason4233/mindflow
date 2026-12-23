// A340：新圖預設版型。
import assert from 'node:assert/strict'
import test from 'node:test'
import { blankDocument, getNewMapLayout, setNewMapLayout } from '../js/editor/new-map.mjs'

const data = new Map()
globalThis.localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => void data.set(key, String(value)) }

test('沒設定＝心智圖；設定後只有新建的空白圖用它；壞值不認', () => {
  const before = blankDocument()
  assert.equal(before.layout, 'mindmap-both')
  setNewMapLayout('org')
  assert.equal(blankDocument().layout, 'org')
  assert.equal(before.layout, 'mindmap-both')
  data.set('mindflow.layout.default', '亂寫')
  assert.equal(getNewMapLayout(), 'mindmap-both')
})
