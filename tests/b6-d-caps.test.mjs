// A283：關聯線兩端可分別選樣式。
import assert from 'node:assert/strict'
import test from 'node:test'
import * as geometry from '../js/editor/relation-geometry.js'
import { documentToSvg } from '../js/io/export.js'
import { createDefaultDoc, deserializeDoc, normalizeDoc, normalizeNode, serializeDoc } from '../js/editor/model.js'

const line = { start: { x: 0, y: 0 }, cp1: { x: 40, y: 0 }, cp2: { x: 60, y: 0 }, end: { x: 100, y: 0 } }
const TYPES = ['triangle', 'arrow', 'square', 'diamond', 'dot']

function sample(extra = {}) {
  const doc = createDefaultDoc()
  doc.root.children = [normalizeNode({ id: 'a', text: 'A', side: 'right' }), normalizeNode({ id: 'b', text: 'B', side: 'right' })]
  doc.relations = [{ id: 'r1', fromId: 'a', toId: 'b', label: '', cp1: { x: 0, y: -48 }, cp2: { x: 0, y: 48 }, style: { color: '#112233', width: 3, lineStyle: 'solid' }, ...extra }]
  return normalizeDoc(doc)
}

test('沒選過：終點三角、起點沒有，終點路徑和原本逐字相同', () => {
  assert.deepEqual(geometry.relationCapTypes({}), { start: 'none', end: 'triangle' })
  assert.deepEqual(geometry.relationCapTypes({ startCap: 'x', endCap: 5 }), { start: 'none', end: 'triangle' })
  assert.equal(geometry.relationCap('triangle', line, false, 2), geometry.relationArrow(line, 2))
  const svg = documentToSvg(sample())
  assert.match(svg, /data-relation-arrow="r1"/)
  assert.doesNotMatch(svg, /data-relation-tail/)
})

test('六種：五個圖形各不相同、大小隨線寬、起點朝起點', () => {
  assert.equal(geometry.RELATION_CAPS.length, 6)
  assert.equal(geometry.relationCap('none', line, false, 2), '')
  const paths = TYPES.map(type => geometry.relationCap(type, line, false, 2))
  assert.equal(new Set(paths).size, 5)
  for (const type of TYPES) {
    assert.notEqual(geometry.relationCap(type, line, false, 2), geometry.relationCap(type, line, false, 6), type)
    // 身體沿著線往回長：起點的圖形全在 x≥0，終點的全在 x≤100
    const xs = atStart => [...geometry.relationCap(type, line, atStart, 2).matchAll(/(?:[ML]|0 1 0) (-?[\d.e-]+) /g)].map(match => Number(match[1]))
    assert.ok(xs(true).length >= 3 && xs(true).every(x => x > -0.001 && x < 13), `${type} ${xs(true)}`)
    assert.ok(xs(false).every(x => x < 100.001 && x > 87), `${type} ${xs(false)}`)
  }
})

test('匯出的 SVG 用同一份路徑，兩端都有', () => {
  const svg = documentToSvg(sample({ startCap: 'dot', endCap: 'diamond' }))
  assert.match(svg, /data-relation-tail="r1" d="M [^"]* A /)
  assert.match(svg, /data-relation-arrow="r1"/)
  assert.doesNotMatch(documentToSvg(sample({ endCap: 'none' })), /data-relation-arrow/)
})

test('存檔、讀檔之後兩端的樣式還在', () => {
  const [relation] = deserializeDoc(serializeDoc(sample({ startCap: 'square', endCap: 'dot' }))).relations
  assert.equal(relation.startCap, 'square')
  assert.equal(relation.endCap, 'dot')
})

test('選取時的端點圓圈比線頭大，而且不比原本的 6 小', () => {
  for (const [type] of geometry.RELATION_CAPS) {
    for (const width of [1, 3, 8]) {
      const radius = geometry.relationHandleRadius(type, width)
      const points = [...geometry.relationCap(type, line, true, width).matchAll(/(?:[ML]|0 1 0) (-?[\d.e-]+) (-?[\d.e-]+)/g)]
      assert.ok(radius > 6 && points.every(point => Math.hypot(Number(point[1]), Number(point[2])) < radius), `${type} ${width} ${radius}`)
    }
  }
})
