import test from 'node:test'
import assert from 'node:assert/strict'

import { withImageSize } from '../js/editor/image-box.js'
import { layout } from '../js/editor/layout.js'
import { MIND_FLOW_TEMPLATES, createDocumentFromTemplate } from '../js/templates.js'

const measure = (node, depth) => withImageSize?.(node, base(node, depth)) ?? base(node, depth)
const base = (node, depth) => ({ w: Math.min(250, 40 + String(node.text || '').length * 14), h: depth === 0 ? 48 : 32 + (String(node.text || '').length > 14 ? 18 : 0) })

function each(node, visit, parent = null, depth = 0) {
  visit(node, parent, depth)
  if (!node.collapsed) node.children.forEach(child => each(child, visit, node, depth + 1))
}

function assertNoOverlap(positions, label) {
  const list = [...positions]
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const [idA, a] = list[i]
      const [idB, b] = list[j]
      const hit = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5
      assert.ok(!hit, `${label}: ${idA} 與 ${idB} 重疊`)
    }
  }
}

// 第二層以下一定在上級的外側：右邊分支往右、左邊分支往左。
function assertOutward(root, positions, label) {
  const rootBox = positions.get(root.id)
  each(root, (node, parent, depth) => {
    if (depth < 2) return
    const own = positions.get(node.id)
    const up = positions.get(parent.id)
    const right = up.x + up.w / 2 > rootBox.x + rootBox.w / 2
    assert.ok(right ? own.x >= up.x + up.w : own.x + own.w <= up.x, `${label}: ${node.id} 沒有長在上級外側`)
  })
}

function random(seed) {
  let value = seed
  return () => (value = (value * 48271) % 2147483647) / 2147483647
}

function randomTree(seed, size) {
  const next = random(seed)
  let count = 0
  const make = () => ({ id: `n${count += 1}`, text: '字'.repeat(1 + Math.floor(next() * 22)), style: {}, side: null, collapsed: false, children: [] })
  const root = make()
  const pool = [root]
  while (count < size) {
    const parent = next() < 0.3 ? root : pool[Math.floor(next() * pool.length)]
    const node = make()
    if (parent === root) node.side = next() < 0.4 ? (next() < 0.5 ? 'left' : 'right') : null
    if (next() < 0.08) node.image = { src: 'data:image/png;base64,AA', w: 48 + Math.floor(next() * 312), h: 36 + Math.floor(next() * 224) }
    parent.children.push(node)
    pool.push(node)
  }
  return { root, layout: 'mindmap-both' }
}

test('全部範本的平衡心智圖：不重疊、下級在外側', () => {
  for (const template of MIND_FLOW_TEMPLATES) {
    const doc = createDocumentFromTemplate(template.id)
    doc.layout = 'mindmap-both'
    const positions = layout(doc, measure)
    assertNoOverlap(positions, template.id)
    assertOutward(doc.root, positions, template.id)
  }
})

test('隨機樹 120 棵：不重疊、下級在外側、不改寫文件', () => {
  for (let seed = 1; seed <= 120; seed += 1) {
    const doc = randomTree(seed, 8 + (seed % 60))
    const before = JSON.stringify(doc)
    const positions = layout(doc, measure)
    assertNoOverlap(positions, `seed ${seed}`)
    assertOutward(doc.root, positions, `seed ${seed}`)
    assert.equal(JSON.stringify(doc), before)
  }
})

test('獨立心智圖的第二層以下也往外長', () => {
  const free = randomTree(7, 30).root
  each(free, item => { item.id = `f-${item.id}` })
  free.id = 'free'
  free.icons = ['__floating__:2400,1800']
  const doc = randomTree(9, 6)
  doc.root.children.push(free)
  const positions = layout(doc, measure)
  assert.ok(positions.get('free').x > 2000, '獨立圖沒有照自己的座標放')
  assertOutward(free, positions, '獨立圖')
  assertNoOverlap(positions, '獨立圖')
})

test('節點自己指定的結構照它的', () => {
  const doc = randomTree(3, 1)
  const leaf = id => ({ id, text: id, style: {}, children: [] })
  const branch = { ...leaf('a'), side: 'right', style: { structure: 'mindmap-left' }, children: [leaf('a1')] }
  doc.root.children = [branch]
  const positions = layout(doc, measure)
  assert.ok(positions.get('a1').x + positions.get('a1').w <= positions.get('a').x)
})

test('舊檔手動位移原樣套用、side 不被改寫', () => {
  const doc = randomTree(11, 12)
  const target = doc.root.children[0]
  const plain = layout(doc, measure).get(target.id)
  target.style = { offsetX: 33, offsetY: -21 }
  const before = JSON.stringify(doc)
  const moved = layout(doc, measure).get(target.id)
  assert.equal(moved.x - plain.x, 33)
  assert.equal(moved.y - plain.y, -21)
  assert.equal(JSON.stringify(doc), before)
})

test('插入圖片的節點按實際大小讓位', () => {
  const doc = randomTree(5, 14)
  doc.root.children[0].image = { src: 'x', w: 360, h: 260 }
  const positions = layout(doc, measure)
  const box = positions.get(doc.root.children[0].id)
  assert.ok(box.w >= 376 && box.h >= 260 + 32 + 10, JSON.stringify(box))
  assertNoOverlap(positions, '圖片')
})
