// 第 4 批 B：看大圖與版本預覽的純邏輯
import assert from 'node:assert/strict'
import test from 'node:test'
import { isViewableImageSource, readingOrder, zoomAt } from '../js/editor/image-viewer.js'
import { diffVersion } from '../js/editor/version-diff.js'
import { closeTopPanel } from '../js/editor/panels.js'

test('縮放以游標為中心：游標底下的那一點不會跑', () => {
  const view = { scale: 1, x: 30, y: -10 }
  const point = { x: 100, y: 50 }
  const next = zoomAt(view, point, 2.5)
  for (const axis of ['x', 'y']) assert.equal((point[axis] - next[axis]) / next.scale, (point[axis] - view[axis]) / view.scale)
})

test('左右切換照畫面閱讀順序：由上到下，同一排由左到右', () => {
  const items = [{ id: '右下', x: 500, y: 300 }, { id: '右上', x: 500, y: 12 }, { id: '左上', x: -200, y: 30 }, { id: '左下', x: -200, y: 290 }]
  assert.deepEqual(readingOrder(items).map(item => item.id), ['左上', '右上', '左下', '右下'])
})

test('圖片來源：只收內嵌資料和程式自帶的檔案，外部網址一律不載入', () => {
  for (const src of ['data:image/png;base64,AAAA', 'data:image/svg+xml,%3Csvg%3E', 'blob:http://127.0.0.1/x', 'assets/stickers/a/b.svg']) assert.equal(isViewableImageSource(src), true, src)
  for (const src of ['http://example.com/a.png', 'https://example.com/a.png', '//example.com/a.png', ' https://example.com/a.png', '\\\\host\\a.png', 'file:///c:/a.png', 'javascript:alert(1)', 'data:text/html,x', '', null]) assert.equal(isViewableImageSource(src), false, String(src))
})

const doc = (children, extra = {}) => ({ root: { id: 'root', text: '中心', children }, ...extra })
const node = (id, text, more = {}) => ({ id, text, children: [], ...more })

test('版本差異：多了、少了、改了（含搬到別的上層）各自算對', () => {
  const version = doc([node('a', '甲改前'), node('b', '乙', { children: [node('m', '搬過')] }), node('v', '只在舊版')])
  const current = doc([node('a', '甲改後'), node('b', '乙'), node('m', '搬過'), node('n', '現在才有')])
  const result = diffVersion(version, current)
  assert.deepEqual(result.added, ['v'])
  assert.deepEqual(result.removed, [{ id: 'n', text: '現在才有' }])
  assert.deepEqual(result.changed.sort(), ['a', 'm'])
})

test('版本差異：一樣的內容（欄位順序不同、空值寫法不同）不算改', () => {
  const version = doc([node('a', '甲', { style: { fill: 'red', bold: true } })])
  const current = doc([node('a', '甲', { style: { bold: true, fill: 'red' }, richText: null, notes: null, icons: [] })])
  assert.deepEqual(diffVersion(version, current), { added: [], removed: [], changed: [], othersDiffer: false })
  assert.equal(diffVersion(version, { ...current, themeId: 'other' }).othersDiffer, true)
})

test('返回鍵先關看圖和版本預覽，再關底下的歷史版本面板', () => {
  const clicked = []
  const panel = name => ({ querySelector: () => ({ click: () => clicked.push(name) }) })
  const open = new Map([['image-viewer', panel('看圖')], ['version-preview', panel('預覽')], ['history-panel', panel('歷史')]])
  const documentRef = { querySelector: selector => [...open].find(([name]) => selector.includes(name))?.[1] ?? null }
  for (const name of ['image-viewer', 'version-preview', 'history-panel']) {
    assert.equal(closeTopPanel(documentRef), true)
    open.delete(name)
  }
  assert.deepEqual(clicked, ['看圖', '預覽', '歷史'])
})

test('版本差異：只換左右側、只收合，也要算改了', () => {
  const version = doc([node('a', '甲', { side: 'right', children: [node('b', '乙', { children: [node('c', '丙')] })] })])
  const side = doc([node('a', '甲', { side: 'left', children: [node('b', '乙', { children: [node('c', '丙')] })] })])
  const folded = doc([node('a', '甲', { side: 'right', children: [node('b', '乙', { collapsed: true, children: [node('c', '丙')] })] })])
  assert.deepEqual(diffVersion(version, side).changed, ['a'])
  assert.deepEqual(diffVersion(version, folded).changed, ['b'])
})
