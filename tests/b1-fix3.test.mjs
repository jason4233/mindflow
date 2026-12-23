import assert from 'node:assert/strict'
import test from 'node:test'

const fakeWindow = new EventTarget()
globalThis.window = fakeWindow
const storage = new Map()
globalThis.sessionStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key)
}

const { KeyboardController } = await import('../js/editor/keyboard.js')
const { CLIPBOARD_MIME, CLIPBOARD_WEB_MIME } = await import('../js/editor/clipboard.js')
const { registerAction } = await import('../js/editor/actions.js')
const { CommandManager } = await import('../js/editor/commands.js')
const { createDefaultDoc, createNode, findNode } = await import('../js/editor/model.js')
const { layout } = await import('../js/editor/layout.js')
const { withImageSize } = await import('../js/editor/image-box.js')
const { createMoveNodesCommand } = await import('../js/editor/dnd.js')
const { createSummaryCommand, updateSummaryCommand } = await import('../js/editor/summary.js')
const geometry = await import('../js/editor/summary-geometry.js')
const { deleteNodesWithOverlaysCommand } = await import('../js/editor/relations.js')
const rise = await import('../js/editor/keyboard-rise.js')

const messages = []
registerAction('notify', message => { messages.push(message); return true })

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
// 跟畫面同一套：有圖的節點比較高，平衡心智圖的左右分配會跟著變
const measure = item => withImageSize(item, { w: 80, h: 32 })
const settle = () => new Promise(resolve => setTimeout(resolve, 10))
const data = (entries, files = []) => ({ getData: type => entries[type] || '', files, types: [...Object.keys(entries), ...(files.length ? ['Files'] : [])] })
const paste = (controller, entries, files) => controller.paste({ type: 'paste', clipboardData: data(entries, files) })
const texts = (doc, id) => findNode(doc.root, id).children.map(child => child.text)
const setNavigator = clipboard => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard } })

function setup(doc = createDefaultDoc({ root: node('root', [node('a'), node('b'), node('c')]) })) {
  messages.length = 0
  storage.clear()
  setNavigator(undefined)
  const selection = {
    ids: [], primaryId: null,
    set(ids, primary) { this.ids = [...ids]; this.primaryId = primary || this.ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  // 跟主程式一樣：每次重畫都把座標記下來
  let positions = new Map()
  const draw = () => {
    positions = layout(doc, measure)
    geometry.rememberPositions?.(doc, positions)
  }
  draw()
  const controller = new KeyboardController({
    doc, manager: new CommandManager({ onChange: draw }), selection, viewport: {}, edit: {}, save() {},
    getPositions: () => positions
  })
  return { doc, selection, controller, draw, positions: () => positions }
}

// ---- H1 ----
function balancedInOrg() {
  const tall = node('A', [], { image: { src: 'data:image/png;base64,AAAA', w: 100, h: 96 } })
  const root = node('root', [node('P', [node('B'), tall, node('C')]), node('D')])
  const doc = createDefaultDoc({ root, layout: 'org' })
  findNode(doc.root, 'P').style.structure = 'mindmap-both'
  return doc
}

function withSummary() {
  const env = setup(balancedInOrg())
  const at = env.positions()
  // 兄弟順序 B、A、C，畫面上 B、C 在左、A 在右：照兄弟順序猜會多算一個 A
  assert.deepEqual(['B', 'A', 'C'].map(id => at.get(id).side), ['left', 'right', 'left'], '前置：圖片讓 B、C 同在左側')
  const command = createSummaryCommand(env.doc, ['B', 'C'], {}, at)
  assert.equal(env.controller.manager.execute(command), true)
  env.selection.set(['B', 'C'])
  return env
}

const snapshot = doc => JSON.stringify([doc.root, doc.summaries])

function assertDrawn(env, parentId, names) {
  assert.equal(env.doc.summaries.length, 1)
  const [summary] = env.doc.summaries
  assert.equal(summary.parentId, parentId)
  const parent = findNode(env.doc.root, parentId)
  assert.ok(geometry.summaryGeometry(summary, parent, env.positions(), env.doc.layout), '畫得出來')
  assert.deepEqual(geometry.getSummaryNodes(summary, parent, env.doc.layout, env.positions()).map(item => item.text), names)
}

test('H1 圖片撐出的左右分配：改概要文字有反應', () => {
  const { doc, controller } = withSummary()
  assert.equal(controller.manager.execute(updateSummaryCommand(doc, doc.summaries[0].id, { text: '改過' })), true)
  assert.equal(doc.summaries[0].text, '改過')
})

test('H1 圖片撐出的左右分配：剪下貼到 D，概要跟著走、一次復原', () => {
  const env = withSummary()
  const before = snapshot(env.doc)
  assert.equal(env.controller.cut(), true)
  const cut = snapshot(env.doc)
  env.selection.set(['D'])
  env.controller.paste()
  assertDrawn(env, 'D', ['B', 'C'])
  env.controller.manager.undo()
  assert.equal(snapshot(env.doc), cut)
  env.controller.manager.undo()
  assert.equal(snapshot(env.doc), before)
})

test('H1 圖片撐出的左右分配：拖到 D，概要跟著走', () => {
  const env = withSummary()
  const before = snapshot(env.doc)
  assert.equal(env.controller.manager.execute(createMoveNodesCommand(env.doc, ['B', 'C'], 'D', null)), true)
  assertDrawn(env, 'D', ['B', 'C'])
  env.controller.manager.undo()
  assert.equal(snapshot(env.doc), before)
})

test('H1 圖片撐出的左右分配：只拖走 B，概要只剩 C，不會多框到另一側的 A', () => {
  const env = withSummary()
  const before = snapshot(env.doc)
  assert.equal(env.controller.manager.execute(createMoveNodesCommand(env.doc, ['B'], 'D', null)), true)
  const [summary] = env.doc.summaries
  assert.deepEqual([summary.parentId, summary.startNodeId, summary.endNodeId], ['P', 'C', 'C'])
  env.controller.manager.undo()
  assert.equal(snapshot(env.doc), before)
})

test('H1 高的那個排第一：另外重排會分錯邊，照畫面就改得動', () => {
  const tall = node('A', [], { image: { src: 'data:image/png;base64,AAAA', w: 100, h: 96 } })
  const doc = createDefaultDoc({ root: node('root', [node('P', [tall, node('B'), node('C')])]), layout: 'org' })
  findNode(doc.root, 'P').style.structure = 'mindmap-both'
  const { controller, positions } = setup(doc)
  assert.deepEqual(['A', 'B', 'C'].map(id => positions().get(id).side), ['left', 'right', 'right'], '前置')
  assert.equal(controller.manager.execute(createSummaryCommand(doc, ['B', 'C'], {}, positions())), true)
  assert.equal(controller.manager.execute(updateSummaryCommand(doc, doc.summaries[0].id, { text: '改過' })), true)
  assert.equal(doc.summaries[0].text, '改過')
})

test('H1 圖片撐出的左右分配：刪掉範圍內的節點概要一起走，刪另一側那個不動', () => {
  const { doc, controller } = withSummary()
  controller.manager.execute(deleteNodesWithOverlaysCommand(doc, ['A']))
  assert.equal(doc.summaries.length, 1)
  controller.manager.undo()
  controller.manager.execute(deleteNodesWithOverlaysCommand(doc, ['C']))
  assert.equal(doc.summaries.length, 0)
})

test('H1 上級收合看不到：照兄弟順序取起點到終點，複製帶得走', () => {
  const { doc, selection, controller, draw } = withSummary()
  findNode(doc.root, 'P').collapsed = true
  draw()
  selection.set(['P'])
  controller.copy()
  assert.equal(controller.clipboard.summaries.length, 1)
  // 整張圖收起來：兄弟左右交錯記在 side 上，一樣照順序
  const root = node('root', [node('x', [], { side: 'right' }), node('y', [], { side: 'left' }), node('z', [], { side: 'right' })], { collapsed: true })
  const hidden = createDefaultDoc({ root, layout: 'mindmap-both' })
  geometry.rememberPositions?.(hidden, layout(hidden, measure))
  const summary = { parentId: 'root', startNodeId: 'x', endNodeId: 'y' }
  assert.deepEqual(geometry.getSummaryNodes(summary, hidden.root, hidden.layout, geometry.renderedPositions?.(hidden)).map(item => item.id), ['x', 'y'])
})

// A、B、C 都沒圖時 A、C 同在左側；A 加了圖，C 就被重新分到右側
function rebalanced(summaryOnFile = false) {
  const root = node('root', [node('P', [node('A'), node('B'), node('C')]), node('D')])
  const doc = createDefaultDoc({ root, layout: 'org' })
  findNode(doc.root, 'P').style.structure = 'mindmap-both'
  if (summaryOnFile) doc.summaries.push({ id: 'old', parentId: 'P', startNodeId: 'A', endNodeId: 'C', text: '概要', style: {} })
  const env = setup(doc)
  assert.deepEqual(['A', 'B', 'C'].map(id => env.positions().get(id).side), ['left', summaryOnFile ? 'left' : 'right', 'left'], '前置：檔案裡的概要整段同一側')
  if (!summaryOnFile) env.controller.manager.execute(createSummaryCommand(env.doc, ['A', 'C'], {}, env.positions()))
  findNode(doc.root, 'A').image = { src: 'data:image/png;base64,AAAA', w: 100, h: 96 }
  env.draw()
  return env
}
const drawn = (env, summary = env.doc.summaries[0]) =>
  geometry.summaryGeometry(summary, findNode(env.doc.root, summary.parentId), env.positions(), env.doc.layout)

test('H1 框好概要之後加圖：框起來的不分家，隔著沒框的那個留在原來那側；復原一起退回', () => {
  const env = rebalanced()
  assert.deepEqual(geometry.getSummaryNodes(env.doc.summaries[0], findNode(env.doc.root, 'P'), env.doc.layout, env.positions()).map(item => item.id), ['A', 'C'])
  assert.deepEqual(['A', 'B', 'C'].map(id => env.positions().get(id).side), ['left', 'right', 'left'])
  env.controller.manager.undo()
  assert.deepEqual(['A', 'B', 'C'].map(id => findNode(env.doc.root, id).side ?? null), [null, null, null])
  env.controller.manager.redo()
  assert.deepEqual(['A', 'B', 'C'].map(id => findNode(env.doc.root, id).side ?? null), [null, 'right', null])
})

test('H1 刪掉範圍外的節點：概要不只還在，也畫得出來', () => {
  const env = withSummary()
  env.controller.manager.execute(deleteNodesWithOverlaysCommand(env.doc, ['A']))
  assert.ok(drawn(env))
})

// ---- H2 ----
function cutUnwritable() {
  const env = setup()
  findNode(env.doc.root, 'a').notes = '私人備註'
  env.selection.set(['a'])
  env.controller.cut()
  env.selection.set(['b'])
  return env
}
const oldImage = { type: 'image/png', size: 4 }
const oldClip = JSON.stringify({ nodes: [{ text: '舊節點', children: [] }] })
const stale = {
  舊圖片: [{}, [oldImage]],
  舊圖片加網址: [{ 'text/plain': 'https://example.com/' }, [oldImage]],
  舊編號: [{ 'text/html': '<div data-mindflow-id="old1">舊節點</div>', 'text/plain': '舊節點' }],
  舊格式: [{ [CLIPBOARD_MIME]: oldClip, 'text/plain': '舊節點' }]
}
for (const [name, [entries, files]] of Object.entries(stale)) {
  test(`H2 寫不進剪貼簿、沒離開過視窗：系統裡是${name}也貼本頁那份`, () => {
    const { doc, controller } = cutUnwritable()
    storage.set('mfclip.v2', JSON.stringify({ id: 'old1', data: oldClip }))
    assert.equal(paste(controller, entries, files), true)
    assert.deepEqual(findNode(doc.root, 'b').children.map(child => [child.text, child.notes]), [['a', '私人備註']])
  })
}

test('H2 寫不進剪貼簿之後，在打字框裡另外複製了文字：貼新的文字，不貼舊節點', () => {
  const { doc, controller } = cutUnwritable()
  fakeWindow.dispatchEvent(new Event('copy'))
  assert.equal(paste(controller, { 'text/plain': '新的字' }), true)
  assert.deepEqual(texts(doc, 'b'), ['新的字'])
})

test('H2 連續兩次都寫不進剪貼簿，複製當下瀏覽器也發了 copy 事件：貼的是最後那份', () => {
  const env = cutUnwritable()
  const { document } = globalThis
  globalThis.document = { addEventListener() {}, removeEventListener() {}, execCommand() { fakeWindow.dispatchEvent(new Event('copy')); return false } }
  try {
    env.selection.set(['c'])
    env.controller.copy()
    env.selection.set(['b'])
    paste(env.controller, {})
    assert.deepEqual(texts(env.doc, 'b'), ['c'])
  } finally {
    globalThis.document = document
  }
})

// ---- 讀剪貼簿的貼上 ----
function deferredRead() {
  const reads = []
  setNavigator({ read: () => new Promise((resolve, reject) => reads.push({ resolve, reject })), readText: async () => { throw new Error('no') } })
  return reads
}
const html = id => `<div data-mindflow-id="${id}">x</div>`
const items = (entries, broken = []) => [{
  types: Object.keys(entries),
  getType: async type => {
    if (broken.includes(type)) throw new DOMException('x', 'NotReadableError')
    return new Blob([entries[type]], { type })
  }
}]
const full = (id, text) => ({ 'text/html': html(id), 'text/plain': text, [CLIPBOARD_WEB_MIME]: JSON.stringify({ nodes: [{ ...createNode(text) }] }) })

test('等讀取時混用 Ctrl+V 和右鍵黏貼：只貼一份', async () => {
  for (const [first, second] of [['key', 'menu'], ['menu', 'key'], ['menu', 'menu']]) {
    const { doc, selection, controller } = setup()
    const reads = deferredRead()
    selection.set(['b'])
    const act = way => way === 'key' ? paste(controller, { 'text/html': html('one'), 'text/plain': '大' }) : controller.paste()
    act(first)
    selection.set(['c'])
    assert.equal(act(second), true)
    assert.equal(paste(controller, { 'text/plain': '別的' }), true, '等的時候再按一律忽略')
    reads.forEach(read => read.resolve(items(full('one', '大'))))
    await settle()
    assert.deepEqual([texts(doc, 'b'), texts(doc, 'c')], [['大'], []], `${first}→${second}`)
    selection.set(['c'])
    paste(controller, { 'text/plain': '之後' })
    assert.deepEqual(texts(doc, 'c'), ['之後'], '讀完之後照常')
  }
})

test('任何一個格式讀失敗：有當時的純文字就貼純文字', async () => {
  for (const broken of [['text/html'], [CLIPBOARD_WEB_MIME]]) {
    const { doc, selection, controller } = setup()
    const reads = deferredRead()
    selection.set(['b'])
    paste(controller, { 'text/html': html('one'), 'text/plain': '當時的字' })
    reads[0].resolve(items(full('one', '當時的字'), broken))
    await settle()
    assert.deepEqual(texts(doc, 'b'), ['當時的字'], broken[0])
    // 是 MindFlow 複製的、只剩文字：要講備註和圖片沒有跟過來
    assert.match(messages.join(), /^只貼上文字，備註、圖片、概要、關聯線、連結和樣式沒有跟過來/u, broken[0])
  }
  const { doc, selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  controller.paste()
  reads[0].resolve(items({ 'text/html': '<b>x</b>', 'text/plain': '右鍵的字' }, ['text/html']))
  await settle()
  assert.deepEqual([texts(doc, 'b'), messages], [['右鍵的字'], []])
})

test('讀失敗又沒有純文字：講清楚，不留沒接住的錯誤', async () => {
  const sorry = '讀不到剪貼簿，請再按一次 Ctrl+V'
  const attempts = [
    reads => reads[0].resolve(items({ 'text/plain': 'x' }, ['text/plain'])),
    reads => reads[0].resolve(items({ 'image/png': 'x' }, ['image/png'])),
    reads => reads[0].reject(new Error('denied'))
  ]
  for (const attempt of attempts) {
    const { doc, selection, controller } = setup()
    const reads = deferredRead()
    selection.set(['b'])
    controller.paste()
    attempt(reads)
    await settle()
    assert.deepEqual([texts(doc, 'b'), messages], [[], [sorry]])
  }
  const { selection, controller } = setup()
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': html('one') })
  reads[0].reject(new Error('denied'))
  await settle()
  assert.deepEqual(messages, [sorry])
})

test('H3 貼的是沒有文字的節點、格式又讀不到：不拿後來的剪貼簿內容頂替', async () => {
  const { doc, selection, controller } = setup()
  findNode(doc.root, 'b').link = 'https://example.com/old'
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': html('one'), 'text/plain': '' })
  reads[0].resolve(items({ 'text/html': html('two'), 'text/plain': 'https://example.com/new' }, ['text/html']))
  await settle()
  assert.deepEqual([findNode(doc.root, 'b').link, texts(doc, 'b'), messages], ['https://example.com/old', [], ['讀不到剪貼簿，請再按一次 Ctrl+V']])
})

// ---- 外來資料 ----
test('外來的關聯線樣式、概要起訖不合就丟那一條', () => {
  const nodes = [{ id: 'x', text: 'X', children: [{ id: 'x1', text: 'X1', children: [] }] }, { id: 'y', text: 'Y', children: [] }]
  const line = style => ({ relations: [{ fromId: 'x', toId: 'y', style }] })
  const span = item => ({ summaries: [item] })
  const bad = [
    line({ width: 'bad' }), line({ width: null }), line({ color: 42 }), line({ color: 'url(x)' }), line({ lineStyle: 'wavy' }), line({ lineStyle: 3 }),
    line({ color: '#12345' }), line({ color: '#1234567' }),
    span({ parentId: 'x', startNodeId: 'x', endNodeId: 'y' }),
    span({ parentId: 'y', startNodeId: 'x', endNodeId: 'y' }),
    span({ parentId: 'x1', startNodeId: 'x', endNodeId: 'x' })
  ]
  for (const extra of bad) {
    const { doc, selection, controller } = setup()
    selection.set(['b'])
    paste(controller, { [CLIPBOARD_MIME]: JSON.stringify({ nodes, ...extra }) })
    assert.deepEqual([texts(doc, 'b'), doc.relations.length, doc.summaries.length], [['X', 'Y'], 0, 0], JSON.stringify(extra))
  }
  const { doc, selection, controller } = setup()
  selection.set(['b'])
  paste(controller, { [CLIPBOARD_MIME]: JSON.stringify({ nodes, ...line({ color: '#abc', width: 3, lineStyle: 'dash-dot' }), ...span({ parentId: 'x', startNodeId: 'x1', endNodeId: 'x1' }) }) })
  assert.deepEqual([doc.relations.length, doc.summaries.length], [1, 1], '合格的照貼')
})

// ---- 等貼上時收合上級 ----
test('等讀取時上級被收合：貼進去那一刻全部展開，算同一次復原', async () => {
  const doc0 = createDefaultDoc({ root: node('root', [node('G', [node('P', [node('b')])])]) })
  const { doc, selection, controller, positions } = setup(doc0)
  const reads = deferredRead()
  selection.set(['b'])
  paste(controller, { 'text/html': html('one'), 'text/plain': '大' })
  for (const id of ['root', 'G', 'P']) findNode(doc.root, id).collapsed = true
  reads[0].resolve(items(full('one', '大')))
  await settle()
  assert.deepEqual(['root', 'G', 'P'].map(id => findNode(doc.root, id).collapsed), [false, false, false])
  assert.ok(positions().has(selection.primaryId), '選到看得見的節點')
  controller.manager.undo()
  assert.deepEqual([['root', 'G', 'P'].map(id => findNode(doc.root, id).collapsed), texts(doc, 'b')], [[true, true, true], []])
})

// ---- 基準高度 ----
test('打字中不更新基準高度（變大也不），打完停穩才更新', async () => {
  let typing = false
  const dropped = rise.createKeyboardDropDetector(844, () => typing, 5)
  typing = true
  assert.equal(dropped(1000), false)
  await settle()
  assert.equal(dropped(844), false, '打字中變大過，不能拿來當基準')
  assert.equal(dropped(764), false)
  assert.equal(dropped(684), true, '分段縮小照樣認得')
  typing = false
  dropped(1000)
  await settle()
  typing = true
  assert.equal(dropped(844), true, '沒在打字、停穩後才換基準')
})

test('打字中高度變過、打完不再變：離開輸入框時補看一次，下次彈出才認得', async () => {
  let typing = true
  const dropped = rise.createKeyboardDropDetector(390, () => typing, 5)
  dropped(844)
  await settle()
  typing = false
  assert.equal(dropped(844), false, '離開輸入框那一次：高度沒變')
  await settle()
  typing = true
  assert.equal(dropped(524), true)
})
