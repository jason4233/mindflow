import test from 'node:test'
import assert from 'node:assert/strict'

import { createMoveNodesCommand, topSelectedIds } from '../js/editor/dnd.js'
import { placeToolbar } from '../js/editor/toolbar-placement.js'
import { computeRevealPan } from '../js/editor/viewport.js'

const node = (id, ...children) => ({ id, text: id, children, style: {}, icons: [], side: null })
const tree = () => ({ layout: 'mindmap-right', root: node('root', node('A', node('a1'), node('a2'), node('a3')), node('B', node('b1'))) })
const ids = (doc, id) => (id === 'root' ? doc.root : doc.root.children.find(child => child.id === id)).children.map(child => child.id)

test('多選只取最上層、依樹的順序', () => {
  const doc = tree()
  assert.deepEqual(topSelectedIds(doc.root, new Set(['b1', 'a2', 'A', 'root'])), ['A', 'b1'])
})

test('多個節點一起搬：順序不變、一次復原、可重做', () => {
  const doc = tree()
  const before = JSON.stringify(doc)
  const command = createMoveNodesCommand(doc, ['a1', 'a3'], 'B', 'b1')
  assert.equal(command.do(), true)
  assert.deepEqual(ids(doc, 'B'), ['a1', 'a3', 'b1'])
  assert.deepEqual(ids(doc, 'A'), ['a2'])
  command.undo()
  assert.equal(JSON.stringify(doc), before)
  command.do()
  assert.deepEqual(ids(doc, 'B'), ['a1', 'a3', 'b1'])
})

test('同一個上級內調整順序', () => {
  const doc = tree()
  createMoveNodesCommand(doc, ['a1', 'a2'], 'A', null).do()
  assert.deepEqual(ids(doc, 'A'), ['a3', 'a1', 'a2'])
})

test('不能搬進自己的下級', () => {
  assert.equal(createMoveNodesCommand(tree(), ['A', 'b1'], 'a1', null).do(), false)
})

test('看得到就不平移，畫面外只平移剛好夠的量', () => {
  const size = { width: 1000, height: 800 }
  const margin = { top: 70, right: 20, bottom: 60, left: 20 }
  const view = { panX: 500, panY: 400, zoom: 1 }
  assert.deepEqual(computeRevealPan(view, { x: 0, y: 0, w: 100, h: 40 }, size, margin), { panX: 500, panY: 400 })
  assert.deepEqual(computeRevealPan(view, { x: 0, y: 500, w: 100, h: 40 }, size, margin), { panX: 500, panY: 200 })
  assert.deepEqual(computeRevealPan({ ...view, zoom: 2 }, { x: -400, y: 0, w: 100, h: 40 }, size, margin), { panX: 820, panY: 400 })
})

const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const size = { w: 560, h: 44 }
const area = { x: 8, y: 64, w: 1100, h: 700 }

test('工具列：上方有空位放上方，被擋放下方，兩邊都不蓋中心主題', () => {
  const editing = { x: 500, y: 300, w: 80, h: 36 }
  assert.ok(placeToolbar({ node: editing, size, area }).y < editing.y)
  const root = { x: 480, y: 240, w: 120, h: 50, weight: 1e4 }
  const box = { ...placeToolbar({ node: editing, others: [root], size, area }), ...size }
  assert.ok(box.y > editing.y && !hit(box, root) && !hit(box, editing), JSON.stringify(box))
})

test('工具列：節點貼著頂端時放下方、不超出可用範圍', () => {
  const editing = { x: 20, y: 70, w: 80, h: 36 }
  const box = { ...placeToolbar({ node: editing, size, area }), ...size }
  assert.ok(box.y >= editing.y + editing.h && box.x >= area.x && box.x + box.w <= area.x + area.w)
})
