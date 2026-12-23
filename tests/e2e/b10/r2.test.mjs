// 第二輪外審第 5、6、9、11、12 條。跑法：node --test tests/e2e/b10/r2.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { DragDropController } from '../../../js/editor/dnd.js'
import { layout } from '../../../js/editor/layout.js'
import { createDefaultDoc, createNode, findNode, structuredCloneSafe } from '../../../js/editor/model.js'
import { rememberPositions, shownSide, summarySideGroups } from '../../../js/editor/summary-geometry.js'
import { diffVersion } from '../../../js/editor/version-diff.js'
import { importDocumentJson, importTextFile } from '../../../js/io/import.js'

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
const measure = () => ({ w: 60, h: 36 })
const four = () => ['A', 'B', 'C', 'D'].map(id => node(id))

// kind：主圖、獨立圖、局部左右圖。回傳文件和那一排的上級
function make(kind, kids = four()) {
  const parent = kind === 'main' ? node('root', kids)
    : kind === 'float' ? node('P', kids, { icons: ['__floating__:0,600'] })
      : node('P', kids, { side: 'right' })
  const doc = createDefaultDoc({ root: kind === 'main' ? parent : node('root', [parent]) })
  doc.layout = kind === 'branch' ? 'mindmap-right' : 'mindmap-both'
  // 建文件時節點會複製一份，拿文件裡的那一個
  const inside = findNode(doc.root, kind === 'main' ? 'root' : 'P')
  if (kind === 'branch') inside.style.structure = 'mindmap-both'
  return { doc, parent: inside }
}

function drag(doc, id, drop) {
  const draw = () => rememberPositions(doc, layout(doc, measure))
  draw()
  let done = null
  DragDropController.prototype.applyDrop.call({
    doc,
    selection: { ids: new Set([id]), set() {}, getSelectedIds: () => [id] },
    manager: { execute: command => { done = command; const ok = command.do(); draw(); return ok } },
    findFlipped: keep => { const flipped = []; layout(doc, measure, { keep, onFlip: id => flipped.push(id) }); return flipped },
    revealMoved() {}
  }, id, [id], drop)
  return { undo: () => { done.undo(); draw() }, redo: () => { done.do(); draw() } }
}

const sides = (doc, parent) => parent.children.map(child => `${child.id}:${shownSide(doc, child)}`)

for (const kind of ['main', 'float', 'branch']) {
  test(`5 搬概要的頭，涵蓋的內容跟著整組走（${kind}）`, () => {
    const kids = four()
    kids.forEach((child, index) => { child.side = index % 2 ? 'right' : 'left' })
    const { doc, parent } = make(kind, kids)
    doc.summaries = [{ id: 's', parentId: parent.id, startNodeId: 'A', endNodeId: 'C', text: '概要', style: {} }]
    drag(doc, 'A', { parentId: parent.id, rawIndex: 4, side: 'right' })
    assert.deepEqual(sides(doc, parent), ['B:right', 'D:right', 'A:right', 'C:right'])
    const summary = doc.summaries[0]
    assert.deepEqual([summary.startNodeId, summary.endNodeId], ['A', 'C'])
  })

  test(`6 只記真的會換邊的兄弟，復原重做照舊（${kind}）`, () => {
    const { doc, parent } = make(kind)
    rememberPositions(doc, layout(doc, measure))
    const before = sides(doc, parent)
    assert.deepEqual(before, ['A:left', 'B:right', 'C:left', 'D:right'])
    const raw = parent.children.map(child => child.side)
    const command = drag(doc, 'D', { parentId: parent.id, rawIndex: 1, side: 'left' })
    const written = Object.fromEntries(parent.children.map(child => [child.id, child.side]))
    assert.equal(written.B, null, `B 沒換邊卻被寫成 ${written.B}`)
    assert.deepEqual(sides(doc, parent), ['A:left', 'D:left', 'B:right', 'C:left'])
    command.undo()
    assert.deepEqual(parent.children.map(child => child.side), raw)
    command.redo()
    assert.deepEqual(sides(doc, parent), ['A:left', 'D:left', 'B:right', 'C:left'])
  })

  test(`6 一個都不會換邊就什麼都不多寫（${kind}）`, () => {
    const { doc, parent } = make(kind)
    drag(doc, 'D', { parentId: parent.id, rawIndex: 2, side: 'right' })
    assert.deepEqual(parent.children.filter(child => child.id !== 'D').map(child => child.side), [null, null, null])
  })

  test(`9 只換左右也算改了（${kind}）`, () => {
    const kids = four()
    kids.forEach((child, index) => { child.side = index % 2 ? 'right' : 'left' })
    const { doc } = make(kind, kids)
    const changed = structuredCloneSafe(doc)
    findNode(changed.root, 'B').side = 'left'
    assert.deepEqual(diffVersion(doc, changed).changed, ['B'])
  })
}

test('11 有 root 的完整檔，多了備份樣子的欄位照樣當文件讀', () => {
  const entries = { 'mindflow.docs': '{"docs":[{"id":"a"}]}', 'mindflow.doc.a': '{"id":"a","root":{"text":"x","children":[]}}' }
  assert.equal(importDocumentJson({ version: 1, entries, root: { text: '我的圖', children: [] } }).root.text, '我的圖')
  assert.throws(() => importDocumentJson({ version: 1, entries }), /整份備份/u)
})

test('11 只有 richText 或 image 的照收；整份都是空節點的才拒收', () => {
  importDocumentJson({ root: { richText: '<b>粗</b>' } })
  importDocumentJson({ root: { image: { src: 'data:image/png;base64,AA==', w: 10, h: 10 } } })
  importDocumentJson({ root: { text: '', children: [] } })
  importDocumentJson({ root: { children: [{ text: '下級' }] } })
  for (const bad of [{ root: {} }, { root: { id: 'r' } }, { root: { children: [] } }, { root: { children: [{ name: 'abc' }] } }]) {
    assert.throws(() => importDocumentJson(bad), /裡面沒有心智圖/u, JSON.stringify(bad))
  }
})

test('12 img 的屬性一個一個讀，alt 裡的字不是網址', () => {
  const names = text => (importTextFile('.md', new TextEncoder().encode(text), 'a.md').dropped || []).map(line => line.match(/「(.*)」/u)[1])
  assert.deepEqual(names('# t\n- <img alt="a src=https://example.com/ghost.png" src="local.png">\n'), [])
  assert.deepEqual(names('# t\n- <img alt="1 > 0 src=x" data-src="https://img/no.png" src=https://img/yes.png>\n'), ['1 > 0 src=x'])
})

test('6 隨便搬 400 次：沒搬的都留在原本那一側，沒換邊的一個字都不寫', () => {
  let seed = 7
  const random = max => { seed = (seed * 48271) % 2147483647; return seed % max }
  let pinned = 0
  for (let round = 0; round < 400; round += 1) {
    const total = 4 + random(12)
    const kids = Array.from({ length: total }, (_, i) => node(`k${i}`, Array.from({ length: random(4) }, (_x, j) => node(`k${i}-${j}`)), random(4) === 0 ? { side: random(2) ? 'left' : 'right' } : {}))
    const { doc, parent } = make(['main', 'float', 'branch'][random(3)], kids)
    if (random(3) === 0) {
      const from = random(total - 1)
      doc.summaries = [{ id: 's', parentId: parent.id, startNodeId: `k${from}`, endNodeId: `k${Math.min(total - 1, from + 1 + random(2))}`, text: '概要', style: {} }]
    }
    rememberPositions(doc, layout(doc, measure))
    const grouped = new Set(summarySideGroups(parent, doc.summaries).keys())
    const moving = `k${random(total)}`
    // 概要圈到的整組一起過去，另外有考題
    if (grouped.has(moving)) continue
    const before = new Map(parent.children.map(child => [child.id, { shown: shownSide(doc, child), side: child.side }]))
    drag(doc, moving, { parentId: parent.id, rawIndex: random(total + 1), side: random(2) ? 'left' : 'right' })
    for (const child of parent.children) {
      if (child.id === moving) continue
      const was = before.get(child.id)
      assert.equal(shownSide(doc, child), was.shown, `第 ${round} 次：沒搬的 ${child.id} 換邊了`)
      if (child.side !== was.side) pinned += 1
    }
  }
  assert.ok(pinned > 50, `幾乎沒有考到要記的（${pinned}）`)
})

test('6 分支很多也只排一次版', () => {
  const { doc, parent } = make('main', Array.from({ length: 1308 }, (_, i) => node(`k${i}`)))
  let measured = 0
  const count = (...args) => { measured += 1; return measure(...args) }
  rememberPositions(doc, layout(doc, measure))
  const before = parent.children.map(child => [child.id, shownSide(doc, child)])
  const kept = new Map(before.filter(([id]) => id !== 'k1'))
  const moved = parent.children.splice(1, 1)[0]
  moved.side = 'left'
  parent.children.splice(600, 0, moved)
  const flipped = new Set()
  layout(doc, count, { keep: kept, onFlip: id => flipped.add(id) })
  assert.equal(measured, 1309)
  for (const child of parent.children) if (flipped.has(child.id)) child.side = kept.get(child.id)
  const after = layout(doc, measure)
  for (const [id, side] of kept) assert.equal(after.get(id).side, side, id)
})
