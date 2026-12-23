// 上線前獨立核對找到的：手機 App 裡的網頁一律讀不到系統剪貼簿，複製再貼要跟正式版一樣貼得上。
import assert from 'node:assert/strict'
import test from 'node:test'

const store = () => {
  const items = new Map()
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)), removeItem: key => items.delete(key), clear: () => items.clear() }
}
globalThis.localStorage = store()
globalThis.sessionStorage = store()
const listeners = {}
globalThis.window ||= { addEventListener: (type, run) => { (listeners[type] ||= []).push(run) }, removeEventListener() {} }
const denied = () => Promise.reject(Object.assign(new Error('Read permission denied.'), { name: 'NotAllowedError' }))
// 跟手機一樣：寫得進去、讀不到
let phone = true
globalThis.document = {
  body: { classList: { contains: name => phone && name === 'is-mobile-chrome' } }, addEventListener() {}, removeEventListener() {},
  execCommand: () => true
}
const { registerAction } = await import('../js/editor/actions.js')
const { KeyboardController } = await import('../js/editor/keyboard.js')
const { CommandManager } = await import('../js/editor/commands.js')
const { createDefaultDoc, createNode, findNode } = await import('../js/editor/model.js')
const messages = []
registerAction('notify', message => { messages.push(message); return true })
const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
const settle = () => new Promise(resolve => setTimeout(resolve, 10))

function open(clipboard = { read: denied, readText: denied }) {
  messages.length = 0
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } })
  const doc = createDefaultDoc({ root: node('root', [node('a', [node('a1')], { notes: '備註' }), node('b'), node('c')]) })
  const selection = { ids: [], primaryId: null, set(ids) { this.ids = [...ids]; this.primaryId = this.ids.at(-1) || null }, getSelectedIds() { return this.ids } }
  const controller = new KeyboardController({ doc, manager: new CommandManager({ onChange() {} }), selection, viewport: {}, edit: {}, save() {}, getPositions: () => new Map() })
  return { doc, selection, controller, copied: () => { controller.clipboardSynced = true } }
}
const under = (doc, id) => findNode(doc.root, id).children.map(child => [child.text, child.notes || '', child.children.length])
const leave = () => { for (const run of listeners.blur || []) run() }

test('手機：複製再貼，整串連備註都在，不囉嗦', async () => {
  sessionStorage.clear()
  const { doc, selection, controller, copied } = open()
  selection.set(['a']); controller.copy(); copied(); messages.length = 0
  selection.set(['b']); controller.paste(); await settle()
  assert.deepEqual(under(doc, 'b'), [['a', '備註', 1]])
  assert.deepEqual(messages, [])
})

test('手機：剪下再貼，貼得回來', async () => {
  sessionStorage.clear()
  const { doc, selection, controller, copied } = open()
  selection.set(['a']); controller.cut(); copied(); messages.length = 0
  selection.set(['c']); controller.paste(); await settle()
  assert.deepEqual(under(doc, 'c'), [['a', '備註', 1]])
  assert.equal(findNode(doc.root, 'root').children.some(child => child.id === 'a'), false)
})

test('手機：複製後離開過 App 再貼，貼自己那份，而且講明是哪一份', async () => {
  sessionStorage.clear()
  const { doc, selection, controller, copied } = open()
  selection.set(['a']); controller.copy(); copied(); messages.length = 0
  const said = ['讀不到系統的剪貼簿，貼上的是剛才在 MindFlow 複製的節點']
  leave()
  selection.set(['b']); controller.paste(); await settle()
  assert.deepEqual([under(doc, 'b'), messages], [[['a', '備註', 1]], said])
  // 按 Home：真手機只收到「看不見了」，沒有 blur
  selection.set(['a']); controller.copy(); copied(); messages.length = 0
  document.hidden = true; controller.handleVisibilityChange(); document.hidden = false
  selection.set(['c']); controller.paste(); await settle()
  assert.deepEqual([under(doc, 'c'), messages], [[['a', '備註', 1]], said])
})

test('手機：複製後打開另一張圖再貼，也貼得上', async () => {
  sessionStorage.clear()
  const first = open()
  first.selection.set(['a']); first.controller.copy()
  const { doc, selection, controller } = open()
  selection.set(['b']); controller.paste(); await settle()
  assert.deepEqual(under(doc, 'b'), [['a', '備註', 1]])
})

test('手機：什麼都沒複製過就按貼上，講得出該怎麼做；電腦講的是 Ctrl+V', async () => {
  sessionStorage.clear()
  for (const [isPhone, words] of [[true, /長按文字框按「貼上」/u], [false, /Ctrl\+V/u]]) {
    phone = isPhone
    const { doc, selection, controller } = open()
    selection.set(['b']); controller.paste(); await settle()
    assert.deepEqual(under(doc, 'b'), [])
    assert.match(messages.join(), words)
  }
  phone = true
})

test('手機：「僅貼上文字」一樣用自己那份', async () => {
  sessionStorage.clear()
  const { doc, selection, controller, copied } = open()
  selection.set(['a']); controller.copy(); copied(); messages.length = 0
  selection.set(['b']); controller.pasteTextOnly(); await settle()
  assert.deepEqual([under(doc, 'b'), messages], [[['a', '', 1]], []])
  leave()
  selection.set(['c']); controller.pasteTextOnly(); await settle()
  assert.deepEqual([under(doc, 'c'), messages], [[['a', '', 1]], ['讀不到系統的剪貼簿，貼上的是剛才在 MindFlow 複製的節點']])
})

test('手機：帶大圖的節點換一張圖貼不了，講對原因；之後再複製小的就照常', async () => {
  sessionStorage.clear()
  const first = open()
  findNode(first.doc.root, 'a').image = { src: 'data:image/png;base64,' + 'A'.repeat(400_000), w: 80, h: 60 }
  first.selection.set(['a']); first.controller.copy()
  const second = open()
  second.selection.set(['b']); second.controller.paste(); await settle()
  assert.deepEqual([under(second.doc, 'b'), messages], [[], ['剛才複製的節點帶的圖太大，只能貼在原本那張心智圖']])
  second.selection.set(['c']); second.controller.copy()
  const third = open()
  third.selection.set(['b']); third.controller.paste(); await settle()
  assert.deepEqual(under(third.doc, 'b'), [['c', '', 0]])
})

test('讀得到系統剪貼簿就照系統的，不拿自己那份頂替', async () => {
  sessionStorage.clear()
  const { doc, selection, controller, copied } = open({ readText: async () => '外面的字' })
  selection.set(['a']); controller.copy(); copied()
  selection.set(['b']); controller.paste(); await settle()
  assert.deepEqual(under(doc, 'b'), [['外面的字', '', 0]])
})
