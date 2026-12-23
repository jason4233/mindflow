import assert from 'node:assert/strict'
import test from 'node:test'
import { planPdf, saveExportedFile } from '../js/editor/native-export.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { zip } from './b3-zip.mjs'

const xmind = sheets => zip({ 'content.json': JSON.stringify(sheets) })
const load = sheets => importForeignFile('.xmind', xmind(sheets), 'a.xmind')

test('對帳：沒帶進來的字和網址都列出來，不靠名單', async () => {
  const doc = await load([{ title: '第一頁名稱', rootTopic: { id: 'r', title: '中心', extensions: [{ provider: 'org.example.lifestyle', content: [{ name: 'memo', content: '週五回電' }, { name: 'u', content: 'https://example.com/life' }] }] } }])
  const list = (doc.dropped || []).join('\n')
  for (const text of ['第一頁名稱', '週五回電', 'https://example.com/life']) assert.ok(list.includes(`沒帶進來的文字：「${text}」`), list)
})

test('對帳：同一句出現兩次只帶進一次，算少一段；設定、樣式、日期不列', async () => {
  const doc = await load([{ theme: { centralTopic: { properties: { 'fo:font-family': 'Noto Sans CJK', 'svg:fill': '#ffffff' } } },
    extensions: [{ provider: 'org.xmind.ui.skeleton.structure.style', content: { centralTopic: 'org.xmind.ui.map.clockwise' } }],
    rootTopic: { id: 'r', title: '中心', modifiedTime: '2026-01-02T03:04:05Z', extensions: [{ provider: 'org.xmind.ui.map.unbalanced', content: [{ name: 'right-number', content: '1' }] }], children: { attached: [{ id: 'a', title: '重複句' }] }, custom: '重複句' } }])
  assert.deepEqual(doc.dropped, ['沒帶進來的文字：「重複句」'])
})

test('對帳：XMind 自己取的分頁名不列，他取的要列', async () => {
  const doc = await load([
    { title: 'Sheet 1', rootTopic: { id: 'r', title: '甲' } }, { title: '畫布 2', rootTopic: { id: 's', title: '乙' } }, { title: '十二月', rootTopic: { id: 't', title: '丙' } }
  ])
  assert.deepEqual(doc.dropped, ['沒帶進來的文字：「十二月」'])
})

test('對帳：最多 50 行；5000 節點一秒內', async () => {
  const many = Array.from({ length: 60 }, (_, index) => ({ key: index }))
  const doc = await load([{ rootTopic: { id: 'r', title: '中心', extra: many.map((_, index) => `第 ${index} 段話`) } }])
  assert.equal(doc.dropped.length, 51)
  assert.equal(doc.dropped.at(-1), '另外還有 10 段')
  const big = [{ rootTopic: { id: 'r', title: '中心', children: { attached: Array.from({ length: 4999 }, (_, index) => ({ id: `n${index}`, title: `節點 ${index}`, labels: [`標籤文字 ${index}`] })) } } }]
  const { compare } = await import('../js/io/formats/reconcile.js')
  const imported = await load(big)
  const found = big[0].rootTopic.children.attached.flatMap(item => [item.title, ...item.labels])
  const times = [0, 1, 2].map(() => { const start = performance.now(); compare(found, imported, []); return performance.now() - start }).sort((a, b) => a - b)
  console.log(`對帳 5000 節點 ${times[1].toFixed(0)} ms`)
  assert.ok(times[1] < 1000, `${times[1]}`)
})

test('分頁：放得進一頁的節點和標籤至少在某一頁完整（隨機 500 組）', () => {
  let seed = 7
  const random = (low, high) => low + ((seed = (seed * 48271) % 2147483647) / 2147483647) * (high - low)
  for (let round = 0; round < 500; round += 1) {
    const width = random(1200, 6000)
    const height = random(1200, 9000)
    const boxes = Array.from({ length: Math.floor(random(2, 25)) }, () => {
      const x = random(0, width - 400)
      const y = random(0, height - 400)
      return [y, y + random(10, 400), x, x + random(10, 400)]
    })
    const { pages } = planPdf(width, height, 'a4', { boxes, bottom: height })
    const tiles = pages.flatMap(page => page.tiles)
    const size = tiles.reduce((most, tile) => [Math.max(most[0], tile.sw), Math.max(most[1], tile.sh)], [0, 0])
    for (const [top, bottom, left, right] of boxes) {
      if (right - left > size[0] || bottom - top > size[1]) continue
      assert.ok(tiles.some(tile => tile.sx <= left + 0.01 && tile.sx + tile.sw >= right - 0.01 && tile.sy <= top + 0.01 && tile.sy + tile.sh >= bottom - 0.01), `第 ${round} 組 ${[top, bottom, left, right].map(Math.round)}`)
    }
    for (const tile of tiles) assert.ok(tile.sw > 0 && tile.sh > 0)
  }
})

const missing = () => Object.assign(new Error('沒有'), { code: 'OS-PLUG-FILE-0008' })
function phone() {
  const files = new Map()
  return { files, async stat({ path }) { if (files.has(path)) return { size: files.get(path).length }; throw missing() }, async writeFile({ path, data }) { files.set(path, atob(data)) }, async appendFile() {}, async deleteFile() {} }
}
const native = Filesystem => ({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, Plugins: { Filesystem } } })

test('手機同名同時存，不靠時間差', async () => {
  const filesystem = phone()
  const windowRef = native(filesystem)
  const names = await Promise.all(['AAA', 'BBB'].map(text => saveExportedFile(new Blob([text]), 'report.txt', { windowRef })))
  assert.deepEqual(names.sort(), ['report (2).txt', 'report.txt'])
  assert.equal(filesystem.files.size, 2)
})

test('手機第一段資料還在讀的時候取消：不寫、不算交出去', async () => {
  const controller = new AbortController()
  const filesystem = phone()
  const order = []
  const blob = new Blob(['A'])
  const real = blob.slice.bind(blob)
  blob.slice = (...args) => { const part = real(...args); return { arrayBuffer: async () => { order.push('read'); controller.abort(); return part.arrayBuffer() } } }
  await assert.rejects(saveExportedFile(blob, 'a.txt', { windowRef: native(filesystem), signal: controller.signal, onHandoff: () => order.push('handoff') }), { name: 'AbortError' })
  assert.deepEqual([order, filesystem.files.size], [['read'], 0])
})
