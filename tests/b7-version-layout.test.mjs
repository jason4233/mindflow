// B7-2：版本紀錄連分支單獨設過的排法一起記，文件格式不變。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createDefaultDoc } from '../js/editor/model.js'
import { logStructures, structuresAt } from '../js/editor/gamma-state.js'

const data = new Map()
globalThis.localStorage = {
  get length() { return data.size },
  key: index => [...data.keys()][index] ?? null,
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => void data.set(key, String(value)),
  removeItem: key => void data.delete(key)
}
const store = await import('../js/store.js')
const named = await import('../js/editor/named-versions.mjs')

test('照版本的時間回查當時的排法；開始記之前沒有資料', () => {
  let log = logStructures(undefined, {}, '2026-01-01T00:00:00Z')
  log = logStructures(log, { a: 'org' }, '2026-01-03T00:00:00Z')
  assert.equal(logStructures(log, { a: 'org' }, '2026-01-04T00:00:00Z'), log)
  assert.equal(structuresAt(log, '2025-12-31T00:00:00Z'), null)
  assert.deepEqual(structuresAt(log, '2026-01-02T00:00:00Z'), {})
  assert.deepEqual(structuresAt(log, '2026-01-05T00:00:00Z'), { a: 'org' })
})

test('自己取名的版本記下當時的排法，版本裡的文件格式不變；間距本來就在文件裡', () => {
  const doc = createDefaultDoc()
  const child = doc.root.children[0]
  child.style.structure = 'org'
  child.style.lineStyle = 'solid|{"spacingH":80}'
  doc.canvas = { ...doc.canvas, spacingH: 90, spacingV: 40 }
  const { version } = named.saveNamedVersion(doc, 'v')
  assert.deepEqual(version.structures, { [child.id]: 'org' })
  assert.equal(version.document.root.children[0].style.structure, undefined)
  for (const kept of [version.document, store.createDocumentSnapshot(doc).document]) {
    assert.equal(kept.canvas.spacingH, 90)
    assert.equal(kept.canvas.spacingV, 40)
    assert.equal(kept.root.children[0].style.lineStyle, child.style.lineStyle)
  }
})
