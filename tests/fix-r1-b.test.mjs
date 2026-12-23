// 退路版外審第 1 輪 B：剪下中心主題、改字級、尋找取代（第 3、4、5 條）
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerAction, runAction } from '../js/editor/actions.js'
import { CommandManager } from '../js/editor/commands.js'
import { initializeFindReplace } from '../js/editor/findreplace.js'
import { KeyboardController } from '../js/editor/keyboard.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'
import { restyleCommand, setNodeText } from '../js/editor/styletools.js'

const messages = []
registerAction('notify', message => { messages.push(message); return true })

function makeDoc(...specs) {
  const doc = createDefaultDoc()
  doc.root.children = specs.map((spec, index) => createNode(spec.text, { id: `n${index}`, side: 'right', ...spec }))
  return doc
}

function cutSetup() {
  const doc = makeDoc({ text: 'a' }, { text: 'b' })
  const selection = {
    ids: [], primaryId: null,
    set(ids) { this.ids = [...ids]; this.primaryId = ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  const manager = new CommandManager()
  const controller = new KeyboardController({ doc, manager, selection, viewport: {}, edit: {}, save() {}, getPositions: () => new Map() })
  return { doc, selection, manager, controller }
}

test('只選中心主題剪下：文件、剪貼簿、復原紀錄都不動，講清楚', () => {
  const { doc, selection, manager, controller } = cutSetup()
  selection.set(['n0'])
  controller.copy()
  const clip = controller.clipboard
  const before = JSON.stringify(doc)
  messages.length = 0
  selection.set([doc.root.id])
  controller.cut()
  assert.equal(JSON.stringify(doc), before)
  assert.equal(controller.clipboard, clip)
  assert.deepEqual(messages, ['中心主題不能剪下'])
  assert.equal(manager.undo(), false)
})

test('中心主題和別的節點一起剪下：只剪選到的那些，一次復原；單純複製中心照舊', () => {
  const { doc, selection, manager, controller } = cutSetup()
  selection.set([doc.root.id])
  assert.equal(controller.copy(), true)
  assert.equal(controller.clipboard.nodes[0].id, doc.root.id)
  selection.set([doc.root.id, 'n0'])
  assert.equal(controller.cut(), true)
  assert.deepEqual(doc.root.children.map(node => node.text), ['b'])
  manager.undo()
  assert.deepEqual(doc.root.children.map(node => node.text), ['a', 'b'])
})

test('改字級、字型、對齊只動標籤裡的屬性，內文一個字都不少', () => {
  const body = '示範 font-size: 14px; font-family: Arial; text-align: left; size=3 face=x align=y 重要'
  const node = { style: {}, richText: `<b>${body}</b><span style="font-size: 12px; color: red;">尾</span><font size="3" face="Arial">f</font>` }
  setNodeText(node, 'fontSize', 18)
  assert.equal(node.richText, `<b>${body}</b><span style=" color: red;">尾</span><font face="Arial">f</font>`)
  setNodeText(node, 'fontFamily', 'serif')
  setNodeText(node, 'align', 'center')
  assert.equal(node.richText, `<b>${body}</b><span style=" color: red;">尾</span><font>f</font>`)
})

test('改字級一次復原回原樣', () => {
  const rich = '<b>示範 font-size: 14px; 重要</b><span style="font-size: 12px;">尾</span>'
  const doc = makeDoc({ text: '示範 font-size: 14px; 重要尾', richText: rich })
  const manager = new CommandManager()
  manager.execute(restyleCommand(doc, ['n0'], '設定文字', node => setNodeText(node, 'fontSize', 18)))
  assert.ok(findNode(doc.root, 'n0').richText.includes('示範 font-size: 14px; 重要'))
  manager.undo()
  assert.equal(findNode(doc.root, 'n0').richText, rich)
})

// 只假裝尋找浮窗用到的 DOM
function element() {
  const listeners = {}
  const cache = new Map()
  const self = {
    hidden: false, disabled: false, value: '', textContent: '', title: '', dataset: {}, style: {},
    classList: { toggle() {}, add() {} },
    addEventListener: (type, fn) => { listeners[type] = fn },
    click: () => { if (!self.disabled) listeners.click?.({}) },
    querySelector: selector => { if (!cache.has(selector)) cache.set(selector, element()); return cache.get(selector) },
    querySelectorAll: selector => selector === '[data-needs-match]'
      ? ['previous', 'next'].map(name => self.querySelector(`[data-find-${name}]`)).concat(['current', 'all'].map(name => self.querySelector(`[data-replace-${name}]`)))
      : [],
    setAttribute() {}, append() {}, replaceChildren() {}, focus() {}, select() {}, scrollIntoView() {}
  }
  return self
}

function findSetup(doc, query, replacement) {
  let panel = null
  globalThis.window = { setTimeout, clearTimeout }
  globalThis.document = { createElement: element, body: { append: item => { panel = item } } }
  const manager = new CommandManager()
  const notes = []
  initializeFindReplace({
    doc, manager, renderAll() {}, notify: message => notes.push(message), getPositions: () => new Map(),
    selection: { set() {} }, viewport: { centerOn() {} }, featureHandlers: { escape: [] }
  })
  const $ = selector => panel.querySelector(selector)
  $('[data-find-query]').value = query
  $('[data-replace-query]').value = replacement
  runAction('findReplace')
  return { $, manager, notes }
}

const rich = '<b>標題</b>'

test('只在備註裡找到：「取代」停用並講清楚，按了也不動格式', () => {
  const doc = makeDoc({ text: '標題', richText: rich, notes: '獨有字串' })
  const { $, manager, notes } = findSetup(doc, '獨有', '新')
  assert.equal($('[data-replace-current]').disabled, true)
  assert.equal($('[data-find-note]').hidden, false)
  assert.equal($('[data-find-note]').textContent, '這一筆在備註裡，要自己改')
  $('[data-replace-current]').click()
  assert.equal(findNode(doc.root, 'n0').richText, rich)
  assert.deepEqual(notes, [])
  assert.equal(manager.undo(), false)
})

test('跳到下一筆時「取代」的停用狀態跟著換', () => {
  const doc = makeDoc({ text: '關鍵' }, { text: 'x', notes: '關鍵' })
  const { $ } = findSetup(doc, '關鍵', '新')
  assert.equal($('[data-replace-current]').disabled, false)
  assert.equal($('[data-find-note]').hidden, true)
  $('[data-find-next]').click()
  assert.equal($('[data-replace-current]').disabled, true)
  assert.equal($('[data-find-note]').hidden, false)
  $('[data-find-previous]').click()
  assert.equal($('[data-replace-current]').disabled, false)
  assert.equal($('[data-find-note]').hidden, true)
})

test('取代後文字沒變：格式不動、不算已取代', () => {
  for (const button of ['current', 'all']) {
    const doc = makeDoc({ text: '標題', richText: rich })
    const { $, manager, notes } = findSetup(doc, '標題', '標題')
    $(`[data-replace-${button}]`).click()
    assert.equal(findNode(doc.root, 'n0').richText, rich, button)
    assert.ok(!notes.some(message => message.startsWith('已取代')), `${button}: ${notes}`)
    assert.equal(notes.length, 1, `${button} 要講一句`)
    assert.equal(manager.undo(), false)
  }
})

test('全部取代只算真的改到的，備註裡沒動的另外講；一次復原', () => {
  const doc = makeDoc({ text: 'ab', richText: '<b>ab</b>' }, { text: 'x', notes: 'ab', richText: rich }, { text: 'AB' }, { text: 'ab2', notes: 'ab' })
  const { $, manager, notes } = findSetup(doc, 'ab', 'AB')
  $('[data-replace-all]').click()
  assert.deepEqual(notes, ['已取代 2 個節點；另有 2 個節點的備註裡也有，沒有動'])
  assert.equal(findNode(doc.root, 'n1').richText, rich)
  assert.equal(findNode(doc.root, 'n0').richText, null, '有改到文字的照正式版退回純文字')
  manager.undo()
  assert.deepEqual(doc.root.children.map(node => [node.text, node.richText]), [['ab', '<b>ab</b>'], ['x', rich], ['AB', null], ['ab2', null]])
})

test('全部取代而只有備註命中：不說已取代', () => {
  const doc = makeDoc({ text: '標題', richText: rich, notes: '獨有' })
  const { $, manager, notes } = findSetup(doc, '獨有', '新')
  $('[data-replace-all]').click()
  assert.deepEqual(notes, ['沒有節點文字需要取代；另有 1 個節點的備註裡也有，沒有動'])
  assert.equal(findNode(doc.root, 'n0').richText, rich)
  assert.equal(manager.undo(), false)
})
