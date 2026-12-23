// B024：只選取節點時改螢光底色。
import assert from 'node:assert/strict'
import test from 'node:test'
import { formatNodesCommand, paintHighlight } from '../js/editor/textstyle.js'
import { createDefaultDoc } from '../js/editor/model.js'

test('多選一起上色、換色不疊層、拿掉、一步復原', () => {
  const doc = createDefaultDoc()
  const [a, b] = doc.root.children
  a.text = '甲<1>\n乙'
  b.richText = '<b>粗</b>字'
  b.text = '粗字'
  const before = JSON.stringify(doc)
  const command = formatNodesCommand(doc, [a.id, b.id], { highlight: '#FFF176' })
  assert.equal(command.do(), true)
  assert.equal(a.richText, '<span style="background-color: #fff176;">甲&lt;1&gt;</span><br><span style="background-color: #fff176;">乙</span>')
  assert.equal(b.richText, '<b><span style="background-color: #fff176;">粗</span></b><span style="background-color: #fff176;">字</span>')
  assert.deepEqual(a.style, {})
  formatNodesCommand(doc, [a.id, b.id], { highlight: '#bbdefb' }).do()
  assert.equal(b.richText.match(/background-color/g).length, 2)
  assert.doesNotMatch(b.richText, /fff176/)
  formatNodesCommand(doc, [a.id, b.id], { highlight: undefined }).do()
  assert.equal(b.richText, '<b>粗</b>字')
  assert.equal(a.richText, null)
  const again = JSON.parse(before)
  const single = formatNodesCommand(again, [a.id, b.id], { highlight: '#fff176' })
  single.do()
  single.undo()
  assert.equal(JSON.stringify(again), before)
  assert.equal(paintHighlight(null, 'x', '#000000'), '<span style="background-color: #000000;">x</span>')
})
