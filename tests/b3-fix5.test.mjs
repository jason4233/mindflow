/**
 * 往返清單（差一個字就不算過）
 * .mindflow：整份文件。
 * md、txt（使用者下載的檔，own: true）：層級、同層順序、主題文字、備註、連結、主圖與每張獨立心智圖。
 * md、txt 本來就不帶：收合、圖片、關聯線、概要、樣式與富文字、圖示、節點左右側、獨立圖位置、文件名稱。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { FLOATING_PREFIX, deserializeDoc, getFloatingMeta, serializeDoc } from '../js/editor/model.js'
const GUESS_NOTICE = '文字編碼是用猜的，看起來怪就用 UTF-8 重存一次'
import { exportDocumentJson, exportDocumentMarkdown, exportDocumentTxt } from '../js/io/export.js'
import { importDocumentJson, importTextFile } from '../js/io/import.js'
import { importForeignFile } from '../js/io/formats/index.js'
import { compare } from '../js/io/formats/reconcile.js'
import { zip } from './b3-zip.mjs'

const PIECES = ['', ' ', '  ', '\n', '\r\n', '\r', '\t', '　', 'Q:', 'Q:\n說明', 'C:\\new\\temp', '\\', '\\\\', '\\n', '\\s', '\\0', '\\u0041', '#', '# ', '-', '- ', '*', '* ', '1.', '1. ', '>', '> ', '```', '~~~', '[字](http://x)', '<b>粗</b>', '**粗**', '|表|', '---', '備註：', '連結：', '中文', 'word', '😀', '👨‍👩‍👧', '𠀋', '龘', '\u2028', '\u2029', '\u0085', '\ufeff', '\u200b', '\u2063', '\u0000', '\u000b', '很長'.repeat(300)]

function generator(seed) {
  const next = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const upTo = count => Math.floor(next() * count)
  const words = () => Array.from({ length: upTo(5) }, () => PIECES[upTo(PIECES.length)]).join('')
  let serial = 0
  const node = (depth, icons = []) => ({
    id: `n${serial += 1}`, text: words(), collapsed: next() < 0.15, side: null, style: {}, richText: null, icons, image: null,
    notes: next() < 0.25 ? words() : null,
    link: next() < 0.15 ? `https://example.com/${upTo(1000)}?q=${upTo(9)}#a` : null,
    children: depth < 3 ? Array.from({ length: next() < 0.3 ? 0 : upTo(4) }, () => node(depth + 1)) : []
  })
  return () => {
    const root = node(0)
    // 有些獨立圖只有中心主題
    for (let index = upTo(5); index > 0; index -= 1) root.children.push(node(next() < 0.5 ? 3 : 1, [`${FLOATING_PREFIX}${520 * index},-520`]))
    return deserializeDoc({ id: 'd', title: words() || '標題', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', root, layout: 'mindmap-both', themeId: 'classic-blue', relations: [], summaries: [], canvas: { background: '#f5f5f5' } })
  }
}

const shape = node => [node.text, node.notes, node.link, node.children.filter(child => !getFloatingMeta(child)).map(shape)]
const maps = doc => [shape(doc.root), ...doc.root.children.filter(getFloatingMeta).map(shape)]
const reopen = doc => deserializeDoc(serializeDoc(doc))
const bytes = text => new TextEncoder().encode(text)
// 跟下載的檔一樣：txt 前面有 BOM
const roundTrip = (doc, extension) => extension === '.txt'
  ? importTextFile('.txt', bytes(`\ufeff${exportDocumentTxt(doc, { own: true })}`), 'a.txt')
  : importTextFile('.md', bytes(exportDocumentMarkdown(doc, { own: true })), 'a.md')

test('往返：隨機 3000 張，.mindflow 整份一樣、md／txt 一字不差（種子 20261223）', () => {
  const make = generator(20261223)
  for (let round = 0; round < 3000; round += 1) {
    const doc = make()
    assert.deepEqual(importDocumentJson(exportDocumentJson(doc, { space: 2 })), doc, `第 ${round} 張 .mindflow`)
    for (const extension of ['.txt', '.md']) {
      const back = roundTrip(doc, extension)
      assert.equal(back.own, true, `第 ${round} 張 ${extension} 認不出是自己的`)
      assert.deepEqual(maps(reopen(back)), maps(doc), `第 ${round} 張 ${extension}`)
    }
  }
})

const plain = (text, children = [], extra = {}) => ({ text, children, ...extra })
const docOf = root => deserializeDoc({ title: 't', root })

test('外審 MEDIUM 5：1 張主圖＋3 張只有中心的獨立圖', () => {
  const doc = docOf(plain('主圖', [1, 2, 3].map(n => plain(`獨立${n}`, [], { icons: [`${FLOATING_PREFIX}${520 * n},-520`] }))))
  for (const extension of ['.txt', '.md']) assert.deepEqual(maps(roundTrip(doc, extension)), maps(doc), extension)
})

test('外審 MEDIUM 5：Q: 換行、路徑反斜線', () => {
  const doc = docOf(plain('中心', [plain('Q:\n說明'), plain('C:\\new\\temp')]))
  for (const extension of ['.txt', '.md']) assert.deepEqual(maps(roundTrip(doc, extension)), maps(doc), extension)
})

test('記號：記事本看不到；改過、沒記號、隨便的 JSON 都當別家的', () => {
  const doc = docOf(plain('中心', [plain('甲', [], { notes: '一\n二', link: 'https://example.com/' })]))
  const text = exportDocumentTxt(doc, { own: true })
  assert.equal(text.replace(/[\u200b\u200c\u2063]/g, ''), '中心\n  甲\n    備註：一\n    備註：二\n    連結：https://example.com/\n')
  assert.equal(importTextFile('.txt', bytes(text.replaceAll('\n', '\r\n') + '\r\n'), 'a.txt').own, true)
  for (const changed of [text.replace('甲', '乙'), `${text}\n多一行`, '中心\n  甲']) {
    const back = importTextFile('.txt', bytes(changed), 'a.txt')
    assert.equal(back.own, undefined, changed)
    assert.ok(!JSON.stringify(back).includes('\u2063'), '記號行不能變成節點')
  }
})

test('Big5 短檔收下並說是猜的；GB2312 長文照樣拒收', () => {
  const load = hex => importTextFile('.txt', new Uint8Array(Buffer.from(hex, 'hex')), 'a.txt')
  const short = load('c555abc8a65ef558')
  assert.deepEqual([short.root.text, short.notice], ['顧客回饋', GUESS_NOTICE])
  assert.equal(load('c4e3bac3').notice, GUESS_NOTICE)
  assert.equal(importTextFile('.txt', bytes('中文'), 'a.txt').notice, undefined)
  assert.throws(() => load('d6d0cec4b5c4cac7d4dad3d0d5e2b8f6'), /文字編碼看不懂/u)
})

test('XMind 標籤：列出實際的字', async () => {
  const doc = await importForeignFile('.xmind', zip({ 'content.json': JSON.stringify([{ rootTopic: { id: 'r', title: '中心', labels: ['this', 'that', 'then'] } }]) }), 'a.xmind')
  assert.ok(doc.dropped.join('\n').includes('this、that、then'), doc.dropped.join('\n'))
})

test('對帳：自動取的標題不能抵銷別處同一句的遺漏', () => {
  const doc = docOf(plain('每週計畫'))
  doc.title = '每週計畫'
  assert.deepEqual(compare(['每週計畫', '每週計畫'], doc), ['沒帶進來的文字：「每週計畫」'])
})

test('瀏覽器版匯入只讀 File：匯入的程式裡沒有任何寫檔呼叫', () => {
  const files = ['dashboard.js', 'io/import.js', 'io/decode.js', 'io/signature.js', 'io/formats/index.js', 'io/formats/common.js', 'io/formats/zip.js', 'io/formats/docx.js', 'io/formats/freemind.js', 'io/formats/opml.js', 'io/formats/xmind.js', 'io/formats/reconcile.js']
  for (const file of files) {
    const source = readFileSync(new URL(`../js/${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /createWritable|showSaveFilePicker|showOpenFilePicker|getAsFileSystemHandle|FileSystemWritable|writeFile|appendFile|deleteFile|\.remove\(\s*\{|require\(['"](?:node:)?fs|from ['"]node:fs/u, file)
  }
})

test('50 MB 的 txt、超深、超過節點上限：10 秒內一句白話', () => {
  const big = new Uint8Array(50 * 1048576).fill(0x61)
  for (let at = 100; at < big.length; at += 100) big[at] = 0x0a
  const deep = bytes(Array.from({ length: 400 }, (_, i) => `${'  '.repeat(i)}x`).join('\n'))
  for (const [data, message] of [[big, /檔案太大（50 MB），請拆開再匯入/u], [deep, /層數超過 200 層/u]]) {
    const start = performance.now()
    assert.throws(() => importTextFile('.txt', data, 'a.txt'), message)
    assert.ok(performance.now() - start < 10000)
  }
})
