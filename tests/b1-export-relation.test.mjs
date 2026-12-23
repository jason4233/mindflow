import assert from 'node:assert/strict'
import test from 'node:test'

import { documentToSvg } from '../js/io/export.js'
import { layout } from '../js/editor/layout.js'
import { createDefaultDoc, createNode } from '../js/editor/model.js'
import { relationDefaultRoute, relationGeometry } from '../js/editor/relations.js'

const node = (id, children = [], extra = {}) => ({ ...createNode(id, { ...extra, children }), id })
// 畫面上的節點大小是瀏覽器量的，和匯出自己估的不一樣
const screenMeasure = (item, depth) => ({ w: 70 + item.id.length * 9 + depth * 3, h: depth ? 41 : 55 })

function makeDoc(side = 'right') {
  const root = node('root', [node('A', [], { side }), node('B', [], { side }), node('C', [], { side })])
  const doc = createDefaultDoc({ root })
  doc.layout = 'mindmap-both'
  return doc
}

const numbers = d => d.match(/-?\d+(?:\.\d+)?/gu).map(Number)

function check(doc, relation) {
  doc.relations = [{ id: 'r', fromId: 'A', toId: 'C', label: '關聯', style: {}, ...relation }]
  const positions = layout(doc, screenMeasure)
  const screen = numbers(relationGeometry(positions, doc.relations[0]).path)
  // 24 是關掉 HD 時的邊距
  const svg = documentToSvg(doc, { positions, margin: 24 })
  const [, x, y] = svg.match(/<g transform="translate\((-?[\d.]+) (-?[\d.]+)\)"/u).map(Number)
  const exported = svg.match(/<path data-relation-id="r" d="([^"]+)"/u)?.[1]
  assert.ok(exported, '匯出裡找不到關聯線')
  numbers(exported).forEach((value, index) => assert.ok(Math.abs(value - screen[index]) < 1, `第 ${index} 個座標 ${value} vs ${screen[index]}`))
  // 整條線（含外彎的部分）要在畫布裡
  const [, width, height] = svg.match(/^<svg[^>]*width="(\d+)" height="(\d+)"/u).map(Number)
  const [sx, sy, ax, ay, bx, by, ex, ey] = numbers(exported)
  for (let t = 0; t <= 1; t += 0.05) {
    const at = (p0, p1, p2, p3) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
    const px = at(sx, ax, bx, ex) + x
    const py = at(sy, ay, by, ey) + y
    assert.ok(px >= 0 && px <= width && py >= 0 && py <= height, `線超出畫布 ${px},${py}（${width}x${height}）`)
  }
}

test('收尾4：拖過控制點的關聯線', () => {
  check(makeDoc(), { cp1: { x: 300, y: -260 }, cp2: { x: 280, y: 270 } })
})

test('收尾4：新畫的外彎線', () => {
  const doc = makeDoc()
  const route = relationDefaultRoute(layout(doc, screenMeasure), 'A', 'C')
  assert.equal(route.outer, 'right')
  check(doc, route)
})

test('收尾4：外彎線的節點換到左側', () => {
  const route = relationDefaultRoute(layout(makeDoc(), screenMeasure), 'A', 'C')
  check(makeDoc('left'), route)
})

test('收尾4：舊檔的線（沒有 outer；控制點有或沒有）', () => {
  check(makeDoc(), { cp1: { x: 0, y: -48 }, cp2: { x: 0, y: 48 } })
  check(makeDoc(), {})
})

test('收尾4：顏色、粗細、線型跟畫面一樣', () => {
  const doc = makeDoc()
  doc.relations = [{ id: 'r', fromId: 'A', toId: 'B' }, { id: 's', fromId: 'B', toId: 'C', style: { lineStyle: 'solid', width: 3, color: '#123456' } }]
  const svg = documentToSvg(doc)
  assert.match(svg, /<path data-relation-id="r"[^>]*stroke="#f17e2e" stroke-width="2" stroke-dasharray="9 7"/u)
  assert.match(svg, /<path data-relation-id="s"[^>]*stroke="#123456" stroke-width="3" stroke-linecap="round"/u)
})

test('收尾4：用畫面座標匯出時，圖示放在節點框裡文字左邊、長文字不多折行', () => {
  const doc = makeDoc()
  doc.root.children[0].text = '十六個中文字剛好一行不應該被折開來'.slice(0, 16)
  doc.root.children[0].icons = ['priority:1']
  const positions = layout(doc, (item, depth) => item.id === 'A' ? { w: 274, h: 37 } : screenMeasure(item, depth))
  const block = documentToSvg(doc, { positions }).match(/<g data-node-id="A">.*?<\/g>/u)[0]
  assert.equal(block.match(/<tspan/gu).length, 1, '文字一行')
  assert.ok(!block.includes('P1'), '圖示不擠在節點框裡')
  const box = positions.get('A')
  const [, x, y] = documentToSvg(doc, { positions }).match(/<text data-node-icons="true" x="([^"]+)" y="([^"]+)"/u).map(Number)
  assert.ok(x > box.x && x < box.x + box.w / 2 && y > box.y && y < box.y + box.h, '圖示要在節點框裡、靠左')
})
