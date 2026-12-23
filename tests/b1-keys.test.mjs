import assert from 'node:assert/strict'
import test from 'node:test'

import { isImeKey } from '../js/ime.js'
import { parseOutline, parsePayload, subtreesToText, CLIPBOARD_MIME } from '../js/editor/clipboard.js'
import { KeyboardController, dispatchGlobalShortcut, findShortcutBinding } from '../js/editor/keyboard.js'
import { CommandManager, deleteNodes } from '../js/editor/commands.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'

const key = (name, code, extra = {}) => ({
  key: name, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  defaultPrevented: false, preventDefault() { this.defaultPrevented = true }, ...extra
})

function setup() {
  const doc = createDefaultDoc()
  doc.root.children = ['a', 'b', 'c'].map(id => createNode(id, { id, side: 'right' }))
  findNode(doc.root, 'a').children = [createNode('a1', { id: 'a1' }), createNode('a2', { id: 'a2' })]
  const selection = {
    ids: [], primaryId: null,
    set(ids) { this.ids = ids; this.primaryId = ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  const controller = new KeyboardController({
    doc, manager: new CommandManager(), selection, viewport: {}, edit: {}, save() {},
    getPositions: () => new Map()
  })
  return { doc, selection, controller }
}

test('輸入法的鍵只有一個判斷處：229／Process／組字中都算，Ctrl 快捷鍵不算', () => {
  for (const code of ['Tab', 'Enter', 'Space', 'ArrowUp', 'Digit1', 'Escape', 'Backspace', 'Delete']) {
    assert.equal(isImeKey(key('Process', code, { keyCode: 229 })), true, code)
    assert.equal(dispatchGlobalShortcut(key('Process', code, { keyCode: 229 })), false, code)
    assert.equal(isImeKey(key(code, code, { isComposing: true })), true, code)
  }
  assert.equal(isImeKey(key('Process', 'KeyZ', { keyCode: 229, ctrlKey: true })), false)
  assert.equal(isImeKey(key('Tab', 'Tab', { keyCode: 9 })), false)
})

test('D-023、D-024、A001～A005：新按鍵對到的動作', () => {
  const action = (name, code, extra) => findShortcutBinding(key(name, code, extra))?.action
  assert.equal(action('Z', 'KeyZ', { ctrlKey: true, shiftKey: true }), 'redo')
  assert.equal(action('=', 'Equal', { ctrlKey: true }), 'zoomIn')
  assert.equal(action('+', 'Equal', { ctrlKey: true, shiftKey: true }), 'zoomIn')
  assert.equal(action('+', 'NumpadAdd', { ctrlKey: true }), 'zoomIn')
  assert.equal(action('-', 'Minus', { ctrlKey: true }), 'zoomOut')
  assert.equal(action('-', 'NumpadSubtract', { ctrlKey: true }), 'zoomOut')
  assert.equal(action('Insert', 'Insert'), 'insertChild')
  assert.equal(action('Insert', 'Insert', { shiftKey: true }), 'insertParent')
  assert.equal(action('Enter', 'Enter', { shiftKey: true }), 'insertAfter')
  assert.equal(action('Backspace', 'Backspace'), 'remove')
  assert.equal(action('Backspace', 'Backspace', { ctrlKey: true }), 'dissolve')
})

test('D-008：縮排、清單符號解析；小數與負數不當清單符號', () => {
  const tree = parseOutline('- 甲\r\n    1. 乙\r\n\t\t・丙\r\n\r\n  丁\r\n戊\n3.14\n-5 度')
  assert.deepEqual(tree.map(item => item.text), ['甲', '戊', '3.14', '-5 度'])
  assert.deepEqual(tree[0].children.map(item => item.text), ['乙', '丁'])
  assert.equal(tree[0].children[0].children[0].text, '丙')
})

test('D-010：複製出去是 Tab 縮排文字；壞掉的自訂格式忽略', () => {
  const node = createNode('父', { children: [createNode('子\n第二行')] })
  assert.equal(subtreesToText([node]), '父\n\t子 第二行')
  assert.equal(parsePayload('不是 JSON'), null)
  assert.equal(parsePayload('{"nodes":[]}'), null)
})

test('D-009、D-011：貼上以系統剪貼簿為準', () => {
  const { doc, selection, controller } = setup()
  const data = entries => ({ getData: type => entries[type] || '', files: [], types: Object.keys(entries) })
  selection.set(['a'])
  controller.copy()
  controller.clipboardSynced = true
  selection.set(['b'])
  const carried = createNode('別份來的', { notes: '備註', style: { fill: '#ff0000' } })
  controller.paste({ clipboardData: data({ [CLIPBOARD_MIME]: JSON.stringify({ nodes: [carried] }), 'text/plain': '別份來的' }) })
  assert.deepEqual(findNode(doc.root, 'b').children.map(node => [node.text, node.notes, node.style.fill]), [['別份來的', '備註', '#ff0000']])
  selection.set(['c'])
  controller.paste({ clipboardData: data({ 'text/plain': '外面的\n\t第二層' }) })
  assert.equal(findNode(doc.root, 'c').children[0].text, '外面的')
  assert.equal(findNode(doc.root, 'c').children[0].children[0].text, '第二層')
})

test('D-007：收合的節點建下級會先展開，一次復原', () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'a').collapsed = true
  selection.set(['a'])
  controller.insertChild()
  assert.equal(findNode(doc.root, 'a').collapsed, false)
  assert.equal(findNode(doc.root, 'a').children.length, 3)
  controller.manager.undo()
  assert.equal(findNode(doc.root, 'a').collapsed, true)
  assert.equal(findNode(doc.root, 'a').children.length, 2)
})

test('D-025：全選（含中心）刪除＝刪掉中心以外全部，一次復原', () => {
  const { doc } = setup()
  const command = deleteNodes(doc, [doc.root.id, 'a', 'a1', 'a2', 'b', 'c'])
  command.do()
  assert.equal(doc.root.children.length, 0)
  command.undo()
  assert.deepEqual(doc.root.children.map(node => node.id), ['a', 'b', 'c'])
})

test('D-026：刪除後選下一個同級、沒有就上一個、再沒有才上級', () => {
  const { doc, selection, controller } = setup()
  const after = id => { selection.set([id]); return controller.selectionAfterRemove([id]) }
  assert.equal(after('a'), 'b')
  assert.equal(after('c'), 'b')
  assert.equal(after('a2'), 'a1')
  findNode(doc.root, 'a').children.pop()
  assert.equal(after('a1'), 'a')
})

test('A002：中心主題按 Enter 建下級', () => {
  const { doc, selection, controller } = setup()
  selection.set([doc.root.id])
  controller.insertSibling()
  assert.equal(doc.root.children.length, 4)
})
