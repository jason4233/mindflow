// A260／A261：間距最大 200、部分版型可到 -30；舊檔位置不變、節點不重疊。
import assert from 'node:assert/strict'
import test from 'node:test'
import { getScopedSpacing, withScopedSpacing } from '../js/editor/themes.js'
import { createDefaultDoc, normalizeDoc, normalizeNode } from '../js/editor/model.js'
import { layout } from '../js/editor/layout.js'

const LAYOUTS = ['mindmap-both', 'mindmap-right', 'mindmap-left', 'org', 'tree-right', 'timeline-h', 'timeline-v', 'fishbone']
const measure = () => ({ w: 90, h: 34 })

function sample(layoutName, spacingH, spacingV) {
  const doc = createDefaultDoc()
  doc.layout = layoutName
  const node = (id, children = []) => ({ id, text: id, children })
  doc.root.children = ['a', 'b', 'c', 'd', 'e'].map(id => normalizeNode(node(id, [node(`${id}1`), node(`${id}2`, [node(`${id}21`)])])))
  Object.assign(doc.canvas, { spacingH, spacingV })
  return normalizeDoc(doc)
}

function overlaps(positions) {
  const boxes = [...positions.values()]
  return boxes.some((a, i) => boxes.slice(i + 1).some(b => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5))
}

const span = positions => [...positions.values()].reduce((sum, box) => sum + Math.abs(box.x) + Math.abs(box.y), 0)

test('存得下 200 和 -30，超出的夾住', () => {
  assert.deepEqual([sample('org', 200, -30).canvas.spacingH, sample('org', 200, -30).canvas.spacingV], [200, -30])
  assert.deepEqual([sample('org', 999, -99).canvas.spacingH, sample('org', 999, -99).canvas.spacingV], [200, -30])
  assert.deepEqual(getScopedSpacing({ style: { lineStyle: withScopedSpacing('solid', { spacingH: 200, spacingV: -30 }) } }), { spacingH: 200, spacingV: -30 })
})

test('八種版型：最窄、最寬都不重疊；越大越開', () => {
  for (const name of LAYOUTS) {
    const sizes = [-30, 2, 30, 80, 200].map(value => {
      const positions = layout(sample(name, value, value), measure)
      assert.ok(!overlaps(positions), `${name} ${value}`)
      return span(positions)
    })
    for (let index = 1; index < sizes.length; index += 1) assert.ok(sizes[index] > sizes[index - 1], `${name} ${sizes}`)
  }
})

test('單一分支的間距最窄也不重疊', () => {
  for (const name of LAYOUTS) {
    const doc = sample(name, 30, 30)
    doc.root.children[0].style.lineStyle = withScopedSpacing('inherit', { spacingH: -30, spacingV: -30 })
    assert.ok(!overlaps(layout(doc, measure)), name)
  }
})

// 這些數字是改之前（e6d 的底）那一版算出來的：每個節點座標絕對值的總和
const BEFORE = {
  'mindmap-both': [6569, 6569, 6775, 7292, 10112, 14342],
  'mindmap-right': [6754, 6754, 7011, 7652, 11048, 16142],
  'mindmap-left': [8554, 8554, 8811, 9452, 12848, 17942],
  'org': [7673, 7673, 7911, 8504, 12017, 17286],
  'tree-right': [9825, 9825, 10204, 11162, 16098, 23502],
  'timeline-h': [28600, 28600, 29574, 32010, 45122, 64790],
  'timeline-v': [19620, 19620, 20518, 22762, 31906, 45622],
  'fishbone': [30400, 30400, 31374, 33810, 46922, 66590]
}

test('舊範圍（10～80）的位置和改之前一樣', () => {
  for (const name of LAYOUTS) {
    assert.deepEqual([10, 16, 20, 30, 50, 80].map(value => Math.round(span(layout(sample(name, value, value), measure)))), BEFORE[name], name)
  }
})
