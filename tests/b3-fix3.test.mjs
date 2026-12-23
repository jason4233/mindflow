import assert from 'node:assert/strict'
import test from 'node:test'
import { planPdf, saveExportedFile, shareExportedFile } from '../js/editor/native-export.js'
import { documentToSvg } from '../js/io/export.js'
import { createDefaultDoc, createNode } from '../js/editor/model.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { zip } from './b3-zip.mjs'

const native = Plugins => ({ Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, Plugins } })
const missing = () => Object.assign(new Error('沒有'), { code: 'OS-PLUG-FILE-0008' })

function phone(hooks = {}) {
  const files = new Map()
  const calls = []
  return {
    files, calls,
    async stat({ path }) { calls.push('stat'); await hooks.stat?.(); if (files.has(path)) return { size: files.get(path).length }; throw missing() },
    async writeFile({ path, data }) { calls.push('write'); await hooks.write?.(); files.set(path, atob(data)) },
    async appendFile() {},
    async deleteFile() {}
  }
}

test('手機同名兩份同時寫：各拿各的檔名', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let first = true
  const filesystem = phone({ write: () => first ? (first = false, gate) : null })
  const windowRef = native({ Filesystem: filesystem })
  const one = saveExportedFile(new Blob(['AAA']), 'report.txt', { windowRef })
  await new Promise(resolve => setTimeout(resolve, 20))
  const two = await saveExportedFile(new Blob(['BBB']), 'report.txt', { windowRef })
  release()
  assert.deepEqual([await one, two], ['report.txt', 'report (2).txt'])
  assert.deepEqual([...filesystem.files.values()].sort(), ['AAA', 'BBB'])
})

test('手機查檔名途中取消：不寫任何檔；開始寫才算交出去', async () => {
  const controller = new AbortController()
  const order = []
  const filesystem = phone({ stat: () => controller.abort(), write: () => order.push('write') })
  await assert.rejects(saveExportedFile(new Blob(['A']), 'a.txt', { windowRef: native({ Filesystem: filesystem }), signal: controller.signal, onHandoff: () => order.push('handoff') }), { name: 'AbortError' })
  assert.deepEqual([filesystem.files.size, order], [0, []])
  const ok = phone({ write: () => order.push('write') })
  await saveExportedFile(new Blob(['A']), 'a.txt', { windowRef: native({ Filesystem: ok }), onHandoff: () => order.push('handoff') })
  assert.deepEqual(order, ['handoff', 'write'])
})

test('分享取網址途中取消：不叫出分享，暫存清掉', async () => {
  const controller = new AbortController()
  const calls = []
  const Filesystem = { async readdir() { throw new Error('沒有') }, async writeFile() { calls.push('write') }, async appendFile() {}, async getUri() { calls.push('uri'); controller.abort(); return { uri: 'file:///x' } }, async rmdir() { calls.push('rmdir') } }
  await assert.rejects(shareExportedFile(new Blob(['a']), 'a.txt', { windowRef: native({ Filesystem, Share: { async share() { calls.push('share') } } }), signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(calls, ['write', 'uri', 'rmdir'])
})

test('橫向分頁不切穿標籤', () => {
  const doc = createDefaultDoc({ root: createNode('中', { id: 'root', children: [createNode('a', { id: 'a' }), createNode('b', { id: 'b' })] }) })
  doc.relations = [{ id: 'r', fromId: 'a', toId: 'b', label: '橫向標籤很長' }]
  const at = (x, y) => ({ x, y, w: 40, h: 40 })
  const positions = new Map([['root', at(0, 0)], ['a', at(1500, 100)], ['b', at(1500, 400)]])
  positions.get('root').w = 40
  positions.set('b', at(1500, 400))
  const boxes = []
  documentToSvg(doc, { positions, margin: 0, boxes })
  const label = boxes.find(([top, bottom]) => bottom - top === 26)
  assert.ok(label && label.length === 4, JSON.stringify(boxes))
  // 寬 3000，讓切點剛好落在標籤中間
  const middle = (label[2] + label[3]) / 2
  const width = 3000
  const probe = planPdf(width, 500, 'a4').pages[0].tiles[0].sw
  const shifted = [[label[0], label[1], probe - 36, probe + 36]]
  const cuts = planPdf(width, 500, 'a4', { boxes: shifted }).pages.map(page => page.tiles[0].sx)
  assert.ok(cuts.every(x => x <= shifted[0][2] + 0.01 || x >= shifted[0][3] - 0.01), `切在 ${cuts}，標籤 ${shifted[0].slice(2)}；${middle}`)
})

const xmind = sheets => zip({ 'content.json': JSON.stringify(sheets) })

test('XMind 分頁的 extensions 要掃；設定、日期、空白不列', async () => {
  const sheet = {
    extensions: [{ provider: 'org.example.notes', content: [{ name: 'memo', content: '分頁裡的文字' }] }, { provider: 'org.xmind.ui.skeleton.structure.style', content: { centralTopic: 'org.xmind.ui.map.clockwise' } }],
    rootTopic: { id: 'r', title: '中心', extensions: [{ provider: 'org.xmind.ui.something', content: [] }], modifiedTime: '2026-01-02T03:04:05Z', padding: '  ', wide: '120' }
  }
  const doc = await importForeignFile('.xmind', xmind([sheet]), 'a.xmind')
  assert.deepEqual(doc.dropped, ['沒帶進來的文字：「memo」', '沒帶進來的文字：「分頁裡的文字」'])
})

test('清單裡對帳的字排最後', async () => {
  const doc = await importForeignFile('.xmind', xmind([{ rootTopic: { id: 'r', title: '中心', title2: 0, mystery: '文字', href: 'ftp-bad://x y' } }]), 'a.xmind')
  assert.equal(doc.dropped.at(-1), '沒帶進來的文字：「文字」')
  assert.ok(doc.dropped.length > 1, doc.dropped.join())
})
