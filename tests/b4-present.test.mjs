import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createNode, FLOATING_PREFIX } from '../js/editor/model.js'
import {
  buildPresentationPages, clickZone, fitPage, hiddenCount, minReadablePx, progressMode, startPageIndex
} from '../js/editor/presentation-steps.js'

const n = (id, children = [], extra = {}) => createNode(id, { id, children, ...extra })
const many = (prefix, count) => Array.from({ length: count }, (_, i) => n(`${prefix}${i}`))
// 假的「看得清楚」判準：一頁最多放幾個節點
const atMost = count => ids => ids.length <= count
const covered = pages => new Set(pages.flatMap(page => page.ids))
const allIds = node => [node.id, ...(node.collapsed ? [] : node.children.flatMap(allIds))]

test('左右點：電腦分兩半、手機分三份', () => {
  assert.equal(clickZone({ x: 10, width: 1440, phone: false }), 'prev')
  assert.equal(clickZone({ x: 719, width: 1440, phone: false }), 'prev')
  assert.equal(clickZone({ x: 720, width: 1440, phone: false }), 'next')
  assert.equal(clickZone({ x: 129, width: 390, phone: true }), 'prev')
  assert.equal(clickZone({ x: 195, width: 390, phone: true }), 'menu')
  assert.equal(clickZone({ x: 261, width: 390, phone: true }), 'next')
})

test('看得清楚的字級下限：電腦 14、手機 12', () => {
  assert.equal(minReadablePx(1440), 14)
  assert.equal(minReadablePx(390), 12)
})

test('縮放放得進可視範圍、上下左右留邊、單一節點不會放到超大', () => {
  const view = { width: 1440, height: 900, insets: { top: 30, right: 40, bottom: 70, left: 40 }, maxZoom: 2.5 }
  const fit = fitPage({ minX: 0, minY: 0, maxX: 2720, maxY: 100 }, view)
  assert.equal(fit.zoom, 0.5)
  assert.equal(fit.panX, 40)
  assert.equal(fitPage({ minX: 0, minY: 0, maxX: 80, maxY: 30 }, view).zoom, 2.5)
})

test('小圖維持一支分支一頁，總覽看得下就整張圖一起看', () => {
  const root = n('r', [n('a', [n('a1')]), n('b')])
  const pages = buildPresentationPages(root)
  assert.deepEqual(pages.map(page => page.branchId), ['r', 'a', 'b'])
  assert.deepEqual(pages[0].ids.sort(), ['a', 'a1', 'b', 'r'])
  assert.deepEqual(pages[1].ids, ['r', 'a', 'a1'])
})

test('分支太大就往下分層：總覽 → 分支 → 子分支', () => {
  const root = n('r', [n('a', [n('a1', many('x', 4)), n('a2', many('y', 4))]), n('b')])
  const pages = buildPresentationPages(root, { fits: atMost(6) })
  assert.deepEqual(pages[0].ids, ['r', 'a', 'b'])
  assert.deepEqual(pages.map(page => page.branchId), ['r', 'a', 'a1', 'a2', 'b'])
  assert.ok(pages.every(page => page.ids.length <= 6))
  assert.deepEqual([...covered(pages)].sort(), allIds(root).sort())
})

test('一層 200 個同層節點：切成好幾頁，每個都出現、不為每片葉子各開一頁', () => {
  const root = n('r', many('k', 200))
  const pages = buildPresentationPages(root, { fits: atMost(20) })
  assert.ok(pages.length >= 10 && pages.length <= 12, `頁數 ${pages.length}`)
  assert.ok(pages.every(page => page.ids.length <= 20))
  assert.equal(covered(pages).size, 201)
})

test('單一節點怎麼樣都放不下：照樣一頁，不當掉、不掉節點', () => {
  const root = n('r', [n('long', [n('child')])])
  const pages = buildPresentationPages(root, { fits: ids => !ids.includes('long') })
  assert.ok(covered(pages).has('long') && covered(pages).has('child'))
  assert.ok(pages.length <= 6)
})

test('深 30 層：每層都看得到，頁數有限', () => {
  let node = n('d30')
  for (let depth = 29; depth >= 1; depth -= 1) node = n(`d${depth}`, [node])
  const root = n('r', [node])
  const pages = buildPresentationPages(root, { fits: atMost(5) })
  assert.equal(covered(pages).size, 31)
  assert.ok(pages.length >= 7 && pages.length <= 12, `頁數 ${pages.length}`)
  assert.ok(pages.every(page => page.ids.length <= 5))
})

test('收合的不展開，也不寫回文件', () => {
  const root = n('r', [n('a', [n('a1', [n('a2')])], { collapsed: true }), n('b')])
  const before = JSON.stringify(root)
  const pages = buildPresentationPages(root, { fits: atMost(2) })
  assert.ok(!covered(pages).has('a1'))
  assert.equal(JSON.stringify(root), before)
  assert.equal(hiddenCount(root, ['r', 'a']), 2)
  assert.equal(hiddenCount(root, ['b']), 0)
})

test('懸浮節點與第二張獨立心智圖各自成組', () => {
  const second = n('f', [n('g')], { icons: [`${FLOATING_PREFIX}500,500`] })
  const lonely = n('z', [], { icons: [`${FLOATING_PREFIX}900,900`] })
  const pages = buildPresentationPages(n('r', [n('a'), second, lonely]))
  assert.deepEqual(pages.map(page => page.branchId), ['r', 'a', 'f', 'g', 'z'])
  assert.ok(pages.filter(page => ['f', 'g', 'z'].includes(page.branchId)).every(page => !page.ids.includes('r')))
})

test('從指定節點開始、只演示選取的分支', () => {
  const root = n('r', [n('a', [n('a1', many('x', 4)), n('a2', many('y', 4))]), n('b', [n('b1')])])
  const pages = buildPresentationPages(root, { fits: atMost(6) })
  assert.equal(pages[startPageIndex(pages, root, 'r')].branchId, 'r')
  assert.equal(pages[startPageIndex(pages, root, 'a2')].branchId, 'a2')
  assert.equal(pages[startPageIndex(pages, root, 'x2')].branchId, 'a1')
  assert.equal(pages[startPageIndex(pages, root, 'b1')].branchId, 'b')
  assert.equal(startPageIndex(pages, root, 'nope'), 0)
  const only = buildPresentationPages(root, { fits: atMost(6), onlyId: 'a' })
  assert.ok(only.every(page => page.ids.every(id => !['r', 'b', 'b1'].includes(id))))
  assert.equal(covered(only).size, 11)
  assert.deepEqual(buildPresentationPages(root, { onlyId: 'b' }).map(page => page.ids), [['b', 'b1']])
  assert.deepEqual(buildPresentationPages(root, { onlyId: 'b1' }).map(page => page.ids), [['b1']])
})

test('超過 20 頁改成文字加進度條', () => {
  assert.equal(progressMode(20), 'dots')
  assert.equal(progressMode(21), 'bar')
})

test('收合主圖中心：收起來的數量不含獨立心智圖', () => {
  const second = n('f', [n('g')], { icons: [`${FLOATING_PREFIX}500,500`] })
  const root = n('r', [n('a'), n('b'), n('c'), second], { collapsed: true })
  assert.equal(hiddenCount(root, ['r']), 3)
})
