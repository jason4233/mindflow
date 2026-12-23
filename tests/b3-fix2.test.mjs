import assert from 'node:assert/strict'
import test from 'node:test'
import { addSiblingAfter, addSiblingBefore } from '../js/editor/commands.js'
import * as dialogModule from '../js/editor/exportdialog.js'
import { planPdf, shareExportedFile } from '../js/editor/native-export.js'
import { createDefaultDoc, createNode } from '../js/editor/model.js'
import { buildPresentationSteps } from '../js/editor/presentation.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { zip } from './b3-zip.mjs'

const xmind = (sheets, files = {}) => zip({ 'content.json': JSON.stringify(sheets), ...files })
const twoMaps = () => createDefaultDoc({ root: createNode('中心', { id: 'root', collapsed: true, children: [createNode('主圖子題', { id: 'm' }), createNode('第二張', { id: 'f', icons: ['__floating__:500,-500'], children: [createNode('子', { id: 'g' })] })] }) })

test('H1 XMind callout 變備註、不認得的欄位列出來', async () => {
  const doc = await importForeignFile('.xmind', xmind([{ rootTopic: { id: 'r', title: '中心', extensions: [{ provider: 'org.xmind.ui.map.unbalanced', content: [{ name: 'right-number', content: '1' }] }], children: {
    attached: [{ id: 'a', title: '甲', audioNote: { src: 'xap:a.mp3' } }],
    callout: [{ id: 'c1', title: '註解一' }, { id: 'c2', title: '註解二' }],
    mystery: [{ id: 'z', title: '看不懂的主題' }]
  } } }]), 'a.xmind')
  assert.equal(doc.root.notes, '註解一\n註解二')
  const list = (doc.dropped || []).join('\n')
  assert.match(list, /沒帶進來的文字：「xap:a\.mp3」/u, list)
  assert.match(list, /沒帶進來的文字：「看不懂的主題」/u, list)
  assert.doesNotMatch(list, /extensions/u)
})

test('M4 深度超過上限時一張圖都不解', async t => {
  let decoded = 0
  globalThis.createImageBitmap = async () => { decoded += 1; return { width: 8, height: 8, close() {} } }
  t.after(() => delete globalThis.createImageBitmap)
  let topic = { id: 'leaf', title: 'x', image: { src: 'xap:resources/a.png' } }
  for (let depth = 0; depth < 201; depth += 1) topic = { id: `d${depth}`, title: 'x', children: { attached: [topic] } }
  await assert.rejects(importForeignFile('.xmind', xmind([{ rootTopic: topic }], { 'resources/a.png': 'png' }), 'a'), /層/u)
  assert.equal(decoded, 0)
})

test('H5 獨立心智圖的中心加同級＝在自己這張圖加分支', () => {
  for (const add of [addSiblingAfter, addSiblingBefore]) {
    const doc = twoMaps()
    const command = add(doc, 'f', { text: '新' })
    assert.equal(command.do(), true)
    assert.ok(doc.root.children[1].children.some(node => node.id === command.nodeId), '要掛在第二張中心底下')
    assert.equal(doc.root.children.length, 2)
    command.undo()
    assert.equal(doc.root.children[1].children.length, 1)
  }
})

test('演示：主圖中心收合時它的分支沒有步驟，獨立心智圖照樣有', () => {
  assert.deepEqual(buildPresentationSteps(twoMaps().root).map(step => step.branchId), ['root', 'f', 'g'])
})

test('H4 最後一段只有線或標籤（沒有節點）也不能丟', () => {
  // 節點最低到 2093，關聯線和標籤畫到 2123（畫布高度），邊距 0
  const pages = planPdf(400, 2123, 'a4', { boxes: [[2060, 2093]], bottom: 2123 }).pages
  const bottom = Math.max(...pages.flatMap(page => page.tiles.map(tile => tile.sy + tile.sh)))
  assert.equal(bottom, 2123)
})

test('M1 窄長圖超過畫布單邊上限就拼圖，清晰度不降', () => {
  for (const [width, height] of [[320, 12000], [400, 10000], [12000, 320]]) {
    const plan = planPdf(width, height, 'fit')
    assert.ok(plan.scale >= 2, `${width}x${height} 倍率 ${plan.scale}`)
    for (const tile of plan.pages[0].tiles) assert.ok(Math.max(tile.sw, tile.sh) * plan.scale <= 16384, `${width}x${height} 單邊超過`)
  }
})

test('拼圖與分頁：每一塊不重疊、不漏、放在對的位置（含橫向分頁）', () => {
  for (const [width, height, mode] of [[3000, 9000, 'a4'], [3000, 9000, 'fit'], [9000, 3000, 'a4'], [320, 12000, 'fit']]) {
    const { pages } = planPdf(width, height, mode)
    const tiles = pages.flatMap(page => page.tiles)
    assert.ok(Math.abs(tiles.reduce((sum, tile) => sum + tile.sw * tile.sh, 0) - width * height) < 1, `${width}x${height} ${mode} 面積`)
    for (const [index, a] of tiles.entries()) {
      for (const b of tiles.slice(index + 1)) {
        assert.ok(a.sx + a.sw <= b.sx + 0.01 || b.sx + b.sw <= a.sx + 0.01 || a.sy + a.sh <= b.sy + 0.01 || b.sy + b.sh <= a.sy + 0.01, '重疊')
      }
    }
    for (const page of pages) {
      const first = page.tiles[0]
      for (const tile of page.tiles) {
        const factor = first.w / first.sw
        assert.ok(Math.abs((tile.x - first.x) - (tile.sx - first.sx) * factor) < 0.01, '左右位置')
        assert.ok(Math.abs((first.y + first.h - tile.y - tile.h) - (tile.sy - first.sy) * factor) < 0.01, '上下位置')
        assert.ok(tile.x >= -0.01 && tile.y >= -0.01 && tile.x + tile.w <= page.width + 0.01 && tile.y + tile.h <= page.height + 0.01, '超出頁面')
      }
    }
    if (mode === 'a4' && width === 3000) assert.ok(new Set(tiles.map(tile => tile.sx)).size > 1, '要有橫向分頁')
  }
})

test('H2 只認自己那筆下載', async t => {
  const listeners = new Set()
  const previous = { window: globalThis.window, document: globalThis.document }
  globalThis.window = { addEventListener: (_type, fn) => listeners.add(fn), removeEventListener: (_type, fn) => listeners.delete(fn), setTimeout: () => 0 }
  globalThis.document = { body: { append() {} }, createElement: () => ({ click() {}, remove() {} }) }
  t.after(() => Object.assign(globalThis, previous))
  const emit = detail => [...listeners].forEach(fn => fn({ detail }))
  let handed = 0
  const realCreate = URL.createObjectURL
  URL.createObjectURL = () => 'blob:mine'
  t.after(() => { URL.createObjectURL = realCreate })
  const waiting = dialogModule.downloadAndWait(new Blob(['a']), 'a.txt', { onHandoff: () => { handed += 1 } })
  assert.equal(handed, 1)
  emit({ url: 'blob:other', ok: true, name: '別人的.txt' })
  emit({ url: 'blob:mine', ok: true, name: 'a (2).txt' })
  assert.equal((await waiting).name, 'a (2).txt')
  assert.equal(listeners.size, 0)
  const stopped = new AbortController()
  stopped.abort()
  assert.throws(() => dialogModule.downloadAndWait(new Blob(['a']), 'a.txt', { signal: stopped.signal }))
})

test('H3 手機分享：寫暫存檔途中取消，不叫出分享，暫存清掉', async () => {
  const controller = new AbortController()
  const calls = []
  const filesystem = {
    async readdir() { throw new Error('沒有') },
    async writeFile() { calls.push('write'); controller.abort() },
    async appendFile() { calls.push('append') },
    async getUri() { return { uri: 'file:///x' } },
    async rmdir() { calls.push('rmdir') }
  }
  const share = { async share() { calls.push('share') } }
  const windowRef = { Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, Plugins: { Filesystem: filesystem, Share: share } } }
  await assert.rejects(shareExportedFile(new Blob(['a']), 'a.txt', { windowRef, signal: controller.signal }))
  assert.deepEqual(calls, ['write', 'rmdir'])
})
