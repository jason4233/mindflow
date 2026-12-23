import assert from 'node:assert/strict'
import test from 'node:test'
import { FLOATING_PREFIX, createNode, deserializeDoc, getFloatingMeta } from '../js/editor/model.js'
import { importReportKey, saveImportReport } from '../js/editor/importreport.js'
import { separateMaps } from '../js/editor/spread-maps.js'
import { layout } from '../js/editor/layout.js'
import { exportDocumentMarkdown, exportDocumentTxt } from '../js/io/export.js'
import { importNativeFile, importTextFile } from '../js/io/import.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { zip } from './b3-zip.mjs'

const bytes = text => new TextEncoder().encode(text)
const docOf = root => deserializeDoc({ title: 't', root })
const plain = (text, children = [], extra = {}) => ({ text, children, ...extra })
const shape = node => [node.text, node.notes || null, node.children.map(shape)]
const within = (limit, label, run) => {
  const start = performance.now()
  run()
  const spent = performance.now() - start
  assert.ok(spent < limit, `${label} ${spent.toFixed(0)} ms`)
}

test('HIGH 1：改副檔名照記號上的格式讀', () => {
  const doc = docOf(plain('中心', [plain('子項', [], { notes: '- 一\n# 二' })]))
  for (const [name, text] of [['a.md', exportDocumentTxt(doc, { own: true })], ['a.txt', exportDocumentMarkdown(doc, { own: true })]]) {
    const back = importTextFile(name.slice(1), bytes(text), name)
    assert.equal(back.own, true, name)
    assert.deepEqual(shape(back.root), shape(doc.root), name)
  }
})

test('HIGH 3／MEDIUM 12：.mindflow 一律自己的；.json 要認得版型和主題；沒有 root 拒收', () => {
  const json = extra => JSON.stringify({ root: { text: '外來', children: [] }, layout: 'mindmap-both', themeId: 'classic-blue', ...extra })
  assert.equal(importNativeFile('.json', json()).own, true)
  for (const extra of [{ layout: 'other' }, { themeId: 'any' }, { layout: undefined }]) assert.equal(importNativeFile('.json', json(extra)).own, undefined, JSON.stringify(extra))
  assert.equal(importNativeFile('.mindflow', json({ themeId: undefined, layout: undefined })).own, true)
  for (const name of ['.json', '.mindflow']) {
    for (const source of ['{}', '{"title":"x"}', '{"root":[]}', '{"root":"x"}']) assert.throws(() => importNativeFile(name, source), /裡面沒有心智圖/u, name + source)
  }
})

const store = (limit = Infinity) => {
  const map = new Map()
  return { map, getItem: key => map.get(key) ?? null, removeItem: key => map.delete(key), setItem(key, value) { if (value.length > limit) throw new Error('QuotaExceededError'); map.set(key, value) } }
}

test('HIGH 4：清單裁短；存不下只留條數；都存不下要回報', () => {
  const huge = { dropped: Array.from({ length: 600 }, () => '長'.repeat(100000)) }
  const lasting = store()
  assert.equal(saveImportReport('d', huge, [lasting, store()]), true)
  const saved = JSON.parse(lasting.map.get(importReportKey('d'))).dropped
  assert.deepEqual([saved.length, saved[0].length, saved.at(-1)], [501, 201, '還有 100 條'])
  const small = store(4096)
  const session = store()
  assert.equal(saveImportReport('d', huge, [small, session]), true)
  assert.equal(JSON.parse(small.map.get(importReportKey('d'))).count, 600)
  assert.equal(session.map.size, 0)
  assert.equal(saveImportReport('d', huge, [store(0), store(0)]), false)
})

const SIZE = 200000
const RUNS = Object.fromEntries(['  ', '\\', 'k', '7', '中', '#', '|'].map(unit => [unit[0], unit[0].repeat(SIZE)]))

test('HIGH 5：備註 20 萬個空格的自家檔，1 秒內', () => {
  const doc = docOf(plain('中心', [], { notes: ' '.repeat(SIZE) }))
  const text = exportDocumentTxt(doc, { own: true })
  within(1000, '匯入', () => assert.equal(importTextFile('.txt', bytes(text), 'a.txt').root.notes, doc.root.notes))
})

test('HIGH 6：XMind 標籤 14 萬個 k，1 秒內', async () => {
  const data = zip({ 'content.json': JSON.stringify([{ rootTopic: { id: 'r', title: '中心', labels: ['k'.repeat(140000)] } }]) })
  const start = performance.now()
  await importForeignFile('.xmind', data, 'a.xmind')
  assert.ok(performance.now() - start < 1000, `${performance.now() - start}`)
})

test('HIGH 5／6：20 萬個連續同一種字，txt、md、xmind 標籤各 1 秒內', async () => {
  for (const [name, run] of Object.entries(RUNS)) {
    for (const extension of ['.txt', '.md']) {
      for (const source of [`中心\n  ${run}x`, `${run}x`]) within(1000, `${extension} ${name}`, () => importTextFile(extension, bytes(source), `a${extension}`))
      const doc = docOf(plain(`a${run}b`, [], { notes: `${run}x` }))
      within(1000, `自家 ${extension} ${name}`, () => importTextFile(extension, bytes((extension === '.txt' ? exportDocumentTxt : exportDocumentMarkdown)(doc, { own: true })), `a${extension}`))
    }
    const data = zip({ 'content.json': JSON.stringify([{ rootTopic: { id: 'r', title: '中心', labels: [`${run}x`] } }]) })
    const start = performance.now()
    await importForeignFile('.xmind', data, 'a.xmind')
    assert.ok(performance.now() - start < 1000, `xmind ${name} ${performance.now() - start}`)
  }
})

test('HIGH 7：3,200 棵同一座標，推開 1 秒內而且不互蓋', () => {
  const root = createNode('中心')
  for (let index = 0; index < 3200; index += 1) root.children.push(createNode(`圖${index}`, { icons: [`${FLOATING_PREFIX}0,0`] }))
  const doc = docOf(root)
  const measure = () => ({ w: 120, h: 40 })
  within(1000, '推開', () => assert.equal(separateMaps(doc, measure), true))
  const boxes = Array.from(layout(doc, measure).values()).sort((a, b) => a.y - b.y)
  assert.equal(boxes.length, 3201)
  boxes.forEach((a, i) => {
    for (let j = i + 1; j < boxes.length && boxes[j].y < a.y + a.h; j += 1) assert.ok(boxes[j].x >= a.x + a.w || a.x >= boxes[j].x + boxes[j].w, `${i} ${j}`)
  })
  assert.ok(doc.root.children.every(getFloatingMeta))
})

test('MEDIUM 9：改過的自家檔、別家的檔，反斜線一個字都不動', () => {
  const edited = exportDocumentTxt(docOf(plain('A')), { own: true }).replace('A', '專案\\notes.txt')
  for (const source of [edited, '專案\\notes.txt', '專案\\\\a\\s']) {
    const back = importTextFile('.txt', bytes(source), 'a.txt')
    assert.equal(back.root.text, source.split('\n')[0])
    assert.equal(back.root.children.length, 0)
  }
})

test('MEDIUM 10：自家檔超過 5,000 個節點、200 層照樣匯回來', () => {
  const wide = docOf(plain('中心', Array.from({ length: 5000 }, (_, i) => plain(`子${i}`))))
  let deep = plain('底')
  for (let index = 0; index < 205; index += 1) deep = plain(`層${index}`, [deep])
  const tall = docOf(plain('中心', [{ ...deep, icons: [`${FLOATING_PREFIX}520,-520`] }]))
  for (const doc of [wide, tall]) {
    for (const [name, text] of [['a.txt', exportDocumentTxt(doc, { own: true })], ['a.md', exportDocumentMarkdown(doc, { own: true })]]) {
      const back = importTextFile(name.slice(1), bytes(text), name)
      assert.equal(back.root.children.length, doc.root.children.length, name)
    }
  }
})

test('超過 20 MB 的文字類檔一開始就拒收；xmind 不受限', async () => {
  const big = new Uint8Array(21 * 1048576).fill(0x61)
  const message = /檔案太大（21 MB），請拆開再匯入/u
  for (const extension of ['.txt', '.md']) assert.throws(() => importTextFile(extension, big, `a${extension}`), message)
  for (const extension of ['.opml', '.mm']) await assert.rejects(importForeignFile(extension, big, `a${extension}`), message)
  await assert.rejects(importForeignFile('.xmind', big, 'a.xmind'), /不是完整的壓縮檔/u)
})
