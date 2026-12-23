import assert from 'node:assert/strict'
import test from 'node:test'

import { KeyboardController, resolveImeFallbackBinding } from '../js/editor/keyboard.js'
import { CLIPBOARD_MIME, CLIPBOARD_LIMITS } from '../js/editor/clipboard.js'
import { registerAction } from '../js/editor/actions.js'
import { CommandManager } from '../js/editor/commands.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'

function setup(layout = 'mindmap-right', positions = new Map()) {
  const doc = createDefaultDoc()
  doc.layout = layout
  doc.root.children = ['a', 'b', 'c'].map(id => createNode(id, { id, side: 'right' }))
  findNode(doc.root, 'b').children = [createNode('b1', { id: 'b1' }), createNode('b2', { id: 'b2' })]
  const selection = {
    ids: [], primaryId: null,
    set(ids, primary) { this.ids = [...ids]; this.primaryId = primary || this.ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  const controller = new KeyboardController({
    doc, manager: new CommandManager(), selection, viewport: {}, edit: {}, save() {},
    getPositions: () => positions
  })
  return { doc, selection, controller }
}

const data = entries => ({ getData: type => entries[type] || '', files: [], types: Object.keys(entries) })
const paste = (controller, entries) => controller.paste({ type: 'paste', clipboardData: data(entries) })

test('#1 父子一起剪下：貼回還存在的最近上級', () => {
  const { doc, selection, controller } = setup()
  selection.set(['b', 'b1'])
  controller.copy({ cut: true }) && controller.removeSelected()
  assert.equal(selection.primaryId, doc.root.id)
  assert.equal(controller.paste(), true)
  assert.deepEqual(doc.root.children.map(node => node.text), ['a', 'c', 'b'])
})

test('#2 全選剪下再貼回，結構不多一層', () => {
  const { doc, selection, controller } = setup()
  doc.relations = [{ id: 'r', fromId: doc.root.id, toId: 'b1', label: '根線' }]
  selection.set([doc.root.id, 'a', 'b', 'b1', 'b2', 'c'])
  controller.cut()
  assert.equal(doc.root.children.length, 0)
  controller.paste()
  assert.deepEqual(doc.root.children.map(node => node.text), ['a', 'b', 'c'])
  assert.deepEqual(doc.relations.map(item => [item.fromId === doc.root.id, item.label]), [[true, '根線']])
})

for (const way of ['貼上', 'Ctrl+D']) {
  test(`#3 ${way}帶著兩端都在裡面的關聯線、概要、局部版型`, () => {
    const { doc, selection, controller } = setup()
    findNode(doc.root, 'b').style.structure = 'org'
    doc.relations = [{ id: 'r1', fromId: 'b1', toId: 'b2', label: '內' }, { id: 'r2', fromId: 'b1', toId: 'a', label: '外' }]
    doc.summaries = [{ id: 's1', parentId: 'b', startNodeId: 'b1', endNodeId: 'b2', text: '小結' }]
    selection.set(['b'])
    if (way === '貼上') { controller.copy(); selection.set(['c']); controller.paste() } else controller.duplicateSelected()
    const clone = findNode(doc.root, selection.primaryId)
    const [first, second] = clone.children
    assert.equal(clone.style.structure, 'org')
    assert.deepEqual(doc.relations.filter(item => item.fromId === first.id).map(item => [item.toId, item.label]), [[second.id, '內']])
    assert.equal(doc.relations.length, 3)
    const summary = doc.summaries.at(-1)
    assert.deepEqual([summary.parentId, summary.startNodeId, summary.endNodeId, summary.text], [clone.id, first.id, second.id, '小結'])
    controller.manager.undo()
    assert.deepEqual([doc.relations.length, doc.summaries.length], [2, 1], '一次復原')
  })
}

test('#4 文字一樣不代表是自己複製的', () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'a').notes = '內部備註'
  selection.set(['a'])
  controller.copy()
  controller.clipboardSynced = true
  selection.set(['c'])
  paste(controller, { 'text/plain': 'a' })
  assert.deepEqual(findNode(doc.root, 'c').children.map(node => [node.text, node.notes]), [['a', null]])
})

test('#6、#7 超過上限不貼並講清楚；結構不對就改用純文字', () => {
  const messages = []
  const cleanup = registerAction('notify', message => { messages.push(message); return true })
  const { doc, selection, controller } = setup()
  const count = () => findNode(doc.root, 'c').children.length
  selection.set(['c'])
  const many = { nodes: Array.from({ length: CLIPBOARD_LIMITS.nodes + 1 }, () => createNode('x')) }
  assert.equal(paste(controller, { [CLIPBOARD_MIME]: JSON.stringify(many), 'text/plain': 'x' }), true)
  assert.equal(paste(controller, { 'text/plain': 'x\n'.repeat(CLIPBOARD_LIMITS.nodes + 1) }), true)
  assert.equal(paste(controller, { 'text/plain': Array.from({ length: 62 }, (_, depth) => `${' '.repeat(depth)}x`).join('\n') }), true)
  assert.equal(paste(controller, { 'text/plain': 'x'.repeat(CLIPBOARD_LIMITS.text + 1) }), true)
  assert.equal(count(), 0)
  assert.deepEqual(messages, ['太多了，最多 2,000 個', '太多了，最多 2,000 個', '層數太多，最多 60 層', '單一格的字太多，最多 20,000 字'])
  paste(controller, { [CLIPBOARD_MIME]: JSON.stringify({ nodes: [{ text: '缺下級' }] }), 'text/plain': '純文字' })
  assert.deepEqual(findNode(doc.root, 'c').children.map(node => node.text), ['純文字'])
  cleanup()
})

test('#8 輸入法補償不派發貼上', () => {
  const pending = { ctrl: true, alt: false, shift: false, time: Date.now() }
  assert.equal(resolveImeFallbackBinding(pending, { key: 'v', code: 'KeyV', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false }), null)
})

test('#16 水平時間軸刪除後選畫面上右邊那個', () => {
  const at = (x, y, side) => ({ x, y, w: 50, h: 30, side, connector: 'timeline-h' })
  const positions = new Map([['a', at(100, 0, 'up')], ['b', at(200, 100, 'down')], ['c', at(300, 0, 'up')]])
  const { selection, controller } = setup('timeline-h', positions)
  selection.set(['a'])
  assert.equal(controller.selectionAfterRemove(['a']), 'b')
})
