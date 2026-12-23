import assert from 'node:assert/strict'
import test from 'node:test'

import { KeyboardController } from '../js/editor/keyboard.js'
import { CLIPBOARD_WEB_MIME } from '../js/editor/clipboard.js'
import { registerAction } from '../js/editor/actions.js'
import { CommandManager } from '../js/editor/commands.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'

const SECRET = '內部機密'
const IMAGE = { src: 'data:image/png;base64,AAAA', w: 10, h: 10 }

// 假瀏覽器：記下 copy 事件與非同步 write 放進系統剪貼簿的每一種格式
const system = { sync: {}, async: {}, items: null, readFails: false }
const storage = new Map()
const listeners = new Map()
globalThis.sessionStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key)
}
globalThis.document = {
  addEventListener: (type, fn) => listeners.set(type, fn),
  removeEventListener: type => listeners.delete(type),
  execCommand: () => {
    system.sync = {}
    listeners.get('copy')?.({
      preventDefault() {}, stopImmediatePropagation() {},
      clipboardData: { setData: (type, value) => { system.sync[type] = value } }
    })
    return true
  }
}
globalThis.ClipboardItem = class { constructor(entries) { this.entries = entries } }
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    clipboard: {
      write: async ([item]) => {
        system.async = Object.fromEntries(await Promise.all(Object.entries(item.entries).map(async ([type, blob]) => [type, await blob.text()])))
      },
      read: async () => {
        if (system.readFails) throw new Error('denied')
        return system.items
      }
    }
  }
})

const itemsOf = entries => [{ types: Object.keys(entries), getType: async type => new Blob([entries[type]], { type }) }]
const data = entries => ({ getData: type => entries[type] || '', files: [], types: Object.keys(entries) })
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

function setup() {
  const doc = createDefaultDoc()
  doc.layout = 'mindmap-right'
  doc.root.children = ['a', 'b', 'c'].map(id => createNode(id, { id, side: 'right' }))
  const source = findNode(doc.root, 'a')
  source.notes = SECRET
  source.image = { ...IMAGE }
  const selection = {
    ids: [], primaryId: null,
    set(ids, primary) { this.ids = [...ids]; this.primaryId = primary || this.ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  const controller = new KeyboardController({
    doc, manager: new CommandManager(), selection, viewport: {}, edit: {}, save() {}, getPositions: () => new Map()
  })
  return { doc, selection, controller }
}

async function copyA() {
  const env = setup()
  env.selection.set(['a'])
  env.controller.copy()
  await settle()
  return env
}

const reset = () => { storage.clear(); Object.assign(system, { sync: {}, async: {}, items: null, readFails: false }) }
const children = (doc, id) => findNode(doc.root, id).children.map(node => [node.text, node.notes, node.image?.src || null])
const FULL = [['a', SECRET, IMAGE.src]]
const PLAIN = [['a', null, null]]

// base64 解開之後也不能有
const decoded = text => [text, ...(text.match(/[A-Za-z0-9+/=]{16,}/gu) || []).map(chunk => Buffer.from(chunk, 'base64').toString('utf8'))].join('\n')

test('收尾1：text/plain 與 text/html 找不到備註（含解開 base64），別的格式只剩 web 自訂格式', async () => {
  reset()
  await copyA()
  for (const [name, formats] of [['copy 事件', system.sync], ['非同步 write', system.async]]) {
    for (const [type, value] of Object.entries(formats)) {
      if (type === CLIPBOARD_WEB_MIME) continue
      assert.ok(['text/plain', 'text/html'].includes(type), `${name} 多放了 ${type}`)
      assert.ok(!decoded(value).includes(SECRET), `${name} 的 ${type} 帶出備註`)
      assert.ok(!value.includes(IMAGE.src), `${name} 的 ${type} 帶出圖片`)
    }
  }
  assert.ok(system.async[CLIPBOARD_WEB_MIME].includes(SECRET))
})

test('收尾1：每次複製編號不同', async () => {
  reset()
  const id = () => /data-mindflow-id="([\w-]+)"/u.exec(system.sync['text/html'])?.[1]
  await copyA()
  const first = id()
  await copyA()
  assert.ok(first && id() && first !== id())
})

test('收尾1：跨文件貼上（sessionStorage）備註和圖片仍在', async () => {
  reset()
  await copyA()
  const other = setup()
  other.selection.set(['b'])
  other.controller.paste({ type: 'paste', clipboardData: data(system.sync) })
  assert.deepEqual(children(other.doc, 'b'), FULL)
})

test('收尾1：超過 30 萬字不放 sessionStorage，改讀 web 自訂格式（Ctrl+V 與右鍵）', async () => {
  reset()
  const env = setup()
  findNode(env.doc.root, 'a').image = { ...IMAGE, src: IMAGE.src + 'A'.repeat(300_000) }
  env.selection.set(['a'])
  env.controller.copy()
  await settle()
  // 只留一個「太大」的記號，內容不放
  assert.deepEqual(Object.keys(JSON.parse(storage.get('mfclip.v2'))), ['id', 'tooLarge'])
  system.items = itemsOf(system.async)
  const other = setup()
  other.selection.set(['b'])
  assert.equal(other.controller.paste({ type: 'paste', clipboardData: data(system.sync) }), true)
  await settle()
  other.selection.set(['c'])
  other.controller.paste()
  await settle()
  for (const id of ['b', 'c']) assert.deepEqual(children(other.doc, id).map(([text, notes]) => [text, notes]), [['a', SECRET]], id)
})

test('收尾1：web 格式讀不到就當純文字貼', async () => {
  reset()
  await copyA()
  // 剪貼簿裡是「別的編號」，sessionStorage 那份是另一次複製：不可以拿來頂替
  const older = JSON.parse(storage.get('mfclip.v2'))
  storage.set('mfclip.v2', JSON.stringify({ ...older, id: 'clip_other' }))
  system.readFails = true
  const other = setup()
  other.selection.set(['b'])
  other.controller.paste({ type: 'paste', clipboardData: data(system.sync) })
  await settle()
  assert.deepEqual(children(other.doc, 'b'), PLAIN)
})

test('收尾1：別處複製同樣的文字，不帶出舊備註（本頁與 sessionStorage 都有舊的）', async () => {
  reset()
  const env = await copyA()
  const foreign = { 'text/plain': 'a', 'text/html': '<div>a</div>' }
  env.selection.set(['b'])
  env.controller.paste({ type: 'paste', clipboardData: data(foreign) })
  assert.deepEqual(children(env.doc, 'b'), PLAIN)
  system.items = itemsOf(foreign)
  env.selection.set(['c'])
  env.controller.paste()
  await settle()
  assert.deepEqual(children(env.doc, 'c'), PLAIN)
})

test('收尾2：右鍵黏貼與 Ctrl+V 同順序——有文字貼文字，只有圖片或只有網址＋圖片才貼圖片', async () => {
  reset()
  const attached = []
  const off = [
    registerAction('attachImage', () => { attached.push('image'); return true }),
    registerAction('attachLink', () => { attached.push('link'); return true })
  ]
  const run = async entries => {
    attached.length = 0
    system.items = itemsOf(entries)
    const env = setup()
    env.selection.set(['b'])
    env.controller.paste()
    await settle()
    return [children(env.doc, 'b').map(([text]) => text), [...attached]]
  }
  assert.deepEqual(await run({ 'text/plain': 'Word 的字', 'text/html': '<p>Word 的字</p>', 'image/png': 'x' }), [['Word 的字'], []])
  assert.deepEqual(await run({ 'image/png': 'x' }), [[], ['image']])
  assert.deepEqual(await run({ 'text/plain': 'https://example.com/a.png', 'image/png': 'x' }), [[], ['image']])
  off.forEach(remove => remove())
})
