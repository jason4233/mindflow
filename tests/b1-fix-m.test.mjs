import test from 'node:test'
import assert from 'node:assert/strict'

import { CommandManager, moveNode } from '../js/editor/commands.js'
import { createMoveNodesCommand } from '../js/editor/dnd.js'
import { createDefaultDoc, createNode, findNode } from '../js/editor/model.js'
import { withImageSize } from '../js/editor/image-box.js'
import { layout } from '../js/editor/layout.js'
import { iconStripSize } from '../js/editor/icon-strip.js'
import * as themes from '../js/editor/themes.js'
import { getSummaryNodes } from '../js/editor/summary-geometry.js'
import * as relations from '../js/editor/relations.js'
const { createRelationCommand, relationDefaultRoute, relationGeometry } = relations
import { placeToolbar } from '../js/editor/toolbar-placement.js'
import { loadDocument, saveDocument } from '../js/store.js'

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })

function summaryDoc(summary) {
  const root = node('root', [
    node('A', [node('a'), node('b'), node('c'), node('d')], { side: 'right' }),
    node('B', [node('x')], { side: 'right' })
  ])
  const doc = createDefaultDoc({ root })
  doc.summaries = [{ id: 's', parentId: 'A', startNodeId: 'b', endNodeId: 'c', text: '概要', style: {}, ...summary }]
  return doc
}

const covered = doc => {
  const summary = doc.summaries[0]
  return [summary.parentId, getSummaryNodes(summary, findNode(doc.root, summary.parentId), doc.layout).map(item => item.id).join('')]
}

function run(doc, command) {
  const before = JSON.stringify(doc)
  const manager = new CommandManager()
  assert.equal(manager.execute(command), true)
  const after = JSON.stringify(doc)
  const result = covered(doc)
  manager.undo()
  assert.equal(JSON.stringify(doc), before, '一次復原')
  manager.redo()
  assert.equal(JSON.stringify(doc), after, '重做')
  return result
}

test('多選兩端一起搬走：概要跟著換上級', () => {
  const doc = summaryDoc()
  assert.deepEqual(run(doc, createMoveNodesCommand(doc, ['b', 'c'], 'B', null)), ['B', 'bc'])
})

test('只搬走一端：概要縮到剩下的範圍', () => {
  const doc = summaryDoc({ endNodeId: 'd' })
  assert.deepEqual(run(doc, createMoveNodesCommand(doc, ['d'], 'B', null)), ['A', 'bc'])
  const single = summaryDoc()
  assert.deepEqual(run(single, moveNode(single, 'b', 'B', 0)), ['A', 'c'])
})

test('單節點概要、兩端節點（縮排到上一個同級底下）跟著走', () => {
  const doc = summaryDoc({ startNodeId: 'b', endNodeId: 'b' })
  assert.deepEqual(run(doc, moveNode(doc, 'b', 'a', 0)), ['a', 'b'])
})

test('舊的 index 概要：前面的兄弟搬走後仍蓋住原本那幾個', () => {
  const doc = summaryDoc({ startNodeId: undefined, endNodeId: undefined, startIndex: 1, endIndex: 2 })
  assert.deepEqual(run(doc, moveNode(doc, 'a', 'B', 0)), ['A', 'bc'])
})

// ── 間距 ──
const base = (item, depth) => ({ w: Math.min(250, 40 + String(item.text || '').length * 14), h: depth === 0 ? 48 : 32 })
// 圖示在節點框裡：量出來的寬高包含它（和 render.js 的量測同一套）
const measure = (item, depth) => {
  const size = withImageSize(item, base(item, depth))
  const icons = iconStripSize(item)
  return { w: size.w + icons.w, h: Math.max(size.h, icons.h + 4) }
}

// 畫面上實際用的座標（舊版把間距縮放放在 layout 外面，照 main／render 的順序重做一次）。
function screen(doc) {
  const positions = layout(doc, measure)
  if (!themes.applyScopedSpacing) return positions
  themes.applyScopedSpacing(doc.root, positions)
  const scale = value => Math.max(0.72, Math.min(2.4, 1 + ((Number(value) || 30) - 30) / 50))
  const center = positions.get(doc.root.id)
  const cx = center.x + center.w / 2
  const cy = center.y + center.h / 2
  for (const [id, p] of positions) {
    if (id === doc.root.id) continue
    p.x = cx + (p.x + p.w / 2 - cx) * scale(doc.canvas?.spacingH) - p.w / 2
    p.y = cy + (p.y + p.h / 2 - cy) * scale(doc.canvas?.spacingV) - p.h / 2
  }
  return positions
}

const boxes = (doc, positions) => Array.from(positions)

function assertNoOverlap(list, label) {
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const [idA, a] = list[i]
      const [idB, b] = list[j]
      const hit = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
      assert.ok(!hit, `${label}: ${idA} 與 ${idB} 重疊`)
    }
  }
}

function random(seed) {
  let value = seed
  return () => (value = (value * 48271) % 2147483647) / 2147483647
}

function randomDoc(seed, { structures = true, icons = false } = {}) {
  const next = random(seed)
  const pick = list => list[Math.floor(next() * list.length)]
  const spacing = () => pick([10, 16, 22, 30, 45, 80])
  let count = 0
  const make = () => ({ id: `n${count += 1}`, text: '字'.repeat(1 + Math.floor(next() * 14)), style: {}, icons: [], side: null, collapsed: false, children: [] })
  const root = make()
  const pool = [root]
  for (let i = 0; i < 6 + (seed % 24); i += 1) {
    const parent = pool[Math.floor(next() * pool.length)]
    const item = make()
    if (next() < 0.15) item.image = { src: 'data:image/png;base64,AA', w: 48 + Math.floor(next() * 312), h: 36 + Math.floor(next() * 224) }
    if (icons && next() < 0.4) item.icons = ['priority:1']
    if (structures && next() < 0.12) item.style.structure = pick(['org', 'tree-right', 'mindmap-right', 'mindmap-left', 'timeline-v'])
    if (next() < 0.12) item.style.lineStyle = themes.withScopedSpacing('solid', { spacingH: spacing(), spacingV: spacing() })
    parent.children.push(item)
    pool.push(item)
  }
  return { root, layout: 'mindmap-both', canvas: { spacingH: spacing(), spacingV: spacing() } }
}

test('任何間距都不重疊：隨機樹＋圖片＋間距 10～80', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const doc = randomDoc(seed, { structures: false })
    assertNoOverlap(boxes(doc, screen(doc)), `seed ${seed} ${JSON.stringify(doc.canvas)}`)
  }
})

test('任何間距都不重疊：混合版型', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const doc = randomDoc(seed)
    assertNoOverlap(boxes(doc, screen(doc)), `seed ${seed} ${JSON.stringify(doc.canvas)}`)
  }
})

test('右分支用組織圖、下級放大圖、子樹間距 10：不重疊', () => {
  const big = node('big', [], { image: { src: 'x', w: 240, h: 160 } })
  const branch = node('p', [big, node('q')], { side: 'right', style: { structure: 'org', lineStyle: themes.withScopedSpacing('solid', { spacingH: 10 }) } })
  const doc = createDefaultDoc({ root: node('root', [branch]) })
  assertNoOverlap(boxes(doc, screen(doc)), 'org')
})

test('有圖示的節點：圖示撐開的節點框跟鄰居不重疊', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    const doc = randomDoc(seed, { icons: true })
    assertNoOverlap(boxes(doc, screen(doc)), `seed ${seed} ${JSON.stringify(doc.canvas)}`)
  }
})

// ── 關聯線 ──
function samples(g) {
  return Array.from({ length: 101 }, (_, i) => {
    const t = i / 100
    const at = key => (1 - t) ** 3 * g.start[key] + 3 * (1 - t) ** 2 * t * g.cp1[key] + 3 * (1 - t) * t ** 2 * g.cp2[key] + t ** 3 * g.end[key]
    return { x: at('x'), y: at('y') }
  })
}

for (const side of ['right', 'left']) {
  test(`同一側兩節點的新關聯線往外彎、不穿過節點（${side}）`, () => {
    const doc = createDefaultDoc({ root: node('root', [node('甲', [], { side }), node('很長很長很長很長的中間節點', [], { side }), node('丙', [], { side }), node('丁', [], { side })]) })
    const positions = layout(doc, measure)
    const relation = createRelationCommand(doc, '甲', '丁', relationDefaultRoute?.(positions, '甲', '丁')).item
    const g = relationGeometry(positions, relation)
    for (const point of samples(g)) {
      for (const [id, p] of positions) {
        const inside = point.x > p.x + 1 && point.x < p.x + p.w - 1 && point.y > p.y + 1 && point.y < p.y + p.h - 1
        assert.ok(!inside, `穿過 ${id}`)
      }
    }
  })
}

test('舊檔存好的弧度不動', () => {
  const positions = new Map([['a', { x: 100, y: 0, w: 80, h: 32, side: 'right' }], ['b', { x: 100, y: 200, w: 80, h: 32, side: 'right' }]])
  const g = relationGeometry(positions, { fromId: 'a', toId: 'b', cp1: { x: 0, y: -48 }, cp2: { x: 0, y: 48 } })
  assert.equal(g.path, 'M 180 16 C 154.8 12.000000000000000, 129.2 228, 100 216'.replace('12.000000000000000', String(16 + 200 * 0.22 - 48)).replace('154.8', String(180 - 80 * 0.34)).replace('129.2', String(180 - 80 * 0.66)).replace('228', String(16 + 200 * 0.78 + 48)))
})

// ── 工具列定位 ──
test('500 個障礙：定位只看節點附近的，比對次數少、不蓋到遠處', () => {
  const nodeBox = { x: 700, y: 400, w: 120, h: 32 }
  // 用比對次數而不是時間：機器忙的時候時間不準。
  let compared = 0
  const others = Array.from({ length: 500 }, (_, i) => ({ x: (i % 20) * 160, y: Math.floor(i / 20) * 60 - 300, w: 120, h: 32, get weight() { compared += 1; return 100 } }))
  const spot = placeToolbar({ node: nodeBox, others, size: { w: 420, h: 40 }, area: { x: 8, y: 8, w: 1424, h: 884 } })
  assert.ok(compared < 30000, `比對了 ${compared} 次`)
  assert.ok(Math.abs(spot.y - nodeBox.y) < 260, '離節點太遠')
})

// ── 舊檔走真的讀檔、存檔 ──
function memoryStorage() {
  const map = new Map()
  return { get length() { return map.size }, key: i => Array.from(map.keys())[i] ?? null, getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k), clear: () => map.clear() }
}

function roundTrip(style) {
  globalThis.localStorage = memoryStorage()
  const doc = createDefaultDoc({ root: node('root', [node('甲', [], { side: 'left' }), node('乙', [], { side: 'right' }), node('自由', [], { icons: ['__floating__:2400,1800'] })]) })
  doc.id = 'old'
  doc.relations = [{ id: 'r', fromId: '甲', toId: '乙', label: '', cp1: { x: 7, y: -9 }, cp2: { x: 3, y: 5 } }]
  doc.summaries = [{ id: 's', parentId: 'root', startNodeId: '乙', endNodeId: '乙', text: '概要', style: {} }]
  const raw = JSON.parse(JSON.stringify(doc))
  raw.root.children[0].style = style
  localStorage.setItem('mindflow.doc.old', JSON.stringify(raw))
  const loaded = loadDocument('old')
  loaded.title = '改名'
  saveDocument(loaded)
  return { raw, saved: JSON.parse(localStorage.getItem('mindflow.doc.old')) }
}

test('舊檔經過真的讀檔、存檔：side、關聯線、概要、獨立圖座標不變', () => {
  const { raw, saved } = roundTrip({})
  assert.deepEqual(saved.relations, raw.relations)
  assert.deepEqual(saved.summaries, raw.summaries)
  assert.deepEqual(saved.root.children.map(c => [c.side, c.icons]), raw.root.children.map(c => [c.side, c.icons]))
})

test('舊檔經過真的讀檔、存檔：手動位移保留', { todo: '由存檔核心那一段保留 offsetX／offsetY，合併後拿掉 todo' }, () => {
  const { saved } = roundTrip({ offsetX: 33, offsetY: -21 })
  assert.deepEqual(saved.root.children[0].style, { offsetX: 33, offsetY: -21 })
})
