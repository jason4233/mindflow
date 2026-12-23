// B161／B162：演示前兩頁。
import assert from 'node:assert/strict'
import test from 'node:test'
import { openingPages } from '../js/editor/presentation-steps.js'

const doc = (count, extra = []) => ({
  title: '檔名', updatedAt: '2026-12-20T12:00:00',
  root: { id: 'r', text: '中心', children: [...Array.from({ length: count }, (_, i) => ({ id: `c${i}`, text: `分支${i}` })), ...extra] }
})

test('標題頁：中心主題＋最後修改日，沒有作者', () => {
  const [title] = openingPages(doc(3))
  assert.deepEqual(title, { kind: 'title', label: '標題', branchId: null, ids: [], title: '中心', date: '2026 年 12 月 20 日' })
})

test('第一層 0 或 1 個沒有總覽；2 個以上一格一個；懸浮的不算', () => {
  const floating = { id: 'f', text: '獨立', children: [], icons: ['__floating__:1,2'] }
  assert.equal(openingPages(doc(0)).length, 1)
  assert.equal(openingPages(doc(1, [floating])).length, 1)
  const [, overview] = openingPages(doc(2, [floating]))
  assert.deepEqual(overview.cells.map(cell => cell.id), ['c0', 'c1'])
})
