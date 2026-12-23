// 平衡心智圖的左右只有排版一個地方決定：同一條概要（和共用一端、範圍重疊的）永遠同側，畫得出來。
import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.window = new EventTarget()
const storage = new Map()
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) }
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} })

const { KeyboardController } = await import('../js/editor/keyboard.js')
const { CommandManager, addSiblingAfter } = await import('../js/editor/commands.js')
const { createDefaultDoc, createNode, findNode, normalizeDoc, walkNodes } = await import('../js/editor/model.js')
const { layout } = await import('../js/editor/layout.js')
const { withImageSize } = await import('../js/editor/image-box.js')
const { createMoveNodesCommand, withSummaryGroup } = await import('../js/editor/dnd.js')
const { createSummaryCommand, updateSummaryCommand } = await import('../js/editor/summary.js')
const { getSummaryNodes, rememberPositions, summaryGeometry } = await import('../js/editor/summary-geometry.js')

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
const measure = item => withImageSize(item, { w: 80, h: 32 })
const picture = { src: 'data:image/png;base64,AAAA', w: 100, h: 96 }
const snapshot = doc => JSON.stringify([doc.root, doc.summaries])
const range = (id, from, to, parentId = 'root') => ({ id, parentId, startNodeId: from, endNodeId: to, text: id, style: {} })
const leaves = (...items) => items.map(([id, side = null, extra = {}]) => node(id, [], { side, ...extra }))

function open(children, summaries = [], docLayout = 'mindmap-both') {
  storage.clear()
  const doc = createDefaultDoc({ root: node('root', children), layout: docLayout })
  doc.summaries = summaries
  const selection = {
    ids: [], primaryId: null,
    set(ids, primary) { this.ids = [...ids]; this.primaryId = primary || this.ids.at(-1) || null },
    getSelectedIds() { return this.ids }
  }
  let positions
  const draw = () => { positions = layout(doc, measure); rememberPositions(doc, positions) }
  draw()
  const controller = new KeyboardController({ doc, manager: new CommandManager({ onChange: draw }), selection, viewport: {}, edit: {}, save() {}, getPositions: () => positions })
  return {
    doc, selection, controller, draw, manager: controller.manager,
    sides: ids => [...ids].map(id => positions.get(id)?.side?.[0]).join(''),
    covers: summary => {
      const parent = findNode(doc.root, summary.parentId)
      assert.ok(summaryGeometry(summary, parent, positions, doc.layout), `${summary.id} 畫不出來`)
      return getSummaryNodes(summary, parent, doc.layout, positions).map(item => item.text).join('')
    }
  }
}
// 跟滑鼠放開那一刻一樣：先看整組要不要一起過去
const drag = (env, ids, side, anchorId = null) => env.manager.execute(createMoveNodesCommand(env.doc, withSummaryGroup(env.doc, ids, { parentId: 'root', side }), 'root', anchorId, side))

test('排版不改檔案；自己指定的左右優先，兩端指定成不同側就照起點，整段一起過去', () => {
  const cases = [
    [leaves(['A', 'left'], ['B'], ['C', 'left'], ['D']), 'lll', 'ABC'],
    [leaves(['A', 'left'], ['B', 'right'], ['C', 'left'], ['D']), 'lrl', 'AC'],
    [leaves(['A', 'left'], ['B', 'right'], ['C', 'right'], ['D']), 'lll', 'ABC'],
    [leaves(['A', 'right'], ['B'], ['C', 'left'], ['D']), 'rrr', 'ABC'],
    [leaves(['A'], ['B'], ['C', 'right'], ['D']), 'rrr', 'ABC']
  ]
  for (const [children, sides, covered] of cases) {
    const before = JSON.stringify(children)
    const env = open(children, [range('s', 'A', 'C')])
    assert.equal(env.sides('ABC'), sides)
    assert.equal(env.covers(env.doc.summaries[0]), covered)
    assert.equal(JSON.stringify(env.doc.root.children), before)
  }
})

test('起點終點記反、或用第幾個記範圍的舊檔，一樣同側', () => {
  const tall = () => leaves(['A', null, { image: picture }], ['B'], ['C'])
  assert.equal(open(tall(), [range('s', 'C', 'A')]).sides('ABC'), 'lll')
  const old = open(tall(), [{ id: 's', parentId: 'root', startIndex: 0, endIndex: 2, text: '概要', style: {} }])
  assert.equal(old.covers(old.doc.summaries[0]), 'ABC')
  old.selection.set(['A', 'B', 'C'])
  old.manager.execute(createSummaryCommand(old.doc, ['A'], { id: 'x' }))
  old.controller.cut()
  old.controller.paste()
  assert.deepEqual(old.doc.summaries.map(item => old.covers(item).length).sort(), [1, 3])
})

test('兩條概要共用一端或範圍重疊：全部同側、兩條都畫得出來；左右交錯各框各的不互相拉', () => {
  for (const pairs of [[['A', 'C'], ['B', 'C']], [['A', 'B'], ['B', 'D']], [['A', 'C'], ['B', 'D']]]) {
    const env = open(leaves(['A', null, { image: picture }], ['B'], ['C'], ['D'], ['E']), pairs.map(([from, to], index) => range(`s${index}`, from, to)), 'org')
    env.doc.layout = 'mindmap-both'
    env.draw()
    const all = pairs.flat().sort().join('')
    assert.equal(new Set(env.sides(all)).size, 1, `${pairs}`)
    env.doc.summaries.forEach(item => env.covers(item))
  }
  const crossed = open(leaves(['A', 'left'], ['B', 'right'], ['C', 'left'], ['D', 'right']), [range('left', 'A', 'C'), range('right', 'B', 'D')])
  assert.equal(crossed.sides('ABCD'), 'lrlr')
  assert.deepEqual(crossed.doc.summaries.map(crossed.covers), ['AC', 'BD'])
})

test('隔著另一側的節點框概要：沒框的那個不動、不被框進來；改範圍也一樣，一次復原', () => {
  const env = open(leaves(['A'], ['B'], ['C'], ['D'], ['E']))
  assert.equal(env.sides('ABCDE'), 'lrlrl')
  const blank = snapshot(env.doc)
  env.manager.execute(createSummaryCommand(env.doc, ['A', 'C'], { id: 's' }))
  assert.equal(env.sides('ABCDE'), 'lrlrl')
  assert.equal(env.covers(env.doc.summaries[0]), 'AC')
  const made = snapshot(env.doc)
  env.manager.execute(updateSummaryCommand(env.doc, 's', { endNodeId: 'E' }))
  assert.equal(env.sides('ABCDE'), 'lrlrl')
  assert.equal(env.covers(env.doc.summaries[0]), 'ACE')
  env.manager.undo()
  assert.equal(snapshot(env.doc), made)
  env.manager.undo()
  assert.equal(snapshot(env.doc), blank)
})

test('改過範圍再剪下貼到中心主題：三個同側、概要還在；重做和重新載入也在', () => {
  const env = open([node('P', leaves(['A'], ['B'], ['C']), { side: 'left' })])
  env.manager.execute(createSummaryCommand(env.doc, ['A', 'B'], { id: 's' }))
  env.manager.execute(updateSummaryCommand(env.doc, 's', { endNodeId: 'C' }))
  env.selection.set(['A', 'B', 'C'])
  env.controller.cut()
  env.selection.set(['root'])
  env.controller.paste()
  const check = target => assert.equal(target.covers(target.doc.summaries[0]), 'ABC')
  check(env)
  env.manager.undo(); env.manager.redo()
  check(env)
  const saved = normalizeDoc(JSON.parse(JSON.stringify(env.doc)))
  check(open(saved.root.children, saved.summaries))
})

test('拖其中一個到另一側：整組照原本順序過去、概要完整，一次復原', () => {
  for (const ids of [['A'], ['B'], ['C'], ['A', 'C']]) {
    for (const children of [leaves(['A', 'right'], ['B', 'right'], ['C', 'right'], ['D', 'left'], ['E', 'left']), leaves(['A'], ['B'], ['C'], ['D', 'left'], ['E', 'left'])]) {
      const env = open(children, [range('s', 'A', 'C')])
      const from = env.sides('A')
      const before = snapshot(env.doc)
      assert.equal(drag(env, ids, from === 'l' ? 'right' : 'left', from === 'l' ? null : 'E'), true)
      assert.equal(env.sides('ABC'), (from === 'l' ? 'r' : 'l').repeat(3), `${ids}`)
      assert.equal(env.covers(env.doc.summaries[0]), 'ABC')
      env.manager.undo()
      assert.equal(snapshot(env.doc), before)
    }
  }
})

test('拖回原來那一側、只調順序：概要不縮短；另一側的節點沒有概要就自己過去', () => {
  const env = open(leaves(['A'], ['B'], ['C'], ['D', 'right']), [range('s', 'A', 'C')])
  assert.equal(env.sides('ABCD'), 'lllr')
  drag(env, ['C'], 'left', 'D')
  assert.equal(env.covers(env.doc.summaries[0]), 'ABC')
  drag(env, ['D'], 'left')
  assert.equal(env.sides('ABCD'), 'llll')
  assert.equal(env.covers(env.doc.summaries[0]), 'ABC')
})

test('在換了邊的那個後面加同級：新的長在看到的那一側', () => {
  const env = open(leaves(['A', 'left'], ['B', 'right'], ['C']), [range('s', 'A', 'B')])
  const command = addSiblingAfter(env.doc, 'B')
  env.manager.execute(command)
  assert.equal(env.sides([command.nodeId]), 'l')
})

test('隨機 3000 張：每條概要都畫得出來、涵蓋兩端；拖任何一個去另一側都不少，一次復原', () => {
  let seed = 20261223
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const pick = list => list[Math.floor(next() * list.length)]
  for (let round = 0; round < 3000; round += 1) {
    const ids = Array.from({ length: 2 + Math.floor(next() * 8) }, (_, index) => `n${index}`)
    const children = ids.map(id => node(id, Array.from({ length: Math.floor(next() * 3) }, (_, index) => node(`${id}-${index}`)), {
      side: next() < 0.5 ? pick(['left', 'right']) : null,
      ...(next() < 0.2 ? { image: picture } : {}),
      ...(next() < 0.1 ? { icons: ['__floating__:900:0'] } : {})
    }))
    const summaries = Array.from({ length: Math.floor(next() * 4) }, (_, index) => next() < 0.8
      ? range(`s${index}`, pick(ids), pick(ids))
      : { id: `s${index}`, parentId: 'root', startIndex: Math.floor(next() * ids.length), endIndex: Math.floor(next() * ids.length), text: '概要', style: {} })
    const floating = new Set(children.filter(child => child.icons.length).map(child => child.id))
    const endsOf = item => [item.startNodeId ?? ids[item.startIndex], item.endNodeId ?? ids[item.endIndex]]
    const env = open(children, summaries.filter(item => !endsOf(item).some(id => floating.has(id))))
    const check = () => {
      for (const item of env.doc.summaries) {
        const covered = env.covers(item)
        for (const id of endsOf(item)) assert.ok(covered.includes(id), `${round} ${item.id} 少了 ${id}`)
      }
    }
    const before = snapshot(env.doc)
    check()
    const id = pick(ids.filter(item => !floating.has(item)).concat('n0'))
    if (floating.has(id) || !env.doc.summaries.every(item => item.startNodeId)) continue
    if (drag(env, [id], env.sides([id]) === 'l' ? 'right' : 'left', next() < 0.5 ? pick(ids) : null) === false) continue
    check()
    env.manager.undo()
    assert.equal(snapshot(env.doc), before, `${round} 復原`)
  }
})
