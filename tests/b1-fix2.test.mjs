import assert from 'node:assert/strict'
import test from 'node:test'

// 要在控制器建好之前放好：它會聽視窗的 blur
const fakeWindow = new EventTarget()
globalThis.window = fakeWindow

const { KeyboardController } = await import('../js/editor/keyboard.js')
const { CLIPBOARD_MIME, CLIPBOARD_WEB_MIME } = await import('../js/editor/clipboard.js')
const { registerAction } = await import('../js/editor/actions.js')
const { CommandManager } = await import('../js/editor/commands.js')
const { createDefaultDoc, createNode, findNode, walkNodes } = await import('../js/editor/model.js')
const { layout } = await import('../js/editor/layout.js')
const { createMoveNodesCommand } = await import('../js/editor/dnd.js')
const { createSummaryCommand, updateSummaryCommand } = await import('../js/editor/summary.js')
const { summaryGeometry, getSummaryNodes, rememberPositions } = await import('../js/editor/summary-geometry.js')
const iconpanel = await import('../js/editor/iconpanel.js')
const { initializeKeyboardFocus } = await import('../js/editor/keyboardfocus.js')
const { shareExportedFile } = await import('../js/editor/native-export.js')

const messages = []
const attached = []
registerAction('notify', message => { messages.push(message); return true })
registerAction('attachLink', (url, id) => { attached.push([url, id]); return true })

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
const measure = () => ({ w: 80, h: 32 })
const settle = () => new Promise(resolve => setTimeout(resolve, 10))
const data = entries => ({ getData: type => entries[type] || '', files: [], types: Object.keys(entries) })
const paste = (controller, entries) => controller.paste({ type: 'paste', clipboardData: data(entries) })
const itemsOf = entries => [{ types: Object.keys(entries), getType: async type => new Blob([entries[type]], { type }) }]
const texts = (doc, id) => findNode(doc.root, id).children.map(child => child.text)
const setNavigator = clipboard => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } })

function setup(doc = createDefaultDoc({ root: node('root', [node('a'), node('b'), node('c')]) })) {
  messages.length = 0
  attached.length = 0
  setNavigator(undefined)
  const selection = {
    ids: [], primaryId: null,
    set(ids, primary) { this.ids = [...ids]; this.primaryId = primary || this.ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  // 跟主程式一樣：每次重畫都把座標記下來
  const draw = () => rememberPositions(doc, layout(doc, measure))
  draw()
  const controller = new KeyboardController({
    doc, manager: new CommandManager({ onChange: draw }), selection, viewport: {}, edit: {}, save() {},
    getPositions: () => layout(doc, measure)
  })
  return { doc, selection, controller }
}

// ---- H1 ----
function mixedDoc() {
  const root = node('root', [node('A', [], { side: 'right' }), node('B', [], { side: 'left' }), node('C', [], { side: 'right' })])
  const doc = createDefaultDoc({ root, layout: 'mindmap-both' })
  // 局部版型不經過 normalizeNode（另存在本機記錄），文件建好之後才設得上
  doc.root.style.structure = 'org'
  return doc
}

function assertDrawn(doc, parentId, names) {
  assert.equal(doc.summaries.length, 1)
  const [summary] = doc.summaries
  assert.equal(summary.parentId, parentId)
  const parent = findNode(doc.root, parentId)
  const positions = layout(doc, measure)
  assert.ok(summaryGeometry(summary, parent, positions, doc.layout), '畫得出來')
  assert.deepEqual(getSummaryNodes(summary, parent, doc.layout, positions).map(item => item.text), names)
}

function withSummary() {
  const env = setup(mixedDoc())
  const command = createSummaryCommand(env.doc, ['A', 'B'], {}, layout(env.doc, measure))
  assert.equal(env.controller.manager.execute(command), true)
  env.selection.set(['A', 'B'])
  return env
}

test('H1 混合版型：剪下貼到別的節點，概要跟過去、畫得出來、一次復原', () => {
  const { doc, selection, controller } = withSummary()
  const before = JSON.stringify([doc.root, doc.summaries])
  assert.equal(controller.cut(), true)
  const cut = JSON.stringify([doc.root, doc.summaries])
  selection.set(['C'])
  assert.equal(controller.paste(), true)
  const pasted = findNode(doc.root, 'C').children
  assertDrawn(doc, 'C', ['A', 'B'])
  assert.equal(pasted.length, 2)
  controller.manager.undo()
  assert.equal(JSON.stringify([doc.root, doc.summaries]), cut, '一次復原貼上')
  controller.manager.undo()
  assert.equal(JSON.stringify([doc.root, doc.summaries]), before)
})

test('H1 混合版型：拖到別的節點，概要跟過去、一次復原', () => {
  const { doc, controller } = withSummary()
  const before = JSON.stringify([doc.root, doc.summaries])
  assert.equal(controller.manager.execute(createMoveNodesCommand(doc, ['A', 'B'], 'C', null)), true)
  assertDrawn(doc, 'C', ['A', 'B'])
  controller.manager.undo()
  assert.equal(JSON.stringify([doc.root, doc.summaries]), before)
})

test('H1 混合版型：改概要文字、收合中的上級複製都認得同一段', () => {
  const { doc, selection, controller } = withSummary()
  assert.equal(controller.manager.execute(updateSummaryCommand(doc, doc.summaries[0].id, { text: '改過' })), true)
  const inner = mixedDoc()
  const holder = node('H', inner.root.children, { collapsed: true })
  holder.style.structure = 'org'
  doc.root.children = [holder]
  doc.summaries = [{ id: 's', parentId: 'H', startNodeId: 'A', endNodeId: 'B', text: '概要', style: {} }]
  rememberPositions(doc, layout(doc, measure))
  selection.set(['H'])
  controller.copy()
  assert.equal(controller.clipboard.summaries.length, 1)
})

// ---- H2 ----
test('H2 寫不進系統剪貼簿：講清楚；沒失去焦點才用本頁那份', () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'a').notes = '私人備註'
  selection.set(['a'])
  controller.copy()
  assert.deepEqual(messages, ['這個環境不讓寫剪貼簿，只能在這一頁貼上'])
  selection.set(['b'])
  paste(controller, { 'text/plain': '舊的系統內容' })
  assert.deepEqual(findNode(doc.root, 'b').children.map(child => [child.text, child.notes]), [['a', '私人備註']])
  fakeWindow.dispatchEvent(new Event('blur'))
  selection.set(['c'])
  paste(controller, { 'text/plain': '外面的字' })
  assert.deepEqual(findNode(doc.root, 'c').children.map(child => [child.text, child.notes]), [['外面的字', null]])
  assert.equal(paste(controller, {}), false, '剪貼簿清空也不復活')
  assert.equal(findNode(doc.root, 'c').children.length, 1)
  // 寫得進系統剪貼簿、但離開過視窗後剪貼簿是空的：也不拿本頁那份頂替
  selection.set(['a'])
  controller.copy()
  controller.clipboardSynced = true
  fakeWindow.dispatchEvent(new Event('blur'))
  selection.set(['c'])
  assert.equal(paste(controller, {}), false)
})

test('外審 2-3 剪下時寫不進剪貼簿，切到別的視窗再回來：貼的是剪下的節點，不是更早的文字；貼過之後就讓給外面的', () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'a').notes = '私人備註'
  selection.set(['a'])
  controller.cut()
  fakeWindow.dispatchEvent(new Event('blur'))
  selection.set(['b'])
  paste(controller, { 'text/plain': '先前的文字' })
  assert.deepEqual(findNode(doc.root, 'b').children.map(child => [child.text, child.notes]), [['a', '私人備註']])
  fakeWindow.dispatchEvent(new Event('blur'))
  selection.set(['c'])
  paste(controller, { 'text/plain': '外面的字' })
  assert.deepEqual(findNode(doc.root, 'c').children.map(child => child.text), ['外面的字'])
})

test('H2 剪下時寫不進剪貼簿：告訴他沒貼就離開要怎麼拿回來，真的拿得回來', () => {
  const { doc, selection, controller } = setup()
  const before = JSON.stringify(doc.root)
  selection.set(['a'])
  controller.cut()
  assert.match(messages[0], /只能在這一頁貼上；沒貼就離開的話，按 Ctrl\+Z 拿回來/)
  fakeWindow.dispatchEvent(new Event('blur'))
  controller.manager.undo()
  assert.equal(JSON.stringify(doc.root), before)
})

// ---- H3 ----
function deferredRead() {
  const reads = []
  setNavigator({ read: () => new Promise((resolve, reject) => reads.push({ resolve, reject })) })
  return reads
}
const bigHtml = id => `<div data-mindflow-id="${id}">x</div>`
const clipItems = (id, text, notes = null) => itemsOf({
  'text/html': bigHtml(id), 'text/plain': text,
  [CLIPBOARD_WEB_MIME]: JSON.stringify({ nodes: [{ ...createNode(text), notes }] })
})

test('H3 等讀取時改選別的節點：仍貼在當時那個', async () => {
  const { doc, selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': bigHtml('one'), 'text/plain': '第一份' })
  selection.set(['c'])
  reads[0].resolve(clipItems('one', '第一份'))
  await settle()
  assert.deepEqual([texts(doc, 'b'), texts(doc, 'c')], [['第一份'], []])
})

test('H3 讀回來的編號不同：用當時事件的純文字', async () => {
  const { doc, selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': bigHtml('one'), 'text/plain': '第一份' })
  reads[0].resolve(clipItems('two', '第二份', '第二份的私人備註'))
  await settle()
  assert.deepEqual(findNode(doc.root, 'b').children.map(child => [child.text, child.notes]), [['第一份', null]])
})

test('H3 目標已經不在：不貼並說明', async () => {
  const { doc, selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': bigHtml('one'), 'text/plain': '第一份' })
  doc.root.children = doc.root.children.filter(child => child.id !== 'b')
  selection.set(['c'])
  reads[0].resolve(clipItems('one', '第一份'))
  await settle()
  assert.deepEqual([texts(doc, 'c'), texts(doc, 'root')], [[], ['a', 'c']])
  assert.deepEqual(messages, ['要貼上的節點已經不在，沒有貼'])
})

test('H3 等待中再按一次不會貼兩份，讀完之後可以再貼', async () => {
  const { doc, selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  const entries = { 'text/html': bigHtml('one'), 'text/plain': '第一份' }
  paste(controller, entries)
  assert.equal(paste(controller, entries), true)
  reads.forEach(read => read.resolve(clipItems('one', '第一份')))
  await settle()
  assert.deepEqual(texts(doc, 'b'), ['第一份'])
  selection.set(['b'])
  paste(controller, entries)
  reads.at(-1).resolve(clipItems('one', '第一份'))
  await settle()
  assert.deepEqual(texts(doc, 'b'), ['第一份', '第一份'])
})

test('H3 右鍵黏貼也認當時的節點；讀到網址時附到那個節點', async () => {
  const { selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  controller.paste()
  selection.set(['c'])
  reads[0].resolve(itemsOf({ 'text/plain': 'https://example.com/x' }))
  await settle()
  assert.deepEqual(attached, [['https://example.com/x', 'b']])
})

// ---- M1、M2、M3 ----
test('M1 本頁複製貼上也檢查上限', () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'a').text = 'x'.repeat(20_001)
  selection.set(['a'])
  controller.copy()
  selection.set(['b'])
  messages.length = 0
  paste(controller, {})
  controller.paste()
  assert.equal(findNode(doc.root, 'b').children.length, 0)
  assert.deepEqual(messages, ['單一格的字太多，最多 20,000 字', '單一格的字太多，最多 20,000 字'])
})

const external = extra => JSON.stringify({ nodes: [{ id: 'x', text: 'X', children: [] }, { id: 'y', text: 'Y', children: [] }], ...extra })
const line = { fromId: 'x', toId: 'y' }
const span = { startNodeId: 'x', endNodeId: 'y' }

test('M2 外部格式的關聯線、概要欄位不合就丟掉那一條，不拋例外', () => {
  const bad = {
    relations: [{ ...line, style: null }, { ...line, style: 'red' }, { ...line, cp1: 5 }, { ...line, cp2: { x: 'a', y: 0 } }, { ...line, label: {} }, { ...line, outer: 'up' }, { fromId: 1, toId: 'y' }, null],
    summaries: [{ ...span, style: null }, { ...span, style: { lineColor: {} } }, { ...span, text: {} }, { startNodeId: 'x' }, { ...span, parentId: 3 }]
  }
  for (const [key, items] of Object.entries(bad)) {
    for (const item of items) {
      const { doc, selection, controller } = setup()
      selection.set(['b'])
      assert.doesNotThrow(() => paste(controller, { [CLIPBOARD_MIME]: external({ [key]: [item] }), 'text/plain': 'X' }), JSON.stringify(item))
      assert.deepEqual([texts(doc, 'b'), doc.relations.length, doc.summaries.length], [['X', 'Y'], 0, 0], JSON.stringify(item))
    }
  }
  const { doc, selection, controller } = setup()
  selection.set(['b'])
  paste(controller, { [CLIPBOARD_MIME]: external({ relations: [{ ...line, cp1: { x: 1, y: 2 }, style: { color: '#ff0000' }, label: '好' }], summaries: [{ ...span, text: '好', style: { lineColor: '#000' } }] }) })
  assert.deepEqual([doc.relations.length, doc.summaries.length], [1, 1], '合格的照貼')
})

test('M2 整包壞掉就退回純文字', () => {
  const { doc, selection, controller } = setup()
  selection.set(['b'])
  const broken = JSON.stringify({ nodes: [{ text: 'X', children: [], style: { shape: 'a|%' }, image: { src: 'x', w: { valueOf: 1, toString: 1 } } }] })
  assert.doesNotThrow(() => paste(controller, { [CLIPBOARD_MIME]: broken, 'text/plain': '純文字' }))
  assert.deepEqual(texts(doc, 'b'), ['純文字'])
})

test('M3 中心收合、全部剪下再貼回：展開看得到，一次復原', () => {
  const { doc, selection, controller } = setup()
  doc.root.collapsed = true
  selection.set(['root', 'a', 'b', 'c'], 'root')
  controller.cut()
  assert.equal(doc.root.collapsed, true)
  assert.equal(controller.paste(), true)
  assert.equal(doc.root.collapsed, false)
  assert.deepEqual(texts(doc, 'root'), ['a', 'b', 'c'])
  controller.manager.undo()
  assert.deepEqual([doc.root.collapsed, texts(doc, 'root')], [true, []])
})

// ---- H5 ----
const sticker = { id: 's1', file: 'assets/stickers/business/a.svg', name: '貼紙' }
const photo = { src: 'data:image/jpeg;base64,AAAA', w: 100, h: 80 }

function iconCtx(ids, doc) {
  const manager = new CommandManager()
  return { doc, manager, notify: message => messages.push(message), selection: { primaryId: ids[0], getSelectedIds: () => ids } }
}

test('H5 多選套貼紙：有照片的跳過並說幾個', () => {
  const { doc } = setup()
  findNode(doc.root, 'a').image = { ...photo }
  findNode(doc.root, 'b').image = { ...photo }
  const ctx = iconCtx(['a', 'b', 'c'], doc)
  iconpanel.applyIcon(ctx, 'sticker', 's1', new Map([['s1', sticker]]))
  assert.deepEqual(['a', 'b', 'c'].map(id => findNode(doc.root, id).image.src), [photo.src, photo.src, sticker.file])
  assert.deepEqual(messages, ['已附加「貼紙」貼紙，2 個節點已有照片，沒有蓋掉'])
  ctx.manager.undo()
  assert.equal(findNode(doc.root, 'c').image, null)
  messages.length = 0
  iconpanel.applyIcon(iconCtx(['a', 'b'], doc), 'sticker', 's1', new Map([['s1', sticker]]))
  assert.deepEqual(messages, ['2 個節點已有照片，沒有蓋掉'])
  iconpanel.applyIcon(iconCtx(['a'], doc), 'sticker', 's1', new Map([['s1', sticker]]))
  assert.equal(findNode(doc.root, 'a').image.src, sticker.file, '單選照舊')
})

// ---- M5 ----
test('M5 面板組字中按 Tab：不移焦點', () => {
  const win = new EventTarget()
  win.setTimeout = setTimeout
  let moved = 0
  const panel = { isConnected: true, tagName: 'DIV', closest: () => null }
  const field = { closest: () => panel, getClientRects: () => [1], focus: () => { moved += 1 } }
  panel.querySelectorAll = () => [field, { getClientRects: () => [1], focus: () => { moved += 1 } }]
  const documentRef = Object.assign(new EventTarget(), { activeElement: field, body: {}, querySelectorAll: () => [], querySelector: () => null })
  initializeKeyboardFocus({ canvas: { focus() {} }, windowRef: win, documentRef })
  const tab = extra => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Tab', code: 'Tab', ...extra })
  const composing = tab({ isComposing: true })
  win.dispatchEvent(composing)
  assert.deepEqual([moved, composing.defaultPrevented], [0, true])
  win.dispatchEvent(tab({}))
  assert.equal(moved, 1, '沒在組字照舊在面板裡輪')
})

// ---- M7 ----
function fakePlugins({ failAppend = false, shareError = null } = {}) {
  const files = new Set()
  const Filesystem = {
    readdir: async () => ({ files: [] }),
    writeFile: async ({ path }) => files.add(path),
    appendFile: async () => { if (failAppend) throw new Error('空間不足') },
    getUri: async ({ path }) => ({ uri: path }),
    rmdir: async ({ path }) => files.forEach(file => { if (file.startsWith(`${path}/`)) files.delete(file) })
  }
  const Share = { share: async () => { if (shareError) throw new Error(shareError) } }
  return { files, windowRef: { Capacitor: { Plugins: { Filesystem, Share }, isPluginAvailable: () => true, isNativePlatform: () => true } } }
}

test('M7 分享寫到一半失敗、分享失敗、取消：暫存檔都清掉', async () => {
  const blob = new Blob([new Uint8Array(800_000)])
  const write = fakePlugins({ failAppend: true })
  await assert.rejects(shareExportedFile(blob, 'x.png', { windowRef: write.windowRef }), /空間不足/)
  const share = fakePlugins({ shareError: '壞了' })
  await assert.rejects(shareExportedFile(blob, 'x.png', { windowRef: share.windowRef }), /壞了/)
  const cancel = fakePlugins({ shareError: 'Share canceled' })
  assert.deepEqual(await shareExportedFile(blob, 'x.png', { windowRef: cancel.windowRef }), { cancelled: true })
  const ok = fakePlugins()
  await shareExportedFile(blob, 'x.png', { windowRef: ok.windowRef })
  assert.deepEqual([write.files.size, share.files.size, cancel.files.size, ok.files.size], [0, 0, 0, 1])
})

// ---- H8 ----
test('H8 501 節點全選切粗體、套圖示，各低於 60 毫秒', () => {
  const branches = Array.from({ length: 20 }, (_, i) => node(`n${i}`, Array.from({ length: 24 }, (_, j) => node(`n${i}-${j}`))))
  const { doc, selection, controller } = setup(createDefaultDoc({ root: node('root', branches) }))
  const ids = []
  walkNodes(doc.root, item => ids.push(item.id))
  assert.equal(ids.length, 501)
  selection.set(ids)
  // 電腦忙的時候單次會被別的程式拖慢：各做 5 次取最快
  const fastest = run => Math.min(...Array.from({ length: 5 }, (_, round) => {
    if (round) controller.manager.undo()
    const start = performance.now()
    run()
    return performance.now() - start
  }))
  const bold = fastest(() => controller.toggleTextFormat('bold'))
  const icon = fastest(() => controller.manager.execute(iconpanel.setNodesIconCommand(doc, ids, 'priority', '1')))
  assert.ok(bold < 60 && icon < 60, `粗體 ${bold.toFixed(1)} ms、圖示 ${icon.toFixed(1)} ms`)
  assert.equal(findNode(doc.root, 'n3-4').style.bold, true)
  assert.deepEqual(findNode(doc.root, 'n3-4').icons, ['priority:1'])
  controller.manager.undo()
  controller.manager.undo()
  assert.deepEqual([findNode(doc.root, 'n3-4').style.bold, findNode(doc.root, 'n3-4').icons], [undefined, []])
})
