import test from 'node:test'
import assert from 'node:assert/strict'
import { createDefaultDoc as createDocument, normalizeDoc, serializeDoc } from '../js/editor/model.js'
import { gammaLayoutOverride } from '../js/editor/gamma-state.js'
import { clearNodeStyle, restyleCommand, setNodeText } from '../js/editor/styletools.js'
import { getScopedSpacing, withScopedSpacing } from '../js/editor/themes.js'

test('D-040 垂直時間軸寫進文件，匯出再讀回不會變回心智圖', () => {
  const doc = createDocument({ layout: 'timeline-v' })
  assert.equal(doc.layout, 'timeline-v')
  assert.equal(normalizeDoc(JSON.parse(serializeDoc(doc))).layout, 'timeline-v')
})

test('D-040 舊版只記在本機的垂直時間軸仍然認得', () => {
  assert.equal(gammaLayoutOverride({ layout: 'timeline-v' }, 'mindmap-both'), 'timeline-v')
  assert.equal(gammaLayoutOverride({ layout: 'timeline-v', docLayout: 'mindmap-both' }, 'mindmap-both'), 'timeline-v')
  assert.equal(gammaLayoutOverride({ layout: 'timeline-v' }, 'org'), null)
})

test('B029 清除樣式拿掉外觀與局部格式，一次復原；子樹間距與局部結構留著', () => {
  const doc = createDocument()
  const node = doc.root.children[0]
  node.style = { fill: '#f00', bold: true, structure: 'org', lineStyle: withScopedSpacing('dashed', { spacingH: 50 }) }
  node.richText = '<b>分支</b>'
  const before = JSON.stringify(node)
  const command = restyleCommand(doc, [node.id], '清除樣式', clearNodeStyle)
  assert.equal(command.do(), true)
  assert.deepEqual(Object.keys(node.style).sort(), ['lineStyle', 'structure'])
  assert.equal(getScopedSpacing(node).spacingH, 50)
  assert.equal(node.richText, null)
  command.undo()
  assert.equal(JSON.stringify(node), before)
})

test('B017/B025 整個節點改字型、字級、對齊時，局部寫死的同一項一起拿掉', () => {
  const node = { style: {}, richText: '<div style="text-align: right;"><font face="Georgia" size="5"><b>字</b></font></div>' }
  setNodeText(node, 'fontFamily', 'cursive')
  setNodeText(node, 'fontSize', 24)
  setNodeText(node, 'align', 'left')
  assert.deepEqual(node.style, { fontFamily: 'cursive', fontSize: 24, align: 'left' })
  assert.doesNotMatch(node.richText, /face|size=|text-align/)
  assert.match(node.richText, /<b>字<\/b>/)
})
