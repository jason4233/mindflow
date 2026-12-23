import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CommandManager } from '../js/editor/commands.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'
import { setNodesIconCommand } from '../js/editor/iconpanel.js'
import { findShortcutBinding } from '../js/editor/keyboard.js'
import { allNodesFormatted, formatNodesCommand, isWholeTextFormatted, stripRichFormat } from '../js/editor/textstyle.js'

function setup(...specs) {
  const doc = createDefaultDoc()
  doc.root.children = specs.map((spec, index) => createNode(`n${index}`, { id: `n${index}`, ...spec }))
  return { doc, manager: new CommandManager(), node: id => findNode(doc.root, id) }
}

test('A025～A027：Ctrl+B／I／U 有對應的動作', () => {
  for (const [key, action] of [['b', 'toggleBold'], ['i', 'toggleItalic'], ['u', 'toggleUnderline']]) {
    assert.equal(findShortcutBinding({ key, code: `Key${key.toUpperCase()}`, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })?.action, action)
  }
})

test('B019：清掉局部格式只動標籤，字一個都不少', () => {
  assert.equal(stripRichFormat('ab<b>cd</b>ef', ['bold']), null)
  assert.equal(stripRichFormat('<i>ab<b>cd</b></i>', ['bold']), '<i>abcd</i>')
  assert.equal(stripRichFormat('<span style="font-weight: normal; color: red;">x &amp; y</span>', ['bold']), '<span style="color: red;">x &amp; y</span>')
  assert.equal(stripRichFormat('<span style="text-decoration: underline line-through;">a</span>', ['underline']), '<span style="text-decoration: line-through;">a</span>')
  assert.equal(stripRichFormat('<span style="font-family: &quot;Noto Sans TC&quot;; font-weight: bold;">字</span><br><u>y</u>', ['bold']), `<span style="font-family: 'Noto Sans TC';">字</span><br><u>y</u>`)
})

test('B019：「已經全部是粗體」要看到每個字，局部粗體與局部取消都算得出來', () => {
  assert.equal(isWholeTextFormatted('<b>abc</b>', 'bold', false), true)
  assert.equal(isWholeTextFormatted('a<b>bc</b>', 'bold', false), false)
  assert.equal(isWholeTextFormatted('a<span style="font-weight: normal;">b</span>', 'bold', true), false)
  assert.equal(isWholeTextFormatted('<u>a</u><span style="text-decoration: underline;">b</span>', 'underline', false), true)
  assert.equal(isWholeTextFormatted(null, 'italic', true), true)
})

test('B019～B022：多選混合時全部套上，一次復原回到混合狀態', () => {
  const rich = 'n<b>1</b>'
  const { doc, manager, node } = setup({ style: { bold: true } }, { richText: rich }, {})
  const ids = ['n0', 'n1', 'n2']
  assert.equal(allNodesFormatted(doc, ids, 'bold'), false)
  manager.execute(formatNodesCommand(doc, ids, { bold: true }))
  assert.equal(allNodesFormatted(doc, ids, 'bold'), true)
  assert.equal(node('n1').richText, null)
  assert.equal(node('n1').text, 'n1')
  manager.undo()
  assert.deepEqual(ids.map(id => node(id).style.bold), [true, undefined, undefined])
  assert.equal(node('n1').richText, rich)
  manager.redo()
  manager.execute(formatNodesCommand(doc, ids, { bold: false }))
  assert.equal(allNodesFormatted(doc, ids, 'bold'), false)
})

test('B023：顏色蓋過局部顏色、「預設」拿掉節點顏色；沒變化不佔復原', () => {
  const { doc, manager, node } = setup({ richText: '<span style="color: rgb(255, 0, 0);">n0</span>' }, {})
  manager.execute(formatNodesCommand(doc, ['n0', 'n1'], { textColor: '#22c55e' }))
  assert.deepEqual([node('n0').style.textColor, node('n1').style.textColor, node('n0').richText], ['#22c55e', '#22c55e', null])
  manager.execute(formatNodesCommand(doc, ['n0', 'n1'], { textColor: undefined }))
  assert.equal(Object.hasOwn(node('n0').style, 'textColor'), false)
  assert.equal(manager.execute(formatNodesCommand(doc, ['n1'], { textColor: undefined })), false)
})

test('A089：圖示多選全部套；全部都有才拿掉；一次復原', () => {
  const { doc, manager, node } = setup({ icons: ['priority:1'] }, { icons: ['flag:red', 'priority:3'] })
  const icons = () => [node('n0').icons, node('n1').icons]
  manager.execute(setNodesIconCommand(doc, ['n0', 'n1'], 'priority', '1'))
  assert.deepEqual(icons(), [['priority:1'], ['flag:red', 'priority:1']])
  manager.undo()
  assert.deepEqual(icons(), [['priority:1'], ['flag:red', 'priority:3']])
  manager.redo()
  manager.execute(setNodesIconCommand(doc, ['n0', 'n1'], 'priority', '1'))
  assert.deepEqual(icons(), [[], ['flag:red']])
})
