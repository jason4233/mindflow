import test from 'node:test'
import assert from 'node:assert/strict'
import { createDefaultDoc, createNode } from '../js/editor/model.js'
import { canRemoveRow, collapseCommand, collapseTargets, extrasLabel, outlineRecords, siblingMoveIndex } from '../js/editor/outline-model.js'

const n = (id, children = [], extra = {}) => createNode(id, { id, children, ...extra })
const makeDoc = () => createDefaultDoc({
  root: n('root', [n('a', [n('a1'), n('a2')]), n('island', [], { icons: ['__floating__:900,900'] }), n('b'), n('c')])
})

test('大綱列照文件順序，獨立心智圖的中心是第 0 層', () => {
  assert.deepEqual(outlineRecords(makeDoc().root).map(r => `${r.node.id}:${r.depth}`),
    ['root:0', 'a:1', 'a1:2', 'a2:2', 'island:0', 'b:1', 'c:1'])
})

test('清空的列只有沒下級、不是中心主題時才刪', () => {
  const doc = makeDoc()
  assert.equal(canRemoveRow(doc.root, 'b'), true)
  assert.equal(canRemoveRow(doc.root, 'a1'), true)
  assert.equal(canRemoveRow(doc.root, 'a'), false, '有下級')
  assert.equal(canRemoveRow(doc.root, 'root'), false)
  assert.equal(canRemoveRow(doc.root, 'island'), false, '獨立心智圖的中心主題')
  assert.equal(canRemoveRow(doc.root, 'nope'), false)
})

test('整列上下搬只在同一層，跳過獨立心智圖', () => {
  const doc = makeDoc()
  // children：a, island, b, c
  assert.equal(siblingMoveIndex(doc.root, 'b', -1), 0, 'b 上移到 a 前面')
  assert.equal(siblingMoveIndex(doc.root, 'a', 1), 2, 'a 下移到 b 後面')
  assert.equal(siblingMoveIndex(doc.root, 'a1', 1), 1)
  assert.equal(siblingMoveIndex(doc.root, 'a1', -1), null)
  assert.equal(siblingMoveIndex(doc.root, 'c', 1), null)
  assert.equal(siblingMoveIndex(doc.root, 'island', -1), null)
  assert.equal(siblingMoveIndex(doc.root, 'root', 1), null)
})

test('收合的下級標成看不到；獨立心智圖不跟著中心主題收起來', () => {
  const doc = makeDoc()
  doc.root.children[0].collapsed = true
  assert.deepEqual(outlineRecords(doc.root).filter(r => r.hidden).map(r => r.node.id), ['a1', 'a2'])
  doc.root.collapsed = true
  assert.deepEqual(outlineRecords(doc.root).filter(r => !r.hidden).map(r => r.node.id), ['root', 'island'])
})

test('整枝與全部收合各是一個可復原的動作', () => {
  const doc = createDefaultDoc({ root: n('root', [n('a', [n('a1', [n('a11')]), n('a2')]), n('b', [n('b1')], { collapsed: true })]) })
  assert.deepEqual(collapseTargets(doc.root, 'a'), ['a', 'a1'])
  assert.deepEqual(collapseTargets(doc.root), ['root', 'a', 'a1', 'b'])
  const command = collapseCommand(doc, collapseTargets(doc.root).slice(1), true)
  const flags = () => outlineRecords(doc.root).map(r => r.node.collapsed ? r.node.id : '').filter(Boolean)
  assert.equal(command.do(), true)
  assert.deepEqual(flags(), ['a', 'a1', 'b'])
  command.undo()
  assert.deepEqual(flags(), ['b'], '原本就收著的維持收著')
  assert.equal(command.do(), true)
  assert.equal(collapseCommand(doc, ['a'], true).do(), false, '沒有東西要改就不進復原紀錄')
})

test('只有圖片、備註、連結、圖示的節點不算空列', () => {
  const extras = {
    img: { image: { src: 'data:image/png;base64,AAAA', w: 10, h: 10 } },
    note: { notes: '備忘' },
    link: { link: 'https://example.com' },
    icon: { icons: ['priority:1'] },
    sticker: { icons: ['sticker:star'] }
  }
  const doc = createDefaultDoc({ root: n('root', Object.entries(extras).map(([id, extra]) => n(id, [], { ...extra, text: '' }))) })
  for (const node of doc.root.children) {
    assert.equal(canRemoveRow(doc.root, node.id), false, node.id)
    assert.ok(extrasLabel(node), node.id)
  }
  assert.equal(extrasLabel(doc.root.children[0]), '（圖片）')
  assert.equal(extrasLabel(n('x', [], { icons: ['__floating__:1,1'] })), '')
})
